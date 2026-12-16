"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, BookOpen, Check, Clock, CloudOff, Coffee, Delete, DoorOpen, Footprints, KeyRound, LogOut, Maximize, Nfc, Play, Settings, QrCode, ShieldX, Siren, UserSearch, Users, Volume2, XCircle } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { Ripple } from "@/components/brand/ripple";
import { PoweredBy } from "@/components/brand/powered-by";
import { initials } from "@/components/dashboard/person-avatar";
import { NFC_ERROR_MESSAGES, createTapDebouncer, nfcSupported, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { afterFlush, enqueue, flushQueue, loadQueue, newClientId, saveQueue, type QueuedTap } from "@/lib/offline-queue";
import { speak, warmUpVoices } from "@/lib/greeting";
import { phraseForTap, phraseText, type Phrase } from "@/lib/voice-phrases";
import { prefetchPhrases, sayPhrase } from "@/lib/voice-client";
import { play, soundLengthMs, unlockAudio } from "@/lib/sound";
import { cn } from "@/lib/utils";
import type { LessonChoice, TapResponse } from "@/app/api/tap/route";
import { FLAG_LABEL, formatMinutes } from "@/lib/lessons";
import { backAfter, type BreakReason } from "@/lib/staff-breaks";
import { createQrReader } from "@/lib/qr-reader";
import { readKind, readToken, subscribeToken, writeKind, writeToken } from "./kiosk-store";
import { ChurchDesk } from "./church-desk";
import { clearRoster, loadRoster, localPhoto, lookupCard, lookupStudent, rosterProgress, rosterSize, searchRoster, subscribeRoster, syncRoster, type RosterEntry } from "./roster";
import { createSnapCamera, saveSnap, sendSnap, takeSnap, type SnapCamera } from "./snap";
import { HelpButton } from "@/components/safety/help-button";
import { C, FooterButton, NoCardConfirmScreen, NoCardFindScreen, NotRecognisedScreen, ParentAlertLine, PERSON_MS, PersonScreen, UNKNOWN_MS, WaitingScreen, durationSince, formatCardId, greetingNow, type Accent, type Field } from "./screens";

/** How long a tap's result stays on screen before the kiosk is ready for the next child. */
const RESULT_MS = 4000;
/** The teacher menu waits this long for a choice (each touch restarts it). */
const MENU_MS = 15_000;
/** Pickup confirmation and code entry wait longer: staff check faces before releasing a child. */
const PICKUP_MS = 60_000;
/** How often the kiosk checks for a roll call (faster while one is running). */
const EMERGENCY_POLL_MS = 10_000;
const EMERGENCY_POLL_ACTIVE_MS = 4_000;

type EmergencyState = { available: boolean; active: { id: string; kind: "real" | "drill"; started_at: string; counts: { total: number; safe: number; missing: number } } | null };
const HEARTBEAT_MS = 60_000;
const FLUSH_MS = 20_000;
const REQUEST_TIMEOUT_MS = 8000;

type SchoolInfo = { name: string; logo_url: string | null; timezone: string; kind?: string; handover?: boolean; photo_snap?: { adults: boolean } | null; help?: boolean };
type Screen =
  | { kind: "idle" }
  /** pending: shown from the device's roster at once, "checking" until the server answers, or "saved" when offline. */
  | { kind: "result"; data: TapResponse; uid?: string; tapKey?: number; pending?: "checking" | "saved" }
  | { kind: "menu"; data: TapResponse; error?: string }
  | { kind: "break"; data: TapResponse; error?: string }
  | { kind: "pickup"; data: TapResponse; error?: string }
  | { kind: "code"; error?: string }
  | { kind: "pin"; error?: string }
  | { kind: "qr"; error?: string }
  | { kind: "staff"; data: TapResponse; uid: string; error?: string }
  | { kind: "saved_offline" }
  /** Forgot their card: find the student, then a member of staff taps their own card to confirm. */
  | { kind: "nocard_find" }
  | { kind: "nocard_confirm"; entry: RosterEntry; photo: string | null; error?: string; busy?: boolean };

const noop = () => () => {};
/** The same card read again within this window is one tap (double reads, a card held still). */
const DOUBLE_READ_MS = 3000;
/** How often the kiosk refreshes its copy of the school's cards and photos. */
const ROSTER_SYNC_MS = 3 * 60_000;

/** Results drawn by the new gate screens: how long each stays up. */
function resultMs(d: TapResponse, pending?: "checking" | "saved"): number {
  if (pending === "checking") return 12_000; // the server's answer replaces it long before this
  if (d.action === "unknown" || d.action === "blocked") return UNKNOWN_MS;
  if (["signed_in", "signed_out", "duplicate", "picked_up", "dropped_off", "lesson_started", "lesson_ended", "stepped_out", "staff_back"].includes(d.action)) return PERSON_MS;
  return RESULT_MS;
}

/** Loads and decodes the photo before the screen changes, so it appears together with the name. Never waits long. */
function preloadPhoto(url?: string | null, maxMs = 450): Promise<void> {
  if (!url) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    const done = () => resolve();
    const t = setTimeout(done, maxMs);
    img.decoding = "async";
    img.src = url;
    (img.decode ? img.decode() : Promise.reject()).then(() => { clearTimeout(t); done(); }, () => { clearTimeout(t); done(); });
  });
}

