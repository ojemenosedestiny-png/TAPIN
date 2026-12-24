import { isAdminRole } from "@/lib/auth/roles";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import {
  DEFAULT_MOMENTS, MAX_SIDE, MOMENTS_BUCKET, blurSigma, tagCircle, watermarkText,
  type MomentPlace, type MomentsSettings, type Tag,
} from "@/lib/moments";

type Db = SupabaseClient;

// ------------------------------------------------------------------ settings and who may take them

export async function momentsSettings(db: Db, schoolId: string): Promise<MomentsSettings> {
  const { data } = await db.from("moments_settings").select("per_class_per_day, who, keep_days").eq("school_id", schoolId).maybeSingle();
  if (!data) return DEFAULT_MOMENTS;
  return { perClassPerDay: data.per_class_per_day as number, who: data.who as MomentsSettings["who"], keepDays: data.keep_days as number };
}

/** Classes this login may take Moments for: a teacher's own classes; an admin any class (if the school allows). */
export async function momentClasses(db: Db, user: { id: string; schoolId: string; role: string }): Promise<{ id: string; name: string }[]> {
  if (!(await schoolHas(db, user.schoolId, "moments"))) return [];
  const s = await momentsSettings(db, user.schoolId);
  if (isAdminRole(user.role)) {
    if (s.who !== "teachers_and_admins") return [];
    const { data } = await db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name");
    return (data ?? []) as { id: string; name: string }[];
  }
  if (user.role !== "teacher") return [];
  const { data: me } = await db.from("users").select("staff_id").eq("id", user.id).maybeSingle();
  const [{ data: own }, { data: taught }] = await Promise.all([
    db.from("classes").select("id, name").eq("school_id", user.schoolId).eq("class_teacher_id", user.id),
    me?.staff_id ? db.from("teacher_assignments").select("classes(id, name)").eq("staff_id", me.staff_id) : Promise.resolve({ data: [] }),
  ]);
  const all = [...(own ?? []), ...(taught ?? []).flatMap((t) => (t.classes ? [t.classes as unknown as { id: string; name: string }] : []))];
  return [...new Map(all.map((c) => [c.id as string, { id: c.id as string, name: c.name as string }])).values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Children of a class, with whether each may be tagged (photo consent). */
export async function taggableChildren(db: Db, schoolId: string, classId: string) {
  const { data: kids } = await db.from("students").select("id, first_name, last_name").eq("school_id", schoolId).eq("class_id", classId).eq("status", "active").order("first_name");
  const ids = (kids ?? []).map((k) => k.id as string);
  const { data: consents } = ids.length ? await db.from("media_consents").select("student_id, answer").in("student_id", ids) : { data: [] };
  const yes = new Set<string>(), no = new Set<string>();
  for (const c of consents ?? []) (c.answer === "yes" ? yes : no).add(c.student_id as string);
  return (kids ?? []).map((k) => ({ id: k.id as string, name: `${k.first_name} ${k.last_name}`, first: k.first_name as string, consent: yes.has(k.id as string) && !no.has(k.id as string) }));
}

// ------------------------------------------------------------------ images

/** A phone photo → upright, at most 1600 px, JPEG, with no location or camera data. */
export async function normalisePhoto(input: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(input, { failOn: "error" }).rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true }); // metadata is dropped unless asked for
  return { data, width: info.width, height: info.height };
}

/** One child's copy: the whole photo blurred, except that child's circle. */
export async function childCopy(original: Buffer, width: number, height: number, tag: Tag): Promise<Buffer> {
  const { cx, cy, r } = tagCircle(tag, width, height);
  const blurred = await sharp(original).blur(blurSigma(width, height)).toBuffer();
  const mask = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><circle cx="${cx}" cy="${cy}" r="${r}" fill="#fff"/></svg>`);
  const clear = await sharp(original).ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  return sharp(blurred).composite([{ input: clear, top: 0, left: 0 }]).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

/** The parent's view: their name and the date across the bottom, to discourage forwarding. */
export async function watermark(copy: Buffer, text: string): Promise<Buffer> {
  const meta = await sharp(copy).metadata();
  const w = meta.width ?? 800, h = meta.height ?? 600;
  const size = Math.max(14, Math.round(Math.min(w, h) / 28));
  const safe = text.replace(/[<>&"']/g, "");
  const svg = Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="${h - size * 2}" width="${w}" height="${size * 2}" fill="rgba(0,0,0,0.35)"/>
    <text x="${w - size}" y="${h - Math.round(size * 0.65)}" text-anchor="end" font-family="sans-serif" font-size="${size}" fill="rgba(255,255,255,0.9)">${safe}</text>
  </svg>`);
  try {
    return await sharp(copy).composite([{ input: svg, top: 0, left: 0 }]).jpeg({ quality: 82 }).toBuffer();
  } catch {
    return copy; // never fail the view over the watermark
  }
}

