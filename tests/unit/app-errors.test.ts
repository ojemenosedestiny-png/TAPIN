import { describe, expect, it } from "vitest";
import { cleanRoute, errorAlertText, errorMessages, errorsToAlert, fingerprint, isControlFlow, scrub, topFrames, type ErrorRow } from "@/lib/app-errors";

const t = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });
const now = new Date("2027-02-08T09:00:00Z");
const row = (o: Partial<ErrorRow> = {}): ErrorRow => ({
  id: 1, ref: "E7K2QA", route: "/app/(dashboard)/wallet/page", message: "Cannot read properties of undefined (reading 'balance')",
  count: 3, first_seen: "2027-02-08T08:50:00Z", last_seen: "2027-02-08T08:58:00Z", alerted_at: null, alerted_count: 0, status: "open", ...o,
});

describe("app errors: no personal data is stored", () => {
  it("removes emails, phone numbers, secrets and Postgres key values", () => {
    expect(scrub("Key (email)=(ada@school.ng) already exists")).toBe("Key (email)=(…) already exists");
    expect(scrub("send to +234 803 123 4567 failed")).toBe("send to [number] failed");
    expect(scrub("user ada@school.ng not found")).toBe("user [email] not found");
    expect(scrub("401 Bearer abc.def.ghi")).toBe("401 Bearer [hidden]");
  });

  it("keeps the top of the stack with project-relative paths", () => {
    const e = new Error("boom");
    e.stack = "Error: boom\n    at load (C:\\Users\\x\\Tapin\\lib\\wallet.ts:10:5)\n    at /var/task/.next/server/app/page.js:1:2";
    expect(topFrames(e)).toBe("at load (lib/wallet.ts:10:5)\nat .next/server/app/page.js:1:2");
  });
});

describe("app errors: grouping", () => {
  it("the same error with different ids or numbers is one error", () => {
    const a = fingerprint("route", "/api/tap", "Wallet 123 not found for 2f1c3a4b-1111-4111-8111-111111111111");
    const b = fingerprint("route", "/api/tap", "Wallet 98 not found for 9a9a9a9a-2222-4222-8222-222222222222");
    expect(a).toBe(b);
    expect(fingerprint("route", "/api/pos", "Wallet 1 not found")).not.toBe(fingerprint("route", "/api/tap", "Wallet 1 not found"));
  });

  it("redirects and not-found pages aren't errors", () => {
    expect(isControlFlow(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" }))).toBe(true);
    expect(isControlFlow({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" })).toBe(true);
    expect(isControlFlow(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("routes lose their query string", () => {
    expect(cleanRoute(undefined, "/wallet?child=abc")).toBe("/wallet");
    expect(cleanRoute("/app/(dashboard)/wallet/page", "/wallet?x=1")).toBe("/app/(dashboard)/wallet/page");
  });
});

describe("app errors: what the owner is told", () => {
  it("a new error is sent with its ref, page and count", () => {
    expect(errorAlertText(row(), t)).toBe("⚠️ Error E7K2QA on /(dashboard)/wallet: Cannot read properties of undefined (reading 'balance') – 3 times since 09:50. See System health in TapIn.");
  });

  it("an error already sent comes back only after 6 hours and only if it kept happening", () => {
    const told = { alerted_at: "2027-02-08T02:00:00Z", alerted_count: 3 };
    expect(errorsToAlert([row()], now)).toHaveLength(1); // new
    expect(errorsToAlert([row({ ...told, alerted_at: "2027-02-08T06:00:00Z", count: 10 })], now)).toHaveLength(0); // 3 h ago
    expect(errorsToAlert([row({ ...told, count: 3 })], now)).toHaveLength(0); // no new occurrences
    const again = errorsToAlert([row({ ...told, count: 10 })], now);
    expect(again).toHaveLength(1);
    expect(errorAlertText(again[0], t)).toContain("still happening: 7 more times (10 in all)");
    expect(errorsToAlert([row({ status: "ignored" })], now)).toHaveLength(0);
  });

  it("more than three errors at once: three in full, the rest in one line", () => {
    const rows = [1, 2, 3, 4, 5].map((i) => row({ id: i, ref: `E${i}` }));
    const msgs = errorMessages(rows, t);
    expect(msgs).toHaveLength(4);
    expect(msgs[3]).toBe("⚠️ And 2 more errors: E4, E5. See System health in TapIn.");
  });
});