export async function api(path: string, token: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(path, {
      ...init,
      signal: ctrl.signal,
      cache: "no-store",
      headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
  } finally {
    clearTimeout(t);
  }
}

export function KioskApp() {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  const kind = useSyncExternalStore(subscribeToken, readKind, () => null);
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  const preview = useSyncExternalStore(noop, previewParam, () => null);
  if (!hydrated) return <div className="min-h-dvh" style={{ background: C.bg }} />;
  if (preview) return <KioskPreview which={preview} />;
  if (!token) return <Setup />;
  return kind === "church" ? <ChurchDesk key={token} token={token} /> : <Kiosk token={token} />;
}

// ---------------------------------------------------------------------------
// First-time setup: paste the device token from Dashboard → Devices
// ---------------------------------------------------------------------------
function Setup({ message }: { message?: string }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(message ?? null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = value.trim();
    setBusy(true);
    setError(null);
    try {
      const res = await api("/api/kiosk", t);
      if (res.ok) {
        writeKind((await res.json().catch(() => null))?.school?.kind ?? null); // a church's tablet opens the check-in desk
        writeToken(t);
      }
      else setError((await res.json().catch(() => ({}))).error ?? "That token didn't work.");
    } catch {
      setError("No connection to TapIn. Check the internet and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main" className="theme-light relative flex min-h-dvh flex-col items-center justify-center gap-8 overflow-hidden bg-[#03201e] p-6">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(900px_600px_at_80%_-10%,rgb(45_212_191/0.32),transparent_60%),radial-gradient(700px_500px_at_10%_110%,rgb(245_158_11/0.16),transparent_60%)]" />
      <form onSubmit={submit} className="relative w-full max-w-md rounded-2xl bg-card p-8 shadow-2xl">
        <Logo className="size-14" animated />
        <h1 className="mt-4 text-2xl font-semibold text-ink">Set up this kiosk</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          In the TapIn dashboard, go to <strong>Devices → Register kiosk</strong>, then paste the device token here. You only do this once.
        </p>
        <label htmlFor="token" className="mt-6 block text-sm font-medium text-ink">Device token</label>
        <input id="token" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false}
          className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" placeholder="tapin_dev_…" />
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={busy || value.trim().length < 20}
          className="mt-6 h-12 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-50">
          {busy ? "Checking…" : "Connect kiosk"}
        </button>
      </form>
      <PoweredBy onDark className="relative" />
    </main>
  );
}

// ---------------------------------------------------------------------------
// The kiosk
// ---------------------------------------------------------------------------
function Kiosk({ token }: { token: string }) {
  // Last known school (name and timezone) so an offline start still shows the right school.
  const [school, setSchool] = useState<SchoolInfo | null>(() => {
    try {
      const raw = localStorage.getItem("tapin.kiosk.school");
      return raw ? ({ ...JSON.parse(raw), logo_url: null } as SchoolInfo) : null;
    } catch {
      return null;
    }
  });
  const [deviceName, setDeviceName] = useState<string>("");
  const [screen, setScreen] = useState<Screen>({ kind: "idle" });
  const [scanning, setScanning] = useState(false);
  const [nfcError, setNfcError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  const [fatal, setFatal] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [cameraCheck, setCameraCheck] = useState(false);
  // Photo at every tap: the camera stays ready while the school has it on (and steps aside for screens that use it).
  const camera = useRef<SnapCamera | null>(null);
  const [getCamera] = useState(() => () => camera.current); // stable, for the camera check screen
  const photoSnap = school?.photo_snap ?? null;
  const cameraWanted = !!photoSnap && screen.kind !== "staff" && screen.kind !== "qr";
  useEffect(() => {
    if (!cameraWanted) return;
    const cam = (camera.current ??= createSnapCamera());
    void cam.start();
    return () => cam.stop();
  }, [cameraWanted]);
  const postSnap = (clientId: string, photo: string) => sendSnap((body) => api("/api/tap/photo", token, { method: "POST", body }), clientId, photo);
  const [emergency, setEmergency] = useState<EmergencyState>({ available: false, active: null });
  /** Taps sent and not answered yet: "Reading card…" shows the instant a card touches. */
  const [reading, setReading] = useState(0);
  /** "Arrived today 186 / 240" on the waiting screen: from the server each minute, bumped locally on each arrival. */
  const [today, setToday] = useState<{ arrived: number; total: number } | null>(null);

  const queueRef = useRef<QueuedTap[]>([]);
  /** The newest tap: an older tap's late answer never replaces what is on screen (or speaks over it). */
  const tapSeq = useRef(0);
  /** While "No card?" waits for a staff card, the next card tapped is that confirmation, not a sign-in. */
  const noCard = useRef<{ entry: RosterEntry; photo: string | null } | null>(null);
  const answered = useRef(0);
  const lastRosterSync = useRef(0);
  /** The logo's download link lasts an hour: keep the same one between check-ins so the logo doesn't reload. */
  const logo = useRef<{ url: string | null; at: number }>({ url: null, at: 0 });
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopNfc = useRef<(() => void) | null>(null);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const flushing = useRef(false);
  const supported = useSyncExternalStore(noop, nfcSupported, () => false);

  const show = (s: Screen) => {
    setScreen(s);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (s.kind !== "nocard_confirm") noCard.current = null;
    if (s.kind !== "idle") resetTimer.current = setTimeout(() => { noCard.current = null; setScreen({ kind: "idle" }); }, s.kind === "menu" || s.kind === "break" ? MENU_MS : s.kind === "pickup" || s.kind === "code" || s.kind === "pin" || s.kind === "qr" || s.kind === "nocard_find" || s.kind === "nocard_confirm" ? PICKUP_MS : s.kind === "staff" ? MENU_MS : s.kind === "result" ? resultMs(s.data, s.pending) : RESULT_MS);
  };

  /** A one-day pickup code typed on the kiosk. */
  const submitCode = async (code: string) => {
    try {
      const res = await api("/api/pickup/code", token, { method: "POST", body: JSON.stringify({ code }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) return presentResult(out as TapResponse);
      if (handleAuthFailure(res.status, out.error)) return;
      play("error");
      show({ kind: "code", error: out.error ?? "That code didn't work." });
    } catch {
      show({ kind: "code", error: "No connection. Pickup needs the kiosk to be online." });
    }
  };

  /** A pickup QR code seen by the camera (a person's pass, or a one-day code). */
  const submitQr = async (text: string) => {
    try {
      const res = await api("/api/pickup/qr", token, { method: "POST", body: JSON.stringify({ text }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) return presentResult(out as TapResponse);
      if (handleAuthFailure(res.status, out.error)) return;
      play("error");
      show({ kind: "qr", error: out.error ?? "That QR code didn't work." });
    } catch {
      show({ kind: "qr", error: "No connection. Pickup needs the kiosk to be online." });
    }
  };

  /** Staff confirmed which children are leaving. */
  const confirmPickup = async (data: TapResponse) => {
    try {
      const res = await api("/api/pickup", token, { method: "POST", body: JSON.stringify({ handover_id: data.handover_id }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) return presentResult(out as TapResponse);
      if (handleAuthFailure(res.status, out.error)) return;
      show({ kind: "pickup", data, error: out.error ?? "That didn't work. Please try again." });
    } catch {
      show({ kind: "pickup", data, error: "No connection. Pickup needs the kiosk to be online." });
    }
  };

  /** A staff member's PIN and/or the kiosk photo, sent with the same card. A new tap: time and id are now. */
  const submitStaff = async (uid: string, data: TapResponse, pin: string | undefined, photo: string) => {
    try {
      const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({ uid, tapped_at: new Date().toISOString(), client_id: newClientId(), pin, photo }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (handleAuthFailure(res.status, out.error)) return;
        return show({ kind: "staff", data, uid, error: out.error ?? "That didn't work. Please try again." });
      }
      const r = out as TapResponse;
      if (r.action === "staff_check") {
        play("error");
        return show({ kind: "staff", data: r, uid, error: r.notice ?? "Please try again." });
      }
      presentResult(r);
    } catch {
      show({ kind: "staff", data, uid, error: "No connection. Staff check-in needs the kiosk to be online." });
    }
  };

  /** The teacher chose on the menu: start a lesson or sign out. Times are set by the server. */
  const choose = async (data: TapResponse, body: { choice: "start"; class_id: string; subject_id: string } | { choice: "sign_out" }) => {
    try {
      const res = await api("/api/lesson", token, { method: "POST", body: JSON.stringify({ tap_id: data.tap_id, ...body }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) return presentResult(out as TapResponse);
      if (handleAuthFailure(res.status, out.error)) return;
      show({ kind: "menu", data, error: out.error ?? "That didn't work. Please try again." });
    } catch {
      show({ kind: "menu", data, error: "No connection. Lessons can't start while the kiosk is offline." });
    }
  };

  /** Office: going home, or stepping out. Times are set by the server. */
  const chooseBreak = async (data: TapResponse, body: { choice: "home" } | { choice: "out"; reason: BreakReason }) => {
    try {
      const res = await api("/api/kiosk/break", token, { method: "POST", body: JSON.stringify({ tap_id: data.tap_id, ...body }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) return presentResult(out as TapResponse);
      if (handleAuthFailure(res.status, out.error)) return;
      show({ kind: "break", data, error: out.error ?? "That didn't work. Please try again." });
    } catch {
      show({ kind: "break", data, error: "No connection. Please try again in a moment." });
    }
  };

  const handleAuthFailure = (status: number, error?: string) => {
    if (status === 401) {
      void clearRoster();
      writeToken(null);
      return true;
    }
    if (status === 403) {
      setFatal(error ?? "This kiosk has been revoked. Ask the school admin to register it again.");
      return true;
    }
    return false;
  };

  const persistQueue = (q: QueuedTap[]) => {
    queueRef.current = q;
    saveQueue(localStorage, q);
    setQueued(q.length);
  };

  const flush = async () => {
    if (flushing.current || queueRef.current.length === 0) return;
    flushing.current = true;
    try {
      const sending = queueRef.current;
      const { remaining } = await flushQueue(sending, async (t) => {
        const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({ uid: t.uid, tapped_at: t.tapped_at, client_id: t.client_id }) });
        if (res.status === 401 || res.status === 403) return null; // keep taps until the kiosk is fixed
        // The photo taken at that tap goes up now that the tap is in (with its real tap time).
        if (res.ok) void takeSnap(t.client_id).then((photo) => { if (photo) void postSnap(t.client_id, photo); });
        return res.status;
      });
      const left = afterFlush(sending, remaining, queueRef.current); // keeps taps saved during the flush
      persistQueue(left);
      if (left.length === 0) setOnline(true);
    } finally {
      flushing.current = false;
    }
  };

  /** "No card?": the student was chosen; show their face and wait for a staff card. */
  const pickNoCard = async (entry: RosterEntry) => {
    const photo = await localPhoto(entry.photo);
    noCard.current = { entry, photo };
    show({ kind: "nocard_confirm", entry, photo });
  };

  /** A card tapped while "No card?" waits: it must be a staff card, then the student is signed in or out. */
  const confirmNoCard = async (staffUid: string, pick: { entry: RosterEntry; photo: string | null }) => {
    const local = lookupCard(staffUid);
    if (local && local.type !== "staff") {
      play("error");
      show({ kind: "nocard_confirm", ...pick, error: "That's a student card. A member of staff must tap their own staff card." });
      return;
    }
    show({ kind: "nocard_confirm", ...pick, busy: true });
    try {
      const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({
        uid: "NOCARD", tapped_at: new Date().toISOString(), client_id: newClientId(), no_card: { student_id: pick.entry.id, staff_uid: staffUid },
      }) });
      const body = (await res.json().catch(() => ({}))) as TapResponse & { error?: string };
      if (!res.ok) {
        if (handleAuthFailure(res.status, body.error)) return;
        play("error");
        show({ kind: "nocard_confirm", ...pick, error: body.error ?? "That didn't work. Please try again." });
        return;
      }
      setOnline(true);
      noCard.current = null;
      if (pick.photo) body.photo_url = pick.photo;
      presentResult(body);
    } catch {
      play("error");
      show({ kind: "nocard_confirm", ...pick, error: "No connection. Sign them in from the dashboard later (Today → their class → No card)." });
    }
  };

  const onTap = (uid: string) => {
    if (noCard.current) {
      play("read");
      void confirmNoCard(uid, noCard.current);
      return;
    }
    // Instant feedback: the tick at once, and the person straight from the device's roster when the card is known.
    play("read");
    const key = ++tapSeq.current;
    const tappedAt = new Date().toISOString();
    const clientId = newClientId();
    const entry = lookupCard(uid);
    const photo = entry ? localPhoto(entry.photo) : null;
    const isCurrent = () => tapSeq.current === key;
    // Photo at every tap: a child with photo consent, or (if allowed) an adult's pickup card. Never staff.
    const snapFor = !photoSnap ? null : entry ? (entry.type === "student" && entry.consent ? "child" : null) : photoSnap.adults ? "adult" : null;
    const shot = snapFor ? camera.current?.snap() ?? null : null;
    const SNAP_RESULTS = snapFor === "child" ? ["signed_in", "signed_out", "pickup", "held", "handover", "dropped_off"] : ["pickup", "dropped_off"];
    const afterAnswer = (action: string) => {
      if (!snapFor) return;
      if (!SNAP_RESULTS.includes(action)) return;
      // A child's alert waits briefly for the photo: send it, or "" at once if the camera had nothing.
      void (shot ?? Promise.resolve(null)).then((p) => { if (p || snapFor === "child") void postSnap(clientId, p ?? ""); });
    };
    if (entry) {
      void photo!.then((url) => {
        if (isCurrent() && answered.current !== key) show({ kind: "result", data: rosterData(entry, url, school?.timezone), uid, tapKey: key, pending: "checking" });
      });
    } else {
      setReading((n) => n + 1);
    }
    // Every tap goes to the server straight away (not one after another), so a queue never builds at the gate.
    void (async () => {
      try {
        const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({ uid, tapped_at: tappedAt, client_id: clientId }) });
        if (res.status >= 500 || res.status === 429) throw new Error("server");
        const body = (await res.json()) as TapResponse & { error?: string };
        setOnline(true);
        void flush();
        if (!res.ok) {
          if (!handleAuthFailure(res.status, body.error) && isCurrent()) show({ kind: "result", data: { action: "unknown", time: "" }, uid, tapKey: key });
          return;
        }
        afterAnswer(body.action);
        if (!isCurrent()) {
          // A newer tap is on screen: count this one, but don't show or say it.
          if (body.action === "signed_in" && body.class !== "Staff") setToday((t) => (t ? { ...t, arrived: Math.min(t.total, t.arrived + 1) } : t));
          return;
        }
        answered.current = key;
        if (body.action === "staff_check") {
          play("duplicate");
          show({ kind: "staff", data: body, uid });
          return;
        }
        // Keep the photo already on screen (the device's copy); otherwise load the server's before showing it.
        const local = photo ? await photo : null;
        if (local && (body.action === "signed_in" || body.action === "signed_out" || body.action === "duplicate" || body.action === "lesson_started" || body.action === "lesson_ended" || body.action === "staff_back" || body.action === "break_menu")) body.photo_url = local;
        else await preloadPhoto(body.photo_url);
        if (isCurrent()) presentResult(body, uid, key);
      } catch {
        // Offline or server trouble: keep the tap and send it later (same time, same id: never lost, never counted twice).
        setOnline(false);
        persistQueue(enqueue(queueRef.current, { client_id: clientId, uid, tapped_at: tappedAt }));
        if (shot) void shot.then((p) => { if (p) void saveSnap(clientId, p); });
        if (!isCurrent()) return;
        answered.current = key;
        play("saved");
        if (entry) show({ kind: "result", data: rosterData(entry, photo ? await photo : null, school?.timezone), uid, tapKey: key, pending: "saved" });
        else show({ kind: "saved_offline" });
      } finally {
        if (!entry) setReading((n) => Math.max(0, n - 1));
      }
    })();
  };

  /** The school voice (ElevenLabs) when set up, otherwise the device voice: same words either way. */
  const say = (p: Phrase, delayMs: number) => void sayPhrase(p, phraseText(p), { token, delayMs });

  const presentResult = (data: TapResponse, uid?: string, tapKey?: number) => {
    // Results that don't come from a card tap (pickup code, QR, lesson menu) also replace older taps' answers.
    if (tapKey === undefined) answered.current = tapKey = ++tapSeq.current;
    const name = data.first_name ?? "";
    if (data.action === "signed_in" && data.class !== "Staff") setToday((t) => (t ? { ...t, arrived: Math.min(t.total, t.arrived + 1) } : t));
    if (data.action === "pickup") {
      show({ kind: "pickup", data });
      play("duplicate");
      say({ kind: "pickup_wait" }, soundLengthMs("duplicate"));
      return;
    }
    if (data.action === "dropped_off") {
      show({ kind: "result", data, uid, tapKey });
      play("signIn");
      say({ kind: "dropoff", name: (data.name ?? "").split(" ")[0] ?? "", child: data.spoken ?? "" }, soundLengthMs("signIn"));
      return;
    }
    if (data.action === "held") {
      show({ kind: "result", data, uid, tapKey });
      play("duplicate");
      say({ kind: "held", name }, soundLengthMs("duplicate"));
      return;
    }
    if (data.action === "pickup_refused") {
      show({ kind: "result", data, uid, tapKey });
      play("error");
      say({ kind: "pickup_refused" }, soundLengthMs("error"));
      // After the warning, back to the same pickup so staff can carry on with the right children.
      const back = data.window;
      if (back) {
        if (resetTimer.current) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => show({ kind: "pickup", data: { ...back, time: data.time } as TapResponse }), RESULT_MS + 1500);
      }
      return;
    }
    if (data.action === "safe") {
      if (data.counts) setEmergency((e) => (e.active ? { ...e, active: { ...e.active, counts: data.counts! } } : e));
      show({ kind: "result", data, uid, tapKey });
      play("signIn");
      say({ kind: "safe", name }, soundLengthMs("signIn"));
      return;
    }
    if (data.action === "picked_up") {
      show({ kind: "result", data, uid, tapKey });
      play("signOut");
      say({ kind: "pickup", name: (data.name ?? "").split(" ")[0] ?? "", child: data.spoken ?? "" }, soundLengthMs("signOut"));
      return;
    }
    if (data.action === "not_authorised") {
      show({ kind: "result", data, uid, tapKey });
      play("error");
      say({ kind: "not_authorised" }, soundLengthMs("error"));
      return;
    }
    if (data.action === "menu") {
      show({ kind: "menu", data });
      play("duplicate");
      say({ kind: "choose", name }, soundLengthMs("duplicate"));
      return;
    }
    if (data.action === "break_menu") {
      show({ kind: "break", data });
      play("duplicate");
      say({ kind: "step_choose", name }, soundLengthMs("duplicate"));
      return;
    }
    show({ kind: "result", data, uid, tapKey });
    if (data.action === "stepped_out" || data.action === "staff_back") {
      const back = data.action === "staff_back";
      play(back ? "signIn" : "signOut");
      say({ kind: back ? "welcome_back" : "stepped_out", name }, soundLengthMs(back ? "signIn" : "signOut"));
    } else if (data.action === "lesson_started" || data.action === "lesson_ended") {
      const sound = data.action === "lesson_started" ? "signIn" : "signOut";
      play(sound);
      say({ kind: data.action === "lesson_started" ? "lesson_start" : "lesson_end", name }, soundLengthMs(sound));
    } else if (data.action === "staff_refused") {
      play("error"); // the reason is on screen; no voice (it would say "card not recognised")
    } else if (data.action === "unknown" || data.action === "blocked") {
      play("error");
      say({ kind: "unknown" }, soundLengthMs("error"));
    } else if (data.action === "signed_in" || data.action === "signed_out") {
      const sound = data.action === "signed_in" ? "signIn" : "signOut";
      play(sound);
      say(phraseForTap(data.action, data.first_name ?? "", localHour(school?.timezone)), soundLengthMs(sound));
    } else {
      play("duplicate");
      say({ kind: data.reason === "already_signed_out" ? "already_out" : "already_in" }, soundLengthMs("duplicate"));
    }
  };

  // Heartbeat + queue restore + periodic flush.
  useEffect(() => {
    document.documentElement.classList.remove("dark"); // the kiosk has its own colours
    warmUpVoices();
    void loadRoster();
    queueRef.current = loadQueue(localStorage);
    setQueued(queueRef.current.length);
    let cancelled = false;
    const beat = async () => {
      try {
        const res = await api("/api/kiosk", token);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          if (!handleAuthFailure(res.status, body.error)) setOnline(false);
          return;
        }
        writeKind(body.school.kind);
        const fresh = (body.school.logo_url as string | null) ?? null;
        if (!fresh) logo.current = { url: null, at: 0 };
        else if (!logo.current.url || Date.now() - logo.current.at > 50 * 60_000) logo.current = { url: fresh, at: Date.now() };
        setSchool({ ...body.school, logo_url: logo.current.url });
        if (body.today) setToday(body.today);
        try {
          localStorage.setItem("tapin.kiosk.school", JSON.stringify({ name: body.school.name, timezone: body.school.timezone, photo_snap: body.school.photo_snap ?? null }));
        } catch {
          // storage blocked: the school name shows once online
        }
        setDeviceName(body.device.name);
        setOnline(true);
        void flush();
        // The device's copy of cards and photos: refreshed every few minutes (a quick "nothing changed" otherwise).
        if (Date.now() - lastRosterSync.current > ROSTER_SYNC_MS) {
          lastRosterSync.current = Date.now();
          void syncRoster((path, init) => api(path, token, init));
        }
      } catch {
        if (!cancelled) setOnline(false);
      }
    };
    void beat();
    const hb = setInterval(beat, HEARTBEAT_MS);
    const fl = setInterval(() => void flush(), FLUSH_MS);
    const onOnline = () => void beat();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", () => setOnline(false));
    return () => {
      cancelled = true;
      clearInterval(hb);
      clearInterval(fl);
      window.removeEventListener("online", onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Emergency roll call: started here (PIN) or from the dashboard; checked every few seconds.
  const emergencyActive = !!emergency.active;
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const res = await api("/api/emergency", token);
        if (res.ok && !cancelled) setEmergency(await res.json());
      } catch {
        // offline: keep showing the last known state
      }
    };
    void check();
    const t = setInterval(check, emergencyActive ? EMERGENCY_POLL_ACTIVE_MS : EMERGENCY_POLL_MS);
    return () => { cancelled = true; clearInterval(t); };
  }, [token, emergencyActive]);

  const startEmergency = async (pin: string, kind: "real" | "drill") => {
    try {
      const res = await api("/api/emergency", token, { method: "POST", body: JSON.stringify({ pin, kind }) });
      const out = await res.json().catch(() => ({}));
      if (res.ok) {
        setEmergency(out as EmergencyState);
        show({ kind: "idle" });
        play("error");
        say({ kind: "emergency" }, soundLengthMs("error"));
        return;
      }
      if (handleAuthFailure(res.status, out.error)) return;
      show({ kind: "pin", error: out.error ?? "That didn't work." });
    } catch {
      show({ kind: "pin", error: "No connection. Start the roll call from the dashboard or by phone." });
    }
  };

  // USB keyboard-style readers (e.g. ACR122U with the TapIn reader helper) work at all times.
  // The same card again within 3 s is one tap: readers can re-send a card that is held still.
  useEffect(() => {
    const shouldHandle = createTapDebouncer(DOUBLE_READ_MS);
    const read = createWedgeReader((uid) => { if (shouldHandle(uid)) onTap(uid); });
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (read(e.key, e.timeStamp)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Keep the screen awake while scanning (re-acquired when the tab becomes visible again).
  useEffect(() => {
    if (!scanning) return;
    const acquire = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
        wakeLock.current = (await nav.wakeLock?.request("screen")) ?? null;
      } catch {
        // not supported / denied — screen-always-on setting covers it
      }
    };
    void acquire();
    const onVis = () => document.visibilityState === "visible" && void acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      void wakeLock.current?.release().catch(() => {});
    };
  }, [scanning]);

  useEffect(() => () => stopNfc.current?.(), []);

  // Offline start: a service worker keeps a copy of the kiosk on the device (kiosk pages only).
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { scope: "/kiosk" }).catch(() => {});
  }, []);

  const startScanning = async () => {
    setNfcError(null);
    // NFC FIRST, before anything else is awaited. Chrome only asks for NFC permission during the tap itself;
    // going full screen first uses that tap up, and Chrome then refuses NFC without asking.
    let failed = false;
    const nfc = supported
      ? startNfcScan({
          onUid: onTap,
          debounceMs: DOUBLE_READ_MS,
          onError: (kind: NfcErrorKind) => {
            if (kind === "read_failed") return;
            failed = true;
            setNfcError(NFC_ERROR_MESSAGES[kind]);
            setScanning(false);
          },
        })
      : null;
    // Prime audio and speech on the same tap so later greetings are allowed to play.
    unlockAudio();
    speak(" ");
    prefetchPhrases([{ kind: "unknown" }, { kind: "already_in" }, { kind: "already_out" }], token);
    if (nfc) {
      stopNfc.current = await nfc;
      if (failed) return;
    }
    setScanning(true);
    // Full screen last, and optional (the corner button does it too).
    document.documentElement.requestFullscreen?.().catch(() => {});
  };

  /** Plays exactly what a child hears at the gate, so the volume can be set before the first morning. */
  const testSound = () => {
    unlockAudio();
    play("signIn");
    say(phraseForTap("signed_in", "Chioma", localHour(school?.timezone)), soundLengthMs("signIn"));
  };

  if (fatal) {
    return (
      <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-slate-900 p-8 text-center text-white">
        <XCircle className="size-20 text-red-400" aria-hidden />
        <h1 className="text-4xl font-semibold">Kiosk not active</h1>
        <p className="max-w-lg text-xl text-white/80">{fatal}</p>
        <button className="rounded-lg bg-white/10 px-5 py-3 text-lg" onClick={() => { writeToken(null); setFatal(null); }}>Set up again</button>
      </main>
    );
  }

  const pickups = scanning && (school?.kind ?? "school") === "school";
  const controls = (
    <>
      <FooterButton onClick={testSound}><Volume2 className="size-4" aria-hidden /> Test sound</FooterButton>
      {pickups && <FooterButton onClick={() => show({ kind: "code" })}><KeyRound className="size-4" aria-hidden /> Pickup code</FooterButton>}
      {pickups && <FooterButton onClick={() => show({ kind: "qr" })}><QrCode className="size-4" aria-hidden /> Scan QR</FooterButton>}
      {pickups && <FooterButton onClick={() => show({ kind: "nocard_find" })}><UserSearch className="size-4" aria-hidden /> No card?</FooterButton>}
      {scanning && emergency.available && <FooterButton danger onClick={() => show({ kind: "pin" })}><Siren className="size-4" aria-hidden /> Emergency</FooterButton>}
      <FooterButton onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}><Maximize className="size-4" aria-hidden /><span className="sr-only">Full screen</span></FooterButton>
      <FooterButton onClick={() => setShowSettings(true)}><Settings className="size-4" aria-hidden /><span className="sr-only">Kiosk settings</span></FooterButton>
    </>
  );
  const gate = screen.kind === "result"
    ? <GateResult key={screen.tapKey !== undefined ? `t${screen.tapKey}` : `${screen.data.tap_id ?? ""}:${screen.data.time}:${screen.data.name ?? ""}:${screen.data.action}`} data={screen.data} uid={screen.uid}
        pending={screen.pending} school={school} place={deviceName || school?.name || "TapIn"} token={token} />
    : null;

  return (
    <main id="main" className="theme-light relative min-h-dvh select-none overflow-hidden">
      {screen.kind === "idle" && emergency.active && (
        <Assembly active={emergency.active} scanning={scanning} onStart={startScanning} />
      )}
      {screen.kind === "idle" && !emergency.active && (
        <WaitingScreen schoolName={school?.name ?? "TapIn"} logoUrl={school?.logo_url} deviceName={deviceName} timeZone={school?.timezone ?? "Africa/Lagos"}
          today={today} handover={!!school?.handover && (school.kind ?? "school") === "school"} scanning={scanning}
          notice={scanning && !supported ? "USB card reader mode: tap cards on the reader." : undefined} error={nfcError} controls={controls}
          startButton={scanning ? undefined : (
            <button type="button" onClick={startScanning} className="inline-flex h-16 items-center gap-3 rounded-xl px-8 text-[22px] font-bold transition-transform active:scale-95" style={{ background: C.green, color: "#052E16" }}>
              <Nfc className="size-7" aria-hidden /> Start scanning
            </button>
          )} />
      )}
      {screen.kind === "result" && (gate ?? <Result key={screen.data.time + (screen.data.name ?? "") + screen.data.action} data={screen.data} place={deviceName || school?.name || "TapIn"} />)}
      {screen.kind === "menu" && (
        <TeacherMenu key={String(screen.data.tap_id) + (screen.error ?? "")} data={screen.data} error={screen.error}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })}
          onStart={(c) => void choose(screen.data, { choice: "start", class_id: c.class_id, subject_id: c.subject_id })}
          onSignOut={() => void choose(screen.data, { choice: "sign_out" })} />
      )}
      {screen.kind === "break" && (
        <BreakMenu key={String(screen.data.tap_id) + (screen.error ?? "")} data={screen.data} error={screen.error}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })}
          onHome={() => void chooseBreak(screen.data, { choice: "home" })} onOut={(reason) => void chooseBreak(screen.data, { choice: "out", reason })} />
      )}
      {screen.kind === "saved_offline" && <SavedOffline />}
      {screen.kind === "nocard_find" && (
        <NoCardFindScreen search={(q) => searchRoster(q)} onPick={(m) => { const e = lookupStudent(m.id); if (e) void pickNoCard(e); }}
          onCancel={() => show({ kind: "idle" })} onActivity={() => show(screen)} />
      )}
      {screen.kind === "nocard_confirm" && (
        <NoCardConfirmScreen name={screen.entry.name} subtitle={[screen.entry.class, screen.entry.idNo ? `ID ${screen.entry.idNo}` : null].filter(Boolean).join(" · ")}
          photoUrl={screen.photo} error={screen.error} busy={screen.busy} onCancel={() => show({ kind: "idle" })} onActivity={() => show(screen)} />
      )}
      {screen.kind === "pickup" && (
        <PickupConfirm key={`${screen.data.handover_id}:${(screen.data.children ?? []).filter((c) => c.matched).length}:${screen.error ?? ""}:${screen.data.notice ?? ""}`} data={screen.data} error={screen.error}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })} onConfirm={() => void confirmPickup(screen.data)} />
      )}
      {screen.kind === "pin" && (
        <PinEntry key={screen.error ?? "pin"} error={screen.error} onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })} onSubmit={(p, k) => void startEmergency(p, k)} />
      )}
      {screen.kind === "qr" && (
        <QrScan key={screen.error ?? "qr"} error={screen.error} onCancel={() => show({ kind: "idle" })} onCode={(t) => void submitQr(t)} onCodeEntry={() => show({ kind: "code" })} />
      )}
      {screen.kind === "code" && (
        <CodeEntry key={screen.error ?? "code"} error={screen.error} onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })} onSubmit={(c) => submitCode(c)} />
      )}
      {screen.kind === "staff" && (
        <StaffCheck key={`${screen.uid}:${screen.error ?? ""}`} data={screen.data} error={screen.error}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })} onSubmit={(pin, photo) => void submitStaff(screen.uid, screen.data, pin, photo)} />
      )}

      {reading > 0 && <Reading />}

      {/* Offline: a small, discreet note in the corner; taps keep working and are sent later. */}
      {(!online || queued > 0) && (
        <span className="pointer-events-none fixed left-3 top-3 z-30 flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold" role="status"
          style={{ background: "rgba(15,23,42,0.85)", color: "#FCD34D", border: "1px solid rgba(251,191,36,0.35)" }}>
          <span className="size-2 rounded-full bg-amber-400" aria-hidden /> Offline – taps saved{queued ? ` (${queued})` : ""}
        </span>
      )}

      {cameraCheck && <CameraCheck getCamera={getCamera} onClose={() => setCameraCheck(false)} />}
      {showSettings && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-ink/70 p-6" role="dialog" aria-modal="true" aria-label="Kiosk settings">
          <div className="w-full max-w-sm rounded-2xl bg-card p-6 text-ink shadow-xl">
            <h2 className="text-xl font-semibold">Kiosk settings</h2>
            <p className="mt-2 text-sm text-muted-foreground">{deviceName || "This kiosk"} · {school?.name ?? "Connecting…"}</p>
            <RosterStatus />
            {queued > 0 && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">{queued} taps waiting to send. Don&apos;t disconnect the kiosk until they&apos;re sent.</p>}
            <div className="mt-6 flex flex-col gap-2">
              <button className="h-11 rounded-lg bg-brand font-semibold text-white" onClick={() => setShowSettings(false)}>Back to scanning</button>
              {photoSnap && <button className="h-11 rounded-lg border border-border font-semibold" onClick={() => { setShowSettings(false); setCameraCheck(true); }}>Check camera</button>}
              <button className="h-11 rounded-lg border border-red-200 font-semibold text-red-700"
                onClick={() => { if (confirm("Disconnect this kiosk? You'll need a device token to set it up again.")) { void clearRoster(); writeToken(null); } }}>
                Disconnect kiosk
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}


/**
 * Kiosk setup: the live picture from the camera that snaps each tap, with a guide for where a child's face
 * should be, and a light meter, so the angle and lighting can be set at each gate.
 */
function CameraCheck({ getCamera, onClose }: { getCamera: () => SnapCamera | null; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [light, setLight] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    const el = video.current;
    const camera = getCamera();
    void (async () => {
      const ok = camera ? await camera.start() : false;
      const stream = camera?.stream();
      if (cancelled) return;
      if (!ok || !stream || !el) { setError("The camera isn't available. Allow camera access for this site in the browser settings."); return; }
      el.srcObject = stream;
      await el.play().catch(() => {});
      const c = document.createElement("canvas");
      c.width = 32; c.height = 24;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      timer = setInterval(() => {
        const v = el;
        if (!ctx || !v.videoWidth) return;
        ctx.drawImage(v, 0, 0, 32, 24);
        const d = ctx.getImageData(0, 0, 32, 24).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
        setLight(Math.round(sum / (d.length / 4)));
      }, 500);
    })();
    return () => { cancelled = true; if (timer) clearInterval(timer); if (el) el.srcObject = null; };
  }, [getCamera]);
  const verdict = light === null ? "Checking the light…" : light < 60 ? "Too dark: add light at the gate, or move the kiosk away from a bright window behind the children." : light > 200 ? "Too bright: avoid direct sun or a light pointing at the camera." : "Lighting is good.";
  return (
    <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-5 bg-[#03201e] p-6 text-white" role="dialog" aria-modal="true" aria-label="Camera check">
      <h2 className="text-2xl font-semibold">Camera check</h2>
      <p className="max-w-lg text-center text-white/80">Ask a child to stand where they tap their card. Their face should sit inside the oval.</p>
      <div className="relative aspect-[4/3] w-full max-w-xl overflow-hidden rounded-2xl bg-black ring-4 ring-white/20">
        <video ref={video} muted playsInline className="size-full -scale-x-100 object-cover" aria-label="Camera picture" />
        <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 h-[70%] w-[42%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-4 border-dashed border-white/70" />
      </div>
      <p role="status" className={cn("rounded-full px-4 py-2 text-sm font-semibold", error || (light !== null && (light < 60 || light > 200)) ? "bg-amber-400 text-amber-950" : "bg-white/15")}>{error ?? verdict}</p>
      <button className="h-12 rounded-xl bg-white px-8 font-semibold text-[#03201e]" onClick={onClose}>Done</button>
    </div>
  );
}

function localHour(timeZone = "Africa/Lagos") {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).format(new Date()));
}