// ------------------------------------------------------------------ taking, tagging and sharing

export async function createMoment(db: Db, o: { user: { id: string; schoolId: string; role: string }; classId: string; place: MomentPlace; caption: string | null; photo: Buffer; tz: string; now?: Date }):
  Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const classes = await momentClasses(db, o.user);
  if (!classes.some((c) => c.id === o.classId)) return { ok: false, error: "You can't take Moments for that class." };
  const now = o.now ?? new Date();
  const date = localDate(now, o.tz);
  const s = await momentsSettings(db, o.user.schoolId);
  const { count } = await db.from("moments").select("id", { count: "exact", head: true }).eq("class_id", o.classId).eq("date", date);
  if ((count ?? 0) >= s.perClassPerDay) return { ok: false, error: `This class already has ${s.perClassPerDay} Moment${s.perClassPerDay === 1 ? "" : "s"} today (the school's limit).` };
  let img: { data: Buffer; width: number; height: number };
  try { img = await normalisePhoto(o.photo); } catch { return { ok: false, error: "That file isn't a photo we can read. Try again." }; }
  if (img.width < 100 || img.height < 100) return { ok: false, error: "That photo is too small." };
  const id = randomUUID();
  const path = `${o.user.schoolId}/${id}/original.jpg`;
  const { error: upErr } = await db.storage.from(MOMENTS_BUCKET).upload(path, img.data, { contentType: "image/jpeg", upsert: false });
  if (upErr) return { ok: false, error: "Couldn't save the photo. Please try again." };
  const { error } = await db.from("moments").insert({
    id, school_id: o.user.schoolId, class_id: o.classId, taken_by: o.user.id, date, place: o.place, caption: o.caption,
    width: img.width, height: img.height, original_path: path,
  });
  if (error) {
    console.error("moment insert", error.code);
    await db.storage.from(MOMENTS_BUCKET).remove([path]);
    return { ok: false, error: "Couldn't save the Moment. Please try again." };
  }
  return { ok: true, id };
}

/** A Moment this login may edit: their own (or any, for a school admin), while the original is still kept. */
export async function editableMoment(db: Db, user: { id: string; schoolId: string; role: string }, id: string) {
  const { data: m } = await db.from("moments").select("id, school_id, class_id, taken_by, status, caption, place, width, height, original_path, shared_at, date")
    .eq("id", id).eq("school_id", user.schoolId).maybeSingle();
  if (!m || (m.taken_by !== user.id && !isAdminRole(user.role))) return null;
  return m;
}

/** Replaces the tags (children without photo consent are refused by the database too). */
export async function saveTags(db: Db, o: { user: { id: string; schoolId: string; role: string }; momentId: string; tags: (Tag & { studentId: string })[] }): Promise<{ ok: true } | { ok: false; error: string }> {
  const m = await editableMoment(db, o.user, o.momentId);
  if (!m || !m.original_path) return { ok: false, error: "This Moment can't be changed any more." };
  const kids = await taggableChildren(db, o.user.schoolId, m.class_id as string);
  const allowed = new Set(kids.filter((k) => k.consent).map((k) => k.id));
  if (o.tags.some((t) => !allowed.has(t.studentId))) return { ok: false, error: "Only children in this class with photo consent can be tagged." };
  const unique = [...new Map(o.tags.map((t) => [t.studentId, t])).values()];
  const { data: old } = await db.from("moment_tags").select("student_id, copy_path").eq("moment_id", m.id);
  const gone = (old ?? []).filter((t) => !unique.some((u) => u.studentId === t.student_id));
  const paths = gone.map((t) => t.copy_path as string | null).filter((p): p is string => !!p);
  if (paths.length) await db.storage.from(MOMENTS_BUCKET).remove(paths);
  if (gone.length) await db.from("moment_tags").delete().eq("moment_id", m.id).in("student_id", gone.map((t) => t.student_id as string));
  if (unique.length) {
    const { error } = await db.from("moment_tags").upsert(unique.map((t) => ({ moment_id: m.id, student_id: t.studentId, school_id: o.user.schoolId, x: t.x, y: t.y, r: t.r, tagged_by: o.user.id })), { onConflict: "moment_id,student_id" });
    if (error) return { ok: false, error: "Couldn't save the tags. Please try again." };
  }
  return { ok: true };
}

/**
 * Shares (or re-shares after a tag fix): makes each tagged child's copy (consent checked again) and opens the
 * Moment to their parents. Nothing is shared without this.
 */
