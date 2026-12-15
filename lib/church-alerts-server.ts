/** After a church's services (server only): children not collected, and the pastor's summary. Run every 2 minutes by the send cron. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { summaryText, summaryVars, type ChurchNumbers } from "@/lib/church-alerts";

type Db = SupabaseClient;

export type ChurchAlertSettings = { headPhone: string | null; tellParents: boolean; pastorPhone: string | null; summaryEnabled: boolean };

export async function churchAlertSettings(db: Db, schoolId: string): Promise<ChurchAlertSettings> {
  const { data, error } = await db.from("church_alert_settings").select("head_phone, tell_parents, pastor_phone, summary_enabled").eq("school_id", schoolId).maybeSingle();
  if (error) throw new Error(`church alert settings (${error.code})`);
  return { headPhone: (data?.head_phone as string) ?? null, tellParents: data?.tell_parents === true, pastorPhone: (data?.pastor_phone as string) ?? null, summaryEnabled: data?.summary_enabled !== false };
}

/** Queues one day's summary to the pastor. False when there is no pastor's phone. */
export async function queueSummary(db: Db, schoolId: string, day: string, now: Date, test = false): Promise<boolean> {
  const [{ data, error }, { data: church }, s] = await Promise.all([
    db.rpc("church_summary", { p_school: schoolId, p_day: day, p_now: now.toISOString() }),
    db.from("schools").select("name").eq("id", schoolId).single(),
    churchAlertSettings(db, schoolId),
  ]);
  if (error) throw new Error(`church summary (${error.code})`);
  if (!s.pastorPhone) return false;
  const name = (church?.name as string | undefined) ?? "Your church";
  const { error: e } = await db.from("sms_logs").upsert({
    school_id: schoolId, phone: s.pastorPhone, type: "briefing", message: summaryText(name, data as ChurchNumbers),
    vars: { ...summaryVars(name, data as ChurchNumbers), summary: day }, // "summary": may wait for the morning after an evening service
    dedupe_key: test ? `church-summary-test:${schoolId}:${now.getTime()}` : `church-summary:${schoolId}:${day}`,
  }, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (e) throw new Error(`church summary (${e.code})`);
  return true;
}

/** The last day children were checked in, for "Send a test now". */
export async function lastServiceDay(db: Db, schoolId: string): Promise<string | null> {
  const { data } = await db.from("church_checkins").select("service_sessions!inner(date)").eq("school_id", schoolId).order("checked_in_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.service_sessions as unknown as { date: string } | null)?.date ?? null;
}

/** onlySchool limits it to one church (tests). */
export async function churchAfterServices(db: Db, now = new Date(), onlySchool: string | null = null): Promise<{ waiting: number; summaries: number }> {
  const { data: waiting, error } = await db.rpc("church_uncollected", { p_now: now.toISOString(), p_school: onlySchool });
  if (error) console.error("church uncollected", error.code); // the summary still goes
  const { data: due, error: e } = await db.rpc("church_summary_due", { p_now: now.toISOString(), p_school: onlySchool });
  if (e) throw new Error(`church summary due (${e.code})`);
  let summaries = 0;
  for (const d of (due ?? []) as { school_id: string; day: string; before: string | null }[]) {
    try {
      if (await queueSummary(db, d.school_id, d.day, now)) summaries++;
    } catch (err) {
      console.error((err as Error).message);
      await db.from("church_alert_settings").update({ last_summary_on: d.before }).eq("school_id", d.school_id); // try again next run
    }
  }
  return { waiting: (waiting as number | null) ?? 0, summaries };
}