/** Brand gradients: deep teal into TapIn teal, with a mint light and a gold glow. Shared by the kiosk screens. */
const BRAND_GROUND = "bg-[linear-gradient(150deg,#031c1a_0%,#08322e_42%,#0d5f58_78%,#0f766e_100%)]";
const DANGER_GROUND = "bg-[linear-gradient(150deg,#5f1111_0%,#991b1b_50%,#dc2626_100%)]";

/** The kiosk: one white card on the deep brand gradient, so names and photos stay crisp at the gate. */
function KioskStage({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <div className={cn("relative flex min-h-dvh flex-col items-center justify-center gap-6 overflow-hidden px-4 py-8 text-slate-900", BRAND_GROUND)}>
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(900px_650px_at_88%_-12%,rgb(94_234_212/0.30),transparent_60%),radial-gradient(760px_560px_at_-5%_112%,rgb(245_158_11/0.24),transparent_62%)]" />
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-50 [background-image:radial-gradient(rgb(255_255_255/0.10)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_at_center,black_25%,transparent_72%)]" />
      {children}
      {footer}
    </div>
  );
}

function KioskCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative w-[min(94vw,46rem)] overflow-hidden rounded-[36px] bg-white px-7 pb-8 pt-6 shadow-[0_60px_120px_-40px_rgb(0_0_0/0.65),0_20px_44px_-22px_rgb(2_44_40/0.6)] ring-1 ring-white/40 sm:px-10", className)}>
      {/* A thin brand stripe along the top: teal into mint into gold. */}
      <span aria-hidden className="absolute inset-x-0 top-0 h-1.5 bg-[linear-gradient(90deg,#0f766e,#2dd4bf_55%,#f59e0b)]" />
      {children}
    </div>
  );
}