export async function shareMoment(db: Db, o: { user: { id: string; schoolId: string; role: string }; momentId: string; caption: string | null; now?: Date }): Promise<{ ok: true; copies: number } | { ok: false; error: string }> {
  const m = await editableMoment(db, o.user, o.momentId);
  if (!m || !m.original_path) return { ok: false, error: "This Moment can't be shared any more." };
  const { data: file, error: dlErr } = await db.storage.from(MOMENTS_BUCKET).download(m.original_path as string);
  if (dlErr || !file) return { ok: false, error: "Couldn't read the photo. Please try again." };
  const original = Buffer.from(await file.arrayBuffer());
  const { data: tags } = await db.from("moment_tags").select("student_id, x, y, r").eq("moment_id", m.id);
  let copies = 0;
  for (const t of tags ?? []) {
    const { data: ok } = await db.rpc("media_consent_ok", { p_student: t.student_id });
    if (!ok) { await db.from("moment_tags").delete().eq("moment_id", m.id).eq("student_id", t.student_id); continue; }
    const copy = await childCopy(original, m.width as number, m.height as number, { x: Number(t.x), y: Number(t.y), r: Number(t.r) });
    const path = `${o.user.schoolId}/${m.id}/${t.student_id}.jpg`;
    const { error } = await db.storage.from(MOMENTS_BUCKET).upload(path, copy, { contentType: "image/jpeg", upsert: true });
    if (error) return { ok: false, error: "Couldn't make the copies. Please try again." };
    await db.from("moment_tags").update({ copy_path: path }).eq("moment_id", m.id).eq("student_id", t.student_id);
    copies++;
  }
  const now = o.now ?? new Date();
  const s = await momentsSettings(db, o.user.schoolId);
  const patch: Record<string, unknown> = { caption: o.caption };
  if (m.status === "draft") Object.assign(patch, { status: "shared", shared_at: now.toISOString(), expires_at: new Date(now.getTime() + s.keepDays * 86_400_000).toISOString() });
  await db.from("moments").update(patch).eq("id", m.id);
  return { ok: true, copies };
}

/** Deletes a Moment entirely: its files and rows. */
export async function deleteMoment(db: Db, schoolId: string, id: string): Promise<boolean> {
  const { data: m } = await db.from("moments").select("id, original_path, moment_tags(copy_path)").eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (!m) return false;
  const paths = [m.original_path as string | null, ...((m.moment_tags as unknown as { copy_path: string | null }[]) ?? []).map((t) => t.copy_path)].filter((p): p is string => !!p);
  if (paths.length) {
    const { error } = await db.storage.from(MOMENTS_BUCKET).remove(paths);
    if (error) return false;
  }
  const { error } = await db.from("moments").delete().eq("id", id);
  return !error;
}

// ------------------------------------------------------------------ parents

/** A parent's photo consent for their child (the database checks it's their child). A "no" removes the child's copies. */
export async function setMediaConsent(db: Db, o: { guardianIds: string[]; studentId: string; schoolId: string; answer: "yes" | "no" }): Promise<boolean> {
  const now = new Date().toISOString();
  const { data: links } = await db.from("student_guardians").select("guardian_id").eq("student_id", o.studentId).in("guardian_id", o.guardianIds);
  const mine = (links ?? []).map((l) => l.guardian_id as string);
  if (!mine.length) return false;
  const { data: before } = await db.from("media_consents").select("guardian_id, answer, first_yes_at").eq("student_id", o.studentId).in("guardian_id", mine);
  const prev = new Map((before ?? []).map((b) => [b.guardian_id as string, b]));
  const rows = mine.map((g) => {
    const p = prev.get(g);
    return {
      guardian_id: g, student_id: o.studentId, school_id: o.schoolId, answer: o.answer, answered_at: now,
      first_yes_at: (p?.first_yes_at as string | null) ?? (o.answer === "yes" ? now : null),
      withdrawn_at: o.answer === "no" && p?.answer === "yes" ? now : null,
    };
  });
  const { error } = await db.from("media_consents").upsert(rows, { onConflict: "guardian_id,student_id" });
  if (error) { console.error("media consent", error.code); return false; }
  if (o.answer === "no") {
    await removeChildCopies(db, o.studentId);
    await db.from("gallery_tags").delete().eq("student_id", o.studentId); // and untagged from every album
  }
  return true;
}

/** Removes every copy of a child (consent withdrawn). Their face stays blurred in everyone else's copies anyway. */
export async function removeChildCopies(db: Db, studentId: string): Promise<number> {
  const { data: tags } = await db.from("moment_tags").select("moment_id, copy_path").eq("student_id", studentId);
  const paths = (tags ?? []).map((t) => t.copy_path as string | null).filter((p): p is string => !!p);
  if (paths.length) await db.storage.from(MOMENTS_BUCKET).remove(paths);
  if ((tags ?? []).length) await db.from("moment_tags").delete().eq("student_id", studentId);
  return (tags ?? []).length;
}

