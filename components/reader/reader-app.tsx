"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, BookOpen, CloudOff, Nfc, XCircle } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { NFC_ERROR_MESSAGES, createTapDebouncer, nfcSupported, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { newClientId } from "@/lib/offline-queue";
import { play, unlockAudio } from "@/lib/sound";
import { findByUid, groupClass, lessonRunning, type ReaderLesson } from "@/lib/class-reader";
import type { ReaderBoot, ReaderTapResult } from "@/lib/class-reader-server";
import { cn } from "@/lib/utils";

const TOKEN_KEY = "tapin.reader.token";
const DATA_KEY = "tapin.reader.data.v1";
const QUEUE_KEY = "tapin.reader.queue.v1";
const REQUEST_TIMEOUT_MS = 6000;
const REFRESH_MS = 20_000;
const FLUSH_MS = 30_000;
const SHOW_MS = 2500;
const MAX_QUEUE = 1000;

type QueuedTap = { client_id: string; uid: string; tapped_at: string };
type Staff = Extract<ReaderTapResult, { kind: "staff" }>;
type Flash =
  | { kind: "in"; name: string; photo: string | null; note: string | null; offline: boolean }
  | { kind: "no"; text: string };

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
          In the TapIn dashboard, go to <strong>Devices → Register device</strong>, choose <strong>Class reader for</strong> this class, then paste the token here. You only do this once.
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
  const [online, setOnline] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [staff, setStaff] = useState<Staff | null>(null);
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

  const authFailed = (status: number, error?: string) => {
    if (status === 401) { writeToken(null); return true; }
    if (status === 403) { setFatal(error ?? "This reader has been revoked. Ask the school admin to register it again."); return true; }
    return false;
  };
  const setQueue = (q: QueuedTap[]) => { queueRef.current = q; save(QUEUE_KEY, q); setQueued(q.length); };

  const refresh = async () => {
    try {
      const res = await api("/api/reader", token);
      if (!res.ok) { if (!authFailed(res.status, (await res.json().catch(() => ({}))).error)) setOnline(false); return; }
      const body = (await res.json()) as ReaderBoot;
      save(DATA_KEY, body);
      setData(body);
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
          res = await api("/api/reader/tap", token, { method: "POST", body: JSON.stringify({ uid: t.uid, client_id: t.client_id, tapped_at: t.tapped_at, offline: true }) });
        } catch { setOnline(false); return; }
        if (res.status >= 500) return;
        if (authFailed(res.status)) return;
        setQueue(queueRef.current.filter((q) => q.client_id !== t.client_id));
      }
      setOnline(true);
      void refresh();
    } finally {
      flushing.current = false;
    }
  };

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    queueRef.current = load<QueuedTap[]>(QUEUE_KEY, []);
    const first = setTimeout(() => void refresh().then(() => flush()), 0);
    const r = setInterval(() => void refresh(), REFRESH_MS);
    const f = setInterval(() => void flush(), FLUSH_MS);
    const c = setInterval(() => setClock(new Date()), 30_000);
    const onOnline = () => { void refresh(); void flush(); };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { clearTimeout(first); clearInterval(r); clearInterval(f); clearInterval(c); window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const show = (f: Flash, ms = SHOW_MS) => {
    setFlash(f);
    if (back.current) clearTimeout(back.current);
    back.current = setTimeout(() => setFlash(null), ms);
  };

  // Marks a student present on screen straight away (the server confirms on the next refresh).
  const markLocal = (id: string, at: string) => setData((d) => d ? { ...d, students: d.students.map((s) => (s.id === id ? { ...s, tappedAt: at, alertId: null } : s)) } : d);

  const tapOffline = (uid: string, tappedAt: string, clientId: string) => {
    const s = dataRef.current ? findByUid(dataRef.current.students, uid) : undefined;
    if (!s) { play("error"); return show({ kind: "no", text: "This card isn't in this class (or the reader is offline and doesn't know it)." }); }
    if (queueRef.current.length >= MAX_QUEUE) { play("error"); return show({ kind: "no", text: "Too many taps are waiting to send. Connect to the internet." }); }
    setQueue([...queueRef.current, { client_id: clientId, uid, tapped_at: tappedAt }]);
    markLocal(s.id, tappedAt);
    play("signIn");
    show({ kind: "in", name: `${s.first} ${s.last}`, photo: null, note: null, offline: true });
  };

  const onCard = async (uid: string) => {
    if (staff) return; // the teacher is choosing a subject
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
        markLocal(r.id, tappedAt);
        show({
          kind: "in", name: `${r.first} ${r.last}`, photo: r.photo, offline: false,
          note: r.gate === "not_in" ? `${r.first} didn't tap at the gate this morning. Please tell the office.` : r.gate === "out" ? `${r.first} was signed out at the gate earlier.` : null,
        }, r.gate === "in" ? SHOW_MS : 5000);
        return;
      case "staff":
        play("signIn");
        setStaffError(null);
        setStaff(r);
        return;
      case "other_class":
        play("error");
        return show({ kind: "no", text: `${r.first} is in ${r.className ?? "another class"}, not this one.` }, 4000);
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

  const lessonAction = async (body: { action: "start"; subject_id: string } | { action: "end" }) => {
    if (!staff) return;
    try {
      const res = await api("/api/reader/lesson", token, { method: "POST", body: JSON.stringify({ ...body, token: staff.token }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setStaffError(json.error ?? "That didn't work. Tap your card again."); return; }
      if (body.action === "start") setData((d) => d ? { ...d, lesson: json.lesson as ReaderLesson } : d);
      else setData((d) => d ? { ...d, lesson: null } : d);
      setStaff(null);
      void refresh();
    } catch {
      setStaffError("No connection. Lessons need the internet to start or end.");
    }
  };

  const clearAlert = async (alertId: string, reason: "with_me" | "sick_bay") => {
    try {
      const res = await api("/api/reader/clear", token, { method: "POST", body: JSON.stringify({ alert_id: alertId, reason }) });
      if (res.ok) setData((d) => d ? { ...d, students: d.students.map((s) => (s.alertId === alertId ? { ...s, alertId: null } : s)) } : d);
      void refresh();
    } catch {
      setOnline(false);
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

  const groups = groupClass(data.students, data.lesson?.startedAt ?? null);

  if (staff) {
    return (
      <main className="theme-light flex min-h-dvh items-center justify-center bg-[#03201e] p-6">
        <div className="w-full max-w-2xl rounded-2xl bg-card p-8 shadow-2xl">
          <p className="text-sm text-muted-foreground">{data.class.name}</p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">Hello, {staff.name.split(" ")[0]}</h1>
          {staffError && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{staffError}</p>}
          {staff.lesson && staff.mine ? (
            <>
              <p className="mt-4 text-ink">{staff.lesson.subject} has been running for {lessonRunning(staff.lesson.startedAt, clock)}.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <button type="button" onClick={() => void lessonAction({ action: "end" })} className="h-12 rounded-lg bg-brand px-6 font-semibold text-white">End lesson</button>
                <button type="button" onClick={() => setStaff(null)} className="h-12 rounded-lg border border-border px-6 font-medium text-ink">Cancel</button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-4 text-ink">{staff.lesson ? `${staff.lesson.teacher}'s ${staff.lesson.subject} is still running here. Starting yours ends it.` : "Which lesson are you starting?"}</p>
              {staff.subjects.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No subjects yet. Ask the school admin to add them on the Lessons page.</p>}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {staff.subjects.map((s) => (
                  <button key={s.id} type="button" onClick={() => void lessonAction({ action: "start", subject_id: s.id })}
                    className="motion-press min-h-14 rounded-xl border border-border bg-card px-3 py-3 text-left font-medium text-ink hover:border-brand hover:bg-brand-light">
                    {s.name}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setStaff(null)} className="mt-6 h-11 rounded-lg border border-border px-5 font-medium text-ink">Cancel</button>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main id="main" className="theme-light relative min-h-dvh bg-background">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-[#03201e] px-5 py-3 text-white">
        <div className="flex items-center gap-3">
          <Logo className="size-9" />
          <div>
            <h1 className="text-xl font-semibold leading-tight">{data.class.name}</h1>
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

      <div className="grid grid-cols-3 gap-3 px-5 pt-5">
        <Count label="Present" value={groups.present.length} tone="green" />
        <Count label="Missing" value={groups.missing.length} tone={groups.missing.length ? "red" : "slate"} />
        <Count label="Not in school" value={groups.notIn.length + groups.gone.length} tone="slate" />
      </div>

      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <section aria-labelledby="missing" className="rounded-xl border border-border bg-card p-4">
          <h2 id="missing" className="font-semibold text-ink">Missing: in school, not tapped in{data.lesson ? " this lesson" : " today"}</h2>
          {groups.missing.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nobody. Everyone in school has tapped in.</p> : (
            <ul className="mt-3 divide-y divide-border">
              {groups.missing.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="flex items-center gap-2 font-medium text-ink">
                    {s.alertId && <AlertTriangle className="size-4 text-red-700" aria-label="The school has been alerted" />}{s.first} {s.last}
                  </span>
                  {s.alertId && (
                    <span className="flex gap-2">
                      <button type="button" onClick={() => void clearAlert(s.alertId!, "with_me")} className="h-9 rounded-lg border border-border px-3 text-sm font-medium text-ink hover:bg-muted">With me</button>
                      <button type="button" onClick={() => void clearAlert(s.alertId!, "sick_bay")} className="h-9 rounded-lg border border-border px-3 text-sm font-medium text-ink hover:bg-muted">Sick bay</button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {groups.notIn.length + groups.gone.length > 0 && (
            <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
              Not in school: {[...groups.notIn, ...groups.gone].map((s) => `${s.first} ${s.last}${s.gate === "out" ? " (gone home)" : ""}`).join(", ")}
            </p>
          )}
        </section>
        <section aria-labelledby="present" className="rounded-xl border border-border bg-card p-4">
          <h2 id="present" className="font-semibold text-ink">Present</h2>
          {groups.present.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Students: tap your card on this reader.</p> : (
            <ul className="mt-3 flex flex-wrap gap-2">
              {groups.present.map((s) => <li key={s.id} className="rounded-full bg-brand-light px-3 py-1.5 text-sm font-medium text-brand-dark">{s.first} {s.last}</li>)}
            </ul>
          )}
        </section>
      </div>

      {flash && (
        <button type="button" onClick={() => setFlash(null)} className={cn("fixed inset-0 z-50 flex flex-col items-center justify-center p-8 text-center text-white", flash.kind === "in" ? "bg-emerald-700" : "bg-red-700")}>
          {flash.kind === "in" ? (
            <>
              {flash.photo
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={flash.photo} alt="" className="size-44 rounded-full border-4 border-white/80 object-cover shadow-xl" />
                : <span className="flex size-36 items-center justify-center rounded-full bg-white/15 text-6xl font-semibold">{flash.name.slice(0, 1)}</span>}
              <p className="mt-6 text-4xl font-semibold">{flash.name}</p>
              <p className="mt-2 flex items-center gap-2 text-lg text-white/85"><BookOpen className="size-5" aria-hidden /> In class{flash.offline ? " (saved offline)" : ""}</p>
              {flash.note && <p className="mt-5 max-w-lg rounded-lg bg-white/15 px-4 py-3 text-lg">{flash.note}</p>}
            </>
          ) : (
            <>
              <XCircle className="size-24" aria-hidden />
              <p className="mt-6 max-w-lg text-2xl font-semibold">{flash.text}</p>
            </>
          )}
        </button>
      )}
    </main>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone: "green" | "red" | "slate" }) {
  return (
    <div className={cn("rounded-xl border px-4 py-3", tone === "green" ? "border-emerald-200 bg-emerald-50" : tone === "red" ? "border-red-200 bg-red-50" : "border-border bg-card")}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={cn("text-3xl font-semibold tabular-nums", tone === "red" ? "text-red-800" : "text-ink")}>{value}</p>
    </div>
  );
}