function CardTop({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 text-lg font-semibold text-slate-500">
      <span className="truncate">{left}</span>
      <span className="shrink-0 tabular-nums">{right}</span>
    </div>
  );
}


type Tone = { ring: string; wave: string; pill: string; bar: string };
const TONES: Record<"in" | "late" | "out" | "dup" | "lesson" | "ended", Tone> = {
  in: { ring: "border-green-600", wave: "text-green-600", pill: "bg-green-100 text-green-800", bar: "bg-green-600" },
  late: { ring: "border-amber-500", wave: "text-amber-500", pill: "bg-amber-100 text-amber-900", bar: "bg-amber-500" },
  out: { ring: "border-sky-600", wave: "text-sky-600", pill: "bg-sky-100 text-sky-900", bar: "bg-sky-600" },
  dup: { ring: "border-slate-300", wave: "text-slate-400", pill: "bg-slate-100 text-slate-700", bar: "bg-slate-400" },
  lesson: { ring: "border-teal-600", wave: "text-teal-600", pill: "bg-teal-100 text-teal-900", bar: "bg-teal-600" },
  ended: { ring: "border-indigo-600", wave: "text-indigo-600", pill: "bg-indigo-100 text-indigo-900", bar: "bg-indigo-600" },
};

/** The person's photo in a coloured ring, big enough for the gate staff to check the face. */
function Portrait({ name, photoUrl, tone, waves = true }: { name: string; photoUrl?: string | null; tone: Tone; waves?: boolean }) {
  return (
    <div className={cn("kiosk-pop relative mx-auto size-[min(56vw,30vh,17rem)]", tone.wave)}>
      {waves && <Ripple rings={3} durationMs={2600} still={0} className="-inset-6" />}
      <div className={cn("relative size-full overflow-hidden rounded-full border-[7px] bg-[#e6f6f1] shadow-[0_20px_40px_-20px_rgb(12_74_68/0.5)]", tone.ring)}>
        {photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photoUrl} alt="" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center font-heading text-[min(16vw,9vh,6rem)] font-extrabold text-brand">{initials(name)}</span>
        )}
      </div>
    </div>
  );
}

function StatusPill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <p className={cn("inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-2xl font-bold tabular-nums", tone.pill)}>{children}</p>;
}

/** Drains while the result is up, so the next child knows when to tap. */
function Drain({ className }: { className?: string }) {
  return (
    <div className="absolute inset-x-0 bottom-0 h-1.5 bg-slate-100" aria-hidden>
      <div className={cn("kiosk-drain h-full", className ?? "bg-brand")} style={{ animationDuration: `${RESULT_MS}ms` }} />
    </div>
  );
}

