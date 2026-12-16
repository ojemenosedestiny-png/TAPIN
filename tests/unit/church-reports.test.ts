import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { navFor } from "@/components/dashboard/nav";
import { canAccessAs } from "@/lib/auth/roles";
import { followupState, followupText, growthChange, growthWeeks, meetingDay, oneLine, workerRota, type ChurchReport, type FollowupParent } from "@/lib/church-reports";
import { churchWorkbook } from "@/lib/church-reports-server";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";

const week = (w: string, children: number, day: string | null = w) => ({ week: w, day, children });
const parent = (o: Partial<FollowupParent> = {}): FollowupParent => ({ name: "Ngozi Cole", phone: "+2348031234567", sent: "2027-04-12T08:00:00Z", status: "sent", reply: null, stopped: false, ...o });

describe("growth", () => {
  it("leaves out the weeks before the church began, and this week until someone comes", () => {
    const weeks = [week("2027-03-15", 0, null), week("2027-03-22", 4, "2027-03-28"), week("2027-03-29", 0, null), week("2027-04-05", 6, "2027-04-11"), week("2027-04-12", 0, null)];
    expect(growthWeeks({ weeks })).toEqual([{ day: "2027-03-28", children: 4 }, { day: "2027-03-29", children: 0 }, { day: "2027-04-11", children: 6 }]);
    expect(growthWeeks({ weeks: [week("2027-04-12", 0, null)] })).toEqual([]);
  });
  it("names the day the church meets", () => {
    expect(meetingDay([{ day: "2027-03-28", children: 4 }, { day: "2027-03-29", children: 0 }, { day: "2027-04-11", children: 6 }])).toBe("Sunday");
    expect(meetingDay([{ day: "2027-04-10", children: 4 }])).toBe("Saturday");
    expect(meetingDay([{ day: "2027-04-10", children: 4 }, { day: "2027-04-11", children: 4 }])).toBe("week");
  });
  it("compares four weeks with the four before, when there are eight", () => {
    const of = (...n: number[]) => n.map((children) => ({ children }));
    expect(growthChange(of(1, 2, 3))).toBeNull();
    expect(growthChange(of(10, 10, 10, 10, 12, 12, 12, 12))).toBe(20);
    expect(growthChange(of(0, 0, 0, 0, 12, 12, 12, 12))).toBeNull();
  });
});

describe("first-timer follow-up", () => {
  it("says where each family's message is", () => {
    expect(followupState([parent({ sent: null, status: null })])).toBe("none");
    expect(followupState([parent({ status: "queued" })])).toBe("waiting");
    expect(followupState([parent({ status: "failed" }), parent()])).toBe("sent");
    expect(followupState([parent({ status: "failed" })])).toBe("failed");
    expect(followupState([parent({ status: null })])).toBe("sent");
    expect(followupState([parent({ reply: "Thank you", stopped: true })])).toBe("replied");
    expect(followupState([parent({ stopped: true })])).toBe("stopped");
  });
  it("fits the template, and waits for the morning like any other message", () => {
    expect(oneLine(" Come again.\n\nGod   bless you. ")).toBe("Come again. God bless you.");
    expect(followupText("Grace Chapel", "Come again.")).toBe("Thank you for worshipping with Grace Chapel. Come again. Reply STOP to turn these off.");
    expect(TRANSACTIONAL_TYPES.has("church_welcome")).toBe(false);
  });
});

it("workers: those who served most come first", () => {
  expect(workerRota([{ staff_id: "a", name: "Bola", day: "2027-04-11" }, { staff_id: "b", name: "Ada", day: "2027-04-11" }, { staff_id: "b", name: "Ada", day: "2027-04-04" }]).map((w) => [w.name, w.days]))
    .toEqual([["Ada", ["2027-04-04", "2027-04-11"]], ["Bola", ["2027-04-11"]]]);
});

it("church admins have reports as a feature; room leaders never do", () => {
  expect(navFor("school_admin", "church").find((i) => i.area === "reports")?.feature).toBe("church_reports");
  expect(navFor("school_admin", "school").find((i) => i.area === "reports")?.feature).toBeUndefined();
  expect(canAccessAs("teacher", "reports", "church")).toBe(false);
});

it("the Excel file has a sheet for every report, and no follow-up column when it's off", async () => {
  const report: ChurchReport = {
    today: "2027-04-12", weeks: [week("2027-04-05", 6, "2027-04-11"), week("2027-04-12", 0, null)], months: [{ month: "2027-04-01", families: 2 }],
    services: [{ date: "2027-04-11", name: "First", children: 6, families: 4, first_timers: 1 }], rooms: [{ date: "2027-04-11", service: "First", room: null, children: 6 }],
    first_timers: [{ family_id: "f", family: "Cole", marked: true, first_day: "2027-04-04", last_day: "2027-04-11", days: 2, parents: [parent({ reply: "Thank you" })] }],
    care: [{ family_id: "g", family: "Okafor", last_day: "2027-03-14", days: 3, missed: 4, parents: [parent()] }], served: [{ staff_id: "a", name: "Bola", day: "2027-04-11" }],
  };
  const open = async (followup: boolean) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await churchWorkbook("Grace Chapel", report, { by: "Ada", followup })); return wb; };
  const wb = await open(true);
  expect(wb.worksheets.map((w) => w.name)).toEqual(["Growth", "New families", "Services", "Rooms", "Care list", "First-timers", "Workers", "About"]);
  expect((wb.getWorksheet("First-timers")!.getRow(2).values as unknown[]).slice(1)).toEqual(["Cole", "2027-04-04", 2, "Yes", "Ngozi Cole", "0803 123 4567", "Replied", "Thank you"]);
  expect((await open(false)).getWorksheet("First-timers")!.getRow(1).actualCellCount).toBe(6);
});
