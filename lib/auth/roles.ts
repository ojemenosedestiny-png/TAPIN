export const ROLES = ["super_admin", "director", "school_admin", "teacher", "nurse", "accountant", "cashier", "transport"] as const;
export type Role = (typeof ROLES)[number];

/**
 * Job titles that ride on a role, with exactly its access: a Principal is a school admin, a Head of department a
 * teacher (school_members.title).
 */
export const TITLES = { principal: "school_admin", head_of_department: "teacher" } as const;
export type Title = keyof typeof TITLES;
export function isTitle(v: unknown): v is Title {
  return typeof v === "string" && Object.hasOwn(TITLES, v);
}

/** What the team form offers: a role, or a role with a title. */
export type Job = Role | Title;
export function jobOf(role: Role, title?: Title | null): Job {
  return title && TITLES[title] === role ? title : role;
}
export function isJob(v: unknown): v is Job {
  return isRole(v) || isTitle(v);
}
export function jobParts(job: Job): { role: Role; title: Title | null } {
  return isTitle(job) ? { role: TITLES[job], title: job } : { role: job, title: null };
}

/** Runs the school: the Director, or a school admin (an office's or a church's "Admin"). */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "director" || role === "school_admin";
}

/** What a role is called at this kind of place. */
export function roleLabel(role: Role, kind?: OrgKind | null, title?: Title | null): string {
  if (title === "principal" && role === "school_admin") return "Principal";
  if (title === "head_of_department" && role === "teacher") return "Head of department";
  if (role in OTHER_LABELS) return OTHER_LABELS[role as keyof typeof OTHER_LABELS];
  if (role === "school_admin") return kind === "organisation" || kind === "church" ? "Admin" : "School admin";
  if (role === "teacher") return kind === "church" ? "Room leader" : "Teacher";
  return role === "super_admin" ? "Super admin" : role === "director" ? "Director" : "Nurse";
}

const OTHER_LABELS = { accountant: "Accountant", cashier: "Cashier", transport: "Transport officer" } as const;

/**
 * May someone with this role give or take away `role`? Only a Director (or TapIn, from the platform page) makes or
 * changes a Director; everything else is open to school admins too.
 */
export function mayManageRole(actor: Role, role: string): boolean {
  return role === "director" ? actor === "director" || actor === "super_admin" : isAdminRole(actor) || actor === "super_admin";
}

/** The logins a school, an office or a church can have. A church's room leader is saved as "teacher". */
export function rolesFor(kind: OrgKind | null | undefined): readonly Role[] {
  return kind === "organisation" ? ["school_admin"] : kind === "church" ? ["teacher", "school_admin"] : ["teacher", "nurse", "accountant", "cashier", "transport", "school_admin", "director"];
}

/** The jobs the team form offers at this kind of place, in order. Titles are for schools only. */
export function jobsFor(kind: OrgKind | null | undefined): readonly Job[] {
  return rolesFor(kind).flatMap((r): Job[] => {
    if (kind !== "school" && kind != null) return [r];
    return r === "teacher" ? ["teacher", "head_of_department"] : r === "school_admin" ? ["school_admin", "principal"] : [r];
  });
}

export type Area =
  | "platform" // schools, school admins, platform health (super admin)
  | "today"
  | "setup"
  | "students"
  | "staff"
  | "classes"
  | "cards"
  | "devices"
  | "alerts"
  | "reports"
  | "settings"
  | "enroll"
  | "help"
  | "account"
  | "invoices"
  | "activity"
  | "lessons"
  | "scheme" // the scheme of work: admins and teachers
  | "timetable" // periods and the weekly timetable (admins)
  | "documents" // timetables, schemes of work and other documents uploaded as PDFs or pictures (admins and teachers)
  | "lesson" // lesson mode: the teacher's running lesson and its board
  | "quiz" // the daily quiz: results for admins and teachers, settings for admins
  | "messages" // parents' messages to the school (admins: all; a class teacher: their own class's)
  | "announcements" // the school's announcements to parents (admins)
  | "results" // results: score sheets (teachers), class comments (class teachers), settings and publishing (admins)
  | "tests" // computer-based tests: set by teachers and admins
  | "payroll" // salaries and payroll runs: the Director and the Accountant (school admins only if the Director allows it)
  | "expenses" // expense requests: anyone on staff asks; the Director (or the Accountant up to a limit) decides
  | "my-pay" // a staff member's own payslips
  | "teach" // the teacher portal: my timetable, classes, assignments and class reports (teachers and admins)
  | "director-report" // the Director's report: a week of teaching (the Director and school admins)
  | "my-report"
  | "pickup"
  | "emergency"
  | "orders" // a school buying more cards, wristbands or kiosks
  | "wallet" // cashless wallet: tuck shops, products and sales
  | "notes" // teacher notes waiting for approval
  | "fees" // school fees: terms, bills and payments
  | "sick-bay" // the sick bay list (school admins and the nurse)
  | "moments" // taking, tagging and sharing Moments; school admins review reports
  | "incident-report" // any teacher or admin reports an incident (it goes to the safety leads)
  | "families" // church: families, their cards and the registration poster
  | "rooms" // church: rooms by age
  | "room" // church: the children in a room now, for its leader
  | "services" // church: services and each time one is held
  | "transport" // buses, routes and stops, children per bus, and today's trips
  | "admissions" // applications from the school's public form: documents, form fee, tests and offers
  | "gallery" // albums of event photos and videos for parents (directors, admins and the media team)
  | "website" // the school's own public website: words, photos, notices and events, publishing
  | "safety"; // help requests and incidents: only the school's safety leads and principal (checked on each page)

