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
