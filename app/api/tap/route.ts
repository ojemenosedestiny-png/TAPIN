import { NextResponse, type NextRequest } from "next/server";
import { runAfter } from "@/lib/background";
import { z } from "zod";
import { authenticateKiosk, type KioskDevice } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { NO_CARD_UID, normaliseUid } from "@/lib/nfc";
import { misreadCard } from "@/lib/cards-server";
import { noCardNotes } from "@/lib/no-card";
import { decideTap, resolveTapTime } from "@/lib/attendance";
import { greetingForHour } from "@/lib/greeting";
import { friendlyTime, localDate, localHour } from "@/lib/time";
import { termStart } from "@/lib/whatsapp-assistant";
import { PHOTO_BUCKET } from "@/lib/photos";
import { processOutbox, queueTapAlertsWithRetry } from "@/lib/alerts";
import { processPortalDeliveries, queuePortalTap } from "@/lib/portal-link";
import { pickupCardTap, type Picker } from "@/lib/pickup-server";
import { childTapInWindow, openDropOff, openWindow } from "@/lib/handover-server";
import { handoverMode, type Transport } from "@/lib/handover";
import { activeEmergency, emergencyCounts, markSafe } from "@/lib/emergency-server";
import type { RollCounts } from "@/lib/emergency";
import type { PickupChild } from "@/lib/pickup";
import { staffGate, staffTapNotice } from "@/lib/staff-security-server";
import { schoolHas } from "@/lib/plans";
import { NOT_ON_PLAN } from "@/lib/feature-guard";
import type { BreakOption } from "@/lib/staff-breaks";
import { backDuringEmergency, staffBreakTap } from "@/lib/staff-breaks-server";
import { MAX_PHOTO_CHARS } from "@/lib/staff-security";
import { decideStaffTap, directorLessonMessage, directorWantsLesson, lessonFlags, minutesBetween, type DirectorMode, type LessonFlag } from "@/lib/lessons";

const bodySchema = z.object({
  uid: z.string().max(64),
  tapped_at: z.string().max(40).optional(), // ISO time of an offline tap
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  // Staff check-in security: the person's PIN, and the kiosk's photo ("" = the camera wasn't available).
  pin: z.string().max(8).optional(),
  photo: z.string().max(MAX_PHOTO_CHARS).optional(),
  // Forgot their card: the student chosen on the kiosk, confirmed by a member of staff tapping their own staff card.
  no_card: z.object({ student_id: z.string().uuid(), staff_uid: z.string().max(64) }).optional(),
});


export type TapAction = "signed_in" | "signed_out" | "duplicate" | "unknown" | "blocked" | "menu" | "lesson_started" | "lesson_ended" | "pickup" | "picked_up" | "not_authorised" | "safe"
  | "handover" | "held" | "dropped_off" | "pickup_refused"
  | "staff_check" | "staff_refused"
  | "break_menu" | "stepped_out" | "staff_back";
