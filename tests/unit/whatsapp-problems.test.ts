import { describe, expect, it } from "vitest";
import { explain, parseStatuses, problemAlertText, whatsappHealth, type ProblemRow } from "@/lib/whatsapp-problems";

const billing = "https://business.facebook.com/billing_hub/accounts/details/?business_id=1416932930206011&asset_id=97208798224940";
const webhook = (statuses: unknown[]) => ({ entry: [{ changes: [{ value: { statuses } }] }] });

describe("parseStatuses", () => {
  it("reads Meta's unpaid-bill failure: code, reason, explanation and billing link", () => {
    const r = parseStatuses(webhook([{
      id: "wamid.1", status: "failed", recipient_id: "2348012345678",
      errors: [{ code: 131042, title: "Business eligibility payment issue", error_data: { details: `Message failed to send because your WhatsApp Business account has unsettled payments. Visit ${billing}` } }],
    }]));
    expect(r.delivered).toBe(0);
    expect(r.failures).toEqual([{
      code: "131042", title: "Business eligibility payment issue",
      details: "Message failed to send because your WhatsApp Business account has unsettled payments.", link: billing,
    }]);
  });
  it("counts delivered and read reports, and ignores sent", () => {
    expect(parseStatuses(webhook([{ status: "sent" }, { status: "delivered" }, { status: "read" }]))).toEqual({ delivered: 2, failures: [] });
  });
  it("keeps only Meta's own links, and never a phone number", () => {
    const r = parseStatuses(webhook([{ status: "failed", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "Number 2348012345678 see https://evil.example.com/x" } }] }]));
    expect(r.failures[0].link).toBeNull();
    expect(r.failures[0].details).not.toContain("2348012345678");
  });
  it("copes with no reason at all", () => {
    expect(parseStatuses(webhook([{ status: "failed" }])).failures[0]).toMatchObject({ code: "unknown", title: "Meta gave no reason" });
    expect(parseStatuses(null)).toEqual({ delivered: 0, failures: [] });
  });
});

describe("explain", () => {
  it("an unpaid bill stops everything and points to billing", () => {
    expect(explain("131042", "")).toMatchObject({ blocksAll: true, headline: expect.stringMatching(/unpaid Meta bill/) });
  });
  it("one number that can't receive doesn't stop everything", () => {
    expect(explain("131026", "").blocksAll).toBe(false);
  });
  it("template errors and unknown codes are explained too", () => {
    expect(explain("132001", "").headline).toMatch(/template/);
    expect(explain("999999", "Something new").headline).toBe("Something new");
  });
});

describe("whatsappHealth", () => {
  const now = new Date("2027-01-02T12:00:00Z");
  const row = (code: string, last: string, extra: Partial<ProblemRow> = {}): ProblemRow => ({ code, title: "t", details: null, link: null, count: 4, first_seen: "2026-12-31T07:15:00Z", last_seen: last, alerted_at: null, ...extra });

  it("is blocked while an unpaid bill is newer than the last delivery", () => {
    const h = whatsappHealth([row("_delivered", "2026-12-30T10:00:00Z"), row("131042", "2027-01-02T11:49:00Z")], now);
    expect(h.state).toBe("blocked");
    expect(h.problems[0].code).toBe("131042");
  });
  it("is fine again once a message is delivered after the problem", () => {
    const h = whatsappHealth([row("_delivered", "2027-01-02T11:55:00Z"), row("131042", "2027-01-02T11:49:00Z")], now);
    expect(h).toMatchObject({ state: "ok", problems: [] });
  });
  it("a single undeliverable number is a warning, and old problems drop off after a week", () => {
    expect(whatsappHealth([row("131026", "2027-01-02T11:00:00Z")], now).state).toBe("warning");
    expect(whatsappHealth([row("131026", "2026-12-20T11:00:00Z")], now).state).toBe("unknown");
  });
  it("the owner's message says what happened and what to do", () => {
    const p = whatsappHealth([row("131042", "2027-01-02T11:49:00Z")], now).problems[0];
    expect(problemAlertText(p)).toMatch(/unpaid Meta bill \(#131042\)\. 4 messages not delivered\. Pay the balance/);
  });
});
