import { describe, expect, it } from "vitest";
import { FEATURES, FEATURE_PLAN, accessFor, allows, lowestPlanFor, planAllows } from "@/lib/plans";
import { withPackage } from "@/lib/subscriptions";

describe("packages", () => {
  it("each package includes its own features and every package below it", () => {
    expect(planAllows("basic", "attendance")).toBe(true);
    expect(planAllows("basic", "lessons")).toBe(false);
    expect(planAllows("standard", "lessons")).toBe(true);
    expect(planAllows("standard", "wallet")).toBe(false);
    expect(planAllows("premium", "wallet")).toBe(true);
    expect(planAllows("premium", "attendance")).toBe(true);
  });

  it("follows the catalogue when a feature is moved to another package", () => {
    const moved = { ...FEATURE_PLAN, wallet: "standard" as const };
    expect(planAllows("standard", "wallet", moved)).toBe(true);
    expect(lowestPlanFor("wallet", moved)).toBe("standard");
  });

  it("a school's single-feature switches override its package both ways", () => {
    const a = accessFor("basic", { wallet: true, pickup: false });
    expect(allows(a, "wallet")).toBe(true);
    expect(allows(a, "pickup")).toBe(false);
    expect(allows(a, "attendance")).toBe(true);
    expect(allows(a, "lessons")).toBe(false);
  });

  it("every feature built before packages is in Standard or below, so existing schools keep it", () => {
    for (const f of ["attendance", "pickup", "whatsapp_assistant", "monthly_reports", "lessons", "emergency"] as const) {
      expect(planAllows("standard", f)).toBe(true);
    }
    expect(Object.keys(FEATURE_PLAN).sort()).toEqual([...FEATURES].sort());
  });
});

describe("package prices", () => {
  it("is the size-band price times the package percentage, to the nearest ₦500", () => {
    expect(withPackage(350_000, 100)).toBe(350_000);
    expect(withPackage(350_000, 80)).toBe(280_000);
    expect(withPackage(550_000, 135)).toBe(742_500);
    expect(withPackage(850_000, 135)).toBe(1_147_500);
    expect(withPackage(123_456, 80)).toBe(99_000);
  });

  it("falls back to the plain price for a missing or bad percentage", () => {
    expect(withPackage(350_000, Number.NaN)).toBe(350_000);
    expect(withPackage(350_000, 0)).toBe(350_000);
  });
});
