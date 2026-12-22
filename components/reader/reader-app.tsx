"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, BookOpen, CloudOff, DoorOpen, Nfc, XCircle } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { NFC_ERROR_MESSAGES, createTapDebouncer, nfcSupported, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { newClientId } from "@/lib/offline-queue";
import { play, unlockAudio } from "@/lib/sound";
import {
  MARK_LABEL, OUT_LABEL, OUT_REASONS, findByUid, groupClass, lessonRunning, markDirection, shortName, tapAction,
  type ClassState, type OutReason, type ReaderLesson, type ReaderStudent, type TeacherMark,
} from "@/lib/class-reader";
import type { ReaderBoot, ReaderTapResult } from "@/lib/class-reader-server";
import { COVERAGE } from "@/lib/lesson-loop";
import type { Coverage } from "@/lib/scheme";
import { cn } from "@/lib/utils";
import { HelpButton } from "@/components/safety/help-button";
import { HELP_BUTTON_MS, INCIDENT_LABEL, INCIDENT_TYPES, ROLE_LABEL, type HelpWord, type IncidentRole, type IncidentType } from "@/lib/safety";

const TOKEN_KEY = "tapin.reader.token";
const DATA_KEY = "tapin.reader.data.v1";
const QUEUE_KEY = "tapin.reader.queue.v1";
const HELP_KEY = "tapin.reader.help.v1";
/** Cards the offline reader didn't know (maybe a teacher starting or ending a lesson), sent when it's back online. */
const STAFF_KEY = "tapin.reader.staff.v1";
const REQUEST_TIMEOUT_MS = 6000;
const REFRESH_MS = 20_000;
const FLUSH_MS = 30_000;
const SHOW_MS = 2500;
const MAX_QUEUE = 1000;
/** Photo links last 10 minutes; fetch fresh ones a little sooner. */
const PHOTOS_MS = 8 * 60_000;
/** How long the "why are you leaving?" choice stays up. */
const CHOOSE_MS = 20_000;

type QueuedTap = { client_id: string; uid: string; tapped_at: string; out_reason?: OutReason };
type Staff = Extract<ReaderTapResult, { kind: "staff" }>;
type Flash =
  | { kind: "in"; name: string; photo: string | null; note: string | null; offline: boolean; studentId: string }
  | { kind: "out"; name: string; reason: OutReason; offline: boolean; studentId: string }
  | { kind: "same"; name: string }
  | { kind: "done"; text: string }
  | { kind: "no"; text: string };
/** A child who tapped while already in the lesson: they choose why they're leaving. */
type Choosing = { student: Pick<ReaderStudent, "id" | "first" | "initial">; uid: string; online: boolean };

// ---------------------------------------------------------------------------
// Device storage
// ---------------------------------------------------------------------------
const tokenListeners = new Set<() => void>();
function subscribeToken(cb: () => void) { tokenListeners.add(cb); return () => { tokenListeners.delete(cb); }; }
function readToken(): string | null { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
function writeToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(DATA_KEY); }
  } catch { /* storage blocked: the reader asks for the token again after a reload */ }
  tokenListeners.forEach((l) => l());
}
function load<T>(key: string, fallback: T): T { try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; } }
function save(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ } }

async function api(path: string, token: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(path, { ...init, signal: ctrl.signal, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  } finally {
    clearTimeout(t);
  }
}

const noop = () => () => {};

export function ReaderApp() {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  if (!hydrated) return <div className="min-h-dvh bg-[#03201e]" />;
  if (!token) return <Setup />;
  return <Reader token={token} />;
}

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
      const res = await api("/api/reader", t);
      if (res.ok) { save(DATA_KEY, await res.json()); writeToken(t); }
      else setError((await res.json().catch(() => ({}))).error ?? "That token didn't work.");
    } catch {
      setError("No connection to TapIn. Check the internet and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main id="main" className="theme-light flex min-h-dvh flex-col items-center justify-center gap-8 bg-[#03201e] p-6">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-card p-8 shadow-2xl">
        <Logo className="size-14" />
        <h1 className="mt-4 text-2xl font-semibold text-ink">Set up this class reader</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          In the TapIn dashboard, go to <strong>Devices → Register device</strong>, choose <strong>Class reader for</strong> this class (or a shared room), then paste the token here. You only do this once.
        </p>
        <label htmlFor="token" className="mt-6 block text-sm font-medium text-ink">Device token</label>
        <input id="token" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false}
          className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" placeholder="tapin_dev_…" />
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={busy || value.trim().length < 20} className="mt-6 h-12 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-50">
          {busy ? "Checking…" : "Connect reader"}
        </button>
      </form>
      <PoweredBy onDark />
    </main>
  );
}

