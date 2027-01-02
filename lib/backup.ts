/**
 * Nightly backup: each table as gzip'd NDJSON in the private "backups" bucket, plus a manifest.
 * Order matters: a restore inserts in this order so foreign keys resolve.
 *
 * Core records (schools, people, cards, settings, billing) are copied in full. The big, fast-growing logs
 * (attendance, taps, messages, …) only for their last few days (`recent`), so the job stays quick at
 * 100+ schools; their full history is in Supabase's own daily backups (Pro plan).
 */
export type BackupTable = { name: string; order: string; recent?: { column: string; days: number } };
export const BACKUP_TABLES: readonly BackupTable[] = [
  { name: "schools", order: "id" },
  { name: "users", order: "id" },
  { name: "classes", order: "id" },
  { name: "families", order: "id" }, // before the children and parents who belong to it
  { name: "students", order: "id" },
  { name: "guardians", order: "id" },
  { name: "student_guardians", order: "student_id" },
  { name: "staff", order: "id" },
  { name: "school_members", order: "user_id" }, // after staff, which they point at
  { name: "staff_pins", order: "staff_id" },
  { name: "cards", order: "id" },
  { name: "vendors", order: "id" },
  { name: "products", order: "id" },
  { name: "classrooms", order: "id" }, // before devices: a board or reader may be in one
  { name: "devices", order: "id" },
  { name: "alert_settings", order: "school_id" },
  { name: "school_calendar", order: "date" },
  { name: "attendance", order: "id", recent: { column: "date", days: 3 } },
  { name: "excusals", order: "id" },
  { name: "tap_events", order: "id", recent: { column: "tapped_at", days: 2 } },
  { name: "sms_logs", order: "id", recent: { column: "created_at", days: 2 } },
  { name: "notifications", order: "id", recent: { column: "created_at", days: 30 } },
  { name: "owner_alert_settings", order: "id" },
  { name: "owner_incidents", order: "id", recent: { column: "opened_at", days: 30 } },
  { name: "app_errors", order: "id", recent: { column: "last_seen", days: 30 } },
  { name: "agent_jobs", order: "id" },
  { name: "whatsapp_problems", order: "code" },
  { name: "audit_logs", order: "id", recent: { column: "created_at", days: 30 } },
  // Added since the first backup. Left out on purpose: rate_limits, report_links, portal_deliveries and whatsapp_pending
  // (short-lived), and portal_links (it holds the portal's key: re-enter it after a restore). Also sign_in_locks and
  // sign_in_codes (minutes-long sign-in security, never worth restoring), and sign_in_backup_codes (after a restore,
  // people make a new set).
  { name: "platform_settings", order: "id" },
  { name: "demo_requests", order: "id" },
  { name: "orders", order: "id" },
  { name: "invoices", order: "id" },
  { name: "school_orders", order: "id" },
  { name: "invoice_payments", order: "id" },
  { name: "parent_payments", order: "id" },
  { name: "early_releases", order: "id" },
  { name: "early_pickup_requests", order: "id" },
  { name: "subjects", order: "id" },
  { name: "lesson_settings", order: "school_id" },
  { name: "teacher_assignments", order: "id" },
  // The scheme of work (files in the lesson-resources bucket are not in the backup). Before lessons,
  // which point at the week they taught.
  { name: "academic_terms", order: "starts_on" },
  { name: "schemes", order: "created_at" },
  { name: "scheme_weeks", order: "updated_at" },
  { name: "scheme_resources", order: "created_at" },
  // The timetable (lessons point at its slots).
  { name: "periods", order: "id" },
  { name: "timetable_slots", order: "id" },
  // Uploaded timetables, schemes of work and other documents (the files in school-documents are not in the backup).
  { name: "class_documents", order: "created_at" },
  { name: "lessons", order: "id", recent: { column: "date", days: 30 } },
  { name: "board_state", order: "classroom_id" },
  { name: "missed_lessons", order: "id", recent: { column: "date", days: 30 } },
  // The daily quiz: the question bank in full; quizzes and answers for the lessons kept above.
  { name: "quiz_settings", order: "school_id" },
  { name: "quiz_questions", order: "id" },
  { name: "quizzes", order: "id", recent: { column: "released_at", days: 29 } },
  { name: "quiz_recipients", order: "quiz_id", recent: { column: "added_at", days: 28 } },
  { name: "quiz_attempts", order: "id", recent: { column: "submitted_at", days: 28 } },
  { name: "quiz_answers", order: "attempt_id", recent: { column: "answered_at", days: 28 } },
  { name: "quiz_skips", order: "id", recent: { column: "recorded_at", days: 29 } },
  // The parent portal: announcements and conversations with parents, in full.
  { name: "announcements", order: "id" },
  { name: "parent_threads", order: "id" },
  { name: "parent_messages", order: "id" },
  { name: "assignments", order: "id" },
  { name: "assignment_submissions", order: "id" },
  { name: "assignment_files", order: "id" },
  // Results and CBT, in full.
  { name: "result_settings", order: "school_id" },
  { name: "result_classes", order: "id" },
  { name: "result_sheets", order: "id" },
  { name: "result_scores", order: "id" },
  { name: "result_reports", order: "id" },
  { name: "cbt_tests", order: "id" },
  { name: "cbt_questions", order: "id" },
  { name: "cbt_sittings", order: "id" },
  { name: "cbt_answers", order: "sitting_id" },
  // Payroll and expenses, in full (payslip links are short-lived and left out; bank numbers stay encrypted).
  { name: "payroll_settings", order: "school_id" },
  { name: "pay_components", order: "id" },
  { name: "staff_pay", order: "staff_id" },
  { name: "payroll_runs", order: "id" },
  { name: "payroll_lines", order: "id" },
  { name: "expenses", order: "id" },
  // Transport: buses, routes and stops, children per bus, trips and their taps.
  { name: "transport_settings", order: "school_id" },
  { name: "buses", order: "id" },
  { name: "bus_routes", order: "id" },
  { name: "bus_stops", order: "id" },
  { name: "student_transport", order: "student_id" },
  { name: "bus_trips", order: "id" },
  { name: "bus_taps", order: "id" },
  { name: "pickup_people", order: "id" },
  { name: "pickup_people_students", order: "person_id" },
  { name: "pickup_codes", order: "id" },
  { name: "pickup_code_students", order: "code_id" },
  { name: "pickup_events", order: "id", recent: { column: "at", days: 30 } },
  { name: "handovers", order: "id", recent: { column: "date", days: 7 } },
  { name: "emergency_settings", order: "school_id" },
  { name: "emergencies", order: "id" },
  { name: "emergency_people", order: "id" },
  { name: "whatsapp_messages", order: "id", recent: { column: "created_at", days: 2 } },
  { name: "price_items", order: "id" },
  { name: "subscription_plans", order: "id" },
  { name: "subscriptions", order: "school_id" },
  { name: "quotes", order: "id" },
  { name: "price_history", order: "id" },
  { name: "packages", order: "key" },
  { name: "modules", order: "key" }, // before features, which point at them
  { name: "features", order: "key" },
  { name: "school_features", order: "school_id" },
  { name: "school_modules", order: "school_id" },
  { name: "photo_snap_settings", order: "school_id" },
  { name: "spending_rules", order: "student_id" },
  // Money: kept in full, always. Restored through restore_ledger_rows (the server can't write them directly).
  { name: "wallets", order: "id" },
  { name: "ledger_transactions", order: "id" },
  { name: "ledger_entries", order: "id" },
  { name: "wallet_settings", order: "school_id" },
  { name: "topups", order: "id" },
  { name: "sales", order: "id" },
  { name: "sale_items", order: "id" },
  // Payouts (after the ledger and the people they pay). Account numbers stay encrypted in the backup.
  { name: "bank_accounts", order: "id" },
  { name: "payouts", order: "id" },
  { name: "reconciliations", order: "id" },
  { name: "absence_replies", order: "id" },
  { name: "class_taps", order: "id" },
  { name: "missing_alerts", order: "id" },
  { name: "pattern_alerts", order: "id" },
  { name: "teacher_notes", order: "id" },
  { name: "fee_terms", order: "id" },
  { name: "fee_items", order: "id" },
  { name: "fee_discounts", order: "id" },
  { name: "fee_bills", order: "id" },
  { name: "fee_bill_lines", order: "id" },
  { name: "fee_payments", order: "id" },
  // Admissions: settings, applications, their documents (the files stay in storage) and form-fee payments.
  { name: "admission_settings", order: "school_id" },
  { name: "admission_applications", order: "id" },
  { name: "admission_documents", order: "id" },
  { name: "admission_payments", order: "id" },
  { name: "website_settings", order: "school_id" },
  { name: "website_posts", order: "id" },
  { name: "briefing_settings", order: "school_id" },
  { name: "class_outings", order: "created_at" },
  { name: "sick_bay_visits", order: "created_at" },
  { name: "class_update_prefs", order: "updated_at" },
  { name: "lesson_notes", order: "created_at" },
  { name: "safety_people", order: "updated_at" },
  { name: "safety_settings", order: "school_id" },
  { name: "help_requests", order: "created_at" },
  { name: "incidents", order: "created_at" },
  { name: "incident_people", order: "incident_id" },
  { name: "wellbeing_flags", order: "created_at" },
  { name: "moments_settings", order: "school_id" },
  { name: "media_consents", order: "answered_at" },
  { name: "moments", order: "created_at" },
  { name: "moment_tags", order: "created_at" },
  { name: "moment_reports", order: "created_at" },
  // The media gallery (the files stay in storage). Albums before their items; the cover is a plain reference.
  { name: "gallery_settings", order: "school_id" },
  { name: "gallery_team", order: "added_at" },
  { name: "gallery_albums", order: "created_at" },
  { name: "gallery_items", order: "created_at" },
  { name: "gallery_tags", order: "created_at" },
  { name: "gallery_reports", order: "created_at" },
  { name: "safety_audit", order: "id" },
  { name: "church_settings", order: "school_id" },
  { name: "family_signups", order: "id" },
  { name: "rooms", order: "id" },
  { name: "room_leaders", order: "id" },
  { name: "services", order: "id" },
  { name: "service_sessions", order: "id" },
  { name: "church_desk_settings", order: "school_id" },
  { name: "church_alert_settings", order: "school_id" },
  { name: "church_hall_settings", order: "school_id" },
  { name: "church_followups", order: "created_at" },
  { name: "church_family_codes", order: "created_at" },
  { name: "church_workers", order: "staff_id" },
  { name: "church_worker_sessions", order: "started_at" },
  { name: "church_pickups", order: "created_at" },
  { name: "church_checkins", order: "id" },
  { name: "parent_calls", order: "created_at" },
  { name: "staff_break_settings", order: "school_id" },
  { name: "staff_breaks", order: "created_at" },
  { name: "church_audit", order: "id" },
];

