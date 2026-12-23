import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { bankFile, runIn } from "@/lib/payroll-server";

/**
 * GET: the bank file for an approved payroll (account name, full number, bank, amount, narration).
 * Only the Director and the Accountant; built in memory, never stored, and every download is in the activity log.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("payroll");
  const db = createAdminClient();
  const off = await featureOff(db, user.schoolId, "payroll");
  if (off) return off;
  if (user.role !== "director" && user.role !== "accountant") return new Response("Only the Director and the Accountant can download the bank file.", { status: 403 });
  if (!(await checkRateLimitShared(`payroll-export:${user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return new Response("Too many downloads. Try again later.", { status: 429 });
  const runId = z.uuid().safeParse(id);
  const run = runId.success ? await runIn(db, user.schoolId, runId.data) : null;
  if (!run) return new Response("Not found.", { status: 404 });
  const { data: school } = await db.from("schools").select("name").eq("id", user.schoolId).single();
  const r = await bankFile(db, { schoolId: user.schoolId, run, schoolName: school?.name ?? "School" });
  if (!r.ok) return new Response(r.error, { status: 409 });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "payroll.export", entity: "payroll_runs", entityId: run.id, details: { month: run.month, rows: r.rows } });
  return new Response(r.file, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${r.name}"`,
      "Cache-Control": "no-store",
    },
  });
}
