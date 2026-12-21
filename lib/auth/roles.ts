export const ROLES = ["super_admin", "director", "school_admin", "teacher", "nurse"] as const;
export type Role = (typeof ROLES)[number];

/** Runs the school: the Director, or a school admin (an office's or a church's "Admin"). */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "director" || role === "school_admin";
}

/** What a role is called at this kind of place. */
export function roleLabel(role: Role, kind?: OrgKind | null): string {
  if (role === "school_admin") return kind === "organisation" || kind === "church" ? "Admin" : "School admin";
  if (role === "teacher") return kind === "church" ? "Room leader" : "Teacher";
  return role === "super_admin" ? "Super admin" : role === "director" ? "Director" : "Nurse";
}

/**
 * May someone with this role give or take away `role`? Only a Director (or TapIn, from the platform page) makes or
 * changes a Director; everything else is open to school admins too.
 */
export function mayManageRole(actor: Role, role: string): boolean {
  return role === "director" ? actor === "director" || actor === "super_admin" : isAdminRole(actor) || actor === "super_admin";
}

/** The logins a school, an office or a church can have. A church's room leader is saved as "teacher". */
export function rolesFor(kind: OrgKind | null | undefined): readonly Role[] {
  return kind === "organisation" ? ["school_admin"] : kind === "church" ? ["teacher", "school_admin"] : ["teacher", "nurse", "school_admin", "director"];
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
  | "safety"; // help requests and incidents: only the school's safety leads and principal (checked on each page)

const SCHOOL_ADMIN: readonly Area[] = ["today", "setup", "students", "staff", "lessons", "pickup", "emergency", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "orders", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments", "families", "rooms", "room", "services"];

const ACCESS: Record<Role, readonly Area[]> = {
  // No routine access to student records.
  super_admin: ["platform", "help", "account", "invoices", "activity"],
  director: SCHOOL_ADMIN,
  school_admin: SCHOOL_ADMIN,
  teacher: ["today", "room", "students", "reports", "my-report", "emergency", "help", "account", "safety", "incident-report", "moments"],
  // The nurse sees the sick bay list and nothing else about the children.
  nurse: ["sick-bay", "help", "account", "safety"],
};

export function canAccess(role: Role, area: Area): boolean {
  return ACCESS[role].includes(area);
}

/** A school, an organisation (an office or company using TapIn for staff only), or a church (children's check-in). */
export type OrgKind = "school" | "organisation" | "church";

/** What an organisation never uses: everything about pupils, classes, lessons and parents' pickup. */
export const ORG_HIDDEN: readonly Area[] = ["students", "classes", "lessons", "pickup", "my-report", "enroll", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments"];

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
  return role === "super_admin" ? "/platform" : role === "nurse" ? "/sick-bay" : "/today";
}

/** Maps a URL path to the dashboard area it belongs to, or null for non-protected paths. */
export function areaForPath(pathname: string): Area | null {
  const first = pathname.split("/").filter(Boolean)[0] ?? "";
  const areas: readonly string[] = [
    "platform", "today", "setup", "students", "staff", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "lessons", "my-report", "pickup", "emergency", "orders", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments", "families", "rooms", "room", "services",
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
