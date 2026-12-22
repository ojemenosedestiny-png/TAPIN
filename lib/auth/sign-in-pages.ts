/**
 * A school's sign-in pages, one for each group of people (school addresses only): /director, /staff, /teacher.
 * Parents keep their phone sign-in (/parent/login). Each page signs in only the people of its group at that school.
 */
import type { Role, Title } from "@/lib/auth/roles";

export const SIGN_IN_GROUPS = ["director", "staff", "teacher"] as const;
export type SignInGroup = (typeof SIGN_IN_GROUPS)[number];

export function isSignInGroup(v: unknown): v is SignInGroup {
  return typeof v === "string" && (SIGN_IN_GROUPS as readonly string[]).includes(v);
}

/** The sign-in page this device used last at this address ("parent" and "student" too), so the address opens on it. */
export const LAST_SIGN_IN_COOKIE = "tapin_sign_in";
export const LAST_SIGN_IN_OPTIONS = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", maxAge: 400 * 24 * 60 * 60 };
export type RememberedPage = SignInGroup | "parent" | "student";
export function isRememberedPage(v: unknown): v is RememberedPage {
  return v === "parent" || v === "student" || isSignInGroup(v);
}
export const PAGE_PATH: Record<RememberedPage, string> = { director: "/director", staff: "/staff", teacher: "/teacher", parent: "/parent/login", student: "/student" };

/** Which page a role signs in on. A Principal is a school admin who uses the Director's page. */
export function groupOf(role: Role, title?: Title | null): SignInGroup | null {
  if (role === "director" || (role === "school_admin" && title === "principal")) return "director";
  if (role === "teacher") return "teacher";
  if (role === "school_admin" || role === "nurse" || role === "accountant" || role === "cashier" || role === "transport") return "staff";
  return null; // TapIn's own staff sign in at /login
}

export const GROUP_TEXT: Record<SignInGroup, { heading: string; name: string; who: string; button: string; hint: string }> = {
  director: { heading: "Director sign-in", name: "Director", who: "the Director and Principal", button: "Director and Principal", hint: "Runs the school" },
  staff: { heading: "Staff sign-in", name: "staff", who: "school staff", button: "Staff", hint: "Office, accounts, nurse, transport and tuck shop" },
  teacher: { heading: "Teacher sign-in", name: "teacher", who: "teachers", button: "Teachers", hint: "Class teachers and heads of department" },
};

/** "This sign-in is for teachers. Use the staff sign-in instead." */
export function wrongPage(here: SignInGroup, theirs: SignInGroup): string {
  return `This sign-in is for ${GROUP_TEXT[here].who}. Use the ${GROUP_TEXT[theirs].name} sign-in instead.`;
}

/** Someone with several roles on this page lands in the one they were using, else the one that sees most. */
const ORDER: readonly Role[] = ["director", "school_admin", "accountant", "transport", "cashier", "nurse", "teacher"];
export function pickRole<T extends { role: Role }>(list: readonly T[], current?: Role | null): T | null {
  return list.find((m) => m.role === current) ?? [...list].sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role))[0] ?? null;
}
