import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { isoDay } from "@/lib/lesson-loop";
import { sheetLayout, type SheetPeriod } from "@/lib/timetable-sheet";
import { buildTimetableTemplate, currentChoices, effectiveRows } from "@/lib/timetable-sheet-server";

const q = z.object({
  class: z.uuid(),
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => isoDay(d) === 1),
});

/** GET: the class's timetable for the week as an Excel sheet to fill in and upload. */
export async function GET(req: Request) {
  const p = q.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!p.success) return new Response("Invalid request.", { status: 400 });
  const user = await requireSchoolArea("timetable");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "lesson_loop"))) return new Response("Not on your plan.", { status: 403 });
  const [{ data: cls }, { data: periods }, { data: subjects }, eff] = await Promise.all([
    db.from("classes").select("name").eq("id", p.data.class).eq("school_id", user.schoolId).maybeSingle(),
    db.from("periods").select("id, day, name, starts_at, ends_at, kind").eq("school_id", user.schoolId).order("day").order("starts_at"),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
    effectiveRows(db, user.schoolId, p.data.class, p.data.week),
  ]);
  if (!cls) return new Response("Not found.", { status: 404 });
  if (!periods?.length) return new Response("Add the school's periods on the Timetable page first.", { status: 409 });
  const weekLabel = new Date(`${p.data.week}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const buf = await buildTimetableTemplate({
    layout: sheetLayout(periods as SheetPeriod[]), current: currentChoices(eff.rows),
    subjects: (subjects ?? []) as { id: string; name: string }[], className: cls.name as string, weekLabel,
  });
  const file = `${cls.name} timetable`.replace(/[^\w .-]+/g, "").replace(/\s+/g, "-").slice(0, 80) || "timetable";
  return new Response(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${file}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
