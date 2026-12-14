import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { blurSigma, signView, tagCircle, verifyView, watermarkText, VIEW_LINK_MS } from "@/lib/moments";
import { childCopy, normalisePhoto } from "@/lib/moments-server";

process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-key-for-unit-tests";
const M = "3f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f", S = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f", G = "5f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const parse = (link: string) => Object.fromEntries(new URL(`http://x${link}`).searchParams) as { m: string; s: string; g: string; e: string; sig: string };

describe("the parent's view link", () => {
  it("works for five minutes, for that child and guardian only", () => {
    const now = 1_000_000_000_000;
    const q = parse(signView(M, S, G, now));
    expect(verifyView(q, now + 60_000)).toBe(true);
    expect(verifyView(q, now + VIEW_LINK_MS + 1)).toBe(false);
    expect(verifyView({ ...q, s: M }, now)).toBe(false);
    expect(verifyView({ ...q, g: S }, now)).toBe(false);
    expect(verifyView({ ...q, e: String(Number(q.e) + 600_000) }, now)).toBe(false);
  });
});

describe("tags and watermark", () => {
  it("places the circle on the photo", () => {
    expect(tagCircle({ x: 0.5, y: 0.25, r: 0.1 }, 1600, 1200)).toEqual({ cx: 800, cy: 300, r: 120 });
    expect(blurSigma(1600, 1200)).toBe(60);
    expect(blurSigma(300, 200)).toBe(25);
  });
  it("names the parent and the date", () => {
    expect(watermarkText("Ngozi Obi", new Date("2027-01-18T10:00:00Z"))).toBe("Ngozi · 18 Jan 2027 · TapIn");
  });
});

describe("a child's copy", () => {
  it("keeps the tagged circle exactly and blurs everything else", async () => {
    // A noisy test image: blurring changes noise a lot.
    const w = 400, h = 300;
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) % 251;
    const photo = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    const norm = await normalisePhoto(photo);
    expect([norm.width, norm.height]).toEqual([400, 300]);
    const copy = await childCopy(norm.data, w, h, { x: 0.5, y: 0.5, r: 0.2 });
    const px = async (img: Buffer, x: number, y: number) => {
      const { data } = await sharp(img).extract({ left: x - 2, top: y - 2, width: 5, height: 5 }).raw().toBuffer({ resolveWithObject: true });
      return [...data];
    };
    const diff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;
    expect(diff(await px(norm.data, 200, 150), await px(copy, 200, 150))).toBeLessThan(12); // inside: clear (JPEG noise only)
    expect(diff(await px(norm.data, 20, 20), await px(copy, 20, 20))).toBeGreaterThan(25); // outside: blurred
  });
  it("removes camera and location data", async () => {
    const photo = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#888" } }).withMetadata({ exif: { IFD0: { Copyright: "secret" } } }).jpeg().toBuffer();
    const out = await normalisePhoto(photo);
    expect((await sharp(out.data).metadata()).exif).toBeUndefined();
  });
});
