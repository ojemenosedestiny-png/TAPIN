import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { LAST_SIGN_IN_COOKIE, LAST_SIGN_IN_OPTIONS } from "@/lib/auth/sign-in-pages";
import { writeAudit } from "@/lib/audit";
import { ensureStudentLogin, studentEmail } from "@/lib/family-invites";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { studentByCard } from "@/lib/student-signin";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const json = (status: number, body: Record<string, unknown>) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** GET: is this a student sign-in laptop? (for setting one up). Answers with the school's name only. */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { login: true });
  if (!auth.ok) return json(auth.status, { error: auth.error });
  return json(200, { school: auth.device.school.name, device: auth.device.name });
}

/** POST { uid }: a student tapped their card on a school laptop; they are signed in on this laptop's browser. */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { login: true });
  if (!auth.ok) return json(auth.status, { error: auth.error });
  const { device } = auth;
  if (!(await checkRateLimitShared(`student-card:${device.id}`, { max: 30, windowMs: 60_000 })).ok) return json(429, { error: "Too many taps. Wait a moment." });
  const body = (await req.json().catch(() => null)) as { uid?: unknown } | null;
  const db = createAdminClient();
  const found = await studentByCard(db, device.school.id, typeof body?.uid === "string" ? body.uid : "");
  if (!found.ok) return json(found.status, { error: found.error });

  const loginId = await ensureStudentLogin(db, { id: found.studentId, login_id: found.loginId });
  if (!loginId) return json(500, { error: "Couldn't sign you in. Ask your teacher." });
  // A one-time sign-in made and used here on the server: nothing secret goes to the laptop except the session cookie.
  const { data: link, error } = await db.auth.admin.generateLink({ type: "magiclink", email: studentEmail(found.studentId) });
  const hash = link?.properties?.hashed_token;
  if (error || !hash) {
    console.error("student card link", error?.code ?? "no hash");
    return json(500, { error: "Couldn't sign you in. Ask your teacher." });
  }
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }); // whoever used this laptop before
  const { error: vErr } = await supabase.auth.verifyOtp({ token_hash: hash, type: "magiclink" });
  if (vErr) {
    console.error("student card verify", vErr.code ?? vErr.status);
    return json(500, { error: "Couldn't sign you in. Ask your teacher." });
  }
  await writeAudit({ schoolId: device.school.id, actorId: null, action: "student.sign_in", entity: "students", entityId: found.studentId, details: { by: "card", device: device.id } });
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  jar.set(LAST_SIGN_IN_COOKIE, "student", LAST_SIGN_IN_OPTIONS);
  return json(200, { ok: true, to: "/my-day" });
}
