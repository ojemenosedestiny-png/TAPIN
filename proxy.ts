import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { areaForPath } from "@/lib/auth/roles";
import { DEV_SCHOOL_COOKIE, SCHOOL_HEADER, isSlug, slugFromHost } from "@/lib/school-site";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS, isIdleExpired } from "@/lib/auth/idle";
import { isStudentEmail } from "@/lib/family-invites-shared";

/** Pages that look different on a school's own address before anyone signs in: shown from app/s/[slug]/… instead. */
const SCHOOL_PAGES = ["/login", "/forgot", "/parent/login"];
/** A school's sign-in page for each group (lib/auth/sign-in-pages.ts). /staff is also the dashboard's Staff page once signed in. */
const GROUP_PAGES = ["/director", "/staff", "/teacher"];
const DEV = process.env.NODE_ENV !== "production";

const known = new Map<string, number>(); // addresses found in the last minute, so most page views don't ask again
/** Is there a school at this address? If the database can't be asked, carry on: an outage must not look like "not found". */
async function schoolExists(slug: string, ask: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<boolean> {
  if (!isSlug(slug)) return false;
  if ((known.get(slug) ?? 0) > Date.now()) return true;
  const { data, error } = await ask();
  if (error) return true;
  if (data === true) known.set(slug, Date.now() + 60_000);
  return data === true;
}

/**
 * Runs before every page request:
 *  - works out which school's address this is (emerald.tapinsafe.app) and tells the pages
 *  - refreshes the Supabase session cookie
 *  - sends logged-out visitors on dashboard pages to /login
 *  - ends sessions after 30 minutes of inactivity
 * Role checks happen again in each page/action (requireArea) — the proxy is not the only guard.
 */
export async function proxy(request: NextRequest) {
  // Which school's address is this? Never believe the header from a browser.
  request.headers.delete(SCHOOL_HEADER);
  const asked = DEV ? request.nextUrl.searchParams.get("school") : null; // ?school=emerald, on a developer's computer only
  const slug = slugFromHost(request.headers.get("x-forwarded-host") ?? request.headers.get("host"), DEV)
    ?? ((DEV && (asked ?? request.cookies.get(DEV_SCHOOL_COOKIE)?.value)) || null);
  if (slug) request.headers.set(SCHOOL_HEADER, slug);

  const page = () => {
    let res: NextResponse;
    if (slug && SCHOOL_PAGES.includes(request.nextUrl.pathname)) {
      const to = request.nextUrl.clone();
      to.pathname = `/s/${slug}${to.pathname}`;
      res = NextResponse.rewrite(to, { request });
    } else {
      res = NextResponse.next({ request });
    }
    if (asked !== null) res.cookies.set(DEV_SCHOOL_COOKIE, asked, { path: "/", httpOnly: true }); // ?school= (empty) goes back to TapIn
    return res;
  };
  let response = page();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  // Not configured yet: let the page render so the error page can explain what's missing.
  if (!url || !anonKey) return response;

  const supabase = createServerClient(
    url,
    anonKey,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = page();
          toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  const [{ data }, exists] = await Promise.all([
    supabase.auth.getUser(),
    slug ? schoolExists(slug, () => supabase.rpc("school_slug_exists", { p_slug: slug })) : true,
  ]);
  if (!exists) {
    const to = request.nextUrl.clone();
    to.pathname = "/school-not-found";
    return NextResponse.rewrite(to, { status: 404 });
  }
  const user = data.user;
  const { pathname } = request.nextUrl;
  const protectedArea = areaForPath(pathname) !== null;

  const redirectTo = (path: string, reason?: string) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = reason ? `?reason=${reason}` : "";
    const res = NextResponse.redirect(url);
    // keep any refreshed auth cookies
    response.cookies.getAll().forEach((c) => res.cookies.set(c));
    return res;
  };
  // The school versions of the sign-in pages are only reached through a school's address.
  if (pathname.startsWith("/s/")) return redirectTo("/login");
  const rewriteTo = (path: string) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    const res = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => res.cookies.set(c));
    return res;
  };
  const groupPage = GROUP_PAGES.includes(pathname);

  const isParentPage = pathname === "/parent" || (pathname.startsWith("/parent/") && pathname !== "/parent/login");
  const isStudentPage = pathname === "/my-day" || pathname.startsWith("/my-day/");
  if (!user) {
    // Students sign in on their school's address only.
    if (pathname === "/student") return slug ? rewriteTo(`/s/${slug}/student`) : redirectTo("/login");
    if (isStudentPage) return redirectTo(slug ? "/student" : "/login");
    // A school's address: its website once published (a button for each way in until then), the sign-in buttons at
    // /signin, and each group's own sign-in page.
    if (slug && pathname === "/") return rewriteTo(`/s/${slug}`);
    if (slug && pathname === "/signin") return rewriteTo(`/s/${slug}/signin`);
    if (pathname === "/signin") return redirectTo("/login");
    if (slug && groupPage) return rewriteTo(`/s/${slug}/signin${pathname}`);
    if (groupPage && pathname !== "/staff") return redirectTo("/login"); // only schools have these
    if (isParentPage) return redirectTo("/parent/login");
    if (protectedArea) return redirectTo("/login"); // "/" is the public home page
    return response;
  }
  // Parents sign in with a phone number and have no email; students have a TapIn-made address; staff a real email.
  const isStudent = isStudentEmail(user.email);
  const isParent = !isStudent && !!user.phone && !user.email;

  const now = Date.now();
  if (isIdleExpired(request.cookies.get(LAST_ACTIVE_COOKIE)?.value, now)) {
    await supabase.auth.signOut();
    const res = redirectTo(isStudent ? "/student" : isParent ? "/parent/login" : "/login", "idle");
    res.cookies.delete(LAST_ACTIVE_COOKIE);
    return res;
  }

  // Already signed in: a group's sign-in page goes to their dashboard (/staff is the Staff page itself).
  if ((groupPage && pathname !== "/staff") || pathname === "/signin") return redirectTo(isStudent ? "/my-day" : "/");

  if (isStudent) {
    // Students only ever see their own page.
    if (!isStudentPage) return redirectTo("/my-day");
  } else if (isStudentPage || pathname === "/student") {
    return redirectTo(isParent ? "/parent" : "/today");
  } else if (isParent) {
    // Parents only ever see the parent portal.
    if (pathname === "/" || pathname === "/login" || pathname === "/parent/login" || protectedArea) return redirectTo("/parent");
  } else {
    // "/" and "/login" go to the dashboard; pages send each role on to its own home (super admin → /platform).
    if (pathname === "/login" || pathname === "/") return redirectTo("/today");
    if (pathname === "/parent" || pathname.startsWith("/parent/")) return redirectTo("/today"); // staff aren't parents here
  }

  response.cookies.set(LAST_ACTIVE_COOKIE, String(now), LAST_ACTIVE_OPTIONS);
  return response;
}

export const config = {
  // Skip static files, images, the kiosk, the till, the class and bus readers, a church's hall screen and passes, and their APIs (no staff session).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|opengraph-image|manifest.webmanifest|sw.js|pwa-icon|apple-icon|icon.svg|kiosk|till|hall/|pass/|reader|bus$|board/|api/board|api/bus|api/pos|api/reader|api/tap|api/lesson|api/pickup|api/emergency|api/whatsapp|api/agent|api/kiosk|api/student-login|api/church|api/school-logo|api/voice|api/flutterwave|api/opay|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
