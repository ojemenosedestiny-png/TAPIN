import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildSheet } from "@/lib/excel";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import { getSheet, resultSettings, sheetRoster } from "@/lib/results-server";

const q = z.object({ term: z.uuid(), class: z.uuid(), subject: z.uuid() });

/** GET: the class's score sheet as Excel, with each student's admission number, name and any scores so far. */
export async function GET(req: Request) {
  const p = q.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return new Response("Invalid request.", { status: 400 });
  const user = await requireSchoolArea("results");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "results"))) return new Response("Not on your plan.", { status: 403 });
  if (!canTeach(await teachRights(db, user), p.data.class, p.data.subject)) return new Response("Not your class.", { status: 403 });
  const [{ data: cls }, { data: subj }, { data: term }] = await Promise.all([
    db.from("classes").select("name").eq("id", p.data.class).eq("school_id", user.schoolId).maybeSingle(),
    db.from("subjects").select("name").eq("id", p.data.subject).eq("school_id", user.schoolId).maybeSingle(),
    db.from("academic_terms").select("name").eq("id", p.data.term).eq("school_id", user.schoolId).maybeSingle(),
  ]);
  if (!cls || !subj || !term) return new Response("Not found.", { status: 404 });
  const sheet = await getSheet(db, user.schoolId, p.data.term, p.data.class, p.data.subject);
  let students: { id: string; name: string; admission_no: string | null }[], scores = new Map<string, Record<string, number>>();
  if (sheet) ({ students, scores } = await sheetRoster(db, sheet));
  else {
    const { data } = await db.from("students").select("id, first_name, last_name, admission_no").eq("school_id", user.schoolId).eq("class_id", p.data.class).eq("status", "active").order("first_name").limit(300);
    students = (data ?? []).map((s) => ({ id: s.id as string, name: `${s.first_name} ${s.last_name}`.trim(), admission_no: (s.admission_no as string) ?? null }));
  }
  const parts = sheet && scores.size ? sheet.parts : (await resultSettings(db, user.schoolId)).parts;
  const buf = await buildSheet("Scores", ["Admission no.", "Name", ...parts.map((x) => x.name)],
    students.map((s) => [s.admission_no ?? "", s.name, ...parts.map((x) => scores.get(s.id)?.[x.key] ?? null)]));
  const file = `${cls.name} ${subj.name} ${term.name}`.replace(/[^\w .-]+/g, "").replace(/\s+/g, "-").slice(0, 80) || "scores";
  return new Response(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${file}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