function Result({ data, place }: { data: TapResponse; place: string }) {
  if (data.action === "not_authorised") {
    return (
      <div className={cn("flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center text-white", DANGER_GROUND)} role="alert">
        <ShieldX className="size-32" aria-hidden />
        <p className="text-5xl font-semibold sm:text-6xl">Not authorised</p>
        <p className="text-3xl font-medium">{data.name}</p>
        <p className="max-w-xl text-2xl text-white/90">Do not release any child. The office and the parents have been told.</p>
        <PoweredBy onDark className="absolute bottom-5 left-1/2 -translate-x-1/2" />
      </div>
    );
  }
  if (data.action === "unknown" || data.action === "blocked") {
    return (
      <div className={cn("flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center text-white", DANGER_GROUND)} role="alert">
        <XCircle className="size-32" aria-hidden />
        <p className="text-5xl font-semibold sm:text-6xl">Card not recognised</p>
        <p className="text-2xl text-white/90">Please see the admin office.</p>
        <PoweredBy onDark className="absolute bottom-5 left-1/2 -translate-x-1/2" />
      </div>
    );
  }

  if (data.action === "staff_refused") {
    return (
      <div className={cn("flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center text-white", DANGER_GROUND)} role="alert">
        <ShieldX className="size-28" aria-hidden />
        <p className="text-5xl font-semibold sm:text-6xl">Not checked in</p>
        <p className="text-3xl font-medium">{data.name}</p>
        <p className="max-w-2xl text-2xl text-white/90">{data.reason}</p>
        <PoweredBy onDark className="absolute bottom-5 left-1/2 -translate-x-1/2" />
      </div>
    );
  }

  if (data.action === "pickup_refused") {
    return (
      <div className={cn("flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center text-white", DANGER_GROUND)} role="alert">
        <ShieldX className="size-28" aria-hidden />
        <p className="text-6xl font-semibold sm:text-7xl">Do not release</p>
        <p className="text-4xl font-semibold">{data.child}</p>
        <p className="max-w-2xl text-2xl text-white/90">{data.name} is not linked to this child. The office has been told.</p>
        <PoweredBy onDark className="absolute bottom-5 left-1/2 -translate-x-1/2" />
      </div>
    );
  }

  const name = data.name ?? "";
  const first = data.first_name ?? name.split(" ")[0] ?? "";

  if (data.action === "dropped_off") {
    const kids = (data.children ?? []).map((c) => c.first_name);
    return (
      <KioskStage>
        <KioskCard>
          <CardTop left={place} right={data.time} />
          <div className="mt-6 flex flex-col items-center gap-5 text-center" role="status">
            <Portrait name={name} photoUrl={data.picker?.photo_url} tone={TONES.in} />
            <div className="kiosk-rise">
              <p className="font-heading text-5xl font-extrabold tracking-tight sm:text-6xl">{kids.join(" and ")}</p>
              <p className="mt-1.5 text-2xl text-slate-500">Dropped off by {name}</p>
            </div>
            <StatusPill tone={TONES.in}><Check className="size-7" aria-hidden /> Checked in</StatusPill>
            <p className="text-xl text-slate-500">The parents have been told.</p>
          </div>
          <Drain className={TONES.in.bar} />
        </KioskCard>
      </KioskStage>
    );
  }

  if (data.action === "held") {
    return (
      <KioskStage>
        <KioskCard>
          <CardTop left={place} right={data.time} />
          <div className="mt-6 flex flex-col items-center gap-5 text-center" role="status">
            <Portrait name={name} photoUrl={data.photo_url} tone={TONES.late} waves={false} />
            <div className="kiosk-rise">
              <p className="font-heading text-5xl font-extrabold tracking-tight sm:text-6xl">{name}</p>
              {data.class && <p className="mt-1.5 text-2xl text-slate-500">{data.class}</p>}
            </div>
            <StatusPill tone={TONES.late}>Wait for your parent</StatusPill>
            <p className="max-w-xl text-2xl font-medium text-slate-600">&ldquo;{first}, your parent taps their card first, then you tap yours.&rdquo;</p>
          </div>
          <Drain className={TONES.late.bar} />
        </KioskCard>
      </KioskStage>
    );
  }

  if (data.action === "safe") {
    return (
      <KioskStage>
        <KioskCard>
          <CardTop left={place} right={data.time} />
          <div className="mt-6 flex flex-col items-center gap-5 text-center" role="status">
            <Portrait name={name} photoUrl={data.photo_url} tone={TONES.in} />
            <div className="kiosk-rise">
              <p className="font-heading text-5xl font-extrabold tracking-tight sm:text-6xl">{name}</p>
              {data.class && <p className="mt-1 text-2xl text-slate-500">{data.class}</p>}
            </div>
            <StatusPill tone={TONES.in}><Check className="size-7" aria-hidden /> Safe</StatusPill>
            {data.counts && <p className="text-3xl font-semibold tabular-nums text-slate-700">{data.counts.safe} of {data.counts.total} safe</p>}
          </div>
          <Drain className={TONES.in.bar} />
        </KioskCard>
      </KioskStage>
    );
  }

  if (data.action === "picked_up") {
    const kids = (data.children ?? []).map((c) => c.first_name).join(", ");
    return (
      <KioskStage>
        <KioskCard>
          <CardTop left={place} right={data.time} />
          <div className="mt-6 flex flex-col items-center gap-5 text-center" role="status">
            <Portrait name={name} photoUrl={data.photo_url} tone={TONES.out} />
            <div className="kiosk-rise">
              <p className="font-heading text-5xl font-extrabold tracking-tight sm:text-6xl">{kids}</p>
              <p className="mt-1 text-2xl text-slate-500">with {name}</p>
            </div>
            <StatusPill tone={TONES.out}><Check className="size-7" aria-hidden /> Picked up</StatusPill>
            <p className="text-xl text-slate-500">Parents notified</p>
          </div>
          <Drain className={TONES.out.bar} />
        </KioskCard>
      </KioskStage>
    );
  }

  const isOut = data.action === "signed_out";
  const dup = data.action === "duplicate";
  const started = data.action === "lesson_started";
  const ended = data.action === "lesson_ended";
  const lesson = started || ended;
  const tone = started ? TONES.lesson : ended ? TONES.ended : dup ? TONES.dup : isOut ? TONES.out : data.late ? TONES.late : TONES.in;
  const status = started ? "Lesson started" : ended ? `Lesson ended · ${formatMinutes(data.minutes ?? 0)}` : dup
    ? data.reason === "already_signed_out" ? "Already signed out" : data.reason === "already_signed_in" ? "Already signed in" : "Already tapped"
    : isOut ? (data.early ? "Early release" : "Signed out") : "Signed in";
  const quote = started ? (data.subject ? `${data.subject}${data.class ? ` with ${data.class}` : ""}. Have a good lesson.` : "Have a good lesson.")
    : ended ? `Thank you, ${first}.`
    : dup ? null
    : isOut ? `Goodbye, ${first}. See you tomorrow.`
    : `${data.greeting ?? "Welcome"}, ${first}. Welcome to school.`;

  // The person fills the screen, so the gate staff can check the face from a step away; the details sit over the
  // bottom of the photo, in a frame coloured by what happened (green in, amber late, blue out, grey already done).
  const hint = data.handover ? "Parent: tap your card now" : started ? "Tap again to end the lesson" : isOut ? "Tap your card to sign out" : "Tap your card to sign in";
  return (
    <div className={cn("relative flex min-h-dvh flex-col overflow-hidden text-white", BRAND_GROUND)} role="status">
      {data.photo_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={data.photo_url} alt="" className="kiosk-photo-in absolute inset-0 size-full object-cover object-[center_22%]" />
      ) : (
        <div aria-hidden className="absolute inset-x-0 top-0 flex h-[62%] items-center justify-center">
          <span className="kiosk-pop font-heading text-[min(42vw,34vh)] font-extrabold leading-none tracking-tight text-white/90 drop-shadow-[0_12px_40px_rgb(0_0_0/0.35)]">{initials(name)}</span>
        </div>
      )}
      {/* Darkens the bottom of the photo so the name stays readable on any picture. */}
      <div aria-hidden className="absolute inset-0 bg-[linear-gradient(to_top,rgb(2_14_13/0.96)_0%,rgb(2_14_13/0.82)_30%,rgb(2_14_13/0.15)_60%,rgb(2_14_13/0.35)_100%)]" />
      <div aria-hidden className={cn("pointer-events-none absolute inset-0 z-10 border-[14px]", tone.ring)} />

      <div className="relative z-10 flex items-center justify-between gap-4 px-8 pt-8 text-2xl font-semibold text-white/90 drop-shadow">
        <span className="truncate">{place}</span>
        <span className="shrink-0 rounded-full bg-black/35 px-5 py-2 tabular-nums backdrop-blur-sm">{data.time}</span>
      </div>

      <div className="relative z-10 mt-auto flex flex-col items-center gap-4 px-8 pb-14 text-center">
        <div className="kiosk-rise">
          <StatusPill tone={tone}>{!dup && <Check className="size-7" aria-hidden />}{status}{data.late && !isOut ? " · Late" : ""}</StatusPill>
        </div>
        <p className="kiosk-rise font-heading text-[clamp(3rem,9vw,7.5rem)] font-extrabold leading-[1.02] tracking-tight drop-shadow-[0_4px_24px_rgb(0_0_0/0.5)]">{name}</p>
        {(data.class || data.id_no || lesson || (data.flags ?? []).length > 0) && (
          <div className="kiosk-rise flex flex-wrap items-center justify-center gap-3 text-[clamp(1.4rem,3.2vw,2.25rem)] font-semibold">
            {data.class && !started && <span className="rounded-2xl bg-white/15 px-5 py-2 ring-1 ring-white/25 backdrop-blur-sm">{data.class}</span>}
            {data.id_no && <span className="rounded-2xl bg-white/15 px-5 py-2 tabular-nums ring-1 ring-white/25 backdrop-blur-sm">Adm. No. {data.id_no}</span>}
            {lesson && data.subject && <span className="rounded-2xl bg-white/15 px-5 py-2 ring-1 ring-white/25 backdrop-blur-sm">{data.subject}</span>}
            {(data.flags ?? []).filter((f) => f !== "auto_closed").map((f) => <span key={f} className="rounded-2xl bg-amber-400 px-5 py-2 text-amber-950">{FLAG_LABEL[f]}</span>)}
          </div>
        )}
        {quote && <p className="kiosk-rise max-w-3xl text-[clamp(1.3rem,2.8vw,2rem)] font-medium text-white/90">&ldquo;{quote}&rdquo;</p>}
        <p className="mt-2 flex items-center justify-center gap-2.5 text-xl font-semibold text-teal-200">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="size-7" aria-hidden><path d="M8.5 9a4 4 0 0 1 0 6" /><path d="M12 6.5a8 8 0 0 1 0 11" /><path d="M15.5 4a12 12 0 0 1 0 16" /></svg>
          {hint}
        </p>
      </div>
      <div className="absolute inset-x-0 bottom-0 z-20 h-2.5 bg-white/10" aria-hidden>
        <div className={cn("kiosk-drain h-full", tone.bar)} style={{ animationDuration: `${RESULT_MS}ms` }} />
      </div>
    </div>
  );
}

