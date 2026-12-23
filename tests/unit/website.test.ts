import { describe, expect, it } from "vitest";
import {
  EMPTY_CONTENT, contentSchema, eventWhen, isPhotoFile, missingForPublish, photoExt, photoFile, photoLooksRight, postSchema,
  readFigures, readGallery, readHighlights, readProgrammes, readSections, sitePhotos, sitePosts, visibleSections, type WebsitePost,
} from "@/lib/website";
import { canAccess, canAccessAs, areaForPath } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";
import { BACKUP_TABLES } from "@/lib/backup";

const S = "00000000-0000-4000-8000-000000000010";
const F = "11111111-2222-4333-8444-555555555555.jpg";
const blank = {
  hero_title: "", hero_text: "", video_url: "", highlights: [], about_title: "", about_text: "", figures: [], programmes: [],
  address: "", phone: "", email: "", hours: "", map_url: "", sections: [],
};

describe("the website's words", () => {
  it("empty fields become nothing, and empty rows are dropped", () => {
    const r = contentSchema.parse({ ...blank, highlights: [{ title: "", text: "", icon: "star" }, { title: "Safe", text: "Gate tap", icon: "shield" }] });
    expect(r.hero_title).toBeNull();
    expect(r.highlights).toEqual([{ title: "Safe", text: "Gate tap", icon: "shield" }]);
  });
  it("links must be https (no javascript: or plain http)", () => {
    expect(contentSchema.safeParse({ ...blank, map_url: "javascript:alert(1)" }).success).toBe(false);
    expect(contentSchema.safeParse({ ...blank, video_url: "http://youtube.com/x" }).success).toBe(false);
    expect(contentSchema.parse({ ...blank, map_url: "https://maps.app.goo.gl/x" }).map_url).toBe("https://maps.app.goo.gl/x");
  });
  it("phone is a Nigerian number, kept as +234", () => {
    expect(contentSchema.parse({ ...blank, phone: "0803 123 4567" }).phone).toBe("+2348031234567");
    expect(contentSchema.safeParse({ ...blank, phone: "12345" }).success).toBe(false);
  });
  it("a figure needs both its number and its label; a programme needs a name", () => {
    expect(contentSchema.safeParse({ ...blank, figures: [{ value: "25", label: "" }] }).success).toBe(false);
    expect(contentSchema.safeParse({ ...blank, programmes: [{ name: "", ages: "2–5", text: "" }] }).success).toBe(false);
    expect(contentSchema.parse({ ...blank, figures: [{ value: "", label: "" }] }).figures).toEqual([]);
  });
  it("an unknown icon falls back, an unknown section is refused", () => {
    expect(contentSchema.parse({ ...blank, highlights: [{ title: "x", text: "", icon: "skull" }] }).highlights[0].icon).toBe("star");
    expect(contentSchema.safeParse({ ...blank, sections: ["secret"] }).success).toBe(false);
  });
  it("publishing needs a headline", () => {
    expect(missingForPublish(EMPTY_CONTENT)).toHaveLength(1);
    expect(missingForPublish({ ...EMPTY_CONTENT, heroTitle: "Welcome" })).toEqual([]);
  });
  it("whatever is stored, only well-formed rows are shown", () => {
    expect(readHighlights([{ title: "A", icon: "nope" }, "x", null, { text: "no title" }])).toEqual([{ title: "A", text: "", icon: "star" }]);
    expect(readFigures([{ value: "9", label: "Clubs" }, { value: "1" }])).toEqual([{ value: "9", label: "Clubs" }]);
    expect(readProgrammes("not a list")).toEqual([]);
    expect(readGallery([{ path: `${S}/${F}`, caption: 3 }, { caption: "no path" }])).toEqual([{ path: `${S}/${F}`, caption: "" }]);
    expect(readSections(["about", "secret", "news"])).toEqual(["about", "news"]);
  });
});

