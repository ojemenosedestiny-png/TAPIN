"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors, idSchema } from "@/lib/validation";
import { ICONS, SECTIONS, contentSchema, isPhotoFile, postSchema } from "@/lib/website";
import { addPhoto, addPost, removePhoto, removePost, saveContent, setPostShown, setPublished, updatePost, type PhotoSlot } from "@/lib/website-server";
import type { ActionState } from "@/components/forms/field";

const fail = (msg: string): ActionState => ({ errors: { _form: msg } });
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const SLOTS: readonly PhotoSlot[] = ["hero", "about", "gallery"];

async function ctx() {
  const user = await requireSchoolArea("website");
  await requireFeature(user.schoolId, "website");
  return { user, db: createAdminClient() };
}
function done(msg: string): ActionState {
  revalidatePath("/website");
  revalidatePath("/website/preview");
  return { ok: msg };
}
const audit = (schoolId: string, actorId: string, action: string, entityId: string | null, details: Record<string, unknown> = {}) =>
  writeAudit({ schoolId, actorId, action, entity: action.startsWith("website.post") ? "website_posts" : "website_settings", entityId, details });

/** The rows of a repeated group (highlight_0_title, highlight_1_title…). */
function rows<K extends string>(fd: FormData, prefix: string, keys: readonly K[], n: number): Record<K, string>[] {
  return Array.from({ length: n }, (_, i) => Object.fromEntries(keys.map((k) => [k, str(fd, `${prefix}_${i}_${k}`)])) as Record<K, string>);
}

export async function saveContentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = contentSchema.safeParse({
    hero_title: str(fd, "hero_title"), hero_text: str(fd, "hero_text"), video_url: str(fd, "video_url"),
    highlights: rows(fd, "highlight", ["title", "text", "icon"] as const, 4).map((h) => ({ ...h, icon: (ICONS as readonly string[]).includes(h.icon) ? h.icon : "star" })),
    about_title: str(fd, "about_title"), about_text: str(fd, "about_text"),
    figures: rows(fd, "figure", ["value", "label"] as const, 4),
    programmes: rows(fd, "programme", ["name", "ages", "text"] as const, 6),
    address: str(fd, "address"), phone: str(fd, "phone"), email: str(fd, "email"), hours: str(fd, "hours"), map_url: str(fd, "map_url"),
    sections: SECTIONS.filter((s) => fd.get(`show_${s}`) === "on"),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await saveContent(db, user.schoolId, user.id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.save", null, { sections: parsed.data.sections.length });
  return done("Saved. Open the preview to see it.");
}

export async function publishAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const on = fd.get("on") === "1";
  const r = await setPublished(db, user.schoolId, user.id, on);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, on ? "website.publish" : "website.unpublish", null);
  revalidatePath("/", "layout");
  return done(on ? "Your website is live." : "Your website is offline. Your address shows the sign-in page again.");
}

export async function uploadPhotoAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const slot = str(fd, "slot") as PhotoSlot;
  if (!SLOTS.includes(slot)) return fail("Choose where the photo goes.");
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { errors: { file: "Choose a photo." } };
  const r = await addPhoto(db, user.schoolId, user.id, slot, file, str(fd, "caption"));
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.photo", null, { slot, change: "added" });
  return done("Photo added.");
}

export async function removePhotoAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const slot = str(fd, "slot") as PhotoSlot;
  const file = str(fd, "file");
  if (!SLOTS.includes(slot) || !isPhotoFile(file)) return fail("That photo wasn't found.");
  const r = await removePhoto(db, user.schoolId, user.id, slot, file);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.photo", null, { slot, change: "removed" });
  return done("Photo removed.");
}

function readPost(fd: FormData) {
  return postSchema.safeParse({
    kind: str(fd, "kind"), title: str(fd, "title"), body: str(fd, "body"), event_on: str(fd, "event_on"),
    event_time: str(fd, "event_time"), place: str(fd, "place"), on_website: fd.get("on_website") === "on",
  });
}

export async function savePostAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = readPost(fd);
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = idSchema.safeParse(fd.get("id"));
  if (fd.get("id")) {
    if (!id.success) return fail("That notice or event wasn't found.");
    const r = await updatePost(db, user.schoolId, id.data, parsed.data);
    if (!r.ok) return fail(r.error);
    await audit(user.schoolId, user.id, "website.post_edit", id.data, { kind: parsed.data.kind });
    return done("Saved.");
  }
  const r = await addPost(db, user.schoolId, user.id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.post_add", r.id ?? null, { kind: parsed.data.kind, on_website: parsed.data.on_website });
  return done(parsed.data.kind === "event" ? "Event added." : "Notice added.");
}

export async function showPostAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("That notice or event wasn't found.");
  const on = fd.get("on") === "1";
  const r = await setPostShown(db, user.schoolId, id.data, on);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.post_edit", id.data, { on_website: on });
  return done(on ? "Shown on the website." : "Hidden from the website.");
}

export async function removePostAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return fail("That notice or event wasn't found.");
  const r = await removePost(db, user.schoolId, id.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "website.post_remove", id.data);
  return done("Removed.");
}