function TeacherMenu({ data, error, onActivity, onCancel, onStart, onSignOut }: {
  data: TapResponse; error?: string; onActivity: () => void; onCancel: () => void; onStart: (c: LessonChoice) => void; onSignOut: () => void;
}) {
  const [step, setStep] = useState<"choose" | "pick">("choose");
  const [busy, setBusy] = useState(false);
  const [classId, setClassId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const opts = data.options ?? { assignments: [], classes: [], subjects: [] };
  const go = (fn: () => void) => { setBusy(true); fn(); };
  const other = () => {
    const c = opts.classes.find((x) => x.id === classId);
    const sub = opts.subjects.find((x) => x.id === subjectId);
    if (c && sub) go(() => onStart({ class_id: c.id, class_name: c.name, subject_id: sub.id, subject_name: sub.name }));
  };
  const big = MENU_BUTTON;

  return (
    <MenuFrame data={data} label="Teacher menu" error={error} onActivity={onActivity}>
      {step === "choose" ? (
        <div className="mt-auto flex flex-col gap-4 pb-10 pt-10">
          <button type="button" disabled={busy} onClick={() => setStep("pick")} className={cn(big, "bg-white text-brand")}>
            <Play className="size-9" aria-hidden /> Start lesson
          </button>
          <button type="button" disabled={busy} onClick={() => go(onSignOut)} className={cn(big, "bg-white/10 text-white ring-2 ring-white/40")}>
            <LogOut className="size-9" aria-hidden /> Sign out
          </button>
          <button type="button" onClick={onCancel} className="mx-auto mt-2 rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
        </div>
      ) : (
        <div className="mt-8 flex flex-1 flex-col pb-6">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setStep("choose")} aria-label="Back" className="rounded-full bg-white/10 p-3 hover:bg-white/20"><ArrowLeft className="size-6" /></button>
            <h2 className="text-3xl font-semibold">Which lesson?</h2>
          </div>
          {opts.assignments.length > 0 && (
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              {opts.assignments.map((a) => (
                <button key={a.class_id + a.subject_id} type="button" disabled={busy} onClick={() => go(() => onStart(a))}
                  className="flex min-h-20 items-center gap-4 rounded-2xl bg-white px-5 py-4 text-left text-ink shadow-lg transition-transform active:scale-[0.98] disabled:opacity-60">
                  <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-light text-brand"><BookOpen className="size-6" aria-hidden /></span>
                  <span className="min-w-0">
                    <span className="block truncate text-2xl font-semibold">{a.class_name}</span>
                    <span className="block truncate text-lg text-muted-foreground">{a.subject_name}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-6 rounded-2xl bg-white/10 p-5 ring-1 ring-white/20">
            <p className="text-xl font-medium">{opts.assignments.length ? "Another class or subject" : "Choose the class and subject"}</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-base text-white/75">Class</span>
                <select value={classId} onChange={(e) => setClassId(e.target.value)} className="mt-1 h-14 w-full rounded-xl bg-white px-4 text-xl text-ink">
                  <option value="">Choose…</option>
                  {opts.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="text-base text-white/75">Subject</span>
                <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="mt-1 h-14 w-full rounded-xl bg-white px-4 text-xl text-ink">
                  <option value="">Choose…</option>
                  {opts.subjects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            </div>
            {opts.subjects.length === 0 && <p className="mt-3 text-base text-white/75">No subjects yet. The school admin adds them in Lessons → Setup.</p>}
            <button type="button" disabled={busy || !classId || !subjectId} onClick={other} className={cn(big, "mt-4 min-h-16 bg-white text-2xl text-brand")}>
              <Play className="size-7" aria-hidden /> Start
            </button>
          </div>
        </div>
      )}
    </MenuFrame>
  );
}

/** The person's face and name above their choices: the teacher menu and the office's Going home / Stepping out. */
function MenuFrame({ data, label, error, onActivity, children }: { data: TapResponse; label: string; error?: string; onActivity: () => void; children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col bg-gradient-to-br from-[#03201e] via-[#073b37] to-[#0f766e] px-6 py-8 text-white sm:px-12"
      role="dialog" aria-modal="true" aria-label={label} onPointerDown={onActivity}>
      <div className="flex items-center gap-5">
        <div className="relative size-24 shrink-0 overflow-hidden rounded-2xl bg-white/15 ring-4 ring-white/70 sm:size-28">
          {data.photo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={data.photo_url} alt="" className="size-full object-cover" />
          ) : (
            <span className="flex size-full items-center justify-center text-4xl font-semibold">{initials(data.name ?? "?")}</span>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-2xl text-white/80">{data.greeting ? `${data.greeting},` : "Hello,"}</p>
          <p className="truncate text-4xl font-semibold tracking-tight sm:text-5xl">{data.name}</p>
          <p className="mt-1 text-lg text-white/70">{data.action === "break_menu" ? "Tapped" : "Signed in"} · {data.time}</p>
        </div>
      </div>

      {error && <p role="alert" className="mt-6 rounded-2xl bg-red-600/90 px-5 py-3 text-xl">{error}</p>}

      {children}
    </div>
  );
}

const MENU_BUTTON = "flex min-h-24 w-full items-center justify-center gap-4 rounded-3xl px-6 text-3xl font-semibold shadow-[0_20px_40px_-20px_rgb(0_0_0/0.6)] transition-transform active:scale-[0.98] disabled:opacity-60";
const BREAK_ICON: Record<BreakReason, typeof Coffee> = { lunch: Coffee, meeting: Users, errand: Footprints, other: Clock };

/** Office: going home, or stepping out and why. */
export function BreakMenu({ data, error, onActivity, onCancel, onHome, onOut }: {
  data: TapResponse; error?: string; onActivity: () => void; onCancel: () => void; onHome: () => void; onOut: (reason: BreakReason) => void;
}) {
  const [step, setStep] = useState<"choose" | "reason">("choose");
  const [busy, setBusy] = useState(false);
  const go = (fn: () => void) => { setBusy(true); fn(); };
  return (
    <MenuFrame data={data} label="Going home or stepping out" error={error} onActivity={onActivity}>
      {step === "choose" ? (
        <div className="mt-auto flex flex-col gap-4 pb-10 pt-10">
          <button type="button" disabled={busy} onClick={() => setStep("reason")} className={cn(MENU_BUTTON, "bg-white text-brand")}>
            <DoorOpen className="size-9" aria-hidden /> Stepping out
          </button>
          <button type="button" disabled={busy} onClick={() => go(onHome)} className={cn(MENU_BUTTON, "bg-white/10 text-white ring-2 ring-white/40")}>
            <LogOut className="size-9" aria-hidden /> Going home
          </button>
          <button type="button" onClick={onCancel} className="mx-auto mt-2 rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
        </div>
      ) : (
        <div className="mt-auto pb-10 pt-8">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setStep("choose")} aria-label="Back" className="rounded-full bg-white/10 p-3 hover:bg-white/20"><ArrowLeft className="size-6" /></button>
            <h2 className="text-3xl font-semibold">What for?</h2>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-4">
            {(data.breaks ?? []).map((b) => {
              const Icon = BREAK_ICON[b.reason];
              return (
                <button key={b.reason} type="button" disabled={busy} onClick={() => go(() => onOut(b.reason))}
                  className="flex min-h-36 flex-col items-center justify-center gap-2 rounded-3xl bg-white px-4 text-brand shadow-[0_20px_40px_-20px_rgb(0_0_0/0.6)] transition-transform active:scale-[0.98] disabled:opacity-60">
                  <Icon className="size-9" aria-hidden />
                  <span className="text-3xl font-semibold">{b.label}</span>
                  <span className="text-lg text-muted-foreground">{formatMinutes(b.minutes)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </MenuFrame>
  );
}

function PickupConfirm({ data, error, onActivity, onCancel, onConfirm }: {
  data: TapResponse; error?: string; onActivity: () => void; onCancel: () => void; onConfirm: () => void;
}) {
  const children = data.children ?? [];
  const [busy, setBusy] = useState(false);
  const picker = data.picker;
  const ready = children.filter((c) => c.matched).length;
  // Big families (5+ children): smaller rows in two columns, so the whole list and Release fit on one screen.
  const many = children.length > 4;

  return (
    <KioskStage>
      <KioskCard className="kiosk-pop">
        <div role="dialog" aria-modal="true" aria-label="Safe pickup" onPointerDown={onActivity}>
          <CardTop left="Safe pickup" right={data.time} />
          <div className="mt-5 flex items-center gap-5">
            <div className="size-28 shrink-0 overflow-hidden rounded-full border-[6px] border-brand bg-[#e6f6f1] sm:size-32">
              {picker?.photo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={picker.photo_url} alt="" className="size-full object-cover" />
              ) : (
                <span className="flex size-full items-center justify-center font-heading text-4xl font-extrabold text-brand">{initials(picker?.name ?? "?")}</span>
              )}
            </div>
            <div className="min-w-0">
              <p className="font-heading text-4xl font-extrabold leading-tight tracking-tight">{picker?.name}</p>
              {picker?.relationship && <p className="mt-1 text-2xl text-slate-500">{picker.relationship}</p>}
            </div>
          </div>

          <p className="mt-6 font-heading text-3xl font-extrabold tracking-tight text-brand">{ready ? "Check each face, then release" : "Now tap each child's card"}</p>
          {many && <p className="mt-1 text-xl font-medium text-slate-600">{ready} of {children.length} ready</p>}
          <ul className={cn("mt-4", many ? "grid max-h-[46dvh] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2" : "flex flex-col gap-2.5")}>
            {children.map((c) => (
              <li key={c.id} className={cn("flex items-center rounded-2xl ring-2 transition-colors", many ? "gap-3 p-2" : "gap-4 p-3", c.matched ? "bg-green-50 ring-green-600" : "bg-slate-50 ring-transparent")}>
                <span className={cn("shrink-0 overflow-hidden rounded-full bg-slate-200", many ? "size-12" : "size-16")}>
                  {c.photo_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.photo_url} alt="" className="size-full object-cover" />
                  ) : <span className="flex size-full items-center justify-center text-xl font-semibold text-slate-600">{initials(c.name)}</span>}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate font-semibold", many ? "text-xl" : "text-2xl")}>{c.name}</span>
                  <span className={cn("block text-slate-500", many ? "text-base" : "text-lg")}>{c.class ?? ""}</span>
                </span>
                <span className={cn("shrink-0 rounded-full font-bold", many ? "px-3 py-1 text-base" : "px-4 py-1.5 text-lg",
                  c.matched ? "bg-green-600 text-white" : c.state === "in_school" ? "bg-slate-200 text-slate-700" : "bg-slate-100 text-slate-500")}>
                  {c.matched ? "Ready" : c.state === "in_school" ? "Tap card" : c.state === "signed_out" ? "Already gone" : "Not in today"}
                </span>
              </li>
            ))}
            {children.length === 0 && <li className="text-xl text-slate-500">No children are linked to this person.</li>}
          </ul>
          {data.notice && <p role="status" className="mt-4 rounded-2xl bg-amber-50 px-5 py-3 text-xl font-medium text-amber-900 ring-1 ring-amber-200">{data.notice}</p>}
          {error && <p role="alert" className="mt-4 rounded-2xl bg-red-50 px-5 py-3 text-xl font-medium text-red-800 ring-1 ring-red-200">{error}</p>}
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <button type="button" disabled={busy || ready === 0} onClick={() => { setBusy(true); onConfirm(); }}
              className="flex min-h-20 flex-1 items-center justify-center gap-3 rounded-2xl bg-brand px-6 text-3xl font-semibold text-white transition-transform active:scale-[0.98] disabled:bg-slate-200 disabled:text-slate-500">
              <Check className="size-8" aria-hidden /> {ready ? `Release ${ready === 1 ? "child" : `${ready} children`}` : "Waiting for a child to tap"}
            </button>
            <button type="button" onClick={onCancel} className="min-h-20 rounded-2xl px-8 text-2xl font-medium text-slate-700 ring-2 ring-slate-200 hover:bg-slate-50">Cancel</button>
          </div>
        </div>
      </KioskCard>
    </KioskStage>
  );
}

/** A number keypad: a 6-digit pickup code, or (church desk) a phone number and the code sent to it. */
export function CodeEntry({ error, title = "Pickup code", text = "Enter the 6-digit code the parent sent you.", length = 6, onActivity, onCancel, onSubmit }: {
  error?: string; title?: string; text?: string; length?: number; onActivity: () => void; onCancel: () => void; onSubmit: (code: string) => void | Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const press = (d: string) => setCode((c) => (c.length < length ? c + d : c));
  const key = "flex h-20 items-center justify-center rounded-2xl bg-white/10 text-4xl font-semibold ring-1 ring-white/20 active:scale-95 active:bg-white/20";
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-gradient-to-br from-[#03201e] via-[#073b37] to-[#0f766e] px-6 py-8 text-white"
      role="dialog" aria-modal="true" aria-label={title} onPointerDown={onActivity}>
      <KeyRound className="size-12 text-teal-200" aria-hidden />
      <p className="text-4xl font-semibold">{title}</p>
      <p className="max-w-md text-center text-xl text-white/75">{text}</p>
      <div className="flex gap-2" aria-live="polite" aria-label={`${code.length} of ${length} digits entered`}>
        {Array.from({ length }, (_, i) => (
          <span key={i} className={cn("flex h-16 items-center justify-center rounded-xl text-4xl font-semibold tabular-nums ring-2", length > 6 ? "w-10" : "w-12", code[i] ? "bg-white text-ink ring-white" : "ring-white/30")}>{code[i] ?? ""}</span>
        ))}
      </div>
      {error && <p role="alert" className="max-w-md rounded-2xl bg-red-600/90 px-5 py-3 text-center text-xl">{error}</p>}
      <div className="grid w-full max-w-xs grid-cols-3 gap-3">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" className={key} onClick={() => press(d)}>{d}</button>)}
        <button type="button" className={key} onClick={() => setCode((c) => c.slice(0, -1))} aria-label="Delete"><Delete className="size-8" /></button>
        <button type="button" className={key} onClick={() => press("0")}>0</button>
        <button type="button" disabled={code.length !== length || busy} onClick={() => {
            setBusy(true);
            // Ready for another try, even when the same thing goes wrong twice.
            void Promise.resolve(onSubmit(code)).finally(() => { setBusy(false); setCode(""); });
          }}
          className={cn(key, "bg-white text-brand disabled:opacity-40")} aria-label="Check code"><Check className="size-9" /></button>
      </div>
      <button type="button" onClick={onCancel} className="rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
    </div>
  );
}

/**
 * Staff check-in security: the person's own 4-digit PIN and/or a quick photo from the front camera.
 * The photo is taken when the PIN is entered (or after a moment, if there's no PIN), sent once, and kept 30 days.
 */
export function StaffCheck({ data, error, onActivity, onCancel, onSubmit }: { data: TapResponse; error?: string; onActivity: () => void; onCancel: () => void; onSubmit: (pin: string | undefined, photo: string) => void }) {
  const needsPin = !!data.needs_pin;
  const needsPhoto = !!data.needs_photo;
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState<"starting" | "on" | "off">(needsPhoto ? "starting" : "off");
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!needsPhoto) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 320, height: 240 }, audio: false });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => {}); }
        setCamera("on");
      } catch {
        setCamera("off");
      }
    })();
    return () => { cancelled = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [needsPhoto]);

  const snap = (): string => {
    const v = video.current;
    if (!needsPhoto || !v || !v.videoWidth) return "";
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = Math.round((320 * v.videoHeight) / v.videoWidth);
    c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.6);
  };
  const send = () => { if (busy) return; setBusy(true); onSubmit(needsPin ? pin : undefined, snap()); };

  // Photo only: take it once the camera has had a moment (or straight away if there's no camera).
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; });
  useEffect(() => {
    if (needsPin || camera === "starting") return;
    const t = setTimeout(() => sendRef.current(), camera === "on" ? 1200 : 0);
    return () => clearTimeout(t);
  }, [needsPin, camera]);

  const key = "flex h-20 items-center justify-center rounded-2xl bg-white/10 text-4xl font-semibold ring-1 ring-white/20 active:scale-95 active:bg-white/20";
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-gradient-to-br from-[#03201e] via-[#073b37] to-[#0f766e] px-6 py-8 text-white"
      role="dialog" aria-modal="true" aria-label="Staff check-in" onPointerDown={onActivity}>
      <div className="flex items-center gap-4">
        {needsPhoto ? (
          <video ref={video} muted playsInline className={cn("size-24 rounded-full bg-black/30 object-cover ring-4 ring-white/30 -scale-x-100", camera !== "on" && "hidden")} aria-label="Camera" />
        ) : null}
        {(!needsPhoto || camera !== "on") && (
          data.photo_url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={data.photo_url} alt="" className="size-24 rounded-full object-cover ring-4 ring-white/30" />
            : <span className="flex size-24 items-center justify-center rounded-full bg-white/15 text-3xl font-semibold">{initials(data.name ?? "")}</span>
        )}
        <div className="text-left">
          <p className="text-4xl font-semibold">{data.first_name ?? data.name}</p>
          <p className="text-xl text-white/75">{needsPin ? "Enter your 4-digit PIN" : "Look at the camera"}</p>
        </div>
      </div>
      {needsPhoto && camera === "on" && <p className="text-lg text-white/70">A photo is taken for the staff register.</p>}
      {needsPin && (
        <div className="flex gap-3" aria-live="polite" aria-label={`${pin.length} of 4 digits entered`}>
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className={cn("flex h-16 w-14 items-center justify-center rounded-xl text-4xl ring-2", pin[i] ? "bg-white text-ink ring-white" : "ring-white/30")}>{pin[i] ? "•" : ""}</span>
          ))}
        </div>
      )}
      {error && <p role="alert" className="max-w-md rounded-2xl bg-red-600/90 px-5 py-3 text-center text-xl">{error}</p>}
      {needsPin && (
        <div className="grid w-full max-w-xs grid-cols-3 gap-3">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" className={key} onClick={() => setPin((p) => (p.length < 4 ? p + d : p))}>{d}</button>)}
          <button type="button" className={key} onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete"><Delete className="size-8" /></button>
          <button type="button" className={key} onClick={() => setPin((p) => (p.length < 4 ? p + "0" : p))}>0</button>
          <button type="button" disabled={pin.length !== 4 || busy} onClick={send} className={cn(key, "bg-white text-brand disabled:opacity-40")} aria-label="Check in"><Check className="size-9" /></button>
        </div>
      )}
      <button type="button" onClick={onCancel} className="rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
    </div>
  );
}

