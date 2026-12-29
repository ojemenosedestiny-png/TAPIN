/**
 * Owner alerts: what to tell the owner on WhatsApp, and when. Pure functions (no database), so the rules are tested.
 * Messages name the school and the kiosk only: never a child, a parent or a phone number.
 * The sweep that runs them is in lib/owner-alerts-server.ts.
 */

export type OwnerAlertKind = "device_offline" | "device_not_started" | "messages_failing" | "backup_missing";

/** A problem seen right now. key is unique per incident; one offline spell of one kiosk is one incident. */
export type Problem = { key: string; kind: OwnerAlertKind; schoolId: string | null; deviceId: string | null; text: string };

export type OfflineDeviceRow = {
  device_id: string; device_name: string; school_id: string; school_name: string; kind: string;
  last_seen: string; seen_today: boolean; past_opening: boolean;
};

export type OpenIncident = { id: number; key: string; kind: OwnerAlertKind; device_id: string | null; summary: string; opened_at: string; sent_at: string | null };

/** At least this many failed messages in the last 30 minutes is a problem (a few failures happen every day). */
export const MESSAGE_FAILURE_THRESHOLD = 5;
/** More new problems than this in one sweep go out as one message, not many. */
export const GROUP_AFTER = 3;
/** The morning report goes out from this Lagos time (until 10:00, in case the server was busy). */
export const REPORT_FROM = "07:45";

const TZ = "Africa/Lagos";

export function lagosTime(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
}
export function lagosDate(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: TZ }); // YYYY-MM-DD
}
function lagosDay(iso: string | Date): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
}

/** "45 min", "2 h 5 min", "3 days". */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** Strips anything that looks like a phone number or a long id from a provider's error before the owner sees it. */
export function cleanError(err: string | null | undefined): string {
  return (err ?? "").replace(/\+?\d[\d\s-]{6,}\d/g, "[number]").replace(/\s+/g, " ").trim().slice(0, 140);
}

const kioskWord = (kind: string) => (kind === "church" ? "tablet" : "kiosk");

/** Silent kiosks → problems. A kiosk not switched on yet today only counts once the school has opened. */
export function deviceProblems(rows: OfflineDeviceRow[], now: Date): Problem[] {
  const out: Problem[] = [];
  for (const r of rows) {
    const where = `${r.school_name} – ${r.device_name}`;
    const key = `device:${r.device_id}:${new Date(r.last_seen).toISOString()}`;
    if (r.seen_today) {
      out.push({
        key, kind: "device_offline", schoolId: r.school_id, deviceId: r.device_id,
        text: `⚠️ ${where} ${kioskWord(r.kind)} is offline. Last seen ${lagosTime(r.last_seen)} (${duration(now.getTime() - Date.parse(r.last_seen))} ago). Likely power or internet at the gate.`,
      });
    } else if (r.past_opening) {
      out.push({
        key, kind: "device_not_started", schoolId: r.school_id, deviceId: r.device_id,
        text: `⚠️ ${where} ${kioskWord(r.kind)} hasn't come on today. Last on ${lagosDay(r.last_seen)} ${lagosTime(r.last_seen)}. Taps aren't being recorded there.`,
      });
    }
  }
  return out;
}

export function messageProblem(failedLast30: number, sampleError: string | null, now: Date): Problem | null {
  if (failedLast30 < MESSAGE_FAILURE_THRESHOLD) return null;
  const why = cleanError(sampleError);
  return {
    key: `messages:${now.toISOString()}`, kind: "messages_failing", schoolId: null, deviceId: null,
    text: `⚠️ WhatsApp messages are failing: ${failedLast30} in the last 30 min.${why ? ` Latest error: ${why}` : ""} Check System health in TapIn.`,
  };
}

export function backupProblem(stale: boolean, latest: string | undefined, now: Date): Problem | null {
  if (!stale) return null;
  return {
    key: `backup:${now.toISOString()}`, kind: "backup_missing", schoolId: null, deviceId: null,
    text: `⚠️ The nightly database backup hasn't run since ${latest ?? "it was set up"}. Check the backup job.`,
  };
}

/** Is this open incident the same as a problem seen now? Kiosks by their offline spell; the rest by kind (one at a time). */
export function sameIncident(open: Pick<OpenIncident, "key" | "kind" | "device_id">, p: Problem): boolean {
  return open.device_id ? open.key === p.key : open.kind === p.kind;
}

/** The last_seen an open kiosk incident was opened with (from its key). */
export function incidentLastSeen(key: string): string | null {
  const m = /^device:[0-9a-f-]{36}:(.+)$/.exec(key);
  return m ? m[1] : null;
}

/**
 * Has an open incident cleared? A kiosk once it has checked in again (not merely because school hours ended);
 * messages and backups once the problem is no longer seen.
 */
export function isResolved(open: OpenIncident, current: Problem[], deviceLastSeen: Map<string, string | null>): boolean {
  if (open.device_id) {
    const since = incidentLastSeen(open.key);
    const seen = deviceLastSeen.get(open.device_id);
    if (seen === undefined) return true; // kiosk removed
    return !!seen && !!since && Date.parse(seen) > Date.parse(since);
  }
  return !current.some((p) => sameIncident(open, p));
}

export function resolvedText(open: OpenIncident, now: Date, schoolName?: string, deviceName?: string): string {
  const took = duration(now.getTime() - Date.parse(open.opened_at));
  if (open.kind === "messages_failing") return `✅ WhatsApp messages are sending again (problem lasted ${took}).`;
  if (open.kind === "backup_missing") return "✅ The nightly backup ran again.";
  const where = schoolName && deviceName ? `${schoolName} – ${deviceName}` : "The kiosk";
  return `✅ ${where} is back online at ${lagosTime(now)} (after ${took}).`;
}

/** One message per new problem, or a single combined one when many start at once (a city-wide power cut). */
export function newProblemMessages(problems: Problem[]): string[] {
  if (problems.length <= GROUP_AFTER) return problems.map((p) => p.text);
  const lines = problems.map((p) => p.text.replace(/^⚠️ /, "").split(". ")[0]);
  return [`⚠️ ${problems.length} new problems: ${lines.join("; ")}.`.slice(0, 950)];
}

/** Time for the morning report? From 07:45 Lagos until 10:00, once a day. */
export function reportDue(now: Date, lastReportOn: string | null): boolean {
  const today = lagosDate(now);
  if (lastReportOn === today) return false;
  const hm = lagosTime(now);
  return hm >= REPORT_FROM && hm < "10:00";
}

export type ReportInput = {
  sites: number;
  devices: { name: string; school: string; online: boolean; last_seen: string | null }[];
  failed24h: number;
  openProblems: number;
};

export function morningReport(r: ReportInput, now: Date): string {
  const online = r.devices.filter((d) => d.online).length;
  const off = r.devices.filter((d) => !d.online);
  const offList = off.slice(0, 5).map((d) => `${d.school} – ${d.name}${d.last_seen ? ` (last seen ${lagosDay(d.last_seen)} ${lagosTime(d.last_seen)})` : " (never used)"}`);
  const parts = [
    `TapIn morning report, ${lagosDay(now)}: ${r.sites} sites, ${r.devices.length} kiosks.`,
    off.length ? `${online} online, ${off.length} off: ${offList.join("; ")}${off.length > 5 ? `; and ${off.length - 5} more` : ""}.` : `All ${online} online.`,
    `Failed messages in the last 24 h: ${r.failed24h}.`,
    r.openProblems ? `Open problems: ${r.openProblems}.` : "No open problems.",
  ];
  return parts.join(" ");
}