function Reader({ token }: { token: string }) {
  const [data, setData] = useState<ReaderBoot | null>(() => load<ReaderBoot | null>(DATA_KEY, null));
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [online, setOnline] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [staff, setStaff] = useState<Staff | null>(null);
  const [staffClass, setStaffClass] = useState<string | null>(null);
  const [lessonNote, setLessonNote] = useState("");
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverNote, setCoverNote] = useState("");
  const [changing, setChanging] = useState(false);
  // Reporting an incident from the reader (after the teacher's card tap).
  const [reporting, setReporting] = useState(false);
  const [inc, setInc] = useState<{ roles: Record<string, IncidentRole>; type: IncidentType | null; place: string; note: string }>({ roles: {}, type: null, place: "", note: "" });
  const [staffError, setStaffError] = useState<string | null>(null);
  const [queued, setQueued] = useState(() => load<QueuedTap[]>(QUEUE_KEY, []).length);
  const [scanning, setScanning] = useState(false);
  const [nfcError, setNfcError] = useState<NfcErrorKind | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const queueRef = useRef<QueuedTap[]>([]);
  const flushing = useRef(false);
  const dataRef = useRef(data);
  useEffect(() => { dataRef.current = data; }, [data]);
  const back = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chooseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const authFailed = (status: number, error?: string) => {
    if (status === 401) { writeToken(null); return true; }
    if (status === 403) { setFatal(error ?? "This reader has been revoked. Ask the school admin to register it again."); return true; }
    return false;
  };
  const setQueue = (q: QueuedTap[]) => { queueRef.current = q; save(QUEUE_KEY, q); setQueued(q.length); };
  // The silent "I need to talk": sent at once, or kept on the device until it can be (never shown on screen).
  const helpOn = data?.help === true;
  const helpMs = helpOn ? HELP_BUTTON_MS : SHOW_MS;
  type QueuedHelp = { student_id: string; word: HelpWord | null; client_id: string };
  const sendHelp = async (h: QueuedHelp): Promise<boolean> => {
    try {
      const res = await api("/api/reader/help", token, { method: "POST", body: JSON.stringify(h) });
      return res.status < 500;
    } catch { return false; }
  };
  const help = async (studentId: string, word: HelpWord | null, clientId: string) => {
    if (back.current) clearTimeout(back.current);
    back.current = setTimeout(() => setFlash(null), HELP_BUTTON_MS);
    const h = { student_id: studentId, word, client_id: clientId };
    if (!(await sendHelp(h))) save(HELP_KEY, [...load<QueuedHelp[]>(HELP_KEY, []).filter((x) => x.client_id !== clientId || !word), h]);
  };
  type QueuedStaff = { uid: string; client_id: string; tapped_at: string };
  const flushStaff = async () => {
    const waiting = load<QueuedStaff[]>(STAFF_KEY, []);
    if (!waiting.length) return;
    const left: QueuedStaff[] = [];
    for (const t of waiting) {
      try {
        const res = await api("/api/reader/staff-sync", token, { method: "POST", body: JSON.stringify(t) });
        if (res.status >= 500) left.push(t);
      } catch { left.push(t); }
    }
    save(STAFF_KEY, left);
  };
  const flushHelp = async () => {
    const waiting = load<QueuedHelp[]>(HELP_KEY, []);
    if (!waiting.length) return;
    const left: QueuedHelp[] = [];
    for (const h of waiting) if (!(await sendHelp(h))) left.push(h);
    save(HELP_KEY, left);
  };

  const refresh = async (withPhotos = false) => {
    try {
      const res = await api(withPhotos ? "/api/reader?photos=1" : "/api/reader", token);
      if (!res.ok) { if (!authFailed(res.status, (await res.json().catch(() => ({}))).error)) setOnline(false); return; }
      const { photos: links, ...body } = (await res.json()) as ReaderBoot;
      save(DATA_KEY, body); // photo links stay in memory only
      setData(body);
      if (links) setPhotos(links);
      setOnline(true);
    } catch {
      setOnline(false);
    }
  };

  const flush = async () => {
    if (flushing.current || queueRef.current.length === 0) return;
    flushing.current = true;
    try {
      for (const t of [...queueRef.current]) {
        let res: Response;
        try {
          res = await api("/api/reader/tap", token, { method: "POST", body: JSON.stringify({ uid: t.uid, client_id: t.client_id, tapped_at: t.tapped_at, offline: true, out_reason: t.out_reason ?? null }) });
        } catch { setOnline(false); return; }
        if (res.status >= 500) return;
        if (authFailed(res.status)) return;
        setQueue(queueRef.current.filter((q) => q.client_id !== t.client_id));
      }
      setOnline(true);
      void refresh();
    } finally {
      flushing.current = false;
      void flushHelp();
      void flushStaff();
    }
  };

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    queueRef.current = load<QueuedTap[]>(QUEUE_KEY, []);
    const first = setTimeout(() => void refresh(true).then(() => flush()), 0);
    const r = setInterval(() => void refresh(), REFRESH_MS);
    const p = setInterval(() => void refresh(true), PHOTOS_MS);
    const f = setInterval(() => void flush(), FLUSH_MS);
    const c = setInterval(() => setClock(new Date()), 15_000);
    const onOnline = () => { void refresh(true); void flush(); };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { clearTimeout(first); clearInterval(r); clearInterval(p); clearInterval(f); clearInterval(c); window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const show = (f: Flash, ms = SHOW_MS) => {
    setFlash(f);
    if (back.current) clearTimeout(back.current);
    back.current = setTimeout(() => setFlash(null), ms);
  };

  // Updates a child's class status on screen straight away (the server confirms on the next refresh).
  const setLocal = (id: string, state: ClassState) =>
    setData((d) => d ? { ...d, students: d.students.map((s) => (s.id === id ? { ...s, state, alertId: state.direction === "in" ? null : s.alertId } : s)) } : d);

  const queueTap = (t: QueuedTap): boolean => {
    if (queueRef.current.length >= MAX_QUEUE) { play("error"); show({ kind: "no", text: "Too many taps are waiting to send. Connect to the internet." }); return false; }
    setQueue([...queueRef.current, t]);
    return true;
  };

  const openChoice = (c: Choosing) => {
    setFlash(null);
    setChoosing(c);
    if (chooseTimer.current) clearTimeout(chooseTimer.current);
    chooseTimer.current = setTimeout(() => setChoosing(null), CHOOSE_MS);
  };
  const closeChoice = () => { if (chooseTimer.current) clearTimeout(chooseTimer.current); setChoosing(null); };

  const tapOffline = (uid: string, tappedAt: string, clientId: string) => {
    const d = dataRef.current;
    const s = d ? findByUid(d.students, uid) : undefined;
    if (!s && d?.loop) {
      // Maybe a teacher starting or ending their lesson: kept and sent when the reader is back online.
      const waiting = load<{ uid: string; client_id: string; tapped_at: string }[]>(STAFF_KEY, []);
      if (waiting.length < MAX_QUEUE) save(STAFF_KEY, [...waiting, { uid, client_id: clientId, tapped_at: tappedAt }]);
      play("signIn");
      return show({ kind: "no", text: "Saved. This card will be sent when the reader is back online." }, 4000);
    }
    if (!s) { play("error"); return show({ kind: "no", text: "This card isn't in this class (or the reader is offline and doesn't know it)." }); }
    const action = tapAction(s.state, new Date(tappedAt), d?.lesson?.startedAt ?? null);
    if (action === "same") { play("signIn"); return show({ kind: "same", name: shortName(s) }); }
    if (action === "choose_out") { play("signIn"); return openChoice({ student: s, uid, online: false }); }
    if (!queueTap({ client_id: clientId, uid, tapped_at: tappedAt })) return;
    setLocal(s.id, { direction: "in", reason: null, source: "tap", at: tappedAt });
    play("signIn");
    show({ kind: "in", name: shortName(s), photo: photos[s.id] ?? null, note: null, offline: true, studentId: s.id }, helpMs);
  };

  /** The child chose why they're leaving: record it (or queue it when offline). */
  const chooseOut = async (reason: OutReason) => {
    const c = choosing;
    if (!c) return;
    closeChoice();
    const tappedAt = new Date().toISOString();
    const clientId = newClientId();
    const local = () => {
      if (!queueTap({ client_id: clientId, uid: c.uid, tapped_at: tappedAt, out_reason: reason })) return;
      setLocal(c.student.id, { direction: "out", reason, source: "tap", at: tappedAt });
      show({ kind: "out", name: shortName(c.student), reason, offline: true, studentId: c.student.id }, Math.max(4000, helpMs));
    };
    if (!c.online) return local();
    try {
      const res = await api("/api/reader/tap", token, { method: "POST", body: JSON.stringify({ uid: c.uid, client_id: clientId, tapped_at: tappedAt, out_reason: reason }) });
      if (res.status >= 500) return local();
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { if (!authFailed(res.status, body.error)) { play("error"); show({ kind: "no", text: body.error ?? "Couldn't save that. Tap again." }); } return; }
      const r = body as ReaderTapResult;
      if (r.kind === "student" && r.action === "out") {
        setLocal(r.id, { direction: "out", reason, source: "tap", at: tappedAt });
        show({ kind: "out", name: shortName(r), reason, offline: false, studentId: r.id }, Math.max(4000, helpMs));
      } else void refresh();
    } catch { setOnline(false); local(); }
  };

  const onCard = async (uid: string) => {
    if (staff) return; // the teacher is choosing a lesson
    if (choosing) closeChoice();
    const tappedAt = new Date().toISOString();
    const clientId = newClientId();
    let res: Response;
    try {
      res = await api("/api/reader/tap", token, { method: "POST", body: JSON.stringify({ uid, client_id: clientId, tapped_at: tappedAt }) });
    } catch { setOnline(false); return tapOffline(uid, tappedAt, clientId); }
    if (res.status >= 500) return tapOffline(uid, tappedAt, clientId);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { if (!authFailed(res.status, body.error)) { play("error"); show({ kind: "no", text: body.error ?? "Couldn't read that card." }); } return; }
    setOnline(true);
    const r = body as ReaderTapResult;
    switch (r.kind) {
      case "student":
        play("signIn");
        if (r.action === "same") return show({ kind: "same", name: shortName(r) });
        if (r.action === "choose_out") return openChoice({ student: r, uid, online: true });
        setLocal(r.id, { direction: "in", reason: null, source: "tap", at: tappedAt });
        show({
          kind: "in", name: shortName(r), photo: r.photo, offline: false, studentId: r.id,
          note: r.gate === "not_in" ? `${r.first} didn't tap at the gate this morning. Please tell the office.` : r.gate === "out" ? `${r.first} was signed out at the gate earlier.` : null,
        }, r.gate === "in" ? helpMs : Math.max(5000, helpMs));
        return;
      case "staff":
        play("signIn");
        setStaffError(null);
        setStaffClass(null);
        setLessonNote("");
        setCoverage(null);
        setCoverNote("");
        setChanging(false);
        setReporting(false);
        setStaff(r);
        if (r.started) void refresh(true);
        return;
      case "other_class":
        play("error");
        return show({ kind: "no", text: `${r.first} is in ${r.className ?? "another class"}, not the class tapping here now.` }, 4000);
      case "no_lesson":
        play("error");
        return show({ kind: "no", text: "No lesson has started in this room. Your teacher taps their card first." }, 4000);
      case "inactive":
        play("error");
        return show({ kind: "no", text: "This card is blocked or no longer active. Please see the office." }, 4000);
      default:
        play("error");
        return show({ kind: "no", text: "This card isn't registered at this school." }, 4000);
    }
  };
  const onCardRef = useRef(onCard);
  useEffect(() => { onCardRef.current = onCard; });

  useEffect(() => {
    const shouldHandle = createTapDebouncer(3000);
    const read = createWedgeReader((uid) => { if (shouldHandle(uid)) void onCardRef.current(uid); });
    const onKey = (e: KeyboardEvent) => { if ((e.target as HTMLElement)?.tagName === "INPUT") return; if (read(e.key, e.timeStamp)) e.preventDefault(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const acquire = async () => { try { lock = (await nav.wakeLock?.request("screen")) ?? null; } catch { /* not supported */ } };
    void acquire();
    const onVis = () => { if (document.visibilityState === "visible") void acquire(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { document.removeEventListener("visibilitychange", onVis); void lock?.release().catch(() => {}); };
  }, []);

  const startScan = async () => {
    unlockAudio();
    setNfcError(null);
    await startNfcScan({ onUid: (uid) => void onCardRef.current(uid), onError: (k) => { if (k !== "read_failed") { setNfcError(k); setScanning(false); } }, debounceMs: 3000 });
    if (nfcSupported()) setScanning(true);
  };

  const lessonAction = async (body: { action: "start"; subject_id: string; class_id?: string | null } | { action: "end"; note?: string | null; coverage?: Coverage | null; coverage_note?: string | null }) => {
    if (!staff) return;
    try {
      const res = await api("/api/reader/lesson", token, { method: "POST", body: JSON.stringify({ ...body, token: staff.token }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setStaffError(json.error ?? "That didn't work. Tap your card again."); return; }
      if (body.action === "start") setData((d) => d ? { ...d, lesson: json.lesson as ReaderLesson } : d);
      else setData((d) => d ? { ...d, lesson: null, ...(d.room ? { class: null, students: [] } : {}) } : d);
      setStaff(null);
      void refresh(true);
    } catch {
      setStaffError("No connection. Lessons need the internet to start or end.");
    }
  };

  /** The teacher marks a child by hand. Needs the internet (it's rare, and the server checks the class). */
  const mark = async (s: ReaderStudent, m: TeacherMark) => {
    try {
      const res = await api("/api/reader/mark", token, { method: "POST", body: JSON.stringify({ student_id: s.id, mark: m }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { if (!authFailed(res.status, json.error)) show({ kind: "no", text: json.error ?? "Couldn't save that." }); return; }
      setLocal(s.id, { direction: markDirection(m), reason: m, source: "teacher", at: new Date().toISOString() });
      if (m !== "absent") setData((d) => d ? { ...d, students: d.students.map((x) => (x.id === s.id ? { ...x, alertId: null } : x)) } : d);
      void refresh();
    } catch {
      setOnline(false);
      show({ kind: "no", text: "No connection. Marks need the internet; try again in a moment." });
    }
  };

  const cycleRole = (id: string) => setInc((x) => {
    const order: (IncidentRole | undefined)[] = [undefined, "affected", "involved", "witness"];
    const next = order[(order.indexOf(x.roles[id]) + 1) % order.length];
    const roles = { ...x.roles };
    if (next) roles[id] = next; else delete roles[id];
    return { ...x, roles };
  });
  const sendIncident = async () => {
    if (!staff) return;
    const people = Object.entries(inc.roles).map(([student_id, role]) => ({ student_id, role }));
    if (!people.length || !inc.type) { setStaffError("Tap the children involved and choose what happened."); return; }
    try {
      const res = await api("/api/reader/incident", token, { method: "POST", body: JSON.stringify({ token: staff.token, type: inc.type, place: inc.place.trim() || (data?.room ?? data?.class?.name ?? "Classroom"), note: inc.note.trim() || null, people }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setStaffError(json.error ?? "Couldn't send. Tap your card again."); return; }
      setStaff(null);
      setReporting(false);
      setInc({ roles: {}, type: null, place: "", note: "" });
      show({ kind: "done", text: "Reported. The safety leads have it." }, 3000);
    } catch {
      setStaffError("No connection. Reports need the internet; please try again.");
    }
  };

  if (fatal) return <Setup message={fatal} />;
  if (!data) {
    return (
      <main className="theme-light flex min-h-dvh items-center justify-center bg-[#03201e] p-6 text-center text-white">
        <p>{online ? "Loading the class…" : "No connection. The reader needs the internet the first time it starts."}</p>
      </main>
    );
  }

  const title = data.room ? (data.class ? `${data.room} · ${data.class.name}` : data.room) : data.class?.name ?? "Class reader";

  if (staff) {
    const needClass = data.room !== null && !(staff.lesson && staff.mine && !changing);
    return (
      <main className="theme-light flex min-h-dvh items-center justify-center bg-[#03201e] p-6">
        <div className="w-full max-w-2xl rounded-2xl bg-card p-8 shadow-2xl">
          <p className="text-sm text-muted-foreground">{title}</p>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold text-ink">Hello, {staff.name.split(" ")[0]}</h1>
            {data.help && data.class && !reporting && (
              <button type="button" onClick={() => { setStaffError(null); setReporting(true); }} className="h-10 rounded-lg border border-border px-4 text-sm font-medium text-ink">Report an incident</button>
            )}
          </div>
          {staffError && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{staffError}</p>}
          {reporting ? (
            <div className="mt-4 space-y-4">
              <p className="text-ink">Tap each child: once for affected, twice for involved, three times for witness.</p>
              <div className="flex flex-wrap gap-2">
                {data.students.map((s) => (
                  <button key={s.id} type="button" onClick={() => cycleRole(s.id)}
                    className={cn("rounded-full border px-3 py-1.5 text-sm", inc.roles[s.id] ? "border-brand bg-brand-light text-brand-dark" : "border-border text-ink")}>
                    {shortName(s)}{inc.roles[s.id] ? ` · ${ROLE_LABEL[inc.roles[s.id]!].toLowerCase()}` : ""}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {INCIDENT_TYPES.map((t) => (
                  <button key={t} type="button" onClick={() => setInc((x) => ({ ...x, type: t }))}
                    className={cn("min-h-11 rounded-xl border px-3 text-sm font-medium", inc.type === t ? "border-brand bg-brand-light text-brand-dark" : "border-border text-ink")}>
                    {INCIDENT_LABEL[t]}
                  </button>
                ))}
              </div>
              <input value={inc.place} onChange={(e) => setInc((x) => ({ ...x, place: e.target.value }))} maxLength={80} placeholder={`Where (default: ${data.room ?? data.class?.name ?? "this classroom"})`}
                className="h-11 w-full rounded-lg border border-input px-3 text-base" aria-label="Where" />
              <textarea value={inc.note} onChange={(e) => setInc((x) => ({ ...x, note: e.target.value }))} rows={2} maxLength={1000} placeholder="Short note (optional)"
                className="w-full rounded-lg border border-input px-3 py-2 text-base" aria-label="Short note" />
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={() => void sendIncident()} className="h-12 rounded-lg bg-brand px-6 font-semibold text-white">Send to the safety leads</button>
                <button type="button" onClick={() => setReporting(false)} className="h-12 rounded-lg border border-border px-6 font-medium text-ink">Back</button>
              </div>
            </div>
          ) : staff.lesson && staff.mine && staff.started && !changing ? (
            <>
              <p className="mt-4 text-xl font-semibold text-ink">{staff.lesson.subject} has started.</p>
              <p className="mt-2 text-ink">It&apos;s on the class board now. Students can tap in.</p>
              {staff.revise && (
                <p role="status" className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-amber-950">
                  <span className="font-semibold">Needs revision: {staff.revise.topic}.</span> The class averaged {staff.revise.average}% on its last quiz.
                </p>
              )}
              <div className="mt-6 flex flex-wrap gap-3">
                <button type="button" onClick={() => setStaff(null)} className="h-12 rounded-lg bg-brand px-6 font-semibold text-white">Done</button>
                <button type="button" onClick={() => setChanging(true)} className="h-12 rounded-lg border border-border px-6 font-medium text-ink">Wrong lesson? Choose the subject</button>
              </div>
            </>
          ) : staff.lesson && staff.mine && !changing ? (
            <>
              <p className="mt-4 text-ink">{staff.lesson.subject} has been running for {lessonRunning(staff.lesson.startedAt, clock)}.</p>
              {staff.coverage && (
                <fieldset className="mt-5">
                  <legend className="font-medium text-ink">How much of today&apos;s topic did you cover?</legend>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    {COVERAGE.map((c) => (
                      <button key={c.value} type="button" aria-pressed={coverage === c.value} onClick={() => setCoverage(c.value)}
                        className={cn("min-h-12 rounded-xl border px-3 font-medium", coverage === c.value ? "border-brand bg-brand-light text-brand-dark" : "border-border text-ink")}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                  {coverage && coverage !== "full" && (
                    <>
                      <input value={coverNote} onChange={(e) => setCoverNote(e.target.value)} maxLength={300} placeholder="What's left? (optional)" aria-label="What's left (optional)"
                        className="mt-3 h-11 w-full rounded-lg border border-input px-3 text-base" />
                      <p className="mt-1 text-sm text-muted-foreground">The topic comes back next lesson until it&apos;s covered.</p>
                    </>
                  )}
                </fieldset>
              )}
              {(data.lessonNotes ?? "off") !== "off" && (
                <div className="mt-5">
                  <label htmlFor="lesson-note" className="block font-medium text-ink">Add a note for parents?{data.lessonNotes === "optional" && <span className="font-normal text-muted-foreground"> (optional)</span>}</label>
                  <textarea id="lesson-note" rows={2} maxLength={200} value={lessonNote} onChange={(e) => setLessonNote(e.target.value)}
                    placeholder="Today we did fractions: 1/2 + 1/4"
                    className="mt-2 w-full rounded-lg border border-input px-3 py-2 text-base outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
                  <p className="mt-1 text-sm text-muted-foreground">One line for the whole class. Parents see it in their child&apos;s day. Please don&apos;t name children.</p>
                </div>
              )}
              <div className="mt-6 flex flex-wrap gap-3">
                <button type="button" disabled={(data.lessonNotes === "required" && lessonNote.trim().length < 2) || (staff.coverage === true && !coverage)}
                  onClick={() => void lessonAction({ action: "end", note: lessonNote.trim() || null, coverage, coverage_note: coverNote.trim() || null })} className="h-12 rounded-lg bg-brand px-6 font-semibold text-white disabled:opacity-50">
                  {lessonNote.trim() ? "Save note and end lesson" : "End lesson"}
                </button>
                {data.lessonNotes === "optional" && lessonNote.trim() && (
                  <button type="button" disabled={staff.coverage === true && !coverage} onClick={() => void lessonAction({ action: "end", coverage, coverage_note: coverNote.trim() || null })} className="h-12 rounded-lg border border-border px-6 font-medium text-ink disabled:opacity-50">Skip the note</button>
                )}
                <button type="button" onClick={() => setStaff(null)} className="h-12 rounded-lg border border-border px-6 font-medium text-ink">Cancel</button>
              </div>
            </>
          ) : needClass && !staffClass ? (
            <>
              <p className="mt-4 text-ink">{staff.lesson && !changing ? `${staff.lesson.teacher}'s ${staff.lesson.subject} is still running here. Starting yours ends it. ` : ""}Which class is in this room?</p>
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {staff.classes.map((c) => (
                  <button key={c.id} type="button" onClick={() => setStaffClass(c.id)}
                    className="motion-press min-h-14 rounded-xl border border-border bg-card px-3 py-3 text-left font-medium text-ink hover:border-brand hover:bg-brand-light">
                    {c.name}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setStaff(null)} className="mt-6 h-11 rounded-lg border border-border px-5 font-medium text-ink">Cancel</button>
            </>
          ) : (
            <>
              <p className="mt-4 text-ink">
                {needClass ? `${staff.classes.find((c) => c.id === staffClass)?.name ?? "This class"}: which lesson are you starting?`
                  : changing ? "Which subject is this lesson?" : staff.lesson ? `${staff.lesson.teacher}'s ${staff.lesson.subject} is still running here. Starting yours ends it.` : "Which lesson are you starting?"}
              </p>
              {staff.subjects.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No subjects yet. Ask the school admin to add them on the Lessons page.</p>}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {staff.subjects.map((s) => (
                  <button key={s.id} type="button" onClick={() => void lessonAction({ action: "start", subject_id: s.id, class_id: needClass ? staffClass : null })}
                    className="motion-press min-h-14 rounded-xl border border-border bg-card px-3 py-3 text-left font-medium text-ink hover:border-brand hover:bg-brand-light">
                    {s.name}
                  </button>
                ))}
              </div>
              <div className="mt-6 flex gap-3">
                {needClass && <button type="button" onClick={() => setStaffClass(null)} className="h-11 rounded-lg border border-border px-5 font-medium text-ink">Back</button>}
                <button type="button" onClick={() => setStaff(null)} className="h-11 rounded-lg border border-border px-5 font-medium text-ink">Cancel</button>
              </div>
            </>
          )}
        </div>
      </main>
    );
  }

  const groups = groupClass(data.students, data.lesson?.startedAt ?? null);
  // Out past the limit for their reason (sick bay has no timer: the nurse has them).
  const overBy = (s: { state: ClassState }) => {
    const r = s.state.reason as OutReason;
    if (r === "sick_bay" || !(r in (data.limits ?? {}))) return 0;
    const min = Math.floor((clock.getTime() - new Date(s.state.at).getTime()) / 60_000);
    return Math.max(0, min - data.limits[r as keyof typeof data.limits]);
  };
  const overdue = groups.out.filter((s) => overBy(s) > 0);
  const markButton = "h-9 rounded-lg border border-border px-3 text-sm font-medium text-ink hover:bg-muted";

  return (
    <main id="main" className="theme-light relative min-h-dvh bg-background">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-[#03201e] px-5 py-3 text-white">
        <div className="flex items-center gap-3">
          <Logo className="size-9" />
          <div>
            <h1 className="text-xl font-semibold leading-tight">{title}</h1>
            <p className="text-sm text-white/75">
              {data.lesson ? <>{data.lesson.subject} with {data.lesson.teacher} · {lessonRunning(data.lesson.startedAt, clock)}</> : "No lesson running. Teacher: tap your card to start one."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm">
          {(!online || queued > 0) && (
            <span className="flex items-center gap-1.5 rounded-full bg-amber-400/20 px-3 py-1 text-amber-100">
              <CloudOff className="size-4" aria-hidden />{online ? `${queued} tap${queued === 1 ? "" : "s"} sending` : `Offline${queued ? ` · ${queued} waiting` : ""}`}
            </span>
          )}
          {nfcSupported() && !scanning && (
            <button type="button" onClick={() => void startScan()} className="flex h-10 items-center gap-2 rounded-lg bg-white px-4 font-semibold text-[#03201e]">
              <Nfc className="size-4" aria-hidden /> Start reading cards
            </button>
          )}
          {scanning && <span className="flex items-center gap-1.5 text-white/80"><Nfc className="size-4" aria-hidden /> Ready for cards</span>}
        </div>
      </header>
      {nfcError && <p role="alert" className="bg-red-50 px-5 py-2 text-sm text-red-800">{NFC_ERROR_MESSAGES[nfcError]}</p>}

      {overdue.length > 0 && (
        <p role="alert" className="flex items-center gap-2 bg-red-700 px-5 py-3 font-semibold text-white">
          <AlertTriangle className="size-5" aria-hidden />
          {overdue.map((s) => `${shortName(s)} (${OUT_LABEL[s.state.reason as OutReason].toLowerCase()}, ${overBy(s)} min over)`).join(", ")} not back yet. Please check.
        </p>
      )}
      {!data.class ? (
        <p className="p-8 text-center text-lg text-muted-foreground">No class in this room yet. Teacher: tap your card, choose the class and the lesson.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 px-5 pt-5 sm:grid-cols-4">
            <Count label="Present" value={groups.present.length} tone="green" />
            <Count label="Out of class" value={groups.out.length} tone={groups.out.length ? "amber" : "slate"} />
            <Count label="Missing" value={groups.missing.length} tone={groups.missing.length ? "red" : "slate"} />
            <Count label="Not in school" value={groups.notIn.length + groups.gone.length} tone="slate" />
          </div>

          <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <div className="space-y-5">
              <section aria-labelledby="missing" className="rounded-xl border border-border bg-card p-4">
                <h2 id="missing" className="font-semibold text-ink">Missing: in school, not tapped in{data.lesson ? " this lesson" : " today"}</h2>
                {groups.missing.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nobody. Everyone in school has tapped in.</p> : (
                  <ul className="mt-3 divide-y divide-border">
                    {groups.missing.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <span className="flex items-center gap-2 font-medium text-ink">
                          <Face s={s} photo={photos[s.id]} />
                          {s.alertId && <AlertTriangle className="size-4 text-red-700" aria-label="The school has been alerted" />}{shortName(s)}
                        </span>
                        <span className="flex flex-wrap gap-2">
                          {(["with_me", "sick_bay", "excused", "absent"] as const).map((m) => (
                            <button key={m} type="button" onClick={() => void mark(s, m)} className={markButton}>{MARK_LABEL[m]}</button>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {groups.notIn.length + groups.gone.length > 0 && (
                  <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
                    Not in school: {[...groups.notIn, ...groups.gone].map((s) => `${shortName(s)}${s.gate === "out" ? " (gone home)" : ""}`).join(", ")}
                  </p>
                )}
              </section>

              {groups.out.length + groups.marked.length > 0 && (
                <section aria-labelledby="out" className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                  <h2 id="out" className="font-semibold text-ink">Out of class</h2>
                  <ul className="mt-3 divide-y divide-amber-200">
                    {groups.out.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <span className="flex items-center gap-2 text-ink">
                          <Face s={s} photo={photos[s.id]} />
                          <span className="font-medium">{shortName(s)}</span>
                          <span className={cn("text-sm", overBy(s) > 0 ? "font-semibold text-red-800" : "text-muted-foreground")}>
                            {OUT_LABEL[s.state.reason as OutReason] ?? "Out"}{s.state.reason === "sick_bay" ? " (the nurse has them)" : ` · ${lessonRunning(s.state.at, clock)}`}{overBy(s) > 0 ? ` · ${overBy(s)} min over` : ""}
                          </span>
                        </span>
                        <button type="button" onClick={() => void mark(s, "with_me")} className={markButton}>Back, with me</button>
                      </li>
                    ))}
                    {groups.marked.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <span className="flex items-center gap-2 text-ink">
                          <Face s={s} photo={photos[s.id]} />
                          <span className="font-medium">{shortName(s)}</span>
                          <span className="text-sm text-muted-foreground">Marked {MARK_LABEL[s.state.reason as TeacherMark]?.toLowerCase() ?? "out"}</span>
                        </span>
                        <button type="button" onClick={() => void mark(s, "with_me")} className={markButton}>With me</button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
            <section aria-labelledby="present" className="rounded-xl border border-border bg-card p-4">
              <h2 id="present" className="font-semibold text-ink">Present</h2>
              {groups.present.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Students: tap your card on this reader.</p> : (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {groups.present.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 rounded-full bg-brand-light py-1 pl-1 pr-3 text-sm font-medium text-brand-dark">
                      <Face s={s} photo={photos[s.id]} small />{shortName(s)}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}

      {choosing && (
        <div role="dialog" aria-modal="true" aria-labelledby="leaving" className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#03201e] p-6 text-center text-white">
          <DoorOpen className="size-16 text-white/80" aria-hidden />
          <h2 id="leaving" className="mt-4 text-3xl font-semibold">{shortName(choosing.student)}, where are you going?</h2>
          <div className="mt-8 grid w-full max-w-2xl grid-cols-2 gap-3 sm:grid-cols-3">
            {OUT_REASONS.map((r) => (
              <button key={r} type="button" onClick={() => void chooseOut(r)} className="motion-press min-h-20 rounded-2xl bg-white text-xl font-semibold text-[#03201e]">
                {OUT_LABEL[r]}
              </button>
            ))}
            <button type="button" onClick={() => { closeChoice(); show({ kind: "same", name: shortName(choosing.student) }); }} className="min-h-20 rounded-2xl border-2 border-white/40 text-xl font-semibold text-white">
              I&apos;m staying
            </button>
          </div>
          <p className="mt-6 text-white/70">Tap your card again when you come back.</p>
        </div>
      )}

      {flash && (
        <div role="status" onClick={() => setFlash(null)} className={cn("fixed inset-0 z-50 flex cursor-pointer flex-col items-center justify-center p-8 text-center text-white", flash.kind === "in" || flash.kind === "same" || flash.kind === "done" ? "bg-emerald-700" : flash.kind === "out" ? "bg-amber-700" : "bg-red-700")}>
          {flash.kind === "in" ? (
            <>
              {flash.photo
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={flash.photo} alt="" className="size-44 rounded-full border-4 border-white/80 object-cover shadow-xl" />
                : <span className="flex size-36 items-center justify-center rounded-full bg-white/15 text-6xl font-semibold">{flash.name.slice(0, 1)}</span>}
              <p className="mt-6 text-4xl font-semibold">{flash.name}</p>
              <p className="mt-2 flex items-center gap-2 text-lg text-white/85"><BookOpen className="size-5" aria-hidden /> In class{flash.offline ? " (saved offline)" : ""}</p>
              {flash.note && <p className="mt-5 max-w-lg rounded-lg bg-white/15 px-4 py-3 text-lg">{flash.note}</p>}
              {helpOn && <HelpButton send={(w, id) => help(flash.studentId, w, id)} />}
            </>
          ) : flash.kind === "out" ? (
            <>
              <DoorOpen className="size-24" aria-hidden />
              <p className="mt-6 text-4xl font-semibold">{flash.name}</p>
              <p className="mt-2 text-xl text-white/90">{OUT_LABEL[flash.reason]}{flash.offline ? " (saved offline)" : ""}. Tap again when you&apos;re back.</p>
              {helpOn && <HelpButton send={(w, id) => help(flash.studentId, w, id)} />}
            </>
          ) : flash.kind === "done" ? (
            <p className="max-w-lg text-3xl font-semibold">{flash.text}</p>
          ) : flash.kind === "same" ? (
            <>
              <BookOpen className="size-24" aria-hidden />
              <p className="mt-6 text-4xl font-semibold">{flash.name}</p>
              <p className="mt-2 text-xl text-white/90">You&apos;re already tapped in.</p>
            </>
          ) : (
            <>
              <XCircle className="size-24" aria-hidden />
              <p className="mt-6 max-w-lg text-2xl font-semibold">{flash.text}</p>
            </>
          )}
        </div>
      )}
    </main>
  );
}

/** A child's photo when the reader is online, otherwise their initial. */
function Face({ s, photo, small }: { s: Pick<ReaderStudent, "first">; photo?: string; small?: boolean }) {
  const size = small ? "size-7" : "size-9";
  return photo
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={photo} alt="" className={cn(size, "shrink-0 rounded-full object-cover")} />
    : <span aria-hidden className={cn(size, "flex shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground")}>{s.first.slice(0, 1)}</span>;
}

function Count({ label, value, tone }: { label: string; value: number; tone: "green" | "red" | "amber" | "slate" }) {
  return (
    <div className={cn("rounded-xl border px-4 py-3", tone === "green" ? "border-emerald-200 bg-emerald-50" : tone === "red" ? "border-red-200 bg-red-50" : tone === "amber" ? "border-amber-200 bg-amber-50" : "border-border bg-card")}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={cn("text-3xl font-semibold tabular-nums", tone === "red" ? "text-red-800" : "text-ink")}>{value}</p>
    </div>
  );
}