function Assembly({ active, scanning, onStart }: { active: NonNullable<EmergencyState["active"]>; scanning: boolean; onStart: () => void }) {
  const drill = active.kind === "drill";
  return (
    <div className={cn("relative flex min-h-dvh flex-col items-center justify-between px-6 py-10 text-center text-white", drill ? "bg-gradient-to-b from-[#7c2d12] to-[#c2410c]" : "bg-gradient-to-b from-[#7f1d1d] to-[#b91c1c]")} role="alert">
      <div className="flex flex-col items-center gap-3">
        <Siren className="size-16 animate-pulse motion-reduce:animate-none" aria-hidden />
        <p className="text-4xl font-bold uppercase tracking-[0.12em] sm:text-5xl">{drill ? "Emergency drill" : "Emergency roll call"}</p>
        <p className="text-xl text-white/85">Started {new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(active.started_at)).toUpperCase()}</p>
      </div>
      <div className="flex flex-col items-center gap-8">
        <p className="max-w-3xl text-5xl font-semibold leading-tight tracking-tight sm:text-6xl">Tap your card at the assembly point</p>
        {!scanning && (
          <button onClick={onStart} className="flex h-20 items-center gap-3 rounded-2xl bg-white px-10 text-2xl font-semibold text-red-700 shadow-xl active:scale-95">
            <Nfc className="size-8" aria-hidden /> Start scanning
          </button>
        )}
      </div>
      <div className="grid w-full max-w-2xl grid-cols-2 gap-4">
        <div className="rounded-3xl bg-white/15 px-6 py-5 ring-1 ring-white/30">
          <p className="text-xl text-white/85">Safe</p>
          <p className="text-6xl font-semibold tabular-nums">{active.counts.safe}</p>
        </div>
        <div className="rounded-3xl bg-white px-6 py-5 text-red-700">
          <p className="text-xl">Not yet</p>
          <p className="text-6xl font-semibold tabular-nums">{active.counts.missing}</p>
        </div>
      </div>
    </div>
  );
}

function PinEntry({ error, onActivity, onCancel, onSubmit }: { error?: string; onActivity: () => void; onCancel: () => void; onSubmit: (pin: string, kind: "real" | "drill") => void }) {
  const [pin, setPin] = useState("");
  const [kind, setKind] = useState<"real" | "drill">("real");
  const [busy, setBusy] = useState(false);
  const key = "flex h-20 items-center justify-center rounded-2xl bg-white/10 text-4xl font-semibold ring-1 ring-white/20 active:scale-95 active:bg-white/20";
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-gradient-to-b from-[#450a0a] to-[#7f1d1d] px-6 py-8 text-white"
      role="dialog" aria-modal="true" aria-label="Start emergency roll call" onPointerDown={onActivity}>
      <Siren className="size-12 text-red-200" aria-hidden />
      <p className="text-4xl font-semibold">Emergency roll call</p>
      <div className="flex gap-2" role="radiogroup" aria-label="Real or drill">
        {(["real", "drill"] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
            className={cn("rounded-full px-6 py-2.5 text-xl font-medium ring-2", kind === k ? "bg-white text-red-800 ring-white" : "ring-white/40")}>{k === "real" ? "Real emergency" : "Drill"}</button>
        ))}
      </div>
      <p className="text-xl text-white/80">Enter the emergency PIN</p>
      <div className="flex gap-2" aria-live="polite" aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={cn("flex h-14 w-11 items-center justify-center rounded-xl text-3xl ring-2", pin[i] ? "bg-white text-ink ring-white" : "ring-white/30")}>{pin[i] ? "•" : ""}</span>
        ))}
      </div>
      {error && <p role="alert" className="max-w-md rounded-2xl bg-black/30 px-5 py-3 text-center text-xl">{error}</p>}
      <div className="grid w-full max-w-xs grid-cols-3 gap-3">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" className={key} onClick={() => setPin((p) => (p.length < 6 ? p + d : p))}>{d}</button>)}
        <button type="button" className={key} onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete"><Delete className="size-8" /></button>
        <button type="button" className={key} onClick={() => setPin((p) => (p.length < 6 ? p + "0" : p))}>0</button>
        <button type="button" disabled={pin.length < 4 || busy} onClick={() => { setBusy(true); onSubmit(pin, kind); }}
          className={cn(key, "bg-white text-red-700 disabled:opacity-40")} aria-label="Start roll call"><Check className="size-9" /></button>
      </div>
      <button type="button" onClick={onCancel} className="rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
    </div>
  );
}

