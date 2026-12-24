"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { idSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { AUDIENCES, KEEP_MONTHS, type Audience, type KeepMonths } from "@/lib/gallery";
import {
  createAlbum, deleteAlbum, deleteItem, editableAlbum, finishItem, publishAlbum, reviewGalleryReport,
  saveGallerySettings, setCaption, setCover, setTags, startItem, unpublishAlbum, updateAlbum, type AlbumInput, type Staff,
} from "@/lib/gallery-server";

type Result = { ok: true } | { ok: false; error: string };

async function guard(): Promise<Staff> {
  const user = await requireSchoolArea("gallery");
  await requireFeature(user.schoolId, "gallery");
  return { id: user.id, schoolId: user.schoolId, role: user.role };
}

const albumForm = z.object({
  title: z.string().trim().min(2, "Give the album a name.").max(80, "Keep the name under 80 characters."),
  note: z.string().trim().max(300, "Keep the note under 300 characters.").optional(),
  event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date of the event."),
  audience: z.enum(AUDIENCES as [Audience, ...Audience[]], { message: "Choose who sees it." }),
  class_id: z.string().optional(),
  allow_download: z.literal("on").optional(),
});

function albumInput(fd: FormData): { ok: true; value: AlbumInput } | { ok: false; error: string } {
  const p = albumForm.safeParse(Object.fromEntries(fd));
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Check the form." };
  const classId = p.data.audience === "class" ? idSchema.safeParse(p.data.class_id) : null;
  if (classId && !classId.success) return { ok: false, error: "Choose the class." };
  return { ok: true, value: {
    title: p.data.title, note: p.data.note || null, eventDate: p.data.event_date, audience: p.data.audience,
    classId: classId?.success ? classId.data : null, allowDownload: p.data.allow_download === "on",
  } };
}

export async function createAlbumAction(_prev: Result | null, fd: FormData): Promise<Result> {
  const user = await guard();
  const input = albumInput(fd);
  if (!input.ok) return input;
  const r = await createAlbum(createAdminClient(), user, input.value);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.album_add", entity: "gallery_albums", entityId: r.id, details: { audience: input.value.audience } });
  redirect(`/gallery/${r.id}`);
}

export async function updateAlbumAction(id: string, _prev: Result | null, fd: FormData): Promise<Result> {
  const user = await guard();
  const aid = idSchema.safeParse(id);
  const input = albumInput(fd);
  if (!aid.success) return { ok: false, error: "Couldn't find that album." };
  if (!input.ok) return input;
  const r = await updateAlbum(createAdminClient(), user, aid.data, input.value);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.album_edit", entity: "gallery_albums", entityId: aid.data });
  revalidatePath(`/gallery/${aid.data}`);
  return { ok: true };
}

/** Step 1 of an upload: a one-time link for the browser to send the file to. */
export async function startUploadAction(albumId: string, name: string, type: string, size: number) {
  const user = await guard();
  const aid = idSchema.safeParse(albumId);
  if (!aid.success) return { ok: false as const, error: "Couldn't find that album." };
  if (!(await checkRateLimitShared(`gallery-up:${user.id}`, { max: 400, windowMs: 60 * 60_000 })).ok) return { ok: false as const, error: "Too many uploads in an hour. Please wait a little." };
  return startItem(createAdminClient(), user, aid.data, String(name).slice(0, 200), String(type).slice(0, 60), Number(size));
}

/** Step 2: the file arrived. A video may come with a still from the phone (fd "poster"). */
export async function finishUploadAction(albumId: string, path: string, fd: FormData | null): Promise<Result> {
  const user = await guard();
  const aid = idSchema.safeParse(albumId);
  if (!aid.success || typeof path !== "string") return { ok: false, error: "Couldn't find that album." };
  const poster = fd?.get("poster");
  const still = poster instanceof File && poster.size > 0 && poster.size < 2 * 1024 * 1024 ? Buffer.from(await poster.arrayBuffer()) : null;
  const r = await finishItem(createAdminClient(), user, aid.data, path, still);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.item_add", entity: "gallery_items", entityId: r.id, details: { album: aid.data } });
  return { ok: true };
}

/** After a batch of uploads: show them. */
export async function refreshAlbum(albumId: string) {
  await guard();
  const aid = idSchema.safeParse(albumId);
  if (aid.success) revalidatePath(`/gallery/${aid.data}`);
}

export async function deleteItemAction(itemId: string, albumId: string): Promise<Result> {
  const user = await guard();
  const iid = idSchema.safeParse(itemId);
  if (!iid.success) return { ok: false, error: "Couldn't find that photo." };
  const r = await deleteItem(createAdminClient(), user, iid.data);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.item_delete", entity: "gallery_items", entityId: iid.data });
  revalidatePath(`/gallery/${albumId}`);
  return { ok: true };
}