/** The cut-off for a "recent only" table: a date (YYYY-MM-DD) for date columns, otherwise a timestamp. */
export function recentSince(t: BackupTable, now = new Date()): string | null {
  if (!t.recent) return null;
  const d = new Date(now.getTime() - t.recent.days * 86_400_000);
  return t.recent.column === "date" ? d.toISOString().slice(0, 10) : d.toISOString();
}

/** Columns the database calculates itself: left out when restoring. */
export const RESTORE_SKIP_COLUMNS: Record<string, string[]> = { lessons: ["duration_minutes"] };
/** Single-row-per-key tables that may already exist in the target (made by triggers or migrations): upserted. */
export const RESTORE_UPSERT: Record<string, string> = { alert_settings: "school_id", lesson_settings: "school_id", quiz_settings: "school_id", emergency_settings: "school_id", platform_settings: "id", owner_alert_settings: "id", packages: "key", modules: "key", features: "key", school_members: "user_id,school_id,role" };

export const BACKUP_BUCKET = "backups";
export const KEEP_BACKUPS = 14;

export type BackupManifest = {
  version: 1;
  created_at: string;
  tables: Record<string, number>;
  auth_users: number;
  note: string;
};

/** Which backup folders (named YYYY-MM-DD) to delete: everything but the newest `keep`. */
export function backupsToPrune(folders: string[], keep = KEEP_BACKUPS): string[] {
  return folders.filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f)).sort().reverse().slice(keep);
}

export function toNdjson(rows: unknown[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
}

/** True when the newest backup (YYYY-MM-DD) is missing or more than two days old. */
export function backupIsStale(latest: string | undefined, now = Date.now()): boolean {
  return !latest || now - Date.parse(`${latest}T23:59:59Z`) > 2 * 86_400_000;
}