/** Camera + a QR reader (the browser's own, or jsQR). Nothing is recorded or sent except the code read. */
export function QrScan({ error, title = "Scan pickup QR", onCancel, onCode, onCodeEntry }: { error?: string; title?: string; onCancel: () => void; onCode: (text: string) => void; onCodeEntry?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(() =>
    typeof navigator !== "undefined" && !navigator.mediaDevices?.getUserMedia ? "This kiosk has no camera access. Use the pickup code instead." : null);
  useEffect(() => {
    if (problem) return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let done = false;
    (async () => {
      try {
        const reader = await createQrReader();
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
        if (!video.current || done) return;
        video.current.srcObject = stream;
        await video.current.play();
        let busy = false;
        timer = setInterval(async () => {
          if (done || busy || !video.current) return;
          busy = true;
          const text = await reader.read(video.current).catch(() => null);
          busy = false;
          if (text && !done) { done = true; onCode(text); }
        }, reader.kind === "native" ? 300 : 250);
      } catch (e) {
        const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
        const noCamera = e instanceof DOMException && (e.name === "NotFoundError" || e.name === "OverconstrainedError");
        setProblem(denied ? "The camera is blocked. Allow the camera for this site, or use the pickup code."
          : noCamera ? "No camera found on this kiosk. Use the pickup code instead."
          : "This kiosk can't read QR codes. Use the pickup code instead.");
      }
    })();
    return () => { done = true; if (timer) clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem]);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-gradient-to-br from-[#03201e] via-[#073b37] to-[#0f766e] px-6 py-8 text-white" role="dialog" aria-modal="true" aria-label={title}>
      <p className="text-4xl font-semibold">{title}</p>
      <p className="max-w-md text-center text-xl text-white/75">Hold the QR code up to the camera.</p>
      {problem ? (
        <p role="alert" className="max-w-md rounded-2xl bg-red-600/90 px-5 py-3 text-center text-xl">{problem}</p>
      ) : (
        <div className="relative aspect-square w-[min(80vw,28rem)] overflow-hidden rounded-3xl bg-black ring-4 ring-white/70">
          <video ref={video} playsInline muted className="size-full -scale-x-100 object-cover" />
          <span aria-hidden className="absolute inset-[18%] rounded-2xl border-4 border-teal-300/90" />
        </div>
      )}
      {error && <p role="alert" className="max-w-md rounded-2xl bg-red-600/90 px-5 py-3 text-center text-xl">{error}</p>}
      <div className="flex flex-wrap justify-center gap-3">
        {onCodeEntry && <button type="button" onClick={onCodeEntry} className="flex items-center gap-2 rounded-full bg-white/10 px-6 py-3 text-xl ring-1 ring-white/30"><KeyRound className="size-5" aria-hidden /> Type a code</button>}
        <button type="button" onClick={onCancel} className="rounded-full px-6 py-3 text-xl text-white/75 hover:bg-white/10">Cancel</button>
      </div>
    </div>
  );
}

/** Over whatever is on screen, the moment a card is read, until the answer comes back. */
function Reading() {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-6 bg-[linear-gradient(150deg,rgb(3_28_26/0.95),rgb(13_95_88/0.93))] px-6 text-center text-white backdrop-blur-sm" role="status" aria-live="polite">
      <Nfc className="size-24 animate-pulse text-brand-light" aria-hidden />
      <p className="text-5xl font-semibold">Reading card…</p>
    </div>
  );
}

function SavedOffline() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-[linear-gradient(150deg,#fcd34d,#f59e0b_55%,#d97706)] px-6 text-center text-amber-950" role="status">
      <CloudOff className="size-28" aria-hidden />
      <p className="text-5xl font-semibold">Tap saved</p>
      <p className="max-w-xl text-2xl">No connection right now. Your tap will be sent as soon as the kiosk is back online.</p>
    </div>
  );
}



/**
 * The new gate screens (design/kiosk) for the everyday results: in, out, already done, picked up, dropped off,
 * lessons, and unknown cards. Returns null for anything else (pickup windows, roll call, refusals), which keep
 * their own screens.
 */
function GateResult({ data, uid, pending, school, place, token }: { data: TapResponse; uid?: string; pending?: "checking" | "saved"; school: SchoolInfo | null; place: string; token: string }) {
  const tz = school?.timezone ?? "Africa/Lagos";
  const schoolName = school?.name ?? "TapIn";
  if (pending) return <PersonScreen {...pendingView(data, pending)} schoolName={schoolName} logoUrl={school?.logo_url} timeZone={tz} time={data.time} />;
  if (data.action === "unknown" || data.action === "blocked") {
    return <NotRecognisedScreen cardId={formatCardId(uid)} blocked={data.action === "blocked"} schoolName={schoolName} logoUrl={school?.logo_url} timeZone={tz} time={data.time} />;
  }
  const view = gateView(data, tz, place);
  if (!view) return null;
  const alert = view.alert && data.tap_id
    ? <ParentAlertLine key={data.tap_id} accent={view.accent} check={() => api(`/api/kiosk/alert?tap=${data.tap_id}`, token).then((r) => (r.ok ? r.json() : null))} />
    : null;
  // The silent "I need to talk", for a child's own tap (the server checks the tap was a student's, on this kiosk, just now).
  const help = school?.help && data.tap_id && (data.class || data.id_no)
    ? <div className="flex justify-center"><HelpButton onDark={false} send={async (word, clientId) => { await api("/api/kiosk/help", token, { method: "POST", body: JSON.stringify({ tap_id: data.tap_id, word, client_id: clientId }) }).catch(() => null); }} /></div>
    : null;
  return <PersonScreen {...view} schoolName={schoolName} logoUrl={school?.logo_url} timeZone={tz} time={data.time} footer={alert || help ? <>{alert}{help}</> : null} />;
}

type GateView = {
  accent: Accent; badge: string; badgeIcon: "in" | "out" | "none"; greeting: string; name: string; subtitle: string;
  fields: Field[]; photoUrl?: string | null; alert?: boolean;
};

function gateView(d: TapResponse, tz: string, place: string): GateView | null {
  const staff = d.class === "Staff";
  const name = d.name ?? "";
  const subtitle = staff ? "Staff" : [d.class, d.id_no ? `ID ${d.id_no}` : null, d.no_card ? "No card today" : null].filter(Boolean).join(" · ");
  const at = (iso?: string) => (iso ? new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).format(new Date(iso)).toUpperCase() : "—");
  const kids = (d.children ?? []).map((c) => c.first_name);
  const kidNames = kids.length <= 2 ? kids.join(" & ") : `${kids.slice(0, -1).join(", ")} & ${kids[kids.length - 1]}`;
  const GOODBYE = "GOODBYE · SEE YOU TOMORROW";

  switch (d.action) {
    case "signed_in":
      return {
        accent: "in", badge: "CHECKED IN", badgeIcon: "in", greeting: (d.greeting ?? greetingNow(tz)).toUpperCase(), name, subtitle, photoUrl: d.photo_url, alert: !staff,
        fields: [
          { label: "Time in", value: d.time },
          d.late ? { label: "Status", value: "Late", color: C.amber } : { label: "Status", value: "On time", color: C.green },
          staff ? { label: "Role", value: "Staff" } : { label: "Dropped off by", value: d.handover ? "Waiting for parent" : d.bus ? "School bus" : "—" },
          staff ? { label: "Gate", value: place } : { label: "This term", value: d.term ? `${d.term.present} / ${d.term.days} days` : "—" },
        ],
      };
    case "signed_out":
      return {
        accent: "out", badge: d.early ? "EARLY RELEASE" : "CHECKED OUT", badgeIcon: "out", greeting: GOODBYE, name, subtitle, photoUrl: d.photo_url, alert: !staff,
        fields: [
          { label: "Time out", value: d.time },
          { label: staff ? "Time at work" : "Time in school", value: durationSince(d.in_since) },
          staff ? { label: "Role", value: "Staff" } : { label: "Picked up by", value: d.bus ? "School bus" : "—" },
          { label: "Verified with", value: d.no_card ? "Staff (no card)" : d.bus ? "Bus" : staff ? "Staff card" : "Student card", color: C.amber },
        ],
      };
    case "duplicate": {
      const out = d.reason === "already_signed_out";
      const inAlready = d.reason === "already_signed_in";
      return {
        accent: "neutral", badgeIcon: "none", name, subtitle, photoUrl: d.photo_url,
        badge: out ? "ALREADY CHECKED OUT" : inAlready ? "ALREADY CHECKED IN" : "ALREADY TAPPED",
        greeting: out ? "YOU HAVE ALREADY SIGNED OUT" : inAlready ? "YOU ARE ALREADY SIGNED IN" : "THIS CARD WAS JUST TAPPED",
        fields: [{ label: "Tapped at", value: d.time }, ...(d.in_since ? [{ label: "Signed in at", value: at(d.in_since) }] : [])],
      };
    }
    case "picked_up":
      return {
        accent: "out", badge: "PICKED UP", badgeIcon: "out", greeting: GOODBYE, name: kidNames || name, subtitle: `Collected by ${name}`, photoUrl: d.photo_url,
        fields: [
          { label: "Time out", value: d.time },
          { label: "Children", value: String(kids.length || 1) },
          { label: "Picked up by", value: d.via === "code" ? "Pickup code" : name },
          { label: "Verified with", value: d.via === "code" ? "Pickup code" : "Parent card", color: C.amber },
        ],
      };
    case "dropped_off":
      return {
        accent: "in", badge: "DROPPED OFF", badgeIcon: "in", greeting: greetingNow(tz).toUpperCase(), name: kidNames || name, subtitle: `Dropped off by ${name}`, photoUrl: d.picker?.photo_url,
        fields: [
          { label: "Time in", value: d.time },
          { label: "Children", value: String(kids.length || 1) },
          { label: "Dropped off by", value: name },
          { label: "Verified with", value: "Parent card", color: C.green },
        ],
      };
    case "stepped_out":
      return {
        accent: "out", badge: "STEPPED OUT", badgeIcon: "out", greeting: `BACK BY ${d.back_by ?? ""}`, name, subtitle: "Staff", photoUrl: d.photo_url,
        fields: [{ label: "Time out", value: d.time }, { label: "For", value: d.break_label ?? "—" }, { label: "Back by", value: d.back_by ?? "—", color: C.amber }, { label: "Allowed", value: formatMinutes(d.allowed ?? 0) }],
      };
    case "staff_back":
      return {
        accent: "in", badge: "BACK IN", badgeIcon: "in", greeting: "WELCOME BACK", name, subtitle: "Staff", photoUrl: d.photo_url,
        fields: [
          { label: "Time in", value: d.time }, { label: "Out for", value: d.break_label ?? "—" },
          { label: "Time away", value: backAfter(d.minutes ?? 0), color: d.over ? C.amber : undefined },
          d.over ? { label: "Over the limit", value: formatMinutes(d.over), color: C.amber } : { label: "Allowed", value: formatMinutes(d.allowed ?? 0) },
        ],
      };
    case "lesson_started":
    case "lesson_ended": {
      const started = d.action === "lesson_started";
      const flags = (d.flags ?? []).filter((f) => f !== "auto_closed").map((f) => FLAG_LABEL[f]);
      return {
        accent: started ? "in" : "out", badge: started ? "LESSON STARTED" : "LESSON ENDED", badgeIcon: started ? "in" : "out",
        greeting: started ? "HAVE A GOOD LESSON" : `THANK YOU, ${(d.first_name ?? "").toUpperCase()}`, name, subtitle: "Staff", photoUrl: d.photo_url,
        fields: [
          { label: started ? "Started" : "Ended", value: d.time },
          { label: "Subject", value: d.subject ?? "—" },
          { label: "Class", value: d.class && d.class !== "Staff" ? d.class : "—" },
          started ? { label: "Gate", value: place } : { label: "Duration", value: formatMinutes(d.minutes ?? 0), color: flags.length ? C.amber : undefined },
        ],
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Development only: /kiosk?preview=waiting|in|late|out|bus|pickup|code|dropoff|again|nophoto|unknown|staff
// shows each gate screen with sample data, without a device token or a card. Ignored in production.
// ---------------------------------------------------------------------------
function previewParam(): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return new URLSearchParams(window.location.search).get("preview");
}

const SAMPLE_PHOTO = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b7c99"/><stop offset="1" stop-color="#2c3e50"/></linearGradient></defs><rect width="600" height="800" fill="url(#g)"/><circle cx="300" cy="300" r="140" fill="#8d5a3b"/><path d="M60 800c0-170 108-290 240-290s240 120 240 290z" fill="#1e3a8a"/></svg>`,
);

const SAMPLE_LOGO = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 4l24 8v18c0 15-10 26-24 30C18 56 8 45 8 30V12z" fill="#065f46"/><path d="M32 12l16 5v13c0 10-7 18-16 21-9-3-16-11-16-21V17z" fill="#10b981"/><text x="32" y="38" font-family="Arial" font-weight="700" font-size="14" text-anchor="middle" fill="#fff">NWE</text></svg>`,
);

function KioskPreview({ which }: { which: string }) {
  const [withLogo] = useState(() => new URLSearchParams(window.location.search).has("logo"));
  const school: SchoolInfo = { name: "New World Emerald Private School", logo_url: withLogo ? SAMPLE_LOGO : null, timezone: "Africa/Lagos", handover: true };
  const base: TapResponse = { action: "signed_in", name: "Amara Johnson", first_name: "Amara", class: "Primary 4B", id_no: "NWE-0421", photo_url: SAMPLE_PHOTO, time: "7:42 AM", greeting: "Good morning", tap_id: 1 };
  const [now] = useState(() => Date.now());
  const since = new Date(now - (6 * 60 + 33) * 60_000).toISOString();
  const kids = [{ id: "a", name: "Amara Johnson", first_name: "Amara" }, { id: "b", name: "Tobi Johnson", first_name: "Tobi" }];
  const samples: Record<string, TapResponse> = {
    in: { ...base, term: { present: 58, days: 60 } },
    late: { ...base, late: true, time: "8:12 AM", term: { present: 57, days: 60 } },
    out: { ...base, action: "signed_out", time: "2:15 PM", in_since: since },
    bus: { ...base, action: "signed_out", time: "2:15 PM", in_since: since, bus: true },
    pickup: { action: "picked_up", name: "Mr. Johnson", time: "2:15 PM", children: kids as TapResponse["children"], via: "card" },
    code: { action: "picked_up", name: "Aunty Bisi", time: "2:20 PM", children: kids.slice(0, 1) as TapResponse["children"], via: "code" },
    dropoff: { action: "dropped_off", name: "Mrs. Johnson", time: "7:44 AM", children: kids as TapResponse["children"], picker: { name: "Mrs. Johnson", relationship: "Mother", photo_url: null } },
    again: { ...base, action: "duplicate", reason: "already_signed_in", time: "7:50 AM", in_since: new Date(now - 8 * 60_000).toISOString() },
    nophoto: { ...base, photo_url: null, name: "Chukwuemeka Okonkwo-Adeyemi", term: { present: 12, days: 14 } },
    staff: { ...base, name: "Mrs. Adeyemi", first_name: "Adeyemi", class: "Staff", id_no: null },
    unknown: { action: "unknown", time: "7:44 AM" },
  };
  if (which === "waiting") {
    return <WaitingScreen schoolName={school.name} logoUrl={school.logo_url} deviceName="Main gate" timeZone={school.timezone} today={{ arrived: 186, total: 240 }} handover scanning controls={<FooterButton onClick={() => {}}><Volume2 className="size-4" aria-hidden /> Test sound</FooterButton>} />;
  }
  const data = samples[which] ?? samples.in!;
  const fakeAlert = () => new Promise<{ status: "sent"; at: string; channel: "whatsapp" }>((r) => setTimeout(() => r({ status: "sent", at: data.time, channel: "whatsapp" }), 900));
  if (data.action === "unknown") return <NotRecognisedScreen cardId="04:A2:6F:1B:9C:31:80" schoolName={school.name} logoUrl={school.logo_url} timeZone={school.timezone} time={data.time} />;
  const view = gateView(data, school.timezone, "Main gate")!;
  return <PersonScreen {...view} schoolName={school.name} logoUrl={school.logo_url} timeZone={school.timezone} time={data.time}
    footer={view.alert ? <ParentAlertLine accent={view.accent} check={fakeAlert} /> : null} />;
}

/** A tap shown from the device's roster before the server answers: name, class, photo and the tap time. */
function rosterData(e: RosterEntry, photoUrl: string | null, timeZone = "Africa/Lagos"): TapResponse {
  const time = new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(new Date()).toUpperCase();
  return { action: "duplicate", name: e.name, first_name: e.first, class: e.class, id_no: e.idNo, photo_url: photoUrl, time };
}

/** "Checking…" (the server's answer fills it in, on the same screen) or "Tap saved" when the kiosk is offline. */
function pendingView(d: TapResponse, pending: "checking" | "saved"): GateView {
  const staff = d.class === "Staff";
  const subtitle = staff ? "Staff" : [d.class, d.id_no ? `ID ${d.id_no}` : null].filter(Boolean).join(" · ");
  return pending === "checking"
    ? { accent: "neutral", badge: "CHECKING…", badgeIcon: "none", greeting: "", name: d.name ?? "", subtitle, photoUrl: d.photo_url, fields: [] }
    : {
        accent: "out", badge: "TAP SAVED", badgeIcon: "none", greeting: "NO CONNECTION · SAVED FOR LATER", name: d.name ?? "", subtitle, photoUrl: d.photo_url,
        fields: [{ label: "Tapped at", value: d.time }, { label: "Status", value: "Will sync", color: C.amber }],
      };
}

/** Kiosk settings: how much of the school is saved on this device for instant taps. */
function RosterStatus() {
  const p = useSyncExternalStore(subscribeRoster, rosterProgress, rosterProgress);
  const cards = useSyncExternalStore(subscribeRoster, rosterSize, () => 0);
  return (
    <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
      Saved on this kiosk for instant taps: <strong className="text-ink">{cards}</strong> cards, <strong className="text-ink">{p.saved}</strong> of {p.total} photos
      {p.syncing ? " (updating…)" : ""}.
    </p>
  );
}
