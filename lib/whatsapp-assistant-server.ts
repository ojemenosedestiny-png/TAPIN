import type { SupabaseClient } from "@supabase/supabase-js";
import { normaliseNgPhone } from "@/lib/phone";
import { friendlyTime, localDate } from "@/lib/time";
import { naira } from "@/lib/pricing";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { schoolHas } from "@/lib/plans";
import { hashPickupCode, joinNames, newPickupCode } from "@/lib/pickup";
import { messagingApi, sendWhatsAppText } from "@/lib/termii";
import {
  DIDNT_UNDERSTAND, NOT_REGISTERED, absenceLabel, churchMenuText, churchPointer, clean, dayOffset, hidePins, isPinRequest, menuText, parseCommand, parseTimeOfDay, pickChildren,
  staffMenuText, staffPinText, termStart, whichChildQuestion, type Command,
} from "@/lib/whatsapp-assistant";
import { hashPin } from "@/lib/emergency";
import { newStaffPin } from "@/lib/staff-security";
import { balanceLine, howMuchQuestion, parseTopupAmount, topupAmountProblem, topupLinkText, whichOneChildQuestion } from "@/lib/topups";
import { startTopup, topupLimits, walletBalances, type TopupDeps } from "@/lib/topups-server";
import { isAll, isYes, payoutProblem, withdrawAmountQuestion, withdrawConfirmText, withdrawRequestedText } from "@/lib/payouts";
import { requestWithdrawal } from "@/lib/payouts-server";
import { latestBills } from "@/lib/fees-server";
import { feeStatusLine, payUrl } from "@/lib/fees";
import { freezeWallets, unfreezeWallets } from "@/lib/pos-server";
import { PARENT_VOICE, NOTE_HELP, typedNote } from "@/lib/teacher-notes";
import { handleTeacherNote, type NoteAi } from "@/lib/teacher-notes-server";
import { classUpdatePreference, classUpdateReply } from "@/lib/class-updates";
import { setClassUpdates } from "@/lib/class-updates-server";
import { loadTimelines, timelineOn } from "@/lib/timeline-server";
import { daySummary } from "@/lib/timeline";
import { isCallReply } from "@/lib/safety";
import { requestIncidentCall } from "@/lib/incidents-server";
import { ownerCommandReply } from "@/lib/agent-jobs-server";
import { chaseExcusalReason, chaseNeedsNote, chaseReason, chaseReplyText, wrapupPreference, wrapupPreferenceReply, type ChaseReason, type WrapupPreference } from "@/lib/absence-chase";

type Db = SupabaseClient;
type Child = { id: string; first: string; added: string; full: string; schoolId: string; school: string; tz: string; fee: number | null; className: string | null; guardianId: string; church?: boolean };

/** How long the assistant remembers a question it asked ("Which child?"). */
export const PENDING_MS = 10 * 60_000;
/** Top-up links a parent may ask for by WhatsApp in a day. */
export const TOPUP_LINKS_PER_DAY = 10;
/** Pickup codes a parent may ask for by WhatsApp in a day. */
export const CODES_PER_DAY = 3;
/** New check-in PINs a staff member may ask for by WhatsApp in a day. */
export const STAFF_PINS_PER_DAY = 3;

type StaffMember = { id: string; name: string; first: string; schoolId: string; school: string; tz: string; pinRequired: boolean };

/** Active staff with this phone number (the one on their staff record), in any school. */
async function staffFor(db: Db, phone: string): Promise<StaffMember[]> {
  const { data } = await db.from("staff").select("id, name, school_id, status, schools(name, timezone, staff_pin_required)").eq("phone", phone);
  return (data ?? []).flatMap((s) => {
    const sc = s.schools as unknown as { name: string; timezone: string; staff_pin_required: boolean | null } | null;
    if (!sc || s.status !== "active") return [];
    return [{ id: s.id as string, name: s.name as string, first: (s.name as string).split(" ")[0]!, schoolId: s.school_id as string, school: sc.name, tz: sc.timezone, pinRequired: !!sc.staff_pin_required }];
  });
}

/**
 * A staff member asked for a new kiosk PIN. Anyone with their phone (and so their WhatsApp) may: the card is still
 * needed at the kiosk. The old PIN stops working, a lockout is lifted, and the school admin is told.
 */
