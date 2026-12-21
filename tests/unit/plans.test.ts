import { describe, expect, it } from "vitest";
import { FEATURES, FEATURE_PLAN, accessFor, allows, featureForKind, lowestPlanFor, planAllows, planLabel } from "@/lib/plans";
import { withPackage } from "@/lib/subscriptions";

describe("packages", () => {
  it("each package includes its own features and every package below it", () => {
    expect(planAllows("basic", "attendance")).toBe(true);
    expect(planAllows("basic", "lessons")).toBe(false);
    expect(planAllows("standard", "lessons")).toBe(true);
    expect(planAllows("basic", "wallet")).toBe(false);
    expect(planAllows("standard", "wallet")).toBe(true); // Smart School includes the wallet and fees
    expect(planAllows("standard", "moments")).toBe(false);
    expect(planAllows("premium", "moments")).toBe(true);
    expect(planAllows("premium", "attendance")).toBe(true);
  });

  it("follows the catalogue when a feature is moved to another package", () => {
    const moved = { ...FEATURE_PLAN, wallet: "premium" as const };
    expect(planAllows("standard", "wallet", moved)).toBe(false);
    expect(lowestPlanFor("wallet", moved)).toBe("premium");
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

describe("schools, offices and churches", () => {
  it("schools have their own names for the three packages; offices and churches keep theirs", () => {
    expect((["basic", "standard", "premium"] as const).map((p) => planLabel(p, "school"))).toEqual(["Safety", "Smart School", "Full Automation"]);
    expect(planLabel("standard", "organisation")).toBe("Standard");
    expect(planLabel("premium", "church")).toBe("Premium");
  });

  it("the wallet, fees and the parent portal are for schools only", () => {
    for (const f of ["wallet", "fees", "parent_portal"] as const) {
      expect(["school", "organisation", "church"].map((k) => featureForKind(f, k))).toEqual([true, false, false]);
    }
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
