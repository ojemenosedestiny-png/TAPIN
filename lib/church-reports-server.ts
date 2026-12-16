/** A church's reports (server only). The caller has checked that this person is an admin of the church. */
import ExcelJS from "exceljs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cameBack, FOLLOWUP_LABEL, followupState, growthWeeks, workerRota, type ChurchParent, type ChurchReport } from "@/lib/church-reports";
import { formatNgPhone } from "@/lib/phone";

export async function churchReport(db: SupabaseClient, schoolId: string, now = new Date()): Promise<ChurchReport> {
  const { data, error } = await db.rpc("church_report", { p_school: schoolId, p_now: now.toISOString() });
  if (error) throw new Error(`church report (${error.code})`);
  return data as ChurchReport;
}

const names = (p: ChurchParent[]) => p.map((x) => x.name).join(", ");
const phones = (p: ChurchParent[]) => p.map((x) => formatNgPhone(x.phone)).join(", ");

/** The same numbers as the Reports page, a sheet for each. followup: the church uses first-timer follow-up. */
export async function churchWorkbook(church: string, r: ChurchReport, o: { by: string; followup: boolean }): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "TapIn";
  wb.created = new Date();
  const sheet = (name: string, columns: [header: string, width: number][], rows: (string | number)[][]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = columns.map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F766E" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.addRows(rows);
  };
  sheet("Growth", [["Fullest day of the week", 24], ["Children", 10]], growthWeeks(r).map((w) => [w.day, w.children]));
  sheet("New families", [["Month", 12], ["Families registered", 20]], r.months.map((m) => [m.month.slice(0, 7), m.families]));
  sheet("Services", [["Date", 12], ["Service", 26], ["Children", 10], ["Families", 10], ["First-timer families", 20]], r.services.map((s) => [s.date, s.name, s.children, s.families, s.first_timers]));
  sheet("Rooms", [["Date", 12], ["Service", 26], ["Room", 20], ["Children", 10]], r.rooms.map((s) => [s.date, s.service, s.room ?? "No room", s.children]));
  sheet("Care list", [["Family", 22], ["Last came", 12], ["Days they came", 15], ["Weeks missed", 13], ["Parents", 36], ["Phones", 36]], r.care.map((f) => [f.family, f.last_day, f.days, f.missed, names(f.parents), phones(f.parents)]));
  sheet("First-timers", [["Family", 22], ["First visit", 12], ["Days they came", 15], ["Came back", 11], ["Parents", 36], ["Phones", 36], ...(o.followup ? [["Follow-up", 15], ["Their reply", 60]] as [string, number][] : [])],
    r.first_timers.map((f) => [f.family, f.first_day, f.days, cameBack(f) ? "Yes" : "No", names(f.parents), phones(f.parents),
      ...(o.followup ? [FOLLOWUP_LABEL[followupState(f.parents)], f.parents.flatMap((p) => (p.reply ? [p.reply] : [])).join(" / ")] : [])]));
  sheet("Workers", [["Name", 28], ["Days served", 12], ["Last served", 12], ["Dates", 80]], workerRota(r.served).map((w) => [w.name, w.days.length, w.days.at(-1)!, w.days.join(", ")]));
  const about = wb.addWorksheet("About");
  about.addRows([["Church", church], ["Covers", "The last 12 weeks. New families: the last 6 months."], ["Exported", new Date().toISOString()], ["Exported by", o.by],
    ["Care list", "Families who came on at least 3 days and have missed the last 4 weeks your church met."],
    ["Workers", "Anyone who signed in at the pickup desk, or tapped their staff card on a service day."],
    ["Private", "This file has parents' names and phone numbers. Share it only with your follow-up team."]]);
  about.getColumn(1).font = { bold: true };
  about.getColumn(1).width = 14;
  about.getColumn(2).width = 80;
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