async function issueStaffPin(db: Db, phone: string, staff: StaffMember[], now: Date): Promise<string> {
  if (!(await checkRateLimitShared(`wa-staffpin:${phone}`, { max: STAFF_PINS_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok) {
    return `You've asked for ${STAFF_PINS_PER_DAY} new PINs today, the most allowed. Please ask the school admin.`;
  }
  const replies: string[] = [];
  for (const s of staff) {
    if (!s.pinRequired) { replies.push(`${s.school} doesn't ask for a PIN at the kiosk right now, so you don't need one. Just tap your card.`); continue; }
    const pin = newStaffPin();
    const { error } = await db.from("staff_pins").upsert(
      { staff_id: s.id, school_id: s.schoolId, pin_hash: hashPin(pin), failures: 0, locked_until: null, set_at: now.toISOString() }, { onConflict: "staff_id" });
    if (error) { console.error("whatsapp staff pin", error); replies.push(`Sorry, I couldn't make a new PIN for ${s.school} just now. Please try again in a minute.`); continue; }
    await db.from("audit_logs").insert({ school_id: s.schoolId, actor_id: null, action: "staff.pin_whatsapp", entity: "staff", entity_id: s.id, details: { name: s.name } })
      .then(({ error: e }) => e && console.error("staff pin audit", e));
    await db.from("notifications").insert({
      school_id: s.schoolId, kind: "staff_pin", dedupe_key: `staff-pin-wa:${s.id}:${now.toISOString()}`,
      message: `${s.name} got a new check-in PIN by WhatsApp at ${friendlyTime(now, s.tz)}. If they didn't ask for it, remove their PIN on the Staff page.`,
    }).then(({ error: e }) => e && console.error("staff pin notice", e));
    replies.push(staffPinText({ first: s.first, school: s.school, pin }));
  }
  return replies.join("\n\n");
}

/** The parent's children, found only through the phone number the school has for them. */
async function childrenFor(db: Db, phone: string): Promise<{ guardianIds: string[]; parentName: string | null; parentFull: string | null; kids: Child[]; former: Child[] }> {
  // The assistant answers about school. A church's families aren't school parents, even with the same number.
  const { data: guardians } = await db.from("guardians").select("id, name, school_id, schools!inner(kind)").eq("phone", phone).neq("schools.kind", "church");
  const guardianIds = (guardians ?? []).map((g) => g.id as string);
  if (!guardianIds.length) return { guardianIds, parentName: null, parentFull: null, kids: [], former: [] };
  const { data: links } = await db.from("student_guardians")
    .select("guardian_id, students(id, first_name, last_name, status, school_id, created_at, classes(name), schools(name, timezone, parent_fee))").in("guardian_id", guardianIds);
  const kids = new Map<string, Child>();
  // Children who have left the school: only for withdrawing what's left in their wallet.
  const former = new Map<string, Child>();
  for (const l of links ?? []) {
    const s = l.students as unknown as { id: string; created_at: string; first_name: string; last_name: string; status: string; school_id: string; classes: { name: string } | null; schools: { name: string; timezone: string; parent_fee: number | null } | null } | null;
    if (!s || !s.schools) continue;
    (s.status === "active" ? kids : former).set(s.id, {
      id: s.id, added: localDate(new Date(s.created_at), s.schools.timezone), first: s.first_name, full: `${s.first_name} ${s.last_name}`, schoolId: s.school_id, school: s.schools.name, tz: s.schools.timezone,
      fee: s.schools.parent_fee, className: s.classes?.name ?? null, guardianId: l.guardian_id as string,
    });
  }
  const full = (guardians?.[0]?.name as string | undefined) ?? null;
  return {
    guardianIds, parentName: full?.split(" ")[0] ?? null, parentFull: full, kids: [...kids.values()].sort((a, b) => a.first.localeCompare(b.first)),
    former: [...former.values()].filter((f) => !kids.has(f.id)).sort((a, b) => a.first.localeCompare(b.first)),
  };
}

/** The parent's children at a church with check-in switched on: only for one-day pickup codes. */
async function churchKidsFor(db: Db, phone: string): Promise<{ parentFull: string | null; kids: Child[] }> {
  const { data: guardians } = await db.from("guardians")
    .select("id, name, schools!inner(id, name, timezone, kind), student_guardians(students(id, first_name, last_name, status, created_at))").eq("phone", phone).eq("schools.kind", "church");
  const kids = new Map<string, Child>();
  for (const g of guardians ?? []) {
    const church = g.schools as unknown as { id: string; name: string; timezone: string };
    if (!(await schoolHas(db, church.id, "church_checkin"))) continue;
    for (const l of g.student_guardians as unknown as { students: { id: string; first_name: string; last_name: string; status: string; created_at: string } | null }[]) {
      const s = l.students;
      if (s?.status !== "active") continue;
      kids.set(s.id, {
        id: s.id, added: s.created_at.slice(0, 10), first: s.first_name, full: `${s.first_name} ${s.last_name}`, schoolId: church.id, school: church.name, tz: church.timezone,
        fee: null, className: null, guardianId: g.id as string, church: true,
      });
    }
  }
  return { parentFull: (guardians?.[0]?.name as string | undefined) ?? null, kids: [...kids.values()].sort((a, b) => a.first.localeCompare(b.first)) };
}

/** A parent answering the message a church sends its first-timers: kept for the welcome team, or STOP. Null when there's nothing they could be answering. */
async function followupReply(db: Db, phone: string, text: string, now: Date): Promise<string | null> {
  const stop = wrapupPreference(text) === "off";
  const { data: church, error } = await db.rpc("church_followup_reply", { p_phone: phone, p_text: text.replace(/\s+/g, " ").trim().slice(0, 500), p_stop: stop, p_now: now.toISOString() });
  if (error) console.error("church follow-up reply", error.code);
  if (!church) return null;
  return stop
    ? `Done. ${church} won't send you these messages again. You'll still get your pickup code when your children are checked in.`
    : `Thank you. I've passed your message to the welcome team at ${church}.`;
}

/** A church's "Which child?" question, kept apart from a school's. */
const CHURCH_ASK = "__church__";
const askingChurch = (p: Pending | null) => p?.intent === "code" && p.data.text === CHURCH_ASK;
/** "church" on its own: a parent at a school and a church asking for the church's chat. */
const CHURCH_WORD = /^(the )?church\b[\s:,.-]*/;
const isChurchRequest = (text: string) => CHURCH_WORD.test(clean(text));

/** The church side of the chat: the one thing a parent can ask for is a one-day code. A school's chat never shows church children. */
async function churchAnswer(db: Db, phone: string, rawText: string, parentFull: string | null, kids: Child[], now: Date, alsoSchool = false): Promise<HandleResult> {
  // "church 6" is "6" asked of the church.
  const text = isChurchRequest(rawText) ? clean(rawText).replace(CHURCH_WORD, "") : rawText;
  const done = (reply: string, command: HandleResult["command"]): HandleResult => ({ reply: reply.slice(0, 1500), command, schoolId: kids[0]!.schoolId, guardianId: kids[0]!.guardianId });
  if (!(await checkRateLimitShared(`wa-parent:${phone}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { ...done("", "limited"), reply: null };
  const asking = askingChurch(await getPending(db, phone, now));
  const command = text.trim() ? parseCommand(text) : null;
  // An answer to the Monday follow-up goes to the welcome team. Asking for a code still gets a code.
  const followed = asking || command === "code" ? null : await followupReply(db, phone, text, now);
  if (followed) return done(followed, "church_reply");
  // "2" answers "Which child?"; "6" asks for a code (and answers it only when there are six children to choose from).
  const chosen = asking ? pickChildren(text, kids, true) : command === "code" ? pickChildren(text, kids) : null;
  if (chosen) {
    await clearPending(db, phone);
    return done(await issueCode(db, phone, parentFull, chosen, now), "code");
  }
  if (asking || command === "code") {
    await setPending(db, phone, { intent: "code", data: { text: CHURCH_ASK } }, now);
    return done(whichChildQuestion(kids, WHAT.code), "code");
  }
  return done(churchMenuText(parentFull?.split(" ")[0] ?? null, [...new Set(kids.map((k) => k.school))], alsoSchool), "menu");
}

const dateIn = (now: Date, tz: string, offsetDays = 0) => localDate(new Date(now.getTime() + offsetDays * 86_400_000), tz);
const nice = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

async function attendanceToday(db: Db, kids: Child[], now: Date): Promise<string> {
  const lines: string[] = [];
  for (const k of kids) {
    const { data: a } = await db.from("attendance").select("sign_in_at, sign_out_at, picked_up_by").eq("holder_type", "student").eq("holder_id", k.id).eq("date", dateIn(now, k.tz)).maybeSingle();
    if (!a?.sign_in_at) lines.push(`${k.first}: not signed in yet today.`);
    else lines.push(`${k.first}: in at ${friendlyTime(a.sign_in_at, k.tz)}${a.sign_out_at ? `, out at ${friendlyTime(a.sign_out_at, k.tz)}${a.picked_up_by ? ` with ${a.picked_up_by}` : ""}` : ", still in school"}.`);
  }
  return lines.join("\n");
}

/** Absences this term: school days with no sign-in, not counting holidays or days the school excused. */
async function absences(db: Db, kids: Child[], now: Date): Promise<string> {
  const lines: string[] = [];
  for (const k of kids) {
    const today = dateIn(now, k.tz);
    // From the start of term, or from when the child was added to TapIn if later (no record before that).
    const term = termStart(today);
    const from = k.added > term ? k.added : term;
    const [{ data: att }, { data: hol }, { data: exc }] = await Promise.all([
      db.from("attendance").select("date").eq("holder_type", "student").eq("holder_id", k.id).gte("date", from).lte("date", today).not("sign_in_at", "is", null),
      db.from("school_calendar").select("date").eq("school_id", k.schoolId).eq("is_holiday", true).gte("date", from).lte("date", today),
      db.from("excusals").select("date").eq("student_id", k.id).gte("date", from).lte("date", today),
    ]);
    const present = new Set((att ?? []).map((r) => r.date as string));
    const off = new Set((hol ?? []).map((r) => r.date as string));
    const excused = new Set((exc ?? []).map((r) => r.date as string));
    const missed: string[] = [];
    let excusedCount = 0;
    for (let d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) < today; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || off.has(iso) || present.has(iso)) continue;
      if (excused.has(iso)) excusedCount++;
      else missed.push(iso);
    }
    const since = `since ${nice(from)}`;
    const ex = excusedCount ? ` Excused: ${excusedCount}.` : "";
    lines.push(missed.length
      ? `${k.first}: ${missed.length} day${missed.length === 1 ? "" : "s"} absent ${since} (${missed.slice(-5).map(nice).join(", ")}${missed.length > 5 ? " and earlier" : ""}).${ex}`
      : `${k.first}: no unexplained absences ${since}.${ex}`);
  }
  return lines.join("\n");
}

async function pickupToday(db: Db, kids: Child[], now: Date): Promise<string> {
  const lines: string[] = [];
  for (const k of kids) {
    const { data: a } = await db.from("attendance").select("sign_out_at, picked_up_by").eq("holder_type", "student").eq("holder_id", k.id).eq("date", dateIn(now, k.tz)).maybeSingle();
    if (a?.picked_up_by && a.sign_out_at) lines.push(`${k.first} was picked up by ${a.picked_up_by} at ${friendlyTime(a.sign_out_at, k.tz)}.`);
    else if (a?.sign_out_at) lines.push(`${k.first} signed out at ${friendlyTime(a.sign_out_at, k.tz)}.`);
    else lines.push(`${k.first} has not been collected yet today.`);
  }
  return lines.join("\n");
}

async function guardiansFor(db: Db, kids: Child[]): Promise<string> {
  const { data } = await db.from("pickup_people_students").select("student_id, pickup_people(name, relationship, status)").in("student_id", kids.map((k) => k.id));
  const lines = kids.map((k) => {
    const people = (data ?? []).filter((r) => r.student_id === k.id)
      .map((r) => r.pickup_people as unknown as { name: string; relationship: string | null; status: string } | null)
      .filter((p): p is { name: string; relationship: string | null; status: string } => !!p && p.status === "active")
      .map((p) => (p.relationship ? `${p.name} (${p.relationship})` : p.name));
    return `${k.first}: ${people.length ? people.join(", ") : "only parents on record. Add people in the TapIn parent portal."}`;
  });
  return `Who can collect:\n${lines.join("\n")}`;
}

async function fees(db: Db, kids: Child[]): Promise<string> {
  const lines: string[] = [];
  // School fees billed through TapIn, with the link to pay any amount.
  const bills = await latestBills(db, kids.map((k) => k.id));
  for (const k of kids) {
    const b = bills.get(k.id);
    if (b) lines.push(feeStatusLine({ first: k.first, term: b.term, totalKobo: b.totalKobo, paidKobo: b.paidKobo, dueOn: b.dueOn, url: payUrl(b.code), cancelled: b.status === "cancelled" }));
  }
  // TapIn's own parent fee, where a school charges one.
  for (const k of kids) {
    if (!k.fee) { if (!bills.has(k.id)) lines.push(`${k.first}: no fees to show. For school fees, please contact the school office.`); continue; }
    const { data } = await db.from("parent_payments").select("amount, paid_at").eq("student_id", k.id).eq("status", "paid").order("paid_at", { ascending: false }).limit(1).maybeSingle();
    lines.push(data?.paid_at
      ? `${k.first}: last paid ${naira(Number(data.amount))} on ${new Date(data.paid_at).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })}.`
      : `${k.first}: TapIn fee ${naira(k.fee)}, not paid yet. Pay on the school's TapIn pricing page.`);
  }
  return lines.join("\n");
}

// ------------------------------------------------------------------ requests that change something

/** A one-day pickup code per school, for the chosen children only, today only, one use. */
async function issueCode(db: Db, phone: string, parentFull: string | null, kids: Child[], now: Date): Promise<string> {
  if (!(await checkRateLimitShared(`wa-code:${phone}`, { max: CODES_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok) {
    return `You've asked for ${CODES_PER_DAY} pickup codes today, the most allowed. Please call the ${kids.every((k) => k.church) ? "church" : "school"} if you need another.`;
  }
  const bySchool = new Map<string, Child[]>();
  for (const k of kids) bySchool.set(k.schoolId, [...(bySchool.get(k.schoolId) ?? []), k]);
  const lines: string[] = [];
  for (const [schoolId, group] of bySchool) {
    const tz = group[0]!.tz;
    let made: { id: string; code: string } | null = null;
    for (let i = 0; i < 5 && !made; i++) {
      const code = newPickupCode();
      const { data, error } = await db.from("pickup_codes").insert({
        school_id: schoolId, code_hash: hashPickupCode(schoolId, code), person_name: `Code from ${parentFull ?? "a parent"}`.slice(0, 120),
        valid_date: dateIn(now, tz), created_by_guardian_id: group[0]!.guardianId, source: "whatsapp",
      }).select("id").single();
      if (data) made = { id: data.id as string, code };
      else if (error?.code !== "23505") { console.error("whatsapp code", error); break; }
    }
    if (!made) return `Sorry, I couldn't make a code just now. Please try again in a minute, or call the ${group[0]!.church ? "church" : "school"}.`;
    await db.from("pickup_code_students").insert(group.map((k) => ({ code_id: made.id, student_id: k.id, school_id: schoolId })));
    const names = joinNames(group.map((k) => k.first));
    lines.push(`Pickup code for ${names} today: *${made.code.slice(0, 3)} ${made.code.slice(3)}*`);
  }
  return [...lines, "",
    ...(kids.some((k) => k.church) ? ["Give it to the person collecting. At the children's church pickup desk, the worker types it in."] : []),
    ...(kids.some((k) => !k.church) ? ["Give it to the person collecting. At the gate they type the code on the kiosk, then each child taps their card and the staff check."] : []),
    "It works once, today only. Never share it with anyone else."].join("\n");
}

/** The parent says a child won't be in: an excused absence, so no absent alert goes out. */
async function reportAbsent(db: Db, kids: Child[], text: string, now: Date): Promise<string> {
  const offset = dayOffset(text);
  const label = absenceLabel(text);
  const when = offset ? "tomorrow" : "today";
  const lines: string[] = [];
  for (const k of kids) {
    const date = dateIn(now, k.tz, offset);
    if (!offset) {
      const { data: a } = await db.from("attendance").select("sign_in_at").eq("holder_type", "student").eq("holder_id", k.id).eq("date", date).maybeSingle();
      if (a?.sign_in_at) { lines.push(`${k.first} already signed in today at ${friendlyTime(a.sign_in_at, k.tz)}, so I haven't marked them absent. Please call the school.`); continue; }
    }
    const reason = `${label} (parent, by WhatsApp): ${text.replace(/\s+/g, " ").trim()}`.slice(0, 200);
    const { error } = await db.from("excusals").insert({ school_id: k.schoolId, student_id: k.id, date, reason, guardian_id: k.guardianId, source: "whatsapp" });
    if (!offset && (!error || error.code === "23505")) {
      const why: ChaseReason = label === "Sick" ? "sick" : label === "Travelling" ? "travelling" : "other";
      await closeChase(db, k, date, why, text.replace(/\s+/g, " ").trim().slice(0, 300), now);
    }
    if (error?.code === "23505") lines.push(`${k.first} is already marked absent ${when}.`);
    else if (error) { console.error("whatsapp absence", error); lines.push(`Sorry, I couldn't record ${k.first}'s absence. Please call the school.`); }
    else lines.push(`${k.first} is marked absent ${when}${label === "Absent" ? "" : ` (${label.toLowerCase()})`}. The school won't send an absence alert.`);
  }
  if (label === "Sick" && lines.some((l) => l.includes("is marked absent"))) lines.push("We hope they feel better soon.");
  return lines.join("\n");
}

/** "I'm collecting Ada at 12": a request the school approves on its dashboard. */
async function requestEarly(db: Db, parentFull: string | null, kids: Child[], time: string, text: string, now: Date): Promise<string> {
  const lines: string[] = [];
  const shown = friendlyTime(new Date(`2026-01-01T${time}:00Z`), "UTC");
  for (const k of kids) {
    const date = dateIn(now, k.tz);
    const note = text.replace(/\s+/g, " ").trim().slice(0, 300);
    const { error } = await db.from("early_pickup_requests").upsert(
      { school_id: k.schoolId, student_id: k.id, guardian_id: k.guardianId, date, at_time: time, note, source: "whatsapp", status: "pending", handled_by: null, handled_at: null },
      { onConflict: "student_id,date" },
    );
    if (error) { console.error("whatsapp early pickup", error); lines.push(`Sorry, I couldn't send ${k.first}'s request. Please call the school.`); continue; }
    await db.from("notifications").insert({
      school_id: k.schoolId, kind: "early_pickup",
      message: `${parentFull ?? "A parent"} will collect ${k.full}${k.className ? ` (${k.className})` : ""} early today at ${shown} (by WhatsApp).`,
      dedupe_key: `early:${k.id}:${date}:${time}`,
    }).then(({ error: e }) => e && e.code !== "23505" && console.error("early notice", e));
    lines.push(`${k.first}: I've told the school you'll collect them at ${shown} today.`);
  }
  if (lines.some((l) => l.includes("I've told the school"))) lines.push("Please tap your card, or bring your pickup code, at the gate.");
  return lines.join("\n");
}

/** Each child's wallet balance. */
async function balances(db: Db, kids: Child[]): Promise<string> {
  const b = await walletBalances(db, kids.map((k) => k.id));
  return ["Wallet balance:", ...kids.map((k) => balanceLine(k.first, b.get(k.id)?.balanceKobo ?? 0, b.get(k.id)?.frozen))].join("\n");
}

/** A Flutterwave link to add money to one child's wallet. An amount outside the school's limits asks again. */
async function topupLink(db: Db, phone: string, parentFull: string | null, kid: Child, amountKobo: number, deps: TopupDeps, now: Date): Promise<string> {
  const limits = await topupLimits(db, kid.schoolId);
  const problem = topupAmountProblem(amountKobo, limits);
  if (problem) {
    await setPending(db, phone, { intent: "topup_amount", data: { kids: [kid.id] } }, now);
    return `${problem} ${howMuchQuestion(kid.first, limits)}`;
  }
  if (!(await checkRateLimitShared(`wa-topup:${phone}`, { max: TOPUP_LINKS_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok) {
    return `You've asked for ${TOPUP_LINKS_PER_DAY} top-up links today, the most allowed. Please try again tomorrow.`;
  }
  const r = await startTopup(db, {
    schoolId: kid.schoolId, studentId: kid.id, first: kid.first, guardianId: kid.guardianId, payerName: parentFull, phone, amountKobo,
  }, deps);
  return r.ok ? topupLinkText({ first: kid.first, amountKobo, url: r.url, feeKobo: r.feeKobo }) : r.error;
}

/** LOST: the cards can't buy anything until FOUND (or the school unfreezes them). The school is told. */
async function lostCards(db: Db, parentFull: string | null, kids: Child[], now: Date): Promise<string> {
  const done = await freezeWallets(db, kids);
  const frozen = done.filter((d) => d.ok).map((d) => d.first);
  for (const k of kids.filter((k) => frozen.includes(k.first))) {
    await db.from("notifications").insert({
      school_id: k.schoolId, kind: "wallet", dedupe_key: `lost:${k.id}:${now.toISOString().slice(0, 13)}`,
      message: `${parentFull ?? "A parent"} reported ${k.full}'s card lost (by WhatsApp). It can't buy anything until they reply FOUND or you unfreeze it.`,
    }).then(({ error }) => error && error.code !== "23505" && console.error("lost notice", error));
  }
  if (!frozen.length) return "Sorry, I couldn't freeze the card just now. Please call the school.";
  return [
    `Done. ${joinNames(frozen)}'s card is frozen: it can't buy anything at the tuck shop. The school gate still works.`,
    "If you find it, reply FOUND. If it's really lost, ask the school office for a new card.",
  ].join("\n");
}

async function foundCards(db: Db, kids: Child[]): Promise<string> {
  const done = await unfreezeWallets(db, kids);
  const back = done.filter((d) => d.ok).map((d) => d.first);
  return back.length ? `${joinNames(back)}'s card works at the tuck shop again.` : "Sorry, I couldn't unfreeze the card. Please call the school.";
}

// ------------------------------------------------------------------ absence chase and wrap-up

/** Children whose parent was asked "Is Ada coming to school today?" this morning and hasn't answered yet. */
async function openChases(db: Db, kids: Child[], now: Date): Promise<Child[]> {
  if (!kids.length) return [];
  const { data } = await db.from("absence_replies").select("student_id, date").in("student_id", kids.map((k) => k.id)).in("status", ["asked", "no_reply"]);
  return kids.filter((k) => (data ?? []).some((r) => r.student_id === k.id && r.date === dateIn(now, k.tz)));
}

async function closeChase(db: Db, k: Child, date: string, reason: ChaseReason, note: string | null, now: Date) {
  const { error } = await db.from("absence_replies")
    .update({ status: "answered", reason, note, guardian_id: k.guardianId, answered_at: now.toISOString() })
    .eq("student_id", k.id).eq("date", date).in("status", ["asked", "no_reply"]);
  if (error) console.error("absence chase reply", error);
  return !error;
}

/** A reply to the absence check: logged for the class teacher, and an excused day unless the child is just late. */
async function answerChase(db: Db, phone: string, kids: Child[], reason: ChaseReason, text: string, now: Date): Promise<string> {
  const note = chaseNeedsNote(text) ? null : text.replace(/\s+/g, " ").trim().slice(0, 300);
  const lines: string[] = [];
  const answered: Child[] = [];
  for (const k of kids) {
    const date = dateIn(now, k.tz);
    const { data: a } = await db.from("attendance").select("sign_in_at").eq("holder_type", "student").eq("holder_id", k.id).eq("date", date).maybeSingle();
    if (a?.sign_in_at) {
      await db.from("absence_replies").update({ status: "arrived" }).eq("student_id", k.id).eq("date", date).in("status", ["asked", "no_reply"]);
      lines.push(`${k.first} signed in at ${friendlyTime(a.sign_in_at, k.tz)}, so all is well.`);
      continue;
    }
    if (!(await closeChase(db, k, date, reason, note, now))) { lines.push(`Sorry, I couldn't pass on ${k.first}'s reply. Please call the school.`); continue; }
    const excuse = chaseExcusalReason(reason, note);
    if (excuse) {
      const { error } = await db.from("excusals").insert({ school_id: k.schoolId, student_id: k.id, date, reason: excuse, guardian_id: k.guardianId, source: "whatsapp" });
      if (error && error.code !== "23505") console.error("absence chase excusal", error);
    }
    answered.push(k);
  }
  if (answered.length) {
    const askWhy = reason === "other" && !note;
    if (askWhy) await setPending(db, phone, { intent: "chase_note", data: { kids: answered.map((k) => k.id) } }, now);
    lines.unshift(chaseReplyText(answered.map((k) => k.first), reason, askWhy));
  }
  return lines.join("\n");
}

/** "4 Other", then the reason in the next message. */
async function chaseNote(db: Db, phone: string, kids: Child[], text: string, now: Date): Promise<string> {
  await clearPending(db, phone);
  const note = text.replace(/\s+/g, " ").trim().slice(0, 300);
  for (const k of kids) {
    const date = dateIn(now, k.tz);
    await db.from("absence_replies").update({ note }).eq("student_id", k.id).eq("date", date).eq("status", "answered").eq("reason", "other");
    await db.from("excusals").update({ reason: chaseExcusalReason("other", note) }).eq("student_id", k.id).eq("date", date).like("reason", "Other (parent replied%");
  }
  return "Thank you. I've passed that on to the school.";
}

async function setWrapup(db: Db, guardianIds: string[], p: WrapupPreference): Promise<string> {
  const { error } = await db.from("guardians").update({ wrapup: p }).in("id", guardianIds);
  if (error) { console.error("wrap-up preference", error); return "Sorry, I couldn't change that just now. Please try again in a minute."; }
  return wrapupPreferenceReply(p);
}

// ------------------------------------------------------------------ the conversation

type Pending = { intent: "code" | "absent" | "early" | "early_time" | "topup" | "topup_amount" | "lost" | "found" | "withdraw" | "withdraw_amount" | "withdraw_confirm" | "chase_note" | "teacher_note"; data: { text?: string; time?: string; kids?: string[]; amount?: number; source?: "voice" | "text" } };

async function getPending(db: Db, phone: string, now: Date): Promise<Pending | null> {
  const { data } = await db.from("whatsapp_pending").select("intent, data, expires_at").eq("phone", phone).maybeSingle();
  if (!data || new Date(data.expires_at).getTime() <= now.getTime()) return null;
  return { intent: data.intent as Pending["intent"], data: (data.data ?? {}) as Pending["data"] };
}
async function setPending(db: Db, phone: string, p: Pending, now: Date) {
  await db.from("whatsapp_pending").upsert({ phone, intent: p.intent, data: p.data, expires_at: new Date(now.getTime() + PENDING_MS).toISOString() }, { onConflict: "phone" });
}
async function clearPending(db: Db, phone: string) {
  await db.from("whatsapp_pending").delete().eq("phone", phone);
}

const WHAT: Record<"code" | "absent" | "early" | "topup" | "lost" | "found" | "withdraw", string> = { withdraw: "do you want to withdraw from", topup: "is the top-up for", lost: "lost their card", found: "found their card", code: "is the pickup code for", absent: "will be absent", early: "are you collecting early" };

/** The parent's bank account at this child's school, and what the child can withdraw. */
async function withdrawInfo(db: Db, kid: Child) {
  const [{ data: bank }, balances, { data: settings }] = await Promise.all([
    db.from("bank_accounts").select("bank_name, account_last4, account_name").eq("guardian_id", kid.guardianId).eq("status", "active").maybeSingle(),
    walletBalances(db, [kid.id]),
    db.from("wallet_settings").select("withdrawal_fee_kobo").eq("school_id", kid.schoolId).maybeSingle(),
  ]);
  return { bank, availableKobo: Math.max(balances.get(kid.id)?.balanceKobo ?? 0, 0), feeKobo: Number(settings?.withdrawal_fee_kobo ?? 0) };
}

const ADD_BANK_FIRST = "To withdraw, first add your bank account in the parent portal: https://www.tapinsafe.app/parent (sign in with this phone number). Then reply WITHDRAW again.";

/** Ask how much, or go straight to the YES check when the amount (or ALL) came with the message. */
async function withdrawStep(db: Db, phone: string, kid: Child, text: string | null, now: Date): Promise<string> {
  const info = await withdrawInfo(db, kid);
  if (!info.bank) { await clearPending(db, phone); return ADD_BANK_FIRST; }
  if (info.availableKobo <= 0) { await clearPending(db, phone); return `${kid.first}'s wallet has no money to withdraw.`; }
  const all = text !== null && isAll(text);
  const amount = all ? null : text !== null ? parseTopupAmount(text) : null;
  if (!all && !amount) {
    await setPending(db, phone, { intent: "withdraw_amount", data: { kids: [kid.id] } }, now);
    return withdrawAmountQuestion(kid.first, info.availableKobo);
  }
  if (amount && amount > info.availableKobo) {
    await setPending(db, phone, { intent: "withdraw_amount", data: { kids: [kid.id] } }, now);
    return `That's more than ${kid.first} has. ${withdrawAmountQuestion(kid.first, info.availableKobo)}`;
  }
  await setPending(db, phone, { intent: "withdraw_confirm", data: { kids: [kid.id], amount: amount ?? 0 } }, now);
  return withdrawConfirmText({ first: kid.first, amountKobo: amount, availableKobo: info.availableKobo, feeKobo: info.feeKobo, bank: info.bank.bank_name, last4: info.bank.account_last4, accountName: info.bank.account_name });
}

async function withdrawConfirmed(db: Db, phone: string, parentFull: string | null, kid: Child, amountKobo: number | null): Promise<string> {
  await clearPending(db, phone);
  const r = await requestWithdrawal(db, { studentId: kid.id, guardianId: kid.guardianId, amountKobo, parentName: parentFull });
  if (!r.ok) return payoutProblem(r.reason, kid.first);
  return withdrawRequestedText({ first: kid.first, netKobo: Number(r.net_kobo), bank: String(r.bank_name), last4: String(r.account_last4) });
}

export type HandleResult = { reply: string | null; command: Command | "chase" | "wrapup" | "staff_pin" | "staff_menu" | "teacher_note" | "church_reply" | "voice" | "unknown" | "unregistered" | "limited" | "owner"; schoolId: string | null; guardianId: string | null };

/** Works out the reply to one message, and records what the parent asked for (codes, absences, early pickups). */
/** A voice note (from Meta), and the AI services for teacher notes (swapped in tests). */
export type AnswerExtra = { audio?: { id: string; mime: string }; notes?: NoteAi };

export async function answer(db: Db, rawPhone: string, text: string, now = new Date(), deps: TopupDeps = {}, extra: AnswerExtra = {}): Promise<HandleResult> {
  const phone = normaliseNgPhone(rawPhone.startsWith("+") ? rawPhone : `+${rawPhone}`) ?? normaliseNgPhone(rawPhone);
  if (!phone) return { reply: null, command: "unregistered", schoolId: null, guardianId: null };
  const [{ guardianIds, parentName, parentFull, kids, former }, allStaff] = await Promise.all([childrenFor(db, phone), staffFor(db, phone)]);
  const church = await churchKidsFor(db, phone);

  // Staff (some are parents too): "PIN" gets a new kiosk check-in PIN. A staff member who isn't a parent gets the staff menu.
  const staffAllowed = await Promise.all([...new Set(allStaff.map((s) => s.schoolId))].map(async (id) => [id, await schoolHas(db, id, "whatsapp_assistant")] as const));
  const staff = allStaff.filter((s) => staffAllowed.find(([id]) => id === s.schoolId)?.[1]);
  // Teacher notes: any voice note from staff, a message starting "Note", or the answer to our "Which child?" question.
  if (staff.length && !isPinRequest(text)) {
    const pend = await getPending(db, phone, now);
    const notePending = pend?.intent === "teacher_note" ? pend : null;
    const typed = typedNote(text);
    if (extra.audio || typed || notePending) {
      const withNotes = (await Promise.all(staff.map(async (s) => [s, await schoolHas(db, s.schoolId, "teacher_notes")] as const))).find(([, on]) => on)?.[0] ?? staff[0]!;
      if (!(await checkRateLimitShared(`wa-parent:${phone}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { reply: null, command: "limited", schoolId: withNotes.schoolId, guardianId: null };
      const reply = await handleTeacherNote(db, phone, withNotes, {
        audio: extra.audio, text: typed ?? text,
        earlier: notePending?.data.text ? { transcript: notePending.data.text, source: notePending.data.source ?? "text" } : undefined,
      }, now, extra.notes);
      return { reply: reply.slice(0, 1500), command: "teacher_note", schoolId: withNotes.schoolId, guardianId: null };
    }
  }
  // The church has its own chat: a parent at both reaches it by replying CHURCH, and stays in it while answering "Which child?".
  if (church.kids.length && !isPinRequest(text) && !extra.audio
    && (isChurchRequest(text) || (askingChurch(await getPending(db, phone, now)) && !(kids.length && parseCommand(text) === "menu"))
      || (!kids.length && (!staff.length || parseCommand(text) === "code")))) {
    return churchAnswer(db, phone, text, church.parentFull, church.kids, now, kids.length > 0);
  }
  if (staff.length && (isPinRequest(text) || !kids.length)) {
    const schoolId = staff[0]!.schoolId;
    if (!(await checkRateLimitShared(`wa-parent:${phone}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { reply: null, command: "limited", schoolId, guardianId: null };
    if (isPinRequest(text)) return { reply: (await issueStaffPin(db, phone, staff, now)).slice(0, 1500), command: "staff_pin", schoolId, guardianId: guardianIds[0] ?? null };
    const notesOn = (await Promise.all(staff.map((s) => schoolHas(db, s.schoolId, "teacher_notes")))).some(Boolean);
    return { reply: notesOn ? `${staffMenuText(staff[0]!.first)}

${NOTE_HELP}` : staffMenuText(staff[0]!.first), command: "staff_menu", schoolId, guardianId: null };
  }

  if (!kids.length) {
    // One "not registered" reply per number per day, so the assistant can't be used to spam.
    const ok = (await checkRateLimitShared(`wa-unknown:${phone}`, { max: 1, windowMs: 24 * 60 * 60_000 })).ok;
    return { reply: ok ? NOT_REGISTERED : null, command: "unregistered", schoolId: null, guardianId: null };
  }
  const schoolId = kids[0]!.schoolId;
  const guardianId = guardianIds[0] ?? null;
  if (!(await checkRateLimitShared(`wa-parent:${phone}`, { max: 20, windowMs: 60 * 60_000 })).ok) {
    return { reply: null, command: "limited", schoolId, guardianId };
  }
  // The assistant follows each school's feature switches.
  const allowed = await Promise.all([...new Set(kids.map((k) => k.schoolId))].map(async (id) => [id, await schoolHas(db, id, "whatsapp_assistant")] as const));
  const mine = kids.filter((k) => allowed.find(([id]) => id === k.schoolId)?.[1]);
  if (!mine.length) return church.kids.length ? churchAnswer(db, phone, text, church.parentFull, church.kids, now) : { reply: null, command: "unknown", schoolId, guardianId };
  // The school's chat is only about school: church children have their own chat (reply CHURCH).
  const codeKids = mine;
  const codeQuestion = () => whichChildQuestion(mine, WHAT.code);
  const done = (reply: string, command: Command | "chase" | "wrapup" | "church_reply" | "voice" | "unknown") => ({ reply: reply.slice(0, 1500), command, schoolId, guardianId });
  // Children whose school has the cashless wallet switched on.
  const walletOn = await Promise.all([...new Set(mine.map((k) => k.schoolId))].map(async (id) => [id, await schoolHas(db, id, "wallet")] as const));
  const walletKids = mine.filter((k) => walletOn.find(([id]) => id === k.schoolId)?.[1]);
  // Withdrawals also cover children who have left, for the money still in their wallet.
  const formerOn = await Promise.all([...new Set(former.map((k) => k.schoolId))].map(async (id) => [id, await schoolHas(db, id, "wallet")] as const));
  const withdrawKids = [...walletKids, ...former.filter((k) => formerOn.find(([id]) => id === k.schoolId)?.[1])];
  const askAmount = async (kid: Child) => {
    await setPending(db, phone, { intent: "topup_amount", data: { kids: [kid.id] } }, now);
    return done(howMuchQuestion(kid.first, await topupLimits(db, kid.schoolId)), "topup");
  };

  // Wrap-up choices: WEEKLY, DAILY, STOP (only where a school sends the wrap-up).
  if (extra.audio) return done(PARENT_VOICE, "voice"); // the assistant reads text only
  const pref = wrapupPreference(text);
  // STOP may be meant for a church's follow-up too.
  const followed = church.kids.length && pref === "off" ? await followupReply(db, phone, text, now) : null;
  if (pref) {
    const wrapOn = await Promise.all([...new Set(mine.map((k) => k.schoolId))].map((id) => schoolHas(db, id, "wrapup")));
    if (wrapOn.some(Boolean)) return done([await setWrapup(db, guardianIds, pref), followed].filter(Boolean).join("\n\n"), "wrapup");
    if (followed) return done(followed, "church_reply");
  }
  // Lesson updates: UPDATES OFF / FIRST / ALL / EXCEPTIONS (only where a school sends class updates).
  const cuMode = classUpdatePreference(text);
  if (cuMode) {
    const cuOn = await Promise.all([...new Set(mine.map((k) => k.schoolId))].map(async (id) => [id, (await schoolHas(db, id, "class_updates")) && (await schoolHas(db, id, "class_mode"))] as const));
    const cuKids = mine.filter((k) => cuOn.find(([id]) => id === k.schoolId)?.[1]);
    if (cuKids.length) {
      const { data: links } = await db.from("student_guardians").select("guardian_id, student_id").in("guardian_id", guardianIds).in("student_id", cuKids.map((k) => k.id));
      const pairs = (links ?? []).map((l) => ({ guardianId: l.guardian_id as string, studentId: l.student_id as string, schoolId: cuKids.find((k) => k.id === l.student_id)!.schoolId }));
      const ok = await setClassUpdates(db, pairs, cuMode, "whatsapp");
      return done(ok ? classUpdateReply(cuMode, [...new Set(cuKids.map((k) => k.first))]) : "Sorry, I couldn't change that just now. Please try again in a minute.", "wrapup");
    }
  }
  // "TODAY": each child's day so far, where the school has the day timeline (class updates).
  if (/^\s*today\s*[.!?]?\s*$/i.test(text)) {
    const tlKids = [];
    for (const k of mine) if (await timelineOn(db, k.schoolId)) tlKids.push(k);
    if (tlKids.length) {
      const lines = await Promise.all(tlKids.map(async (k) => {
        const date = dateIn(now, k.tz);
        const [day] = await loadTimelines(db, k.id, date, date, now);
        return daySummary(k.first, day?.items ?? []);
      }));
      return done(lines.join("\n\n"), "attendance");
    }
  }
  // CALL, after an incident notice from the school: the safety leads are asked to ring this parent.
  if (isCallReply(text) && (await requestIncidentCall(db, guardianIds, now))) {
    return done("Thank you. Someone from the school will ring you soon.", "chase");
  }
  // A reply to this morning's absence check: "1", "2 running late", "Ada is sick".
  const reason = chaseReason(text);
  if (reason) {
    const open = await openChases(db, mine, now);
    if (open.length) return done(await answerChase(db, phone, pickChildren(text, open) ?? open, reason, text, now), "chase");
  }

  let command = parseCommand(text);
  const isNumber = /^\d+$/.test(clean(text));

  // Finishing an earlier question: "Which child?" (a number or a name) or "What time?".
  const waiting = await getPending(db, phone, now);
  // A church question left open belongs to the church's chat, not this one.
  if (askingChurch(waiting)) await clearPending(db, phone);
  const pending = askingChurch(waiting) ? null : waiting;
  if (pending && (isNumber || command === null || pickChildren(text, pending.intent === "code" ? codeKids : mine) !== null || pending.intent === "chase_note" || pending.intent === "early_time" || pending.intent === "topup_amount" || pending.intent === "withdraw_amount" || pending.intent === "withdraw_confirm")) {
    if (pending.intent === "chase_note") {
      const kids = mine.filter((k) => pending.data.kids?.includes(k.id));
      if (!isNumber && kids.length) return done(await chaseNote(db, phone, kids, text, now), "chase");
    } else if (pending.intent === "withdraw_confirm") {
      const kid = withdrawKids.find((k) => pending.data.kids?.includes(k.id));
      if (kid && isYes(text)) return done(await withdrawConfirmed(db, phone, parentFull, kid, pending.data.amount ? pending.data.amount : null), "withdraw");
      await clearPending(db, phone);
      if (kid && command === null) return done("OK, nothing was withdrawn.", "withdraw");
    } else if (pending.intent === "withdraw_amount") {
      const kid = withdrawKids.find((k) => pending.data.kids?.includes(k.id));
      if (kid && (isAll(text) || parseTopupAmount(text))) return done(await withdrawStep(db, phone, kid, text, now), "withdraw");
      if (kid && (isNumber || command === null)) return done(await withdrawStep(db, phone, kid, null, now), "withdraw");
    } else if (pending.intent === "withdraw") {
      const chosen = pickChildren(text, withdrawKids, true);
      if (chosen?.length === 1) return done(await withdrawStep(db, phone, chosen[0]!, null, now), "withdraw");
      if (isNumber || command === null) return done(whichOneChildQuestion(withdrawKids, WHAT.withdraw), "withdraw");
    } else if (pending.intent === "topup_amount") {
      const kid = walletKids.find((k) => pending.data.kids?.includes(k.id));
      const amount = parseTopupAmount(text);
      if (kid && amount) {
        await clearPending(db, phone);
        return done(await topupLink(db, phone, parentFull, kid, amount, deps, now), "topup");
      }
      if (kid && (isNumber || command === null)) return done(howMuchQuestion(kid.first, await topupLimits(db, kid.schoolId)), "topup");
    } else if (pending.intent === "topup") {
      const chosen = pickChildren(text, walletKids, true);
      if (chosen?.length === 1) {
        await clearPending(db, phone);
        if (pending.data.amount) return done(await topupLink(db, phone, parentFull, chosen[0]!, pending.data.amount, deps, now), "topup");
        return askAmount(chosen[0]!);
      }
      if (isNumber || command === null) return done(whichOneChildQuestion(walletKids, WHAT.topup), "topup");
    } else if (pending.intent === "lost" || pending.intent === "found") {
      const chosen = pickChildren(text, walletKids, true);
      if (chosen) {
        await clearPending(db, phone);
        return done(pending.intent === "lost" ? await lostCards(db, parentFull, chosen, now) : await foundCards(db, chosen), pending.intent);
      }
      if (isNumber || command === null) return done(whichChildQuestion(walletKids, WHAT[pending.intent]), pending.intent);
    } else if (pending.intent === "early_time") {
      // A bare number here is more likely a menu choice ("1" = attendance) than a time: a time needs ":" or am/pm.
      const time = parseTimeOfDay(text) ?? (isNumber ? null : parseTimeOfDay(`at ${clean(text)}`));
      const chosen = mine.filter((k) => pending.data.kids?.includes(k.id));
      if (time && chosen.length) {
        await clearPending(db, phone);
        return done(await requestEarly(db, parentFull, chosen, time, `${pending.data.text ?? ""} ${text}`.trim(), now), "early");
      }
      if (command === null) return done(`What time will you collect ${joinNames(chosen.map((k) => k.first))}? For example: 12:30 or 1pm.`, "early");
    } else {
      const chosen = pickChildren(text, pending.intent === "code" ? codeKids : mine, true);
      if (chosen) {
        await clearPending(db, phone);
        const original = pending.data.text ?? text;
        if (pending.intent === "code") return done(await issueCode(db, phone, parentFull, chosen, now), "code");
        if (pending.intent === "absent") return done(await reportAbsent(db, chosen, original, now), "absent");
        const time = pending.data.time ?? parseTimeOfDay(original);
        if (time) return done(await requestEarly(db, parentFull, chosen, time, original, now), "early");
        await setPending(db, phone, { intent: "early_time", data: { text: original, kids: chosen.map((k) => k.id) } }, now);
        return done(`What time will you collect ${joinNames(chosen.map((k) => k.first))}? For example: 12:30 or 1pm.`, "early");
      }
      if (isNumber || command === null) return done(pending.intent === "code" ? codeQuestion() : whichChildQuestion(mine, WHAT[pending.intent as "absent" | "early"]), pending.intent as Command);
    }
    await clearPending(db, phone); // they moved on to something else
  }
  if (isNumber && !command) command = null;

  const feesFeature = await Promise.all([...new Set(mine.map((k) => k.schoolId))].map((id) => schoolHas(db, id, "fees")));
  const feesOn = mine.some((k) => k.fee) || feesFeature.some(Boolean);
  switch (command) {
    case "attendance": return done(await attendanceToday(db, pickChildren(text, mine) ?? mine, now), "attendance");
    case "absences": return done(await absences(db, pickChildren(text, mine) ?? mine, now), "absences");
    case "pickup": return done(await pickupToday(db, pickChildren(text, mine) ?? mine, now), "pickup");
    case "guardians": return done(await guardiansFor(db, mine), "guardians");
    case "balance":
      if (walletKids.length) return done(await balances(db, pickChildren(text, walletKids) ?? walletKids), "balance");
      return done(feesOn ? await fees(db, mine) : "TapIn is free for parents. For school fees, please contact the school office.", "fees");
    case "topup": {
      if (!walletKids.length) return done("Wallet top-ups aren't available at your child's school yet.", "topup");
      const chosen = pickChildren(text, walletKids);
      const amount = isNumber ? null : parseTopupAmount(text);
      if (!chosen || chosen.length !== 1) {
        await setPending(db, phone, { intent: "topup", data: { amount: amount ?? undefined } }, now);
        return done(whichOneChildQuestion(walletKids, WHAT.topup), "topup");
      }
      return amount ? done(await topupLink(db, phone, parentFull, chosen[0]!, amount, deps, now), "topup") : askAmount(chosen[0]!);
    }
    case "withdraw": {
      if (!withdrawKids.length) return done("Wallet withdrawals aren't available at your child's school.", "withdraw");
      const chosen = pickChildren(text, withdrawKids) ?? (withdrawKids.length === 1 ? withdrawKids : null);
      if (!chosen || chosen.length !== 1) {
        await setPending(db, phone, { intent: "withdraw", data: {} }, now);
        return done(whichOneChildQuestion(withdrawKids, WHAT.withdraw), "withdraw");
      }
      return done(await withdrawStep(db, phone, chosen[0]!, isNumber ? null : text, now), "withdraw");
    }
    case "lost":
    case "found": {
      if (!walletKids.length) return done(command === "lost" ? "Please tell the school office about the lost card so they can block it and give a new one." : "Thanks for letting us know.", command);
      const chosen = pickChildren(text, walletKids);
      if (!chosen) {
        await setPending(db, phone, { intent: command, data: {} }, now);
        return done(whichChildQuestion(walletKids, WHAT[command]), command);
      }
      return done(command === "lost" ? await lostCards(db, parentFull, chosen, now) : await foundCards(db, chosen), command);
    }
    case "fees": return done(feesOn ? await fees(db, mine) : "TapIn is free for parents. For school fees, please contact the school office.", "fees");
    case "menu": return done(`${menuText(parentName, feesOn, walletKids.length > 0)}${staff.length ? "\nPIN New check-in PIN (staff)" : ""}${church.kids.length ? `\n\n${churchPointer([...new Set(church.kids.map((k) => k.school))])}` : ""}`, "menu");
    case "code":
    case "absent":
    case "early": {
      const chosen = pickChildren(text, command === "code" ? codeKids : mine);
      const time = parseTimeOfDay(text);
      if (!chosen) {
        // Number-only requests ("6") carry no details; a sentence is kept so the next reply can finish it.
        await setPending(db, phone, { intent: command, data: { text: isNumber ? undefined : text, time: time ?? undefined } }, now);
        return done(command === "code" ? codeQuestion() : whichChildQuestion(mine, WHAT[command]), command);
      }
      if (command === "code") return done(await issueCode(db, phone, parentFull, chosen, now), "code");
      if (command === "absent") {
        if (isNumber) {
          await setPending(db, phone, { intent: "absent", data: { text: "Absent today" } }, now);
          return done(chosen.length === 1 ? `Is ${chosen[0]!.first} absent today? Tell me why in a few words, e.g. "${chosen[0]!.first} is sick today".` : whichChildQuestion(mine, WHAT.absent), "absent");
        }
        return done(await reportAbsent(db, chosen, text, now), "absent");
      }
      if (time) return done(await requestEarly(db, parentFull, chosen, time, text, now), "early");
      await setPending(db, phone, { intent: "early_time", data: { text: isNumber ? undefined : text, kids: chosen.map((k) => k.id) } }, now);
      return done(`What time will you collect ${joinNames(chosen.map((k) => k.first))}? For example: 12:30 or 1pm.`, "early");
    }
    default:
      // Nothing the school's assistant knows: perhaps their answer to a church's follow-up.
      const toChurch = church.kids.length ? await followupReply(db, phone, text, now) : null;
      if (toChurch) return done(toChurch, "church_reply");
      return done(DIDNT_UNDERSTAND, "unknown");
  }
}

/** Handles one incoming WhatsApp message: logs it, answers, logs the answer. Duplicate deliveries are ignored. */
export async function handleInbound(db: Db, msg: { phone: string; text: string; id: string | null; audio?: { id: string; mime: string } }): Promise<void> {
  const text = msg.text.slice(0, 1000);
  const phone = normaliseNgPhone(msg.phone.startsWith("+") ? msg.phone : `+${msg.phone}`) ?? msg.phone.slice(0, 20);
  // Log first: a repeated delivery of the same message stops here, before anything is changed twice.
  const { data: logged, error: dup } = await db.from("whatsapp_messages").insert({
    school_id: null, guardian_id: null, phone, direction: "in", body: msg.audio ? "[voice note]" : text, command: null, provider_id: msg.id, status: "ok",
  }).select("id").maybeSingle();
  if (dup?.code === "23505") return; // already answered this message
  // The owner's "FIX E7K2Q" reply starts the Claude fix agent (only from the owner's saved number); everything else is answered as before.
  const ownerReply = msg.audio ? null : await ownerCommandReply(db, phone, text).catch(() => null);
  const r: HandleResult = ownerReply
    ? { reply: ownerReply, command: "owner", schoolId: null, guardianId: null }
    : await answer(db, msg.phone, text, new Date(), {}, { audio: msg.audio });
  if (logged) await db.from("whatsapp_messages").update({ school_id: r.schoolId, guardian_id: r.guardianId, command: r.command, status: r.reply ? "ok" : "ignored" }).eq("id", logged.id);
  if (!r.reply) return;

  const api = messagingApi();
  const sent = api ? await sendWhatsAppText(api, phone, r.reply) : { ok: false as const, error: "WhatsApp is not set up", retryable: false };
  await db.from("whatsapp_messages").insert({
    school_id: r.schoolId, guardian_id: r.guardianId, phone, direction: "out", body: hidePins(r.reply), command: r.command,
    status: sent.ok ? "ok" : "failed", error: sent.ok ? null : sent.error, provider_id: sent.ok ? sent.messageId : null,
  });
}