const SCHOOL_ADMIN: readonly Area[] = ["today", "setup", "students", "staff", "lessons", "scheme", "timetable", "documents", "lesson", "quiz", "teach", "results", "tests", "director-report", "messages", "announcements", "pickup", "emergency", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "orders", "wallet", "notes", "fees", "payroll", "expenses", "my-pay", "transport", "admissions", "website", "sick-bay", "safety", "incident-report", "moments", "gallery", "families", "rooms", "room", "services"];

const ACCESS: Record<Role, readonly Area[]> = {
  // No routine access to student records.
  super_admin: ["platform", "help", "account", "invoices", "activity"],
  director: SCHOOL_ADMIN,
  school_admin: SCHOOL_ADMIN,
  teacher: ["today", "room", "students", "scheme", "documents", "lesson", "quiz", "teach", "results", "tests", "messages", "reports", "my-report", "expenses", "my-pay", "emergency", "help", "account", "safety", "incident-report", "moments", "gallery"],
  // The nurse sees the sick bay list and nothing else about the children.
  nurse: ["sick-bay", "expenses", "my-pay", "help", "account", "safety", "gallery"],
  // Fees, the tuck shop's money, payroll, expenses and TapIn's invoices. Changing the school's bank account or asking for a payout stays with admins.
  accountant: ["fees", "wallet", "payroll", "expenses", "my-pay", "invoices", "help", "account", "safety", "gallery"],
  // The tuck shop's sales and wallets (read only: the till itself is the tablet at the counter).
  cashier: ["wallet", "expenses", "my-pay", "help", "account", "safety", "gallery"],
  // Who may collect which child, and pickups today (read only), and the emergency roll call.
  transport: ["transport", "pickup", "emergency", "expenses", "my-pay", "help", "account", "safety", "gallery"],
};

export function canAccess(role: Role, area: Area): boolean {
  return ACCESS[role].includes(area);
}

/** A school, an organisation (an office or company using TapIn for staff only), or a church (children's check-in). */
export type OrgKind = "school" | "organisation" | "church";

/** What an organisation never uses: everything about pupils, classes, lessons and parents' pickup. */
export const ORG_HIDDEN: readonly Area[] = ["students", "classes", "lessons", "scheme", "timetable", "documents", "lesson", "quiz", "teach", "results", "tests", "director-report", "messages", "announcements", "pickup", "my-report", "enroll", "wallet", "notes", "fees", "payroll", "expenses", "my-pay", "transport", "admissions", "website", "sick-bay", "safety", "incident-report", "moments", "gallery"];

/** Only a church has these. */
export const CHURCH_ONLY: readonly Area[] = ["families", "rooms", "room", "services"];

/** A church sees church pages only. Its Reports page is its own (app/(dashboard)/reports/church-reports.tsx). */
export const CHURCH_HIDDEN: readonly Area[] = ORG_HIDDEN;

/** A church's "teacher" login is a room leader: their rooms and the roll call, and nothing else about families. */
export const ROOM_LEADER_AREAS: readonly Area[] = ["room", "emergency", "account"];

/** canAccess, also hiding pupil areas from organisations and churches, and church areas from everyone else. */
export function canAccessAs(role: Role, area: Area, kind: OrgKind | null | undefined): boolean {
  if (!canAccess(role, area)) return false;
  if (kind === "church" && role === "teacher") return ROOM_LEADER_AREAS.includes(area);
  if (kind === "church") return !CHURCH_HIDDEN.includes(area);
  return !CHURCH_ONLY.includes(area) && !(kind === "organisation" && ORG_HIDDEN.includes(area));
}

/**
 * What stays open while TapIn has suspended a school: keeping children safe, the person's own login, and paying TapIn.
 * (The database keeps the matching features on: features.keeps_when_suspended.)
 */
export const OPEN_WHEN_SUSPENDED: readonly Area[] = ["emergency", "pickup", "room", "safety", "incident-report", "account", "help", "invoices"];

export function isOrgKind(v: unknown): v is OrgKind {
  return v === "school" || v === "organisation" || v === "church";
}

/** Where a user lands after logging in. */
export function homePath(role: Role, kind?: OrgKind | null): string {
  if (kind === "church" && role === "teacher") return "/room";
  if (role === "accountant") return "/fees";
  if (role === "cashier") return "/wallet";
  if (role === "transport") return "/pickup";
  return role === "super_admin" ? "/platform" : role === "nurse" ? "/sick-bay" : "/today";
}

/** Maps a URL path to the dashboard area it belongs to, or null for non-protected paths. */
export function areaForPath(pathname: string): Area | null {
  const first = pathname.split("/").filter(Boolean)[0] ?? "";
  const areas: readonly string[] = [
    "platform", "today", "setup", "students", "staff", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "lessons", "scheme", "timetable", "documents", "lesson", "quiz", "teach", "results", "tests", "director-report", "messages", "announcements", "my-report", "pickup", "emergency", "orders", "wallet", "notes", "fees", "payroll", "expenses", "my-pay", "transport", "admissions", "website", "sick-bay", "safety", "incident-report", "moments", "gallery", "families", "rooms", "room", "services",
  ];
  return areas.includes(first) ? (first as Area) : null;
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/**
 * What every signed-in page reads about the user (tests/integration/church.test.ts runs the same lookup).
 * The link is named because safety_people also joins users to schools.
 */
export const PROFILE_COLUMNS = "id, email, name, role, school_id, schools!users_school_id_fkey(name, kind, status)";
