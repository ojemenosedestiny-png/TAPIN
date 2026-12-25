/**
 * Parents' and students' personal links and student logins (server only).
 *
 * A parent's link opens their parent sign-in with their number already known: the WhatsApp code still proves the
 * phone is theirs, so the link alone never signs anyone in. A student's link goes to a parent, who chooses the child's
 * password with it. Students have their own login (an address nobody reads, never shown) and no staff record, so staff
 * rules never apply to them. Links work once, last 7 days, and only their fingerprint is stored.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAudit } from "@/lib/audit";
import { INVITE_DAYS, inviteHash, unusedPassword } from "@/lib/invites";
import { metaReady, metaTemplateFor, sendMetaTemplate } from "@/lib/meta-whatsapp";
import { SITE_URL } from "@/lib/site";
import { sendLinkMessage } from "@/lib/invite-send";

type Db = SupabaseClient;

/** Students sign in with their admission number; this address is only how the login is stored. */
import { studentEmail } from "@/lib/family-invites-shared";
export { STUDENT_EMAIL_DOMAIN, isStudentEmail, studentEmail } from "@/lib/family-invites-shared";

/** Simple enough for a child to type, long enough not to guess in the few tries allowed. */
export const STUDENT_PASSWORD_MIN = 6;
export function studentPasswordProblem(p: string): string | null {
  if (p.length < STUDENT_PASSWORD_MIN) return `Use at least ${STUDENT_PASSWORD_MIN} characters.`;
  if (p.length > 72) return "That's too long.";
  return null;
}

/** The student's login, made the first time it is needed. Null if it couldn't be made. */
export async function ensureStudentLogin(db: Db, student: { id: string; login_id: string | null }): Promise<string | null> {
  if (student.login_id) return student.login_id;
  const { data, error } = await db.auth.admin.createUser({ email: studentEmail(student.id), password: unusedPassword(), email_confirm: true, user_metadata: { student: true } });
  let id = data?.user?.id ?? null;
  if (error || !id) {
    // Made before but not saved on the record (a failure half-way): find it again by its address.
    const { data: list } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    id = list?.users.find((u) => u.email === studentEmail(student.id))?.id ?? null;
    if (!id) return null;
  }
  const { data: saved } = await db.from("students").update({ login_id: id }).eq("id", student.id).is("login_id", null).select("login_id").maybeSingle();
  if (saved) return id;
  const { data: now } = await db.from("students").select("login_id").eq("id", student.id).maybeSingle();
  return (now?.login_id as string | null) ?? null;
}

/** Also notes that a password is set (by a parent's link or by the teacher), so the school can see the login is ready. */
export async function setStudentPassword(db: Db, loginId: string, password: string): Promise<boolean> {
  const { error } = await db.auth.admin.updateUserById(loginId, { password, user_metadata: { student: true, password_set: true } });
  return !error;
}

type Target = { guardianId: string } | { studentId: string };

/** A fresh link for a parent or a student; the one before for the same person stops working. */
async function issue(db: Db, t: Target, o: { schoolId: string; phone: string; actorId: string }): Promise<string> {
  const col = "guardianId" in t ? "guardian_id" : "student_id";
  const id = "guardianId" in t ? t.guardianId : t.studentId;
  const token = randomBytes(32).toString("base64url");
  const { error: old } = await db.from("login_invites").delete().eq(col, id).is("used_at", null);
  const { error } = old ? { error: old } : await db.from("login_invites").insert({
    [col]: id, school_id: o.schoolId, token_hash: inviteHash(token), phone: o.phone, created_by: o.actorId,
    expires_at: new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString(),
  });
  if (error) throw new Error(`invite ${error.code}`);
  return token;
}

export type FamilyLink = { link: string; name: string; phone: string; message: string };
export type FamilyDelivery = { status: "sent" } | { status: "share"; invite: FamilyLink } | { status: "error" };

