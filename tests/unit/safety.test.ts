import { describe, expect, it } from "vitest";
import { HELP_WORD_LABEL, safetyAlertVars } from "@/lib/safety";

describe("safety alerts", () => {
  it("say where to look, never who or what", () => {
    const a = safetyAlertVars({ school: "Sunrise School", time: "10:42 AM", place: "JSS2A reader" }, "https://example.test");
    expect(a.text).toBe("TapIn Safety, Sunrise School: A child asked for help (10:42 AM, JSS2A reader). Please open the Safety page now: https://example.test/safety");
    expect(a.vars).toEqual({ 1: "Sunrise School", 2: "10:42 AM", 3: "JSS2A reader", 4: "https://example.test/safety" });
    for (const w of Object.values(HELP_WORD_LABEL)) expect(a.text).not.toContain(w);
    const e = safetyAlertVars({ school: "Sunrise School", time: "10:42 AM", place: "Gate", escalated: true }, "https://example.test");
    expect(e.text).toMatch(/A help request hasn't been opened yet/);
    expect(e.vars[2]).toBe("not opened since 10:42 AM");
    expect(a.text).not.toContain("\n");
  });
});

describe("incidents", () => {
  it("the notice names only the family's own child", async () => {
    const { incidentNotice, isCallReply } = await import("@/lib/safety");
    expect(incidentNotice("There was an incident involving {first_name} at school today.\n Please call.", "Ada")).toBe("There was an incident involving Ada at school today. Please call.");
    expect(isCallReply("CALL")).toBe(true);
    expect(isCallReply("call me please")).toBe(true);
    expect(isCallReply("Please call.")).toBe(true);
    expect(isCallReply("call the bus")).toBe(false);
    expect(isCallReply("I will call later")).toBe(false);
  });
  it("leads hear only that something happened", () => {
    const a = safetyAlertVars({ school: "S", time: "1:10 PM", place: "Playground", kind: "incident" }, "https://x.test");
    expect(a.text).toBe("TapIn Safety, S: An incident was reported (1:10 PM, Playground). Please open the Safety page now: https://x.test/safety");
    expect(safetyAlertVars({ school: "S", time: "1:10 PM", place: "WhatsApp", kind: "call" }, "https://x.test").text).toMatch(/A parent asked to be rung about an incident/);
  });
});

describe("early warning signs", () => {
  it("the class teacher's note says only that the pattern changed", async () => {
    const { wellbeingNote, DEFAULT_WELLBEING_NOTE } = await import("@/lib/safety");
    const note = wellbeingNote(DEFAULT_WELLBEING_NOTE, "Ada");
    expect(note).toBe("Ada's pattern has changed this week. Worth a check-in.");
    expect(note.toLowerCase()).not.toMatch(/bully|help|talk/);
  });
});
