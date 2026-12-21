/** A school's own web address: emerald.tapinsafe.app. Plain module, used by proxy.ts and in tests. */
import { SITE_URL } from "./site";

/** Set by proxy.ts for pages and actions; anything a browser sends under this name is thrown away. */
export const SCHOOL_HEADER = "x-tapin-school";
/** Local development only: remembers ?school=emerald. */
export const DEV_SCHOOL_COOKIE = "tapin_dev_school";

export const ROOT_DOMAIN = new URL(SITE_URL).hostname.replace(/^www\./, "");

/** TapIn's own addresses, never a school's (the same list is in the schools_slug_ok check). */
export const RESERVED_SLUGS = [
  "www", "app", "api", "admin", "super", "platform", "portal", "login", "auth", "mail", "email", "smtp", "ftp", "help", "support", "status",
  "blog", "docs", "dev", "test", "staging", "preview", "cdn", "static", "assets", "tapin", "tapinsafe", "kiosk", "till", "pay", "billing",
];

export const isSlug = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 3 && v.length <= 32 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && !RESERVED_SLUGS.includes(v);

export const schoolAddress = (slug: string) => `${slug}.${ROOT_DOMAIN}`;

/**
 * Which school an address belongs to: null for TapIn's own address (and Vercel's), the first part of the name otherwise.
 * It may not be a real school: the caller checks. Local development also understands emerald.localhost.
 */
export function slugFromHost(host: string | null | undefined, dev = false): string | null {
  const name = (host ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const suffix = [`.${ROOT_DOMAIN}`, ...(dev ? [".localhost"] : [])].find((s) => name.endsWith(s));
  if (!suffix) return null;
  const sub = name.slice(0, -suffix.length);
  return sub === "www" ? null : sub;
}
