/** The parent's 5-minute view links for the media gallery (server only). */
import { createHmac, timingSafeEqual } from "node:crypto";
import { VIEW_LINK_MS, type Variant } from "@/lib/gallery";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VARIANTS: readonly Variant[] = ["thumb", "full", "download"];

function key(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return `gallery-view:${k}`;
}
const mac = (payload: string) => createHmac("sha256", key()).update(payload).digest("base64url");

/** A link to one item, for one guardian, working for five minutes. */
export function signItem(itemId: string, guardianId: string, variant: Variant, now = Date.now()): string {
  const e = now + VIEW_LINK_MS;
  return `/api/gallery/view?i=${itemId}&g=${guardianId}&v=${variant}&e=${e}&sig=${mac(`${itemId}.${guardianId}.${variant}.${e}`)}`;
}

export function verifyItem(q: { i: string; g: string; v: string; e: string; sig: string }, now = Date.now()): q is { i: string; g: string; v: Variant; e: string; sig: string } {
  const e = Number(q.e);
  if (!Number.isFinite(e) || e < now || e > now + VIEW_LINK_MS + 60_000) return false;
  if (![q.i, q.g].every((v) => UUID.test(v)) || !VARIANTS.includes(q.v as Variant)) return false;
  const want = Buffer.from(mac(`${q.i}.${q.g}.${q.v}.${e}`));
  const got = Buffer.from(q.sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