export async function coverAction(itemId: string, albumId: string): Promise<Result> {
  const user = await guard();
  const iid = idSchema.safeParse(itemId);
  if (!iid.success) return { ok: false, error: "Couldn't find that photo." };
  const r = await setCover(createAdminClient(), user, iid.data);
  if (r.ok) revalidatePath(`/gallery/${albumId}`);
  return r;
}

export async function itemDetailsAction(itemId: string, albumId: string, caption: string, studentIds: string[]): Promise<Result> {
  const user = await guard();
  const iid = idSchema.safeParse(itemId);
  const ids = z.array(idSchema).max(200).safeParse(studentIds);
  const cap = z.string().trim().max(140, "Keep the caption under 140 characters.").safeParse(caption ?? "");
  if (!iid.success || !ids.success) return { ok: false, error: "Couldn't save that." };
  if (!cap.success) return { ok: false, error: cap.error.issues[0]?.message ?? "Check the caption." };
  const db = createAdminClient();
  const c = await setCaption(db, user, iid.data, cap.data || null);
  if (!c.ok) return c;
  const t = await setTags(db, user, iid.data, ids.data);
  if (!t.ok) return t;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.tags", entity: "gallery_items", entityId: iid.data, details: { tagged: ids.data.length } });
  revalidatePath(`/gallery/${albumId}`);
  return { ok: true };
}

export async function publishAction(albumId: string, confirmed: boolean): Promise<Result> {
  const user = await guard();
  const aid = idSchema.safeParse(albumId);
  if (!aid.success) return { ok: false, error: "Couldn't find that album." };
  const r = await publishAlbum(createAdminClient(), user, aid.data, confirmed === true);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.publish", entity: "gallery_albums", entityId: aid.data, details: { confirmed: confirmed === true } });
  revalidatePath(`/gallery/${aid.data}`);
  revalidatePath("/gallery");
  return { ok: true };
}

export async function unpublishAction(albumId: string): Promise<Result> {
  const user = await guard();
  const aid = idSchema.safeParse(albumId);
  if (!aid.success) return { ok: false, error: "Couldn't find that album." };
  const r = await unpublishAlbum(createAdminClient(), user, aid.data);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.unpublish", entity: "gallery_albums", entityId: aid.data });
  revalidatePath(`/gallery/${aid.data}`);
  revalidatePath("/gallery");
  return { ok: true };
}

export async function deleteAlbumAction(albumId: string): Promise<Result> {
  const user = await guard();
  const aid = idSchema.safeParse(albumId);
  const db = createAdminClient();
  if (!aid.success || !(await editableAlbum(db, user, aid.data))) return { ok: false, error: "Couldn't find that album." };
  if (!(await deleteAlbum(db, user.schoolId, aid.data))) return { ok: false, error: "Couldn't delete it. Please try again." };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.album_delete", entity: "gallery_albums", entityId: aid.data });
  revalidatePath("/gallery");
  redirect("/gallery");
}

export async function reviewAction(reportId: string, decision: "restore" | "delete"): Promise<Result> {
  const user = await guard();
  const rid = idSchema.safeParse(reportId);
  if (!rid.success || (decision !== "restore" && decision !== "delete")) return { ok: false, error: "Invalid choice." };
  const r = await reviewGalleryReport(createAdminClient(), user, rid.data, decision);
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: `gallery.report_${decision}`, entity: "gallery_items", entityId: r.itemId });
  revalidatePath("/gallery");
  return { ok: true };
}

const settingsForm = z.object({ keep_months: z.coerce.number().refine((n) => (KEEP_MONTHS as readonly number[]).includes(n), "Choose how long to keep albums.") });

/** Directors and school admins: who is on the media team, and how long albums are kept. */
export async function saveSettingsAction(_prev: Result | null, fd: FormData): Promise<Result> {
  const user = await guard();
  if (!isAdminRole(user.role)) return { ok: false, error: "Only a director or school admin can change this." };
  const p = settingsForm.safeParse(Object.fromEntries(fd));
  const team = z.array(idSchema).max(200).safeParse(fd.getAll("team").map(String));
  if (!p.success) return { ok: false, error: p.error.issues[0]?.message ?? "Check the form." };
  if (!team.success) return { ok: false, error: "Choose staff from your school." };
  const r = await saveGallerySettings(createAdminClient(), user.schoolId, user.id, { keepMonths: p.data.keep_months as KeepMonths, team: team.data });
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "gallery.settings", entity: "gallery_settings", entityId: user.schoolId, details: { keep_months: p.data.keep_months, team: team.data.length } });
  revalidatePath("/gallery");
  return { ok: true };
}