export type LessonChoice = { class_id: string; class_name: string; subject_id: string; subject_name: string };
export type LessonOptions = { assignments: LessonChoice[]; classes: { id: string; name: string }[]; subjects: { id: string; name: string }[] };
export type TapResponse = {
  action: TapAction;
  name?: string;
  first_name?: string;
  photo_url?: string | null;
  class?: string | null;
  /** Admission number for students; empty for staff. */
  id_no?: string | null;
  time: string;
  greeting?: string;
  late?: boolean;
  early?: boolean;
  reason?: string;
  replayed?: boolean;
  /** The saved tap: quoted back to /api/lesson from the teacher menu, and to /api/kiosk/alert to see if the parent was told. */
  tap_id?: number;
  options?: LessonOptions;
  /** Lesson started or ended. */
  subject?: string;
  minutes?: number;
  flags?: LessonFlag[];
  /** Safe pickup: who is collecting, and the children they may take (matched = that child has tapped). */
  picker?: Picker;
  children?: (PickupChild & { matched?: boolean })[];
  /** Pickup window: quote back to /api/pickup to confirm, and when it closes. */
  handover_id?: string;
  expires_at?: string;
  /** Something for staff about the last tap in a pickup window. */
  notice?: string;
  /** Pickup refused: the child who tapped, and the pickup screen to go back to. */
  child?: string;
  window?: Omit<TapResponse, "time"> | null;
  /** Drop-off: the parent has until then to tap their card. */
  handover?: { kind: "drop_off"; expires_at: string };
  /** Picked up: first names to speak. */
  spoken?: string;
  /** Emergency roll call: how many are safe so far. */
  counts?: RollCounts;
  /** Staff check: tap again with the PIN and/or a photo. */
  needs_pin?: boolean;
  needs_photo?: boolean;
  /** Arrival: days present this term / school days so far. */
  term?: { present: number; days: number };
  /** Leaving: when they signed in today (ISO), for "time in school". */
  in_since?: string;
  /** A school-bus child. */
  bus?: boolean;
  /** Signed in or out without a card, confirmed by a member of staff. */
  no_card?: boolean;
  /** Picked up: by a parent's card or QR pass ("card"), or a one-day pickup code ("code"). */
  via?: "card" | "code";
  /** Office menu: the reasons for stepping out, each with its limit (quote tap_id back to /api/kiosk/break). */
  breaks?: BreakOption[];
  /** Stepped out or back: why, the minutes allowed, when they are due back, and (back) the minutes over the limit. */
  break_label?: string;
  allowed?: number;
  back_by?: string;
  over?: number;
};

const PLAIN_RESULTS: readonly TapAction[] = ["signed_in", "signed_out", "duplicate", "unknown", "blocked"];