async function deliver(db: Db, kind: "parent_invite" | "student_invite", t: Target, o: {
  schoolId: string; school: string; parentName: string; childFirst: string; phone: string; actorId: string; text: (link: string) => string;
}, send: typeof sendMetaTemplate): Promise<FamilyDelivery> {
  let token: string;
  try { token = await issue(db, t, o); } catch (e) { console.error("family invite", (e as Error).message); return { status: "error" }; }
  const link = `${SITE_URL}/welcome/${token}`;
  const template = metaReady() ? metaTemplateFor(kind) : null;
  let sent = false;
  let viaNotice = false;
  if (template) {
    ({ ok: sent, viaNotice } = await sendLinkMessage(send, o.phone, template, { 1: o.parentName, 2: o.childFirst, 3: o.school, button: token }, o.school, o.text(link)));
  }
  // Ids only in the History: never a child's name, a phone number or the link.
  await writeAudit({
    schoolId: o.schoolId, actorId: o.actorId, action: kind === "parent_invite" ? "guardian.invite" : "student.invite",
    entity: "guardianId" in t ? "guardians" : "students", entityId: "guardianId" in t ? t.guardianId : t.studentId,
    details: { sent: sent ? (viaNotice ? "by WhatsApp (general notice)" : "by WhatsApp") : "link shown to send" },
  });
  return sent ? { status: "sent" } : { status: "share", invite: { link, name: o.parentName, phone: o.phone, message: o.text(link) } };
}

/** "Hello {{1}}, {{2}} is registered at {{3}} on TapIn. Set up your parent account…" */
export function deliverParentInvite(db: Db, o: { guardianId: string; parentName: string; childFirst: string; schoolId: string; school: string; phone: string; actorId: string }, send = sendMetaTemplate) {
  return deliver(db, "parent_invite", { guardianId: o.guardianId }, {
    ...o, text: (link) => `Hello ${o.parentName}, ${o.childFirst} is registered at ${o.school} on TapIn. Set up your parent account here: ${link}\nThe link works once and lasts ${INVITE_DAYS} days.`,
  }, send);
}

/** "Hello {{1}}, here is {{2}}'s student login for {{3}} on TapIn. Please set it up together…" Sent to a parent. */
export function deliverStudentInvite(db: Db, o: { studentId: string; parentName: string; childFirst: string; schoolId: string; school: string; phone: string; actorId: string }, send = sendMetaTemplate) {
  return deliver(db, "student_invite", { studentId: o.studentId }, {
    ...o, text: (link) => `Hello ${o.parentName}, here is ${o.childFirst}'s student login for ${o.school} on TapIn. Please set it up together: ${link}\nThe link works once and lasts ${INVITE_DAYS} days.`,
  }, send);
}

export type OpenFamilyInvite =
  | { kind: "parent"; id: string; schoolId: string; school: string; guardianId: string; parentName: string; phone: string }
  | { kind: "student"; id: string; schoolId: string; school: string; studentId: string; childFirst: string; admissionNo: string; loginId: string | null };

/** Who a parent's or student's link is for, or null if it is wrong, used or too old. */
export async function openFamilyInvite(db: Db, token: string): Promise<OpenFamilyInvite | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { data } = await db.from("login_invites")
    .select("id, school_id, guardian_id, student_id, schools(name), guardians(name, phone), students(first_name, admission_no, login_id, status)")
    .eq("token_hash", inviteHash(token)).is("used_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!data) return null;
  const school = (data.schools as unknown as { name: string } | null)?.name ?? "";
  const g = data.guardians as unknown as { name: string; phone: string } | null;
  if (data.guardian_id && g) return { kind: "parent", id: data.id, schoolId: data.school_id, school, guardianId: data.guardian_id, parentName: g.name, phone: g.phone };
  const s = data.students as unknown as { first_name: string; admission_no: string; login_id: string | null; status: string } | null;
  if (data.student_id && s && s.status === "active") return { kind: "student", id: data.id, schoolId: data.school_id, school, studentId: data.student_id, childFirst: s.first_name, admissionNo: s.admission_no, loginId: s.login_id };
  return null;
}

