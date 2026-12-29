import { describe, expect, it } from "vitest";
import {
  backupProblem, cleanError, deviceProblems, duration, isResolved, messageProblem, morningReport, newProblemMessages, reportDue, resolvedText, sameIncident,
  type OfflineDeviceRow, type OpenIncident,
} from "@/lib/owner-alerts";

const DEV = "11111111-1111-4111-8111-111111111111";
// 08:20 Lagos (07:20 UTC) on a Monday.
const now = new Date("2027-02-08T07:20:00Z");
const row = (o: Partial<OfflineDeviceRow> = {}): OfflineDeviceRow => ({
  device_id: DEV, device_name: "Main gate", school_id: "s1", school_name: "Emerald", kind: "school",
  last_seen: "2027-02-08T06:58:00Z", seen_today: true, past_opening: true, ...o,
});

describe("owner alerts: kiosk problems", () => {
  it("an offline kiosk names the school, the kiosk and when it was last seen", () => {
    const [p] = deviceProblems([row()], now);
    expect(p.kind).toBe("device_offline");
    expect(p.text).toContain("Emerald – Main gate kiosk is offline");
    expect(p.text).toContain("07:58"); // Lagos time
    expect(p.text).toContain("22 min ago");
    expect(p.key).toBe(`device:${DEV}:2027-02-08T06:58:00.000Z`);
  });

  it("a kiosk not switched on yet is only news once the school has opened", () => {
    expect(deviceProblems([row({ seen_today: false, past_opening: false, last_seen: "2027-02-05T15:10:00Z" })], now)).toEqual([]);
    const [p] = deviceProblems([row({ seen_today: false, past_opening: true, last_seen: "2027-02-05T15:10:00Z" })], now);
    expect(p.kind).toBe("device_not_started");
    expect(p.text).toContain("hasn't come on today");
  });

  it("church tablets are called tablets", () => {
    expect(deviceProblems([row({ kind: "church" })], now)[0].text).toContain("tablet is offline");
  });

  it("an offline kiosk is fixed only when it checks in again, not when school hours end", () => {
    const open: OpenIncident = { id: 1, key: `device:${DEV}:2027-02-08T06:58:00.000Z`, kind: "device_offline", device_id: DEV, summary: "", opened_at: "2027-02-08T06:58:00Z", sent_at: "x" };
    expect(isResolved(open, [], new Map([[DEV, "2027-02-08T06:58:00Z"]]))).toBe(false);
    expect(isResolved(open, [], new Map([[DEV, "2027-02-08T07:18:00Z"]]))).toBe(true);
    expect(isResolved(open, [], new Map())).toBe(true); // kiosk removed
    expect(resolvedText(open, now, "Emerald", "Main gate")).toBe("✅ Emerald – Main gate is back online at 08:20 (after 22 min).");
  });
});

describe("owner alerts: messages and backups", () => {
  it("a few failures are normal; five in 30 minutes is a problem", () => {
    expect(messageProblem(4, "x", now)).toBeNull();
    const p = messageProblem(7, "Recipient +234 803 123 4567 not on WhatsApp", now)!;
    expect(p.text).toContain("7 in the last 30 min");
    expect(p.text).not.toMatch(/803/); // no phone numbers to the owner
  });

  it("messages and backups match the open incident of the same kind, and clear when no longer seen", () => {
    const open: OpenIncident = { id: 2, key: "messages:2027-02-08T07:00:00.000Z", kind: "messages_failing", device_id: null, summary: "", opened_at: "2027-02-08T07:00:00Z", sent_at: "x" };
    const p = messageProblem(9, null, now)!;
    expect(sameIncident(open, p)).toBe(true);
    expect(isResolved(open, [p], new Map())).toBe(false);
    expect(isResolved(open, [], new Map())).toBe(true);
    expect(backupProblem(false, "2027-02-07", now)).toBeNull();
    expect(backupProblem(true, "2027-02-04", now)!.text).toContain("since 2027-02-04");
  });

  it("errors lose phone numbers and stay short", () => {
    expect(cleanError("bad +2348031234567 x")).toBe("bad [number] x");
    expect(cleanError("a".repeat(500)).length).toBe(140);
  });
});

describe("owner alerts: grouping and the morning report", () => {
  it("up to three new problems go one by one; more go as one message", () => {
    const ps = [1, 2, 3, 4].map((i) => deviceProblems([row({ device_id: `${i}`.padEnd(36, "0"), device_name: `Gate ${i}` })], now)[0]);
    expect(newProblemMessages(ps.slice(0, 3))).toHaveLength(3);
    const [one] = newProblemMessages(ps);
    expect(one).toMatch(/^⚠️ 4 new problems: Emerald – Gate 1 kiosk is offline; /);
  });

  it("the report is due once a day from 07:45 to 10:00 Lagos time", () => {
    expect(reportDue(new Date("2027-02-08T06:40:00Z"), null)).toBe(false); // 07:40
    expect(reportDue(new Date("2027-02-08T06:46:00Z"), null)).toBe(true);
    expect(reportDue(new Date("2027-02-08T06:46:00Z"), "2027-02-08")).toBe(false);
    expect(reportDue(new Date("2027-02-08T09:01:00Z"), "2027-02-07")).toBe(false); // 10:01
  });

  it("the report counts kiosks and lists the ones that are off", () => {
    const text = morningReport({
      sites: 3, failed24h: 2, openProblems: 1,
      devices: [
        { name: "Gate", school: "Emerald", online: true, last_seen: "2027-02-08T06:59:00Z" },
        { name: "Gate 2", school: "Emerald", online: false, last_seen: "2027-02-05T15:10:00Z" },
      ],
    }, now);
    expect(text).toContain("3 sites, 2 kiosks.");
    expect(text).toContain("1 online, 1 off: Emerald – Gate 2 (last seen Fri 5 Feb 16:10).");
    expect(text).toContain("Open problems: 1.");
  });

  it("durations read naturally", () => {
    expect(duration(45 * 60_000)).toBe("45 min");
    expect(duration(125 * 60_000)).toBe("2 h 5 min");
    expect(duration(3 * 86_400_000)).toBe("3 days");
  });
});
