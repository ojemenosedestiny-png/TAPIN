// TapIn backups: list, check, download, and restore into an EMPTY Supabase project.
//
//   node --env-file=.env.local scripts/backup.mjs list
//   node --env-file=.env.local scripts/backup.mjs check 2026-11-11          (downloads and verifies counts)
//   node --env-file=.env.local scripts/backup.mjs download 2026-11-11 ./backup-2026-11-11
//   node --env-file=<target env> scripts/backup.mjs restore ./backup-2026-11-11
//
// Restore needs the migrations already applied to the target project, and refuses to run if the
// target already has any school (it never overwrites). Logins are recreated with their original
// ids and emails but no password: everyone uses "Forgot password?" afterwards.
import { createClient } from "@supabase/supabase-js";
import { gunzipSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

// Same order as BACKUP_TABLES in lib/backup.ts (a unit test keeps them in step).
const TABLES = ["schools", "users", "classes", "families", "students", "guardians", "student_guardians", "staff", "school_members", "staff_pins", "cards", "vendors", "products", "classrooms", "devices",
  "alert_settings", "school_calendar", "attendance", "excusals", "tap_events", "sms_logs", "notifications", "owner_alert_settings", "owner_incidents", "app_errors", "agent_jobs", "whatsapp_problems", "audit_logs",
  "platform_settings", "demo_requests", "orders", "invoices", "school_orders", "invoice_payments", "parent_payments", "early_releases", "early_pickup_requests", "subjects", "lesson_settings",
  "teacher_assignments", "academic_terms", "schemes", "scheme_weeks", "scheme_resources", "periods", "timetable_slots", "class_documents", "lessons", "board_state", "missed_lessons", "quiz_settings", "quiz_questions", "quizzes", "quiz_recipients", "quiz_attempts", "quiz_answers", "quiz_skips", "announcements", "parent_threads", "parent_messages", "assignments", "assignment_submissions", "assignment_files", "result_settings", "result_classes", "result_sheets", "result_scores", "result_reports", "cbt_tests", "cbt_questions", "cbt_sittings", "cbt_answers", "payroll_settings", "pay_components", "staff_pay", "payroll_runs", "payroll_lines", "expenses", "transport_settings", "buses", "bus_routes", "bus_stops", "student_transport", "bus_trips", "bus_taps", "pickup_people", "pickup_people_students", "pickup_codes", "pickup_code_students", "pickup_events", "handovers",
  "emergency_settings", "emergencies", "emergency_people", "whatsapp_messages",
  "price_items", "subscription_plans", "subscriptions", "quotes", "price_history",
  "packages", "modules", "features", "school_features", "school_modules", "photo_snap_settings",
  "spending_rules", "wallets", "ledger_transactions", "ledger_entries", "wallet_settings", "topups", "sales", "sale_items",
  "bank_accounts", "payouts", "reconciliations", "absence_replies", "class_taps", "missing_alerts", "pattern_alerts", "teacher_notes",
  "fee_terms", "fee_items", "fee_discounts", "fee_bills", "fee_bill_lines", "fee_payments", "admission_settings", "admission_applications", "admission_documents", "admission_payments", "website_settings", "website_posts", "briefing_settings", "class_outings", "sick_bay_visits", "class_update_prefs", "lesson_notes", "safety_people", "safety_settings", "help_requests", "incidents", "incident_people", "wellbeing_flags", "moments_settings", "media_consents", "moments", "moment_tags", "moment_reports", "gallery_settings", "gallery_team", "gallery_albums", "gallery_items", "gallery_tags", "gallery_reports", "safety_audit", "church_settings", "family_signups", "rooms", "room_leaders", "services", "service_sessions", "church_desk_settings", "church_alert_settings", "church_hall_settings", "church_followups", "church_family_codes", "church_workers", "church_worker_sessions", "church_pickups", "church_checkins", "parent_calls", "staff_break_settings", "staff_breaks", "church_audit"];
// Columns the database calculates itself, and tables whose row may already exist in the target.
const SKIP_COLUMNS = { lessons: ["duration_minutes"] };
const UPSERT = { alert_settings: "school_id", lesson_settings: "school_id", quiz_settings: "school_id", emergency_settings: "school_id", platform_settings: "id", owner_alert_settings: "id", packages: "key", modules: "key", features: "key", school_members: "user_id,school_id,role" };
// Identity columns that must be inserted with their original values.
const IDENTITY = new Set(["tap_events", "notifications", "owner_incidents", "app_errors", "agent_jobs", "audit_logs", "price_history"]);
// Wallet ledger tables: the server can't write them directly; they go through restore_ledger_rows.
const LEDGER = new Set(["wallets", "ledger_transactions", "ledger_entries"]);

const [cmd, arg1, arg2] = process.argv.slice(2);
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (use --env-file)."); process.exit(1); }
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const bucket = db.storage.from("backups");

const parse = (buf) => gunzipSync(buf).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

async function fetchBackup(day) {
  const files = {};
  const { data: m, error } = await bucket.download(`${day}/manifest.json`);
  if (error) throw new Error(`No backup for ${day}: ${error.message}`);
  const manifest = JSON.parse(await m.text());
  for (const name of [...TABLES, "auth_users"]) {
    // Older backups were made before some tables existed: only fetch what the manifest lists.
    if (name !== "auth_users" && !(name in manifest.tables)) continue;
    const { data, error: e } = await bucket.download(`${day}/${name}.ndjson.gz`);
    if (e) throw new Error(`Missing ${name}: ${e.message}`);
    files[name] = Buffer.from(await data.arrayBuffer());
  }
  return { manifest, files };
}

function verify(manifest, files) {
  let ok = true;
  for (const name of TABLES) {
    if (!files[name]) { console.log(`--  ${name.padEnd(18)} not in this older backup`); continue; }
    const rows = parse(files[name]).length;
    const expected = manifest.tables[name];
    const good = rows === expected;
    ok &&= good;
    console.log(`${good ? "ok " : "BAD"} ${name.padEnd(18)} ${String(rows).padStart(8)} rows${good ? "" : ` (manifest says ${expected})`}`);
  }
  const users = parse(files.auth_users).length;
  console.log(`${users === manifest.auth_users ? "ok " : "BAD"} ${"auth_users".padEnd(18)} ${String(users).padStart(8)} logins`);
  return ok && users === manifest.auth_users;
}

if (cmd === "list") {
  const { data, error } = await bucket.list("", { limit: 1000, sortBy: { column: "name", order: "desc" } });
  if (error) { console.error(error.message); process.exit(1); }
  for (const f of data ?? []) console.log(f.name);
  if (!data?.length) console.log("(no backups yet)");
} else if (cmd === "check" && arg1) {
  const { manifest, files } = await fetchBackup(arg1);
  console.log(`Backup ${arg1}, made ${manifest.created_at}`);
  process.exit(verify(manifest, files) ? 0 : 1);
} else if (cmd === "download" && arg1 && arg2) {
  const { manifest, files } = await fetchBackup(arg1);
  if (!verify(manifest, files)) { console.error("Backup failed its check; not saved."); process.exit(1); }
  mkdirSync(arg2, { recursive: true });
  writeFileSync(join(arg2, "manifest.json"), JSON.stringify(manifest, null, 2));
  for (const [name, buf] of Object.entries(files)) writeFileSync(join(arg2, `${name}.ndjson.gz`), buf);
  console.log(`Saved to ${arg2}`);
} else if (cmd === "restore" && arg1) {
  if (!existsSync(join(arg1, "manifest.json"))) { console.error(`${arg1} is not a downloaded backup folder.`); process.exit(1); }
  const { count } = await db.from("schools").select("id", { count: "exact", head: true });
  if (count) { console.error(`Refusing: the target project already has ${count} school(s). Restore only into an empty project.`); process.exit(1); }
  const read = (name) => parse(readFileSync(join(arg1, `${name}.ndjson.gz`)));

  console.log("Recreating logins…");
  for (const u of read("auth_users")) {
    const { error } = await db.auth.admin.createUser({ id: u.id, email: u.email, email_confirm: true, password: randomBytes(24).toString("base64url") + "aA1" });
    if (error && !/already/i.test(error.message)) { console.error(`login ${u.email}: ${error.message}`); process.exit(1); }
  }
  // A login can point at a staff profile (users.staff_id), but logins are restored before staff:
  // insert them without it, then set it once staff exist.
  const staffLinks = [];
  const tapIds = new Set(); // taps in this backup: older ones aren't (the backup keeps the last few days of taps)
  for (const name of TABLES) {
    if (!existsSync(join(arg1, `${name}.ndjson.gz`))) { console.log(`skipped  ${name.padEnd(18)} (not in this backup)`); continue; }
    let rows = read(name);
    // A new project starts with ₦0 seed rows for items and plans: replace them with the backup's own.
    if (name === "price_items" || name === "subscription_plans") { const { error } = await db.from(name).delete().not("id", "is", null); if (error) { console.error(`${name}: ${error.message}`); process.exit(1); } }
    // Restoring prices fires the history triggers; drop those rows, then load the real history.
    if (name === "price_history") { const { error } = await db.from("price_history").delete().gte("id", 0); if (error) { console.error(`price_history: ${error.message}`); process.exit(1); } }
    const skip = [...(SKIP_COLUMNS[name] ?? []), ...(name === "users" ? ["staff_id"] : [])];
    if (name === "users") for (const r of rows) if (r.staff_id) staffLinks.push({ id: r.id, staff_id: r.staff_id });
    if (skip.length) rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !skip.includes(k))));
    if (name === "tap_events") for (const r of rows) tapIds.add(r.id);
    // Lessons and handovers may point at a tap older than the backup's window: keep the record, drop the link.
    if (name === "lessons") rows = rows.map((r) => (r.start_tap_id != null && !tapIds.has(r.start_tap_id) ? { ...r, start_tap_id: null } : r));
    if (name === "handovers") rows = rows.map((r) => ({
      ...r,
      child_tap_id: r.child_tap_id != null && !tapIds.has(r.child_tap_id) ? null : r.child_tap_id,
      person_tap_id: r.person_tap_id != null && !tapIds.has(r.person_tap_id) ? null : r.person_tap_id,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      // New schools get default settings from triggers; the backup's own settings replace them.
      const q = UPSERT[name] ? db.from(name).upsert(chunk, { onConflict: UPSERT[name] }) : db.from(name).insert(chunk);
      const { error } = LEDGER.has(name) ? await db.rpc("restore_ledger_rows", { p_table: name, p_rows: chunk })
        : IDENTITY.has(name) ? await db.rpc("restore_identity_rows", { p_table: name, p_rows: chunk }) : await q;
      if (error) { console.error(`${name}: ${error.message}`); process.exit(1); }
    }
    console.log(`restored ${name.padEnd(18)} ${rows.length}`);
    if (name === "staff" && staffLinks.length) {
      for (const l of staffLinks) {
        const { error } = await db.from("users").update({ staff_id: l.staff_id }).eq("id", l.id);
        if (error) { console.error(`users.staff_id: ${error.message}`); process.exit(1); }
      }
      console.log(`relinked ${"logins to staff".padEnd(18)} ${staffLinks.length}`);
    }
  }
  const { data: books, error: auditError } = await db.rpc("ledger_audit", { p_school: null });
  if (auditError) console.error(`wallet check: ${auditError.message}`);
  else if (Number(books.ledger_sum_kobo) || Number(books.unbalanced) || Number(books.wallet_mismatches)) {
    console.error(`WALLET BOOKS DO NOT ADD UP after restore: ${JSON.stringify(books)}`); process.exit(1);
  } else console.log(`wallet books check out (${books.wallets} wallets)`);
  console.log("The school portal key is not in backups: paste it again in Settings → School portal.");
  console.log("Done. Everyone must now use \"Forgot password?\" to set a password. Photos are not part of the backup.");
} else {
  console.log("Usage: list | check <day> | download <day> <folder> | restore <folder>");
  process.exit(1);
}
