import { describe, expect, it } from "vitest";
import { blockedFiles, fixBlocked, fixFailedText, fixReadyText, parseOwnerCommand, shipStartedText, touchesMoney, undoneText } from "@/lib/agent-jobs";
import { errorAlertText } from "@/lib/app-errors";

const now = new Date("2026-12-29T12:00:00Z");

describe("parseOwnerCommand", () => {
  it("reads FIX and a ref in any case", () => {
    expect(parseOwnerCommand("FIX E7B2C9")).toEqual({ kind: "fix", ref: "E7B2C9" });
    expect(parseOwnerCommand("  fix e7b2ca12 ")).toEqual({ kind: "fix", ref: "E7B2CA12" });
    expect(parseOwnerCommand("Fix E7B2C9.")).toEqual({ kind: "fix", ref: "E7B2C9" });
  });
  it("reads SHIP with a 6-digit code, and UNDO", () => {
    expect(parseOwnerCommand("SHIP 048213")).toEqual({ kind: "ship", code: "048213" });
    expect(parseOwnerCommand(" ship 482193. ")).toEqual({ kind: "ship", code: "482193" });
    expect(parseOwnerCommand("undo")).toEqual({ kind: "undo" });
    expect(parseOwnerCommand("UNDO!")).toEqual({ kind: "undo" });
    for (const t of ["SHIP", "SHIP 4821", "SHIP 4821934", "ship it", "undo it", "please undo"]) expect(parseOwnerCommand(t), t).toBeNull();
  });
  it("ignores anything else, so the normal assistant answers", () => {
    for (const t of ["FIX", "fix it please", "FIX E7K", "FIX E7B2C9 now", "BALANCE", "E7B2C9", "fix X7K2Q"]) expect(parseOwnerCommand(t)).toBeNull();
  });
});

describe("blockedFiles", () => {
  it("blocks the database, scripts, hidden folders and top-level files", () => {
    expect(blockedFiles([
      "supabase/migrations/1.sql", "scripts/backup.mjs", ".github/workflows/ci.yml", ".env.local", "package.json",
      "proxy.ts", "lib/.env", "public/sw.js", "app/.claude/x",
    ])).toHaveLength(9);
  });
  it("allows app, lib, components and tests", () => {
    expect(blockedFiles(["app/(dashboard)/wallet/page.tsx", "lib/alerts.ts", "components/ui/button.tsx", "tests/unit/x.test.ts"])).toEqual([]);
  });
});

describe("touchesMoney", () => {
  it("spots wallet, payments, payouts, fees, the till and the rest", () => {
    for (const f of ["lib/wallet.ts", "lib/payouts-server.ts", "lib/fees.ts", "lib/payment-fee.ts", "app/till/page.tsx", "components/till/till-app.tsx",
      "app/api/pos/sale/route.ts", "app/(dashboard)/platform/billing/page.tsx", "lib/flutterwave.ts", "app/pay/[id]/page.tsx", "lib/invoice-payments.ts", "app/api/cron/wallet/route.ts"]) {
      expect(touchesMoney([f]), f).toBe(true);
    }
  });
  it("leaves other code alone", () => {
    for (const f of ["lib/alerts.ts", "components/feedback.tsx", "lib/posts.ts", "app/(dashboard)/today/page.tsx", "lib/tilling.ts"]) expect(touchesMoney([f]), f).toBe(false);
  });
});

describe("fixBlocked", () => {
  const e = { ref: "E7B2C9", status: "open", alerted_at: "2026-12-29T09:00:00Z" };
  it("starts a fix for an open error sent in the last 24 hours", () => {
    expect(fixBlocked(e, "E7B2C9", now, null, 0)).toBeNull();
  });
  it("refuses unknown, ignored, fixed and old errors", () => {
    expect(fixBlocked(null, "E7B2C9", now, null, 0)).toMatch(/can't find/);
    expect(fixBlocked({ ...e, status: "ignored" }, "E7B2C9", now, null, 0)).toMatch(/ignore/);
    expect(fixBlocked({ ...e, status: "fixed" }, "E7B2C9", now, null, 0)).toMatch(/already marked fixed/);
    expect(fixBlocked({ ...e, alerted_at: null }, "E7B2C9", now, null, 0)).toMatch(/24 hours/);
    expect(fixBlocked({ ...e, alerted_at: "2026-12-28T11:00:00Z" }, "E7B2C9", now, null, 0)).toMatch(/24 hours/);
  });
  it("runs one fix at a time and at most 10 a day", () => {
    expect(fixBlocked(e, "E7B2C9", now, { error_ref: "E7B2C9" }, 1)).toMatch(/already working on E7B2C9/);
    expect(fixBlocked(e, "E7B2C9", now, { error_ref: "EAAAAA" }, 1)).toMatch(/still working on EAAAAA/);
    expect(fixBlocked(e, "E7B2C9", now, null, 10)).toMatch(/10 fixes today/);
  });
});

describe("messages", () => {
  it("fix ready says what changed and that it isn't live yet", () => {
    const t = fixReadyText({ error_ref: "E7B2C9", summary: "The wallet page\ncrashed for a parent with no wallet.", files_changed: 2, pr_url: "https://github.com/o/r/pull/7", touches_money: false });
    expect(t).toContain("Fix ready for E7B2C9: The wallet page crashed for a parent with no wallet. 2 files changed.");
    expect(t).toContain("https://github.com/o/r/pull/7");
    expect(t).toMatch(/isn't live yet/);
  });
  it("money fixes must be reviewed on the laptop", () => {
    const t = fixReadyText({ error_ref: "E7B2C9", summary: "x", files_changed: 1, pr_url: "u", touches_money: true });
    expect(t).toMatch(/1 file changed/);
    expect(t).toMatch(/money code.*laptop/);
  });
  it("a fix that can ship carries its SHIP code", () => {
    const t = fixReadyText({ error_ref: "E7B2C9", summary: "x", files_changed: 1, pr_url: "u", touches_money: false, ship_code: "048213" });
    expect(t).toMatch(/Reply SHIP 048213 to put it live/);
    expect(fixReadyText({ error_ref: "E7B2C9", summary: "x", files_changed: 1, pr_url: "u", touches_money: true, ship_code: null })).not.toMatch(/SHIP/);
  });
  it("ship and undo messages say how long Vercel takes", () => {
    expect(shipStartedText("E7B2C9", 12)).toMatch(/#12 is merged.*3 minutes.*UNDO within 24 hours/);
    expect(undoneText("E7B2C9", 12)).toMatch(/#12 is taken out.*earlier version/);
  });
  it("a failure says nothing changed", () => {
    expect(fixFailedText("E7B2C9", "It needs a database change.")).toBe("🤖 No fix for E7B2C9: It needs a database change. Nothing was changed.");
  });
  it("the error alert offers FIX only when the agent is set up", () => {
    const e = { ref: "E7B2C9", route: "/app/(dashboard)/wallet/page", message: "boom", count: 1, first_seen: "2026-12-29T09:50:00Z", alerted_count: 0 };
    expect(errorAlertText(e, () => "09:50")).toMatch(/See System health in TapIn\.$/);
    expect(errorAlertText(e, () => "09:50", true)).toMatch(/Reply FIX E7B2C9 to let Claude fix it\.$/);
  });
});
