/**
 * The proprietor's morning briefing (server only). Every 2 minutes the send cron asks which schools are due: the
 * briefing feature is on, it's a school day (or weekends are on), the send time has come and it hasn't gone today.
 * The numbers come from one database function; the message goes to the director's phone and up to two more.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { normaliseNgPhone } from "@/lib/phone";
import { hhmm, localDate, localTime } from "@/lib/time";
import {
  DEFAULT_BRIEFING, briefingDue, briefingText, briefingVars, sinceLabel, type BriefingNumbers, type BriefingParts, type BriefingSettings,
} from "@/lib/briefing";
import { teachingLine } from "@/lib/director-report";
import { teachingDay } from "@/lib/director-report-server";

type Db = SupabaseClient;

export async function briefingSettings(db: Db, schoolId: string): Promise<BriefingSettings & { lastSentOn: string | null }> {
  const { data } = await db.from("briefing_settings").select("enabled, send_time, weekends, extra_phones, last_sent_on").eq("school_id", schoolId).maybeSingle();
  return data
    ? { enabled: !!data.enabled, sendTime: hhmm(data.send_time as string), weekends: !!data.weekends, extraPhones: (data.extra_phones as string[]) ?? [], lastSentOn: (data.last_sent_on as string) ?? null }
    : { ...DEFAULT_BRIEFING, lastSentOn: null };
}

/** Who gets it: the director's phone (Lessons setup) and the extra numbers, each once. */
export async function briefingPhones(db: Db, schoolId: string, extra: string[]): Promise<string[]> {
  const { data } = await db.from("lesson_settings").select("director_phone").eq("school_id", schoolId).maybeSingle();
  const all = [data?.director_phone as string | null, ...extra].map((p) => normaliseNgPhone(p)).filter((p): p is string => !!p);
  return [...new Set(all)];
}

async function partsFor(db: Db, schoolId: string): Promise<BriefingParts> {
  const [missing, fees, wallet, notes, chase] = await Promise.all(
    (["missing_child", "fees", "wallet", "teacher_notes", "absence_chase"] as const).map((f) => schoolHas(db, schoolId, f)),
  );
  return { missing, fees, wallet, notes, chase };
}

/** Builds one school's briefing now (for the cron, or "Send a test now"). */
export async function buildBriefing(db: Db, schoolId: string, now = new Date()): Promise<{ text: string; vars: Record<string, string>; today: string } | null> {
  const [{ data: n, error }, { data: school }, parts] = await Promise.all([
    db.rpc("briefing_numbers", { p_school: schoolId, p_now: now.toISOString() }),
    db.from("schools").select("name").eq("id", schoolId).maybeSingle(),
    partsFor(db, schoolId),
  ]);
  if (error) throw new Error(`briefing_numbers: ${error.message}`);
  if (!n) return null;
  const numbers = n as BriefingNumbers;
  const name = (school?.name as string) ?? "Your school";
  // The teaching line (timetable and quizzes), when the school has them. Never stops the briefing.
  let teaching: string | null = null;
  try {
    const t = await teachingDay(db, schoolId, numbers.since);
    if (t) teaching = teachingLine(t.day, sinceLabel(numbers.since, numbers.today), t.parts);
  } catch (e) {
    console.error("[briefing] teaching line failed", (e as Error).message.slice(0, 80));
  }
  return { text: briefingText(name, numbers, parts, teaching), vars: briefingVars(name, numbers, parts, teaching), today: numbers.today };
}

/** Queues one school's briefing to every recipient. Returns how many messages were queued (0 if nobody to send to). */
export async function queueBriefing(db: Db, schoolId: string, o: { now?: Date; test?: boolean; extraPhones?: string[] } = {}): Promise<number> {
  const now = o.now ?? new Date();
  const extra = o.extraPhones ?? (await briefingSettings(db, schoolId)).extraPhones;
  const phones = await briefingPhones(db, schoolId, extra);
  if (!phones.length) return 0;
  const b = await buildBriefing(db, schoolId, now);
  if (!b) return 0;
  const key = o.test ? `briefing-test:${schoolId}:${now.getTime()}` : `briefing:${schoolId}:${b.today}`;
  const rows = phones.map((phone) => ({ school_id: schoolId, phone, type: "briefing", message: b.text, vars: b.vars, dedupe_key: `${key}:${phone}` }));
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) throw new Error(`briefing queue: ${error.message}`);
  return rows.length;
}

/**
 * Every 2 minutes: queues the briefing for each school whose time has come. Schools are candidates when they have a
 * director's phone or briefing settings; the rest is checked here. onlySchool limits it to one school (tests).
 */
export async function queueDueBriefings(db: Db, now = new Date(), onlySchool: string | null = null): Promise<{ schools: number; messages: number }> {
  const out = { schools: 0, messages: 0 };
  let directorsQ = db.from("lesson_settings").select("school_id").not("director_phone", "is", null);
  let settingsQ = db.from("briefing_settings").select("school_id");
  if (onlySchool) { directorsQ = directorsQ.eq("school_id", onlySchool); settingsQ = settingsQ.eq("school_id", onlySchool); }
  const [{ data: directors }, { data: settings }] = await Promise.all([directorsQ, settingsQ]);
  const ids = [...new Set([...(directors ?? []), ...(settings ?? [])].map((r) => r.school_id as string))];
  if (!ids.length) return out;
  const { data: schools } = await db.from("schools").select("id, timezone").in("id", ids);
  for (const sc of schools ?? []) {
    const id = sc.id as string;
    const tz = (sc.timezone as string) ?? "Africa/Lagos";
    const s = await briefingSettings(db, id);
    const today = localDate(now, tz);
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    // Cheap checks first; the feature and the school calendar only when the time is right.
    if (!briefingDue({ localDate: today, localTime: localTime(now, tz), weekday, schoolDay: true, lastSentOn: s.lastSentOn, settings: s })) continue;
    if (!(await schoolHas(db, id, "briefing"))) continue;
    const { data: schoolDay } = await db.rpc("is_school_day", { p_school: id, p_date: today });
    if (!briefingDue({ localDate: today, localTime: localTime(now, tz), weekday, schoolDay: schoolDay !== false, lastSentOn: s.lastSentOn, settings: s })) continue;
    // Mark it sent first, so two overlapping runs can't both send.
    await db.from("briefing_settings").upsert({ school_id: id }, { onConflict: "school_id", ignoreDuplicates: true });
    const { data: claimed } = await db.from("briefing_settings").update({ last_sent_on: today })
      .eq("school_id", id).or(`last_sent_on.is.null,last_sent_on.neq.${today}`).select("last_sent_on");
    if (!claimed?.length) continue;
    try {
      const n = await queueBriefing(db, id, { now, extraPhones: s.extraPhones });
      out.schools += n ? 1 : 0;
      out.messages += n;
    } catch (e) {
      console.error("briefing", (e as Error).message);
      await db.from("briefing_settings").update({ last_sent_on: s.lastSentOn }).eq("school_id", id); // try again next run
    }
  }
  return out;
}