/** Uses a link up. Two people pressing at once: only one gets true. */
export async function spendInvite(db: Db, id: string): Promise<boolean> {
  const { data } = await db.from("login_invites").update({ used_at: new Date().toISOString() }).eq("id", id).is("used_at", null).select("id");
  return !!data?.length;
}
export async function giveBackInvite(db: Db, id: string) {
  await db.from("login_invites").update({ used_at: null }).eq("id", id);
}

/** ready: a student's password is set but they haven't signed in yet. */
export type FamilyLinkState = { state: "active" | "ready" | "invited" | "expired" | "none"; lastSignIn: string | null; expires: string | null };

/** For a child's page: has each parent signed in, or is their link waiting or out of date? */
export async function parentLinkStates(db: Db, schoolId: string, guardianIds: string[]): Promise<Map<string, FamilyLinkState>> {
  if (!guardianIds.length) return new Map();
  const [{ data: seen }, { data: invites }] = await Promise.all([
    db.rpc("guardian_sign_ins", { p_school: schoolId }),
    db.from("login_invites").select("guardian_id, expires_at, used_at, created_at").eq("school_id", schoolId).in("guardian_id", guardianIds).order("created_at", { ascending: false }),
  ]);
  const last = new Map(((seen ?? []) as { guardian_id: string; last_sign_in_at: string | null }[]).map((r) => [r.guardian_id, r.last_sign_in_at]));
  return new Map(guardianIds.map((id) => [id, stateOf(last.get(id) ?? null, (invites ?? []).find((i) => i.guardian_id === id))]));
}

/** For a child's page: their own login. */
export async function studentLinkState(db: Db, student: { id: string; login_id: string | null; school_id: string }): Promise<FamilyLinkState> {
  const [{ data: invite }, user] = await Promise.all([
    db.from("login_invites").select("expires_at, used_at, created_at").eq("student_id", student.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    student.login_id ? db.auth.admin.getUserById(student.login_id) : Promise.resolve(null),
  ]);
  const u = user && !user.error ? user.data.user : null;
  if (u?.last_sign_in_at) return { state: "active", lastSignIn: u.last_sign_in_at, expires: null };
  if (u?.user_metadata?.password_set) return { state: "ready", lastSignIn: null, expires: null };
  return stateOf(null, invite ?? undefined);
}

function stateOf(lastSignIn: string | null, inv: { expires_at: string; used_at: string | null } | undefined): FamilyLinkState {
  if (lastSignIn) return { state: "active", lastSignIn, expires: null };
  if (!inv || inv.used_at) return { state: inv?.used_at ? "ready" : "none", lastSignIn: null, expires: null };
  return Date.parse(inv.expires_at) > Date.now() ? { state: "invited", lastSignIn: null, expires: inv.expires_at } : { state: "expired", lastSignIn: null, expires: null };
}

export const familyTemplateReady = (kind: "parent_invite" | "student_invite") => metaReady() && !!metaTemplateFor(kind);

/** Called after a parent is added: sends their link straight away if the school has switched that on. Never throws. */
export async function autoSendParentLink(db: Db, schoolId: string, guardianId: string, studentId: string, actorId: string) {
  try {
    if (!familyTemplateReady("parent_invite")) return;
    const { data: school } = await db.from("schools").select("name, parent_links_auto").eq("id", schoolId).maybeSingle();
    if (!school?.parent_links_auto) return;
    const states = await parentLinkStates(db, schoolId, [guardianId]);
    const st = states.get(guardianId)?.state;
    if (st === "active" || st === "invited") return;
    const [{ data: g }, { data: s }] = await Promise.all([
      db.from("guardians").select("id, name, phone").eq("id", guardianId).eq("school_id", schoolId).maybeSingle(),
      db.from("students").select("first_name").eq("id", studentId).eq("school_id", schoolId).maybeSingle(),
    ]);
    if (!g || !s) return;
    await deliverParentInvite(db, { guardianId: g.id, parentName: g.name, childFirst: s.first_name, schoolId, school: school.name, phone: g.phone, actorId });
  } catch (e) {
    console.error("auto parent link", (e as Error).message);
  }
}
