import { afterEach, describe, expect, it, vi } from "vitest";
import { noticeData } from "@/lib/alert-rules";
import { smsEnabled, termiiConfig } from "@/lib/termii";
import { MESSAGE_KINDS, templateChecklist } from "@/lib/whatsapp-templates";

afterEach(() => vi.unstubAllEnvs());

describe("WhatsApp only", () => {
  it("SMS is off unless SMS_ENABLED=1, even with a Termii key and sender ID", () => {
    vi.stubEnv("TERMII_API_KEY", "k");
    vi.stubEnv("TERMII_SENDER_ID", "TapIn");
    vi.stubEnv("SMS_ENABLED", "");
    expect(smsEnabled()).toBe(false);
    expect(termiiConfig()).toBeNull();
    expect(termiiConfig("Destiny")).toBeNull(); // a school's own sender name doesn't turn it back on
    vi.stubEnv("SMS_ENABLED", "1");
    expect(termiiConfig()).toMatchObject({ senderId: "TapIn" });
  });

  it("the general notice carries the school and the message on one line", () => {
    expect(noticeData("Grace School", "Ada was late.\nPlease call  the office.\t Thank you")).toEqual({ "1": "Grace School", "2": "Ada was late. Please call the office. Thank you" });
    expect(noticeData("S", "x".repeat(2000))["2"]).toHaveLength(1000);
  });

  it("the checklist shows own template, general notice, or not sent", () => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "t");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "p");
    vi.stubEnv("WHATSAPP_TEMPLATE_ARRIVAL", "tapin_arrival:3");
    vi.stubEnv("WHATSAPP_TEMPLATE_NOTICE", "");
    const before = templateChecklist();
    expect(before.kinds.find((k) => k.type === "arrival")).toMatchObject({ status: "own", template: "tapin_arrival" });
    expect(before.kinds.find((k) => k.type === "emergency")?.status).toBe("missing");
    vi.stubEnv("WHATSAPP_TEMPLATE_NOTICE", "tapin_notice:2");
    const after = templateChecklist();
    expect(after.notice).toBe("tapin_notice");
    // A personal link needs its own template with a button: the general notice can't carry it.
    expect(after.kinds.filter((k) => k.status === "missing").map((k) => k.type)).toEqual(["account_invite", "parent_invite", "student_invite"]);
    expect(new Set(MESSAGE_KINDS.map((k) => k.type)).size).toBe(MESSAGE_KINDS.length);
  });
});