const json = (body: TapResponse | { error: string }, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A lookup the tap depends on failed (the database is busy or unreachable): the kiosk keeps the tap and sends it again. */
class DatabaseBusy extends Error {}
function must<T>(r: { data: T; error: { code?: string; message: string } | null }, what: string): T {
  if (r.error) throw new DatabaseBusy(what + ": " + (r.error.code ?? r.error.message));
  return r.data;
}

/**
 * POST /api/tap — called by the kiosk with its device token (build plan §4).
 * The kiosk only ever learns the tapped person's name, photo, class and time.
 * If the database can't answer a lookup, the kiosk gets 503 and sends the tap again later, rather than being told
 * the child is blocked or the card is unknown.
 */
export async function POST(req: NextRequest) {
  try {
    return await handleTap(req);
  } catch (e) {
    if (!(e instanceof DatabaseBusy)) throw e;
    console.error("tap: database busy", e.message);
    return json({ error: "Server busy. Taps are being saved." }, 503);
  }
}

async function handleTap(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const { device } = auth;
  const school = device.school;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json({ error: "Request body must be JSON." }, 400);
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return json({ error: "Invalid tap." }, 400);

  const now = new Date();
  const when = resolveTapTime(parsed.data.tapped_at, now);
  if (!when.ok) return json({ error: `Tap time rejected (${when.reason}).` }, 400);
  const tappedAt = when.at;
  const time = friendlyTime(tappedAt, school.timezone);
  const db = createAdminClient();

  // No card: only with a real staff card of this school, for an active student of this school.
  const noCard = parsed.data.no_card ? await confirmNoCard(db, school.id, parsed.data.no_card) : null;
  if (parsed.data.no_card && !noCard) {
    return json({ error: "That isn't an active staff card at this school. A member of staff must tap their own card to confirm." }, 403);
  }
  const uid = noCard ? NO_CARD_UID : normaliseUid(parsed.data.uid);
  // Speed: every database call is a round trip, so independent lookups go out together.
  const [prevRes, exactRes] = await Promise.all([
    parsed.data.client_id
      ? db.from("tap_events").select("result, late").eq("device_id", device.id).eq("client_id", parsed.data.client_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    uid && !noCard
      ? db.from("cards").select("id, holder_type, holder_id, status").eq("uid", uid).eq("school_id", school.id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const prev = must(prevRes, "replay lookup");
  const exact = must(exactRes, "card lookup");

  // Replay of an offline tap we already processed → answer the same way, change nothing.
  if (prev) {
    const action = PLAIN_RESULTS.includes(prev.result as TapAction) ? (prev.result as TapAction) : "duplicate";
    return json({ action, late: prev.late, time, replayed: true });
  }
  // A misread (middle bytes wrong, see cardKey) still finds the card, when exactly one card here matches.
  const card = noCard
    ? { id: "", holder_type: "student", holder_id: noCard.studentId, status: "active" }
    : exact ?? (uid ? await misreadCard(db, school.id, uid).catch((e: Error) => { throw new DatabaseBusy(e.message); }) : null);

  // Set once a staff tap passes the school's check (PIN, photo): recorded on that person's taps.
  let staffCheck: { pinChecked: boolean | null; photoPath: string | null } | null = null;
  const log = async (result: TapAction, extra: { holder_type?: string; holder_id?: string; late?: boolean } = {}): Promise<number | null> => {
    const checked = extra.holder_type === "staff" && staffCheck ? { pin_checked: staffCheck.pinChecked, photo_path: staffCheck.photoPath } : {};
    const { data, error } = await db.from("tap_events").insert({
      school_id: school.id, device_id: device.id, uid: uid ?? parsed.data.uid.slice(0, 64), result,
      tapped_at: tappedAt.toISOString(), client_id: parsed.data.client_id ?? null, ...extra, ...checked,
    }).select("id").single();
    // 23505 = the same offline tap raced in twice; the first one wins.
    if (error && error.code !== "23505") console.error("tap_events insert", error);
    return (data?.id as number | undefined) ?? null;
  };

  const notifyUnknown = (kind: "Unrecognised" | "Blocked") =>
    runAfter("unknown card", async () => {
      const { error } = await db.from("notifications").insert({
        school_id: school.id, kind: "unknown_card",
        message: `${kind} card tapped at ${device.name}, ${time}.`,
        dedupe_key: `card:${uid ?? "invalid"}:${localDate(tappedAt, school.timezone)}`,
      });
      if (error && error.code !== "23505") console.error("unknown card notification", error);
    });

  if (!uid) {
    await log("unknown");
    notifyUnknown("Unrecognised");
    return json({ action: "unknown", time });
  }

  if (!card) {
    // Safe pickup card?
    const pickup = await pickupCardTap(db, device, uid, tappedAt, log).catch((e) => { console.error("pickup tap", e); return null; });
    if (pickup) return json({ ...pickup, time } as TapResponse);
    await log("unknown");
    notifyUnknown("Unrecognised");
    return json({ action: "unknown", time });
  }
  if (card.status !== "active") {
    await log("blocked", { holder_type: card.holder_type, holder_id: card.holder_id });
    notifyUnknown("Blocked");
    return json({ action: "blocked", time });
  }

  // Taps sent later by an offline kiosk skip the handover windows: nobody is standing there any more.
  const fresh = Date.now() - tappedAt.getTime() < 60_000;
  const isStudent = card.holder_type === "student";
  // Read-only lookups for every branch below, in one round trip. The attendance reads start too;
  // a branch that returns early just doesn't use them.
  const tapState = readTapState(db, device, card.holder_type, card.holder_id, tappedAt);
  tapState.catch(() => {}); // awaited (and its error handled) only by applyTap
  const office = card.holder_type === "staff" && school.kind === "organisation";
  const [person, emergency, win, lessonRules, breaksOn, gateOn] = await Promise.all([
    loadHolder(db, card.holder_type, card.holder_id),
    activeEmergency(db, school.id),
    isStudent && fresh ? openWindow(db, device, new Date()) : Promise.resolve(null),
    card.holder_type === "staff"
      ? db.from("lesson_settings").select("enabled, min_minutes, max_minutes, director_phone, director_alerts").eq("school_id", school.id).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    office ? schoolHas(db, school.id, "staff_breaks") : Promise.resolve(false),
    schoolHas(db, school.id, "attendance"),
  ]);
  // Gate tap is off for this school: the kiosk stops (403). A running roll call still counts people safe.
  if (!gateOn && !emergency) return json({ error: NOT_ON_PLAN }, 403);
  if (!person || !person.active) {
    await log("blocked", { holder_type: card.holder_type, holder_id: card.holder_id });
    return json({ action: "blocked", time });
  }

  // The photo link is fetched once, alongside the rest of the work.
  let photoP: Promise<string | null> | null = null;
  const photoFor = () => (photoP ??= person.photo
    ? db.storage.from(PHOTO_BUCKET).createSignedUrl(person.photo, 120).then(({ data }) => data?.signedUrl ?? null, () => null)
    : Promise.resolve(null));
  void photoFor();

  // Emergency roll call running: every tap at any kiosk marks the person safe.
  if (emergency) {
    await markSafe(db, emergency.id, school.id, {
      holder_type: card.holder_type as "student" | "staff", holder_id: card.holder_id, name: person.name,
      group_name: card.holder_type === "staff" ? "Staff" : person.className ?? "No class",
    }, `Kiosk: ${device.name}`, tappedAt);
    if (office) await backDuringEmergency(db, device, card.holder_id, tappedAt);
    await log("safe", { holder_type: card.holder_type, holder_id: card.holder_id });
    return json({
      action: "safe", name: person.name, first_name: person.firstName, photo_url: await photoFor(), class: person.className, time,
      counts: await emergencyCounts(db, emergency.id),
    });
  }

  // Staff check-in security (Settings): hours, then the person's PIN and a kiosk photo.
  if (card.holder_type === "staff") {
    const gate = await staffGate(db, device, {
      staffId: card.holder_id, name: person.name, tappedAt, fresh: Date.now() - tappedAt.getTime() < 60_000,
      pin: parsed.data.pin, photo: parsed.data.photo,
    });
    if (!gate.ok && gate.ask) {
      return json({ action: "staff_check", name: person.name, first_name: person.firstName, photo_url: await photoFor(), class: "Staff", time, needs_pin: gate.needsPin, needs_photo: gate.needsPhoto, notice: gate.error });
    }
    if (!gate.ok) {
      await log("staff_refused", { holder_type: "staff", holder_id: card.holder_id });
      return json({ action: "staff_refused", name: person.name, first_name: person.firstName, photo_url: await photoFor(), class: "Staff", time, reason: gate.reason });
    }
    staffCheck = { pinChecked: gate.pinChecked, photoPath: gate.photoPath };
  }

  // Offices: back from stepping out, or Going home / Stepping out.
  if (office) {
    const { today } = await tapState;
    const r = await staffBreakTap(db, device, { staffId: card.holder_id, tappedAt, enabled: breaksOn, today, log: (result) => log(result, { holder_type: "staff", holder_id: card.holder_id }) });
    if (r) {
      return json({ ...r, name: person.name, first_name: person.firstName, photo_url: await photoFor(), class: person.className, time, greeting: greetingForHour(localHour(tappedAt, school.timezone)) });
    }
  }

  // Teachers, when the school uses lessons: arrival, then Start lesson / Sign out, then the next tap ends the lesson.
  if (card.holder_type === "staff") {
    const rules = lessonRules;
    if (rules?.enabled) {
      const lesson = await staffLessonTap(db, device, { staffId: card.holder_id, tappedAt, rules, log });
      if (lesson) {
        const director = rules.director_phone;
        const msg = lesson.directorMessage;
        if (msg && director) {
          runAfter("director alert", async () => {
            const { error } = await db.from("sms_logs").insert({ school_id: school.id, phone: director, message: msg.text, type: "director", dedupe_key: `lesson:${msg.lessonId}` });
            if (error && error.code !== "23505") console.error("director alert", error);
            else await processOutbox(db, { limit: 5, schoolId: school.id });
          });
        }
        return json({
          ...lesson.response, name: person.name, first_name: person.firstName, photo_url: await photoFor(), class: lesson.response.class ?? person.className, time,
          greeting: greetingForHour(localHour(tappedAt, school.timezone)),
        });
      }
    }
  }

  let mode: ReturnType<typeof handoverMode> = "alone";
  if (isStudent) {
    if (fresh) {
      if (win) {
        const childTapId = await log("pickup", { holder_type: "student", holder_id: card.holder_id });
        const r = await childTapInWindow(db, device, win, { id: card.holder_id, name: person.name, firstName: person.firstName, className: person.className, photo: person.photo }, childTapId, new Date());
        if (r) return json({ ...r, time } as TapResponse);
      }
    }
    mode = handoverMode({ transport: person.transport, handoverEnabled: !!school.handover_enabled && (await schoolHas(db, school.id, "pickup")) });
  }

  const decision = await applyTap(db, device, card.holder_type, card.holder_id, tappedAt, mode === "handover" && fresh, tapState);
  if (decision.kind === "held") {
    const [, photo] = await Promise.all([log("held", { holder_type: card.holder_type, holder_id: card.holder_id }), photoFor()]);
    return json({ action: "held", name: person.name, first_name: person.firstName, photo_url: photo, class: person.className, time });
  }
  const action: TapAction = decision.kind === "sign_in" ? "signed_in" : decision.kind === "sign_out" ? "signed_out" : "duplicate";
  const late = decision.kind === "sign_in" && decision.late;
  const early = decision.kind === "sign_out" && decision.early;
  const releaseReason = "releaseReason" in decision ? decision.releaseReason : undefined;
  // The kiosk screen's details: this term's attendance (on arrival) and time in school (on leaving), alongside the log.
  const [tapEventId, photoUrl, term, { today: row }] = await Promise.all([
    log(action, { holder_type: card.holder_type, holder_id: card.holder_id, late }),
    photoFor(),
    isStudent && action === "signed_in" ? termAttendance(db, school, card.holder_id, person.added, tappedAt).catch(() => undefined) : Promise.resolve(undefined),
    tapState,
  ]);

  if (card.holder_type === "staff" && (action === "signed_in" || action === "signed_out")) {
    runAfter("staff notice", () => staffTapNotice(db, device, { staffId: card.holder_id, name: person.name, action, late, early, tappedAt }));
  }

  // The school's own portal (if linked) marks the child in its class register too.
  if (card.holder_type === "student" && action === "signed_in" && tapEventId !== null && uid) {
    runAfter("school portal", async () => {
      const queued = await queuePortalTap(db, { schoolId: school.id, studentId: card.holder_id, tapEventId, cardUid: uid, admissionNo: person.idNo || null, tappedAt });
      if (queued) await processPortalDeliveries(db, { limit: 5, schoolId: school.id });
    });
  }
  // A sign-out: the database queued the departure (if the school sends them); send it now rather than at the next cron.
  if (card.holder_type === "student" && action === "signed_out" && tapEventId !== null) {
    runAfter("school portal", () => processPortalDeliveries(db, { limit: 5, schoolId: school.id }));
  }

  // Drop-off: the parent has two minutes to tap their card. Their message waits for that tap (or for the window to close).
  let handover: TapResponse["handover"];
  const deferArrival = card.holder_type === "student" && action === "signed_in" && mode === "handover" && fresh;
  if (deferArrival) handover = { kind: "drop_off", expires_at: await openDropOff(db, device, card.holder_id, tapEventId, new Date()) };

  // Guardian SMS: saved to sms_logs first, then sent — after the kiosk already has its answer.
  if (card.holder_type === "student" && (action === "signed_in" || action === "signed_out")) {
    runAfter("tap alerts", async () => {
      const queued = await queueTapAlertsWithRetry(db, {
        school: { id: school.id, name: school.name, timezone: school.timezone },
        student: { id: card.holder_id, firstName: person.firstName, fullName: person.name, classId: person.classId, className: person.className },
        action, late, tappedAt, early, reason: releaseReason, bus: mode === "bus", notifyOnly: deferArrival, tapId: tapEventId,
      });
      if (queued) await processOutbox(db, { limit: 20, schoolId: school.id });
    });
  }

  if (noCard && (action === "signed_in" || action === "signed_out")) {
    runAfter("no card note", () => noCardNotes(db, { schoolId: school.id, studentId: card.holder_id, name: person.name, place: device.name, time, by: `${noCard.staffName} (staff card)`, action, at: tappedAt, timeZone: school.timezone }));
  }

  return json({
    no_card: noCard ? true : undefined,
    action,
    name: person.name,
    first_name: person.firstName,
    photo_url: photoUrl,
    class: person.className,
    id_no: person.idNo,
    time,
    greeting: greetingForHour(localHour(tappedAt, school.timezone)),
    late,
    early,
    reason: decision.kind === "duplicate" ? decision.reason : undefined,
    handover,
    tap_id: tapEventId ?? undefined,
    term,
    in_since: action !== "signed_in" ? row?.sign_in_at ?? undefined : undefined,
    bus: mode === "bus" || undefined,
  });
}

/**
 * Days present this term and school days so far (weekdays, not holidays), from the start of term or from when
 * the child was added to TapIn if later. Today is counted: the sign-in was just saved.
 */
async function termAttendance(db: Db, school: KioskDevice["school"], studentId: string, added: string | null, tappedAt: Date): Promise<{ present: number; days: number }> {
  const today = localDate(tappedAt, school.timezone);
  const start = termStart(today);
  const from = added && added > start ? added : start;
  const [{ count }, { data: hol }] = await Promise.all([
    db.from("attendance").select("id", { count: "exact", head: true }).eq("holder_type", "student").eq("holder_id", studentId)
      .gte("date", from).lte("date", today).not("sign_in_at", "is", null),
    db.from("school_calendar").select("date").eq("school_id", school.id).eq("is_holiday", true).gte("date", from).lte("date", today),
  ]);
  const off = new Set((hol ?? []).map((r) => r.date as string));
  let days = 0;
  for (let d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) <= today; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !off.has(iso)) days++;
  }
  return { present: Math.min(count ?? 0, Math.max(days, 1)), days: Math.max(days, 1) };
}

type Db = ReturnType<typeof createAdminClient>;

type LessonRulesRow = { min_minutes: number; max_minutes: number; director_phone: string | null; director_alerts: string };
type LessonTapResult = { response: Omit<TapResponse, "time">; directorMessage?: { lessonId: string; text: string } };

/**
 * A teacher's tap when lessons are on. Returns null when it is a plain attendance tap
 * (arrival, or after signing out), which the normal rules handle.
 */
async function staffLessonTap(db: Db, device: KioskDevice, opts: {
  staffId: string; tappedAt: Date; rules: LessonRulesRow;
  log: (result: TapAction, extra?: { holder_type?: string; holder_id?: string }) => Promise<number | null>;
}): Promise<LessonTapResult | null> {
  const { staffId, tappedAt, rules, log } = opts;
  const school = device.school;
  const date = localDate(tappedAt, school.timezone);
  const holder = { holder_type: "staff", holder_id: staffId };

  const [{ data: last }, openRes, { data: today }] = await Promise.all([
    db.from("tap_events").select("tapped_at").eq("holder_type", "staff").eq("holder_id", staffId)
      .in("result", ["signed_in", "signed_out", "duplicate", "menu", "lesson_ended"]).order("tapped_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("lessons").select("id, date, started_at, class_name, subject_name").eq("staff_id", staffId).eq("status", "open").maybeSingle(),
    db.from("attendance").select("sign_in_at, sign_out_at").eq("school_id", school.id).eq("holder_type", "staff").eq("holder_id", staffId).eq("date", date).maybeSingle(),
  ]);
  let open = openRes.data;
  // Left open on an earlier day and the auto-close job hasn't run yet: close it now.
  if (open && open.date < date) {
    await db.rpc("auto_close_lessons", { p_school: school.id });
    open = null;
  }

  const decision = decideStaffTap({
    tappedAt, now: new Date(), lastTapAt: last ? new Date(last.tapped_at) : null,
    hasOpenLesson: !!open, signedIn: !!today?.sign_in_at, signedOut: !!today?.sign_out_at,
  });

  if (decision.kind === "attendance") return null;
  if (decision.kind === "duplicate") {
    await log("duplicate", holder);
    return { response: { action: "duplicate", reason: "recent_tap" } };
  }

  if (decision.kind === "end_lesson" && open) {
    const endAt = tappedAt < new Date(open.started_at) ? new Date(open.started_at) : tappedAt;
    const minutes = minutesBetween(new Date(open.started_at), endAt);
    const flags = lessonFlags(minutes, { minMinutes: rules.min_minutes, maxMinutes: rules.max_minutes });
    const { data: ended } = await db.from("lessons").update({ ended_at: endAt.toISOString(), status: "closed", flags, end_device_id: device.id })
      .eq("id", open.id).eq("status", "open").select("id").maybeSingle();
    if (!ended) {
      await log("duplicate", holder);
      return { response: { action: "duplicate", reason: "recent_tap" } };
    }
    await log("lesson_ended", holder);
    const { data: staff } = await db.from("staff").select("name").eq("id", staffId).maybeSingle();
    const wants = directorWantsLesson(rules.director_alerts as DirectorMode, flags);
    return {
      response: { action: "lesson_ended", class: open.class_name, subject: open.subject_name, minutes, flags },
      directorMessage: wants ? {
        lessonId: open.id,
        text: directorLessonMessage({
          teacher: staff?.name ?? "A teacher", className: open.class_name, subject: open.subject_name, minutes, flags, school: school.name,
          start: friendlyTime(open.started_at, school.timezone), end: friendlyTime(endAt, school.timezone),
        }),
      } : undefined,
    };
  }

  // Signed in, nothing open: offer Start lesson / Sign out.
  const tapId = await log("menu", holder);
  if (!tapId) return { response: { action: "duplicate", reason: "recent_tap" } };
  const [{ data: assigned }, { data: classes }, { data: subjects }] = await Promise.all([
    db.from("teacher_assignments").select("class_id, subject_id, classes(name), subjects(name)").eq("staff_id", staffId),
    db.from("classes").select("id, name").eq("school_id", school.id).order("name"),
    db.from("subjects").select("id, name").eq("school_id", school.id).order("name"),
  ]);
  const assignments = (assigned ?? []).map((a) => ({
    class_id: a.class_id as string, subject_id: a.subject_id as string,
    class_name: (a.classes as unknown as { name: string } | null)?.name ?? "",
    subject_name: (a.subjects as unknown as { name: string } | null)?.name ?? "",
  })).filter((a) => a.class_name && a.subject_name).sort((x, y) => x.class_name.localeCompare(y.class_name) || x.subject_name.localeCompare(y.subject_name));
  return { response: { action: "menu", tap_id: tapId, options: { assignments, classes: classes ?? [], subjects: subjects ?? [] } } };
}

async function loadHolder(db: Db, type: string, id: string) {
  if (type === "student") {
    const data = must(await db.from("students").select("first_name, last_name, admission_no, photo_url, status, class_id, transport, created_at, classes(name)").eq("id", id).maybeSingle(), "student lookup");
    if (!data) return null;
    return {
      added: data.created_at ? String(data.created_at).slice(0, 10) as string | null : null,
      name: `${data.first_name} ${data.last_name}`, firstName: data.first_name, photo: data.photo_url as string | null,
      className: (data.classes as unknown as { name: string } | null)?.name ?? null, classId: data.class_id as string | null, idNo: data.admission_no as string | null,
      active: data.status === "active", transport: (data.transport as Transport | null) ?? "parent",
    };
  }
  const data = must(await db.from("staff").select("name, photo_url, status").eq("id", id).maybeSingle(), "staff lookup");
  if (!data) return null;
  return { added: null, name: data.name, firstName: data.name.split(" ")[0]!, photo: data.photo_url as string | null, className: "Staff", classId: null, idNo: null, active: data.status === "active", transport: null };
}

/**
 * Decides and records the tap. Writes are conditional, so two kiosks tapping the same
 * card at the same moment can't create two sign-ins or overwrite a sign-out.
 */
/** A no-card tap is allowed when the staff card is active at this school and the student is active here. */
async function confirmNoCard(db: Db, schoolId: string, nc: { student_id: string; staff_uid: string }): Promise<{ studentId: string; staffName: string } | null> {
  const staffUid = normaliseUid(nc.staff_uid);
  if (!staffUid) return null;
  const [{ data: staffCard }, { data: student }] = await Promise.all([
    db.from("cards").select("holder_id").eq("uid", staffUid).eq("school_id", schoolId).eq("status", "active").eq("holder_type", "staff").maybeSingle(),
    db.from("students").select("id").eq("id", nc.student_id).eq("school_id", schoolId).eq("status", "active").maybeSingle(),
  ]);
  if (!staffCard || !student) return null;
  const { data: staff } = await db.from("staff").select("name, status").eq("id", staffCard.holder_id).maybeSingle();
  if (!staff || staff.status !== "active") return null;
  return { studentId: student.id as string, staffName: staff.name as string };
}

/** What applyTap needs to decide: the last tap, today's attendance row and any early release. Read-only. */
async function readTapState(db: Db, device: KioskDevice, holderType: string, holderId: string, tappedAt: Date) {
  const school = device.school;
  const date = localDate(tappedAt, school.timezone);
  const [{ data: last }, { data: today }, { data: release }] = await Promise.all([
    db.from("tap_events").select("tapped_at").eq("holder_type", holderType).eq("holder_id", holderId)
      .in("result", ["signed_in", "signed_out", "duplicate"]).order("tapped_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("attendance").select("id, sign_in_at, sign_out_at")
      .eq("school_id", school.id).eq("holder_type", holderType).eq("holder_id", holderId).eq("date", date).maybeSingle(),
    db.from("early_releases").select("id, reason").eq("holder_type", holderType).eq("holder_id", holderId).eq("date", date).is("used_at", null).maybeSingle(),
  ]);
  return { last, today, release };
}

async function applyTap(db: Db, device: KioskDevice, holderType: string, holderId: string, tappedAt: Date, holdSignOut = false,
  state: ReturnType<typeof readTapState> = readTapState(db, device, holderType, holderId, tappedAt)) {
  const school = device.school;
  const day = { timeZone: school.timezone, resumptionTime: school.resumption_time, closingTime: school.closing_time };
  const { last, today, release } = await state;

  const decision = decideTap({ tappedAt, lastTapAt: last ? new Date(last.tapped_at) : null, today, school: day, earlyRelease: !!release });
  // A parent-pickup child can't sign out alone: their parent's card (or a code) opens the pickup first.
  if (decision.kind === "sign_out" && holdSignOut) return { kind: "held" as const, date: decision.date };

  if (decision.kind === "sign_in") {
    const { error } = await db.from("attendance").insert({
      school_id: school.id, holder_type: holderType, holder_id: holderId, date: decision.date,
      sign_in_at: tappedAt.toISOString(), device_id: device.id,
    });
    if (error?.code === "23505") return { kind: "duplicate" as const, reason: "already_signed_in" as const, date: decision.date };
    if (error) throw error;
  } else if (decision.kind === "sign_out" && today) {
    const { data, error } = await db.from("attendance").update({ sign_out_at: tappedAt.toISOString(), early_release: decision.early })
      .eq("id", today.id).is("sign_out_at", null).select("id");
    if (error) throw error;
    if (!data?.length) return { kind: "duplicate" as const, reason: "already_signed_out" as const, date: decision.date };
    if (decision.early && release) {
      await db.from("early_releases").update({ used_at: tappedAt.toISOString() }).eq("id", release.id);
      return { ...decision, releaseReason: release.reason as string };
    }
  }
  return decision;
}
