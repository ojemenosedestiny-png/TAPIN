import { describe, expect, it } from "vitest";
import { photoAllowed, photoTemplateType, retentionCutoff, tapPhotoPath } from "@/lib/tap-photos";

describe("photoAllowed", () => {
  const on = { consent: true, snapAdults: true };
  it("keeps a consenting child's sign-in and sign-out", () => {
    expect(photoAllowed({ holder_type: "student", result: "signed_in" }, on)).toBe(true);
    expect(photoAllowed({ holder_type: "student", result: "signed_out" }, on)).toBe(true);
    expect(photoAllowed({ holder_type: "student", result: "handover" }, on)).toBe(true);
  });
  it("never keeps a child without consent", () => {
    expect(photoAllowed({ holder_type: "student", result: "signed_in" }, { consent: false, snapAdults: true })).toBe(false);
  });
  it("ignores refused or duplicate taps", () => {
    expect(photoAllowed({ holder_type: "student", result: "duplicate" }, on)).toBe(false);
    expect(photoAllowed({ holder_type: "student", result: "refused" }, on)).toBe(false);
  });
  it("keeps the adult at a pickup or drop-off only when the school allows it", () => {
    expect(photoAllowed({ holder_type: null, result: "pickup" }, on)).toBe(true);
    expect(photoAllowed({ holder_type: null, result: "dropped_off" }, on)).toBe(true);
    expect(photoAllowed({ holder_type: null, result: "pickup" }, { consent: true, snapAdults: false })).toBe(false);
    expect(photoAllowed({ holder_type: null, result: "unknown_card" }, on)).toBe(false);
  });
  it("never keeps staff taps", () => {
    expect(photoAllowed({ holder_type: "staff", result: "signed_in" }, on)).toBe(false);
  });
});

describe("paths and retention", () => {
  it("files each photo under the school and day", () => {
    expect(tapPhotoPath("s1", "2026-12-12", 42)).toBe("s1/tap-photos/2026-12-12/42.jpg");
  });
  it("deletes day folders older than the school's setting", () => {
    const now = new Date("2026-12-31T10:00:00Z");
    expect(retentionCutoff(now, 30)).toBe("2026-12-01");
    expect(retentionCutoff(now, 0)).toBe("2026-12-01"); // unset falls back to 30
    expect(retentionCutoff(now, 1000)).toBe("2025-12-31"); // capped at a year
    expect(retentionCutoff(now, 1)).toBe("2026-12-30");
  });
  it("names the photo template after the alert", () => {
    expect(photoTemplateType("arrival")).toBe("arrival_photo");
  });
});