/** A parent reports a Moment: hidden at once, for everyone, until the school reviews it. */
export async function reportMoment(db: Db, o: { guardianIds: string[]; momentId: string; reason: string }): Promise<boolean> {
  const { data: m } = await db.from("moments").select("id, school_id, moment_tags(student_id)").eq("id", o.momentId).eq("status", "shared").maybeSingle();
  if (!m) return false;
  const kids = ((m.moment_tags as unknown as { student_id: string }[]) ?? []).map((t) => t.student_id);
  const { data: links } = kids.length ? await db.from("student_guardians").select("guardian_id").in("student_id", kids).in("guardian_id", o.guardianIds) : { data: [] };
  if (!(links ?? []).length) return false; // only parents of a tagged child
  const { error } = await db.from("moment_reports").insert({ moment_id: m.id, school_id: m.school_id, guardian_id: (links ?? [])[0]!.guardian_id, reason: o.reason });
  if (error) return false;
  await db.from("moments").update({ status: "hidden" }).eq("id", m.id);
  return true;
}

/** The parent's watermarked view of one child's copy (after the link and the guardian were checked). */
export async function viewCopy(db: Db, o: { momentId: string; studentId: string; guardianId: string; now?: Date }): Promise<Buffer | null> {
  const [{ data: tag }, { data: link }, { data: g }] = await Promise.all([
    db.from("moment_tags").select("copy_path, moments(status, school_id, schools(timezone))").eq("moment_id", o.momentId).eq("student_id", o.studentId).maybeSingle(),
    db.from("student_guardians").select("guardian_id").eq("student_id", o.studentId).eq("guardian_id", o.guardianId).maybeSingle(),
    db.from("guardians").select("name").eq("id", o.guardianId).maybeSingle(),
  ]);
  const m = tag?.moments as unknown as { status: string; school_id: string; schools: { timezone: string } | null } | null;
  if (!tag?.copy_path || !link || !g || m?.status !== "shared") return null;
  if (!(await schoolHas(db, m.school_id, "moments"))) return null;
  const { data: ok } = await db.rpc("media_consent_ok", { p_student: o.studentId });
  if (!ok) return null;
  const { data: file } = await db.storage.from(MOMENTS_BUCKET).download(tag.copy_path as string);
  if (!file) return null;
  return watermark(Buffer.from(await file.arrayBuffer()), watermarkText(g.name as string, o.now ?? new Date(), m.schools?.timezone ?? "Africa/Lagos"));
}

// ------------------------------------------------------------------ scheduled deletions

/**
 * Run by the send job. Deletes, for every school:
 *  - unblurred originals 24 hours after the photo was taken (and drafts never shared by then, entirely);
 *  - Moments whose time is up (files and rows), except ones hidden by a report and waiting for the school;
 *  - copies of any child who no longer has photo consent (normally already gone when the parent said no).
 * Returns what was removed. Logs counts only.
 */
export async function cleanupMoments(db: Db, now = new Date(), onlySchool: string | null = null): Promise<{ originals: number; drafts: number; expired: number; withdrawn: number }> {
  const out = { originals: 0, drafts: 0, expired: 0, withdrawn: 0 };
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();

  let q1 = db.from("moments").select("id, school_id, status, original_path").not("original_path", "is", null).lt("created_at", dayAgo).limit(200);
  if (onlySchool) q1 = q1.eq("school_id", onlySchool);
  const { data: old } = await q1;
  for (const m of old ?? []) {
    if (m.status === "draft") { if (await deleteMoment(db, m.school_id as string, m.id as string)) out.drafts++; continue; }
    const { error } = await db.storage.from(MOMENTS_BUCKET).remove([m.original_path as string]);
    if (error) continue;
    await db.from("moments").update({ original_path: null, original_deleted_at: now.toISOString() }).eq("id", m.id);
    out.originals++;
  }

  let q2 = db.from("moments").select("id, school_id").eq("status", "shared").lt("expires_at", now.toISOString()).limit(200);
  if (onlySchool) q2 = q2.eq("school_id", onlySchool);
  const { data: expired } = await q2;
  for (const m of expired ?? []) if (await deleteMoment(db, m.school_id as string, m.id as string)) out.expired++;

  let q3 = db.from("moment_tags").select("student_id").not("copy_path", "is", null).limit(2000);
  if (onlySchool) q3 = q3.eq("school_id", onlySchool);
  const { data: tagged } = await q3;
  for (const sid of new Set((tagged ?? []).map((t) => t.student_id as string))) {
    const { data: ok } = await db.rpc("media_consent_ok", { p_student: sid });
    if (ok === false) out.withdrawn += await removeChildCopies(db, sid);
  }
  if (out.originals + out.drafts + out.expired + out.withdrawn) console.info("moments cleanup", out);
  return out;
}
