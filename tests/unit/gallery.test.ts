import { describe, expect, it } from "vitest";
import {
  MAX_VIDEO_BYTES, downloadName, expiresAt, familySees, itemIdFromPath, itemPrefix, sizeError, uploadKind,
} from "@/lib/gallery";
import { signItem, verifyItem } from "@/lib/gallery-link";
import { canAccess, canAccessAs, areaForPath } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";
import { BACKUP_TABLES } from "@/lib/backup";

process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-key";

const S = "11111111-1111-4111-8111-111111111111", A = "22222222-2222-4222-8222-222222222222";
const I = "33333333-3333-4333-8333-333333333333", G = "44444444-4444-4444-8444-444444444444";

describe("what can be uploaded", () => {
  it("photos (made JPG on the phone) and MP4, WebM or MOV videos", () => {
    expect(uploadKind("IMG_001.jpg", "image/jpeg")).toEqual({ kind: "photo", mime: "image/jpeg", ext: "jpg" });
    expect(uploadKind("clip.MP4", "video/mp4")).toEqual({ kind: "video", mime: "video/mp4", ext: "mp4" });
    expect(uploadKind("clip.mov", "video/quicktime")?.mime).toBe("video/quicktime");
    expect(uploadKind("clip.webm", "")?.kind).toBe("video");
    expect(uploadKind("notes.pdf", "application/pdf")).toBeNull();
    expect(uploadKind("run.exe.mp4", "application/x-msdownload")).toBeNull();
  });
  it("videos up to 50 MB", () => {
    expect(sizeError("video", MAX_VIDEO_BYTES)).toBeNull();
    expect(sizeError("video", MAX_VIDEO_BYTES + 1)).toMatch(/50 MB/);
    expect(sizeError("photo", 0)).toMatch(/empty/);
  });
  it("an uploaded path only counts inside its own school's album folder", () => {
    expect(itemIdFromPath(`${itemPrefix(S, A)}${I}.jpg`, S, A)).toBe(I);
    expect(itemIdFromPath(`${itemPrefix(S, A)}${I}.mp4`, S, A)).toBe(I);
    expect(itemIdFromPath(`${itemPrefix(G, A)}${I}.jpg`, S, A)).toBeNull();
    expect(itemIdFromPath(`${itemPrefix(S, A)}../${I}.jpg`, S, A)).toBeNull();
    expect(itemIdFromPath(`${itemPrefix(S, A)}${I}.thumb.jpg`, S, A)).toBeNull();
    expect(itemIdFromPath(`${itemPrefix(S, A)}${I}.exe`, S, A)).toBeNull();
  });
  it("kept for whole months from publishing; safe download names", () => {
    expect(expiresAt(new Date("2027-01-31T10:00:00Z"), 12).toISOString()).toBe("2028-01-31T10:00:00.000Z");
    expect(downloadName("Sports Day: Lions/Tigers!", 3, "jpg")).toBe("Sports Day LionsTigers 3.jpg");
    expect(downloadName("***", 1, "mp4")).toBe("School photo 1.mp4");
  });
});

describe("who sees what", () => {
  const ada = { student_id: "ada", school_id: S, class_id: "p1" };
  const kemi = { student_id: "kemi", school_id: S, class_id: "p2" };
  const bola = { student_id: "bola", school_id: G, class_id: "p1" };
  it("whole school: every family at that school, nobody else", () => {
    const a = { school_id: S, audience: "school" as const, class_id: null };
    expect(familySees(a, [], [ada])).toBe(true);
    expect(familySees(a, [], [kemi])).toBe(true);
    expect(familySees(a, [], [bola])).toBe(false);
  });
  it("one class: only families with a child in it (at that school)", () => {
    const a = { school_id: S, audience: "class" as const, class_id: "p1" };
    expect(familySees(a, [], [ada])).toBe(true);
    expect(familySees(a, [], [kemi])).toBe(false);
    expect(familySees(a, [], [bola])).toBe(false); // same class id, another school
    expect(familySees({ ...a, class_id: null }, [], [ada])).toBe(false);
  });
  it("tagged: only the photos the family's own child is in", () => {
    const a = { school_id: S, audience: "tagged" as const, class_id: null };
    expect(familySees(a, ["ada"], [ada])).toBe(true);
    expect(familySees(a, ["ada"], [kemi])).toBe(false);
    expect(familySees(a, [], [ada])).toBe(false);
    expect(familySees(a, ["bola"], [bola])).toBe(false); // a tag can't reach across schools
  });
});

describe("the parent's 5-minute link", () => {
  it("works for its item, guardian and kind only, and runs out", () => {
    const now = Date.now();
    const q = Object.fromEntries(new URL(`http://x${signItem(I, G, "full", now)}`).searchParams) as { i: string; g: string; v: string; e: string; sig: string };
    expect(verifyItem(q, now)).toBe(true);
    expect(verifyItem({ ...q, v: "download" }, now)).toBe(false);
    expect(verifyItem({ ...q, g: S }, now)).toBe(false);
    expect(verifyItem({ ...q, i: A }, now)).toBe(false);
    expect(verifyItem(q, now + 6 * 60_000)).toBe(false);
    expect(verifyItem({ ...q, v: "original" }, now)).toBe(false);
  });
});

describe("the gallery in the app", () => {
  it("staff reach the Albums page (it checks the media team); churches and offices don't", () => {
    for (const r of ["director", "school_admin", "teacher", "nurse", "accountant", "cashier", "transport"] as const) expect(canAccess(r, "gallery")).toBe(true);
    expect(canAccess("super_admin", "gallery")).toBe(false);
    expect(canAccessAs("director", "gallery", "church")).toBe(false);
    expect(canAccessAs("director", "gallery", "organisation")).toBe(false);
    expect(areaForPath("/gallery/abc")).toBe("gallery");
  });
  it("the menu item needs the feature and the media team", () => {
    const item = navFor("teacher").find((i) => i.href === "/gallery");
    expect(item?.feature).toBe("gallery");
    expect(item?.galleryOnly).toBe(true);
  });
  it("a Premium school feature, backed up nightly", () => {
    expect(FEATURE_PLAN.gallery).toBe("premium");
    expect(SCHOOL_FEATURES).toContain("gallery");
    const names = BACKUP_TABLES.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["gallery_settings", "gallery_team", "gallery_albums", "gallery_items", "gallery_tags", "gallery_reports"]));
    expect(names.indexOf("gallery_albums")).toBeLessThan(names.indexOf("gallery_items"));
    expect(names.indexOf("gallery_items")).toBeLessThan(names.indexOf("gallery_tags"));
  });
});
