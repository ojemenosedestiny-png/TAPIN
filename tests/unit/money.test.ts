import { describe, expect, it } from "vitest";
import { assertKobo, formatKobo, parseNairaToKobo, transfer } from "@/lib/money";

describe("money helpers", () => {
  it("parses naira typed by people into kobo", () => {
    expect(parseNairaToKobo("1500")).toBe(150000);
    expect(parseNairaToKobo("1,500")).toBe(150000);
    expect(parseNairaToKobo("₦2,000.5")).toBe(200050);
    expect(parseNairaToKobo("N500")).toBe(50000);
    expect(parseNairaToKobo("NGN 500.25")).toBe(50025);
    expect(parseNairaToKobo("0.1")).toBe(10);
  });

  it("refuses amounts that aren't sensible", () => {
    for (const bad of ["", "0", "-500", "abc", "1.234", "1e5", "five hundred", "0.00"]) {
      expect(parseNairaToKobo(bad)).toBeNull();
    }
  });

  it("formats kobo as naira", () => {
    expect(formatKobo(150000)).toBe("₦1,500");
    expect(formatKobo(200050)).toBe("₦2,000.50");
    expect(formatKobo(5)).toBe("₦0.05");
    expect(formatKobo(-30000)).toBe("-₦300");
  });

  it("only accepts positive whole kobo", () => {
    expect(() => assertKobo(100)).not.toThrow();
    for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) expect(() => assertKobo(bad)).toThrow();
  });

  it("builds a balanced two-line transfer", () => {
    const lines = transfer("a", "b", 2500);
    expect(lines).toEqual([
      { wallet_id: "a", direction: "debit", amount_kobo: 2500 },
      { wallet_id: "b", direction: "credit", amount_kobo: 2500 },
    ]);
    expect(() => transfer("a", "b", 0)).toThrow();
  });
});
