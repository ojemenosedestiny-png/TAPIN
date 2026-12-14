export const ROLES = ["super_admin", "school_admin", "teacher", "nurse"] as const;
export type Role = (typeof ROLES)[number];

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
  | "safety"; // help requests and incidents: only the school's safety leads and principal (checked on each page)

const ACCESS: Record<Role, readonly Area[]> = {
  // No routine access to student records.
  super_admin: ["platform", "help", "account", "invoices", "activity"],
  school_admin: ["today", "setup", "students", "staff", "lessons", "pickup", "emergency", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "orders", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments"],
  teacher: ["today", "students", "reports", "my-report", "emergency", "help", "account", "safety", "incident-report", "moments"],
  // The nurse sees the sick bay list and nothing else about the children.
  nurse: ["sick-bay", "help", "account", "safety"],
};

export function canAccess(role: Role, area: Area): boolean {
  return ACCESS[role].includes(area);
}

/** A school, or an organisation (an office or company using TapIn for staff only). */
export type OrgKind = "school" | "organisation";

/** What an organisation never uses: everything about pupils, classes, lessons and parents' pickup. */
export const ORG_HIDDEN: readonly Area[] = ["students", "classes", "lessons", "pickup", "my-report", "enroll", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments"];

/** canAccess, also hiding pupil areas from organisations. */
export function canAccessAs(role: Role, area: Area, kind: OrgKind | null | undefined): boolean {
  return canAccess(role, area) && !(kind === "organisation" && ORG_HIDDEN.includes(area));
}

export function isOrgKind(v: unknown): v is OrgKind {
  return v === "school" || v === "organisation";
}

/** Where a user lands after logging in. */
export function homePath(role: Role): string {
  return role === "super_admin" ? "/platform" : role === "nurse" ? "/sick-bay" : "/today";
}

/** Maps a URL path to the dashboard area it belongs to, or null for non-protected paths. */
export function areaForPath(pathname: string): Area | null {
  const first = pathname.split("/").filter(Boolean)[0] ?? "";
  const areas: readonly string[] = [
    "platform", "today", "setup", "students", "staff", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "lessons", "my-report", "pickup", "emergency", "orders", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments",
  ];
  return areas.includes(first) ? (first as Area) : null;
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
