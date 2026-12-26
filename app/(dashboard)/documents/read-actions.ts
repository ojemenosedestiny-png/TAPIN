"use server";

/**
 * "Read it for me": Claude reads an uploaded timetable or scheme into a draft. Nothing is saved here: the draft goes
 * back to the screen, a person reviews it, and saving runs the Timetable or Scheme page's own action and checks.
 */
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { isoDay } from "@/lib/lesson-loop";
import { documentById } from "@/lib/class-documents-server";
import { READS_PER_DAY, aiSchemeSchema, aiTimetableSchema, cleanReadWeeks, lessonsToCells, schemePrompt, timetablePrompt } from "@/lib/doc-reading";
import { readDocument } from "@/lib/doc-reading-server";
import { unknownNames, type SheetPeriod } from "@/lib/timetable-sheet";
import { currentChoices, effectiveRows } from "@/lib/timetable-sheet-server";
import { weeksInTerm, type SheetWeek, type Term } from "@/lib/scheme";
import { canEditScheme, schemeRights } from "@/lib/scheme-server";
import type { SheetCheck } from "../timetable/actions";

const uuid = z.uuid();
const monday = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => isoDay(d) === 1);
const NOPE = { ok: false as const, error: "Could not read that. Please try again." };

async function underLimit(schoolId: string): Promise<boolean> {
  return (await checkRateLimitShared(`doc-read:${schoolId}`, { max: READS_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok;
}
const LIMIT = { ok: false as const, error: `Your school has had ${READS_PER_DAY} documents read today, the most for one day. Try again tomorrow.` };

/** A class timetable read into the same draft the Excel import shows (admins, like the Timetable page). */
export async function readTimetableDocument(docId: string, week: string): Promise<SheetCheck> {
  const user = await requireSchoolArea("timetable");
  await requireFeature(user.schoolId, "lesson_loop");
  if (!uuid.safeParse(docId).success || !monday.safeParse(week).success) return NOPE;
  const db = createAdminClient();
  const doc = await documentById(db, user.schoolId, docId);
  if (!doc || doc.kind !== "timetable" || !doc.class_id) return { ok: false, error: "Only a class timetable can be read into the timetable." };
  const [{ data: cls }, { data: periods }, { data: subjects }, eff] = await Promise.all([
    db.from("classes").select("name").eq("id", doc.class_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("periods").select("id, day, name, starts_at, ends_at, kind").eq("school_id", user.schoolId),
    db.from("subjects").select("id, name").eq("school_id", user.schoolId).order("name"),
    effectiveRows(db, user.schoolId, doc.class_id, week),
  ]);
  if (!cls) return NOPE;
  if (!periods?.length) return { ok: false, error: "Add the school's periods on the Timetable page first." };
  if (!(await underLimit(user.schoolId))) return LIMIT;
  const subs = (subjects ?? []) as { id: string; name: string }[];
  const r = await readDocument(db, doc, aiTimetableSchema, timetablePrompt({ className: cls.name as string, subjects: subs.map((s) => s.name), periods: periods as SheetPeriod[] }));
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "document.read", entity: "class_documents", entityId: doc.id, details: { kind: doc.kind, ok: r.ok } });
  if (!r.ok) return r;
  if (!r.value.readable || !r.value.lessons.length) return { ok: false, error: `Couldn't find ${cls.name}'s lessons in this document.` };
  const { cells, notes } = lessonsToCells(r.value, periods as SheetPeriod[], subs);
  if (!cells.length) return { ok: false, error: notes[0] ?? `Couldn't match ${cls.name}'s lessons to your periods.` };
  return { ok: true, cells, notes, unknown: unknownNames(cells), current: Object.fromEntries(currentChoices(eff.rows)) };
}

export type SchemeRead =
  | { ok: true; weeks: SheetWeek[]; notes: string[]; filled: number[]; schemeId: string | null }
  | { ok: false; error: string };

/** A scheme of work read into weeks for the document's class and subject, in the chosen term (people who may edit it). */
export async function readSchemeDocument(docId: string, termId: string): Promise<SchemeRead> {
  const user = await requireSchoolArea("scheme");
  await requireFeature(user.schoolId, "scheme_of_work");
  if (!uuid.safeParse(docId).success || !uuid.safeParse(termId).success) return NOPE;
  const db = createAdminClient();
  const doc = await documentById(db, user.schoolId, docId);
  if (!doc || doc.kind !== "scheme" || !doc.class_id || !doc.subject_id) return { ok: false, error: "Only a scheme of work with a class and subject can be read." };
  if (!canEditScheme(await schemeRights(db, user), doc.class_id, doc.subject_id)) return { ok: false, error: "You can only fill schemes for the classes and subjects you teach." };
  const [{ data: cls }, { data: subj }, { data: term }, { data: scheme }] = await Promise.all([
    db.from("classes").select("name").eq("id", doc.class_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("subjects").select("name").eq("id", doc.subject_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("academic_terms").select("name, starts_on, ends_on, break_starts, break_ends").eq("id", termId).eq("school_id", user.schoolId).maybeSingle(),
    db.from("schemes").select("id").eq("school_id", user.schoolId).eq("term_id", termId).eq("class_id", doc.class_id).eq("subject_id", doc.subject_id).maybeSingle(),
  ]);
  if (!cls || !subj || !term) return NOPE;
  if (!(await underLimit(user.schoolId))) return LIMIT;
  const maxWeek = weeksInTerm(term as Term);
  const r = await readDocument(db, doc, aiSchemeSchema, schemePrompt({ className: cls.name as string, subjectName: subj.name as string, termName: term.name as string, maxWeek }));
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "document.read", entity: "class_documents", entityId: doc.id, details: { kind: doc.kind, ok: r.ok } });
  if (!r.ok) return r;
  if (!r.value.readable || !r.value.weeks.length) return { ok: false, error: `Couldn't find ${subj.name} weeks in this document.` };
  const { weeks, notes } = cleanReadWeeks(r.value, maxWeek);
  if (!weeks.length) return { ok: false, error: notes[0] ?? "Couldn't find any weeks with a topic." };
  let filled: number[] = [];
  if (scheme) {
    const { data } = await db.from("scheme_weeks").select("week_no").eq("scheme_id", scheme.id);
    filled = (data ?? []).map((w) => w.week_no as number);
  }
  return { ok: true, weeks, notes, filled, schemeId: (scheme?.id as string | undefined) ?? null };
}
