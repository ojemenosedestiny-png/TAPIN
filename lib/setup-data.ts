import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChurchSetupCounts, OrgSetupCounts, SetupCounts } from "@/lib/setup";

/** Counts for the getting-started checklist. Runs as the school admin (RLS keeps it to their school). */
export async function loadSetupCounts(db: SupabaseClient): Promise<SetupCounts> {
  const head = { count: "exact" as const, head: true };
  const n = (r: { count: number | null }) => r.count ?? 0;
  const [settings, holidays, classes, teachers, students, consented, photos, cards, verified, kiosks, testAlert] = await Promise.all([
    db.from("audit_logs").select("id", head).eq("action", "school.update"),
    db.from("school_calendar").select("date", head),
    db.from("classes").select("id", head),
    db.from("school_members").select("user_id", head).eq("role", "teacher"),
    db.from("students").select("id", head).eq("status", "active"),
    db.from("students").select("id", head).eq("status", "active").not("consent_at", "is", null),
    db.from("students").select("id", head).eq("status", "active").not("consent_at", "is", null).not("photo_url", "is", null),
    db.from("student_overview").select("id", head).eq("status", "active").eq("card_status", "active"),
    db.from("student_overview").select("id", head).eq("status", "active").eq("card_state", "verified"),
    db.from("devices").select("id", head).is("revoked_at", null),
    db.from("audit_logs").select("id", head).eq("action", "alerts.test"),
  ]);
  return {
    settingsSaved: n(settings) > 0,
    holidays: n(holidays),
    classes: n(classes),
    teachers: n(teachers),
    students: n(students),
    consented: n(consented),
    photos: n(photos),
    cards: n(cards),
    verified: n(verified),
    kiosks: n(kiosks),
    testAlert: n(testAlert) > 0,
  };
}

/** Counts for an organisation's checklist (staff only). */
export async function loadOrgSetupCounts(db: SupabaseClient): Promise<OrgSetupCounts> {
  const head = { count: "exact" as const, head: true };
  const n = (r: { count: number | null }) => r.count ?? 0;
  const [settings, holidays, staff, photos, cards, kiosks, security] = await Promise.all([
    db.from("audit_logs").select("id", head).eq("action", "school.update"),
    db.from("school_calendar").select("date", head),
    db.from("staff").select("id", head).eq("status", "active"),
    db.from("staff").select("id", head).eq("status", "active").not("photo_url", "is", null),
    db.from("cards").select("id", head).eq("holder_type", "staff").eq("status", "active"),
    db.from("devices").select("id", head).is("revoked_at", null),
    db.from("audit_logs").select("id", head).eq("action", "school.staff_security"),
  ]);
  return { settingsSaved: n(settings) > 0, holidays: n(holidays), staff: n(staff), staffPhotos: n(photos), staffCards: n(cards), kiosks: n(kiosks), securitySaved: n(security) > 0 };
}

/** Counts for a church's checklist. */
export async function loadChurchSetupCounts(db: SupabaseClient): Promise<ChurchSetupCounts> {
  const head = { count: "exact" as const, head: true };
  const n = (r: { count: number | null }) => r.count ?? 0;
  const [rooms, services, families, parents, cards, poster, kiosks] = await Promise.all([
    db.from("rooms").select("id", head),
    db.from("services").select("id", head).eq("active", true),
    db.from("families").select("id", head),
    db.from("guardians").select("id", head).not("family_id", "is", null),
    db.from("pickup_people").select("id", head).not("guardian_id", "is", null).not("card_uid", "is", null),
    db.from("church_settings").select("school_id", head),
    db.from("devices").select("id", head).is("revoked_at", null),
  ]);
  return { rooms: n(rooms), services: n(services), families: n(families), parents: n(parents), familyCards: n(cards), poster: n(poster) > 0, kiosks: n(kiosks) };
}