describe("notices and events", () => {
  it("an event needs a date; a notice drops date, time and place", () => {
    expect(postSchema.safeParse({ kind: "event", title: "Sports", body: "", event_on: "", event_time: "", place: "", on_website: true }).success).toBe(false);
    const n = postSchema.parse({ kind: "notice", title: "Break", body: "", event_on: "2027-01-01", event_time: "09:00", place: "Hall", on_website: true });
    expect([n.event_on, n.event_time, n.place]).toEqual([null, null, null]);
    expect(postSchema.safeParse({ kind: "event", title: "x", body: "", event_on: "2027-01-01", event_time: "25:00", place: "", on_website: true }).success).toBe(false);
  });
  const post = (o: Partial<WebsitePost>): WebsitePost => ({ id: Math.random().toString(), kind: "notice", title: "t", body: null, eventOn: null, eventTime: null, place: null, onWebsite: true, createdAt: "2026-12-01T10:00:00Z", ...o });
  it("only posts marked for the website; past events drop off; soonest first", () => {
    const r = sitePosts([
      post({ title: "hidden", onWebsite: false }), post({ title: "old", createdAt: "2026-11-01T10:00:00Z" }), post({ title: "new", createdAt: "2026-12-20T10:00:00Z" }),
      post({ kind: "event", title: "past", eventOn: "2026-12-01" }), post({ kind: "event", title: "later", eventOn: "2027-02-01" }),
      post({ kind: "event", title: "today", eventOn: "2026-12-24", eventTime: "09:00" }),
    ], "2026-12-24");
    expect(r.notices.map((p) => p.title)).toEqual(["new", "old"]);
    expect(r.events.map((p) => p.title)).toEqual(["today", "later"]);
  });
  it("an event's date reads well", () => {
    expect(eventWhen("2027-02-13", "09:00")).toEqual({ day: "13", month: "Feb", weekday: "Saturday", time: "9:00 AM" });
  });
});

describe("what the page shows", () => {
  it("a section shows only when switched on and it has something in it", () => {
    const c = { ...EMPTY_CONTENT, heroTitle: "Hi", aboutText: "Story", highlights: [{ title: "A", text: "", icon: "star" as const }], sections: ["about", "programmes", "contact"] as never };
    expect(visibleSections(c, { notices: [], events: [] })).toEqual(["about"]);
  });
});

describe("website photos", () => {
  it("only photos, and the bytes must match", () => {
    expect(photoExt("image/jpeg")).toBe("jpg");
    expect(photoExt("image/svg+xml")).toBeNull();
    expect(photoLooksRight("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(photoLooksRight("image/jpeg", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });
  it("a photo's file name only from the school's own folder", () => {
    expect(photoFile(S, `${S}/${F}`)).toBe(F);
    expect(photoFile(S, `00000000-0000-4000-8000-000000000011/${F}`)).toBeNull();
    expect(photoFile(S, `${S}/../x.jpg`)).toBeNull();
    expect(isPhotoFile(F)).toBe(true);
    expect(isPhotoFile("../secret.jpg")).toBe(false);
    expect(sitePhotos({ heroPhoto: `${S}/${F}`, aboutPhoto: null, gallery: [{ path: `${S}/g.jpg`, caption: "" }] })).toEqual([`${S}/${F}`, `${S}/g.jpg`]);
  });
});

describe("the website in the app", () => {
  it("only the Director and school admin edit it", () => {
    for (const r of ["director", "school_admin"] as const) expect(canAccess(r, "website")).toBe(true);
    for (const r of ["teacher", "nurse", "accountant", "cashier", "transport", "super_admin"] as const) expect(canAccess(r, "website")).toBe(false);
    expect(canAccessAs("director", "website", "church")).toBe(false);
    expect(canAccessAs("director", "website", "organisation")).toBe(false);
    expect(areaForPath("/website/preview")).toBe("website");
  });
  it("the menu item needs the website feature", () => {
    expect(navFor("director").find((i) => i.href === "/website")?.feature).toBe("website");
    expect(navFor("teacher").some((i) => i.href === "/website")).toBe(false);
  });
  it("is a Smart School feature, and backed up", () => {
    expect(FEATURE_PLAN.website).toBe("standard");
    expect(SCHOOL_FEATURES).toContain("website");
    expect(BACKUP_TABLES.map((t) => t.name)).toEqual(expect.arrayContaining(["website_settings", "website_posts"]));
  });
});
