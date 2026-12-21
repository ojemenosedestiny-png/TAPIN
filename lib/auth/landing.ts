/**
 * The school and role someone chose by signing in on a page, kept only until their two-step code is in
 * (app/auth/mfa/actions.ts), so a password alone never changes which role is active.
 */
export const LANDING_COOKIE = "tapin_landing";
export const LANDING_OPTIONS = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge: 10 * 60 };
