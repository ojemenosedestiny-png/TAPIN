/**
 * Students sign in at their school's address (/student): admission number and password, or, in classes the school marks
 * "card sign-in", by tapping their card on a registered school laptop. Server only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { studentEmail } from "@/lib/family-invites";
import { normaliseUid } from "@/lib/nfc";

type Db = SupabaseClient;

/** Admission numbers are typed by children: ignore case and spaces around them. */
export const cleanAdmissionNo = (v: string) => v.trim().replace(/\s+/g, " ").slice(0, 40);

export type StudentLookup = { studentId: string; email: string } | null;

/** The login for this admission number at this school, if the student is active and has one. */
export async function studentByAdmission(db: Db, schoolId: string, admissionNo: string): Promise<StudentLookup> {
  const no = cleanAdmissionNo(admissionNo);
  if (!no) return null;
  const { data } = await db.from("students").select("id, login_id").eq("school_id", schoolId).ilike("admission_no", no.replace(/[%_\\]/g, "\\$&"))
    .eq("status", "active").not("login_id", "is", null).limit(2);
  if (!data || data.length !== 1) return null; // none, or two that differ only by case: don't guess
  return { studentId: data[0]!.id, email: studentEmail(data[0]!.id) };
}

export type CardResult = { ok: true; studentId: string; loginId: string | null } | { ok: false; status: number; error: string };

/** A card tapped on a student laptop: the active card of an active student at this school, in a card sign-in class. */
export async function studentByCard(db: Db, schoolId: string, rawUid: string): Promise<CardResult> {
  const uid = normaliseUid(rawUid);
  if (!uid) return { ok: false, status: 400, error: "That card couldn't be read. Tap it again." };
  const { data: card } = await db.from("cards").select("holder_id, holder_type, status").eq("school_id", schoolId).eq("uid", uid).maybeSingle();
  if (!card || card.holder_type !== "student" || card.status !== "active") return { ok: false, status: 404, error: "This card isn't a student card here. Ask your teacher." };
  const { data: s } = await db.from("students").select("id, login_id, status, classes(card_sign_in)").eq("id", card.holder_id).eq("school_id", schoolId).maybeSingle();
  if (!s || s.status !== "active") return { ok: false, status: 404, error: "This card isn't a student card here. Ask your teacher." };
  if (!(s.classes as unknown as { card_sign_in: boolean } | null)?.card_sign_in) return { ok: false, status: 403, error: "Your class signs in with a password. Ask your teacher." };
  // No login yet is fine here: the school chose card sign-in for this class, so the login is made on the first tap.
  return { ok: true, studentId: s.id, loginId: (s.login_id as string | null) ?? null };
}

/** Does the school's front page need a Students button? Only once a student has a login or a class signs in by card. */
export async function schoolHasStudentSignIn(db: Db, schoolId: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    db.from("students").select("id").eq("school_id", schoolId).not("login_id", "is", null).limit(1),
    db.from("classes").select("id").eq("school_id", schoolId).eq("card_sign_in", true).limit(1),
  ]);
  return !!a.data?.length || !!b.data?.length; // before the update is on the database both fail: no button
}
