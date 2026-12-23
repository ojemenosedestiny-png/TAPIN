"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Bus, CloudOff, MapPin, Nfc, Sun, Sunset, XCircle } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { NFC_ERROR_MESSAGES, cardKey, createTapDebouncer, nfcSupported, normaliseUid, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { classifyResponse, newClientId } from "@/lib/offline-queue";
import { play, unlockAudio } from "@/lib/sound";
import { DIRECTION_LABEL, DIRECTION_SHORT, nextTap, type Direction } from "@/lib/transport";
import type { BusBoot, BusStudent, BusTapResult, BusTripState } from "@/lib/transport-server";
import { cn } from "@/lib/utils";

const TOKEN_KEY = "tapin.bus.token";
const DATA_KEY = "tapin.bus.data.v1";
const QUEUE_KEY = "tapin.bus.queue.v1";
const REQUEST_TIMEOUT_MS = 6000;
const REFRESH_MS = 20_000;
const SHOW_MS = 2600;
const MAX_QUEUE = 2000;

/** Saved in order and sent in order: a trip reaches TapIn before its taps, and its end after them. */
type QueuedEvent =
  | { t: "start"; client_id: string; direction: Direction; staff_uid: string; at: string }
  | { t: "tap"; client_id: string; trip: string; uid: string; at: string }
  | { t: "end"; client_id: string; at: string };

type Flash =
  | { kind: "on" | "off"; name: string; stop: string | null; offline: boolean; offList: boolean }
  | { kind: "same"; name: string }
  | { kind: "info"; text: string }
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
const keyOf = (uid: string) => { const u = normaliseUid(uid); return u ? cardKey(u) : null; };
const nameOf = (s: Pick<BusStudent, "first" | "initial">) => (s.initial ? `${s.first} ${s.initial}.` : s.first);
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit" });

export function BusApp() {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  if (!hydrated) return <div className="min-h-dvh bg-[#0b2533]" />;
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
      const res = await api("/api/bus", t);
      if (res.ok) { save(DATA_KEY, await res.json()); writeToken(t); }
      else setError((await res.json().catch(() => ({}))).error ?? "That token didn't work.");
    } catch {
      setError("No connection to TapIn. Check the internet and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main id="main" className="theme-light flex min-h-dvh flex-col items-center justify-center gap-8 bg-[#0b2533] p-6">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-card p-8 shadow-2xl">
        <Logo className="size-14" />
        <h1 className="mt-4 text-2xl font-semibold text-ink">Set up this bus reader</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          In the TapIn dashboard, go to <strong>Devices → Register device</strong>, choose <strong>Bus reader for</strong> this bus, then paste the token here. You only do this once.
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

/** Before this reader has its bus list: loading, or waiting for signal (the token is fine, so no need to enter it again). */
function Waiting({ loading, onRetry }: { loading: boolean; onRetry: () => void }) {
  return (
    <main id="main" className="theme-light flex min-h-dvh flex-col items-center justify-center gap-8 bg-[#0b2533] p-6">
      <div className="w-full max-w-md rounded-2xl bg-card p-8 text-center shadow-2xl" role="status">
        <Logo className="mx-auto size-14" />
        <h1 className="mt-4 text-2xl font-semibold text-ink">{loading ? "Loading this bus…" : "Waiting for signal"}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {loading ? "Getting the children on this bus and their cards." : "The first time, this reader needs signal to load its bus list. After that it works without signal."}
        </p>
        {!loading && <button type="button" onClick={onRetry} className="mt-6 h-12 w-full rounded-lg bg-brand font-semibold text-white">Try again</button>}
      </div>
      <PoweredBy onDark />
    </main>
  );
}

function Reader({ token }: { token: string }) {
  const [data, setData] = useState<BusBoot | null>(() => load<BusBoot | null>(DATA_KEY, null));
  const [queue, setQueue] = useState<QueuedEvent[]>(() => load<QueuedEvent[]>(QUEUE_KEY, []));
  const [online, setOnline] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState<Flash | null>(null);
  /** A staff card was tapped with no trip running: choose the trip. */
  const [starting, setStarting] = useState<{ uid: string; name: string | null } | null>(null);
  const [ending, setEnding] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [nfcError, setNfcError] = useState<NfcErrorKind | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushing = useRef(false);

  const trip = data?.trip ?? null;
  const setTrip = (next: BusTripState | null) => setData((d) => { if (!d) return d; const n = { ...d, trip: next }; save(DATA_KEY, n); return n; });
  const push = (e: QueuedEvent) => setQueue((q) => { const n = [...q, e].slice(-MAX_QUEUE); save(QUEUE_KEY, n); return n; });

  const show = (f: Flash, ms = SHOW_MS) => {
    setFlash(f);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), ms);
  };
  const authFailed = (status: number, error?: string) => {
    if (status === 401 || status === 403) { setFatal(error ?? "This reader isn't registered any more."); return true; }
    return false;
  };

  // Send saved events in order; stop at the first one that should be retried.
  const flush = async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      let q = load<QueuedEvent[]>(QUEUE_KEY, []);
      while (q.length) {
        const e = q[0]!;
        const [path, body] = e.t === "tap"
          ? ["/api/bus/tap", { uid: e.uid, client_id: e.client_id, trip: e.trip, tapped_at: e.at, offline: true }]
          : e.t === "start"
          ? ["/api/bus/trip", { action: "start", client_id: e.client_id, direction: e.direction, staff_uid: e.staff_uid, at: e.at, offline: true }]
          : ["/api/bus/trip", { action: "end", client_id: e.client_id, at: e.at, offline: true }];
        let status: number | null = null;
        try {
          const res = await api(path, token, { method: "POST", body: JSON.stringify(body) });
          status = res.status;
          if (status === 401 || status === 403) { const j = await res.json().catch(() => ({})); if (authFailed(status, j.error)) return; }
        } catch { status = null; }
        const r = classifyResponse(status);
        if (r === "retry") { setOnline(status !== null); break; }
        setOnline(true);
        q = q.slice(1);
        save(QUEUE_KEY, q);
        setQueue(q);
      }
    } finally {
      flushing.current = false;
    }
  };

  const refresh = async () => {
    try {
      const res = await api("/api/bus", token);
      if (!res.ok) { const j = await res.json().catch(() => ({})); authFailed(res.status, j.error); return; }
      const next = (await res.json()) as BusBoot;
      setOnline(true);
      // While taps are waiting to be sent, keep what this reader knows about the trip.
      if (load<QueuedEvent[]>(QUEUE_KEY, []).length) return;
      save(DATA_KEY, next);
      setData(next);
    } catch {
      setOnline(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const first = setTimeout(() => { void flush().then(refresh); }, 0);
    const r = setInterval(() => { void flush().then(refresh); }, REFRESH_MS);
    const onOnline = () => { setOnline(true); void flush().then(refresh); };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { clearTimeout(first); clearInterval(r); window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const students = useMemo(() => data?.students ?? [], [data]);
  const byKey = useMemo(() => {
    const m = new Map<string, BusStudent>();
    for (const s of students) for (const u of s.uids) { const k = keyOf(u); if (k) m.set(k, s); }
    return m;
  }, [students]);
  const crewByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of data?.crew ?? []) for (const u of c.uids) { const k = keyOf(u); if (k) m.set(k, c.name); }
    return m;
  }, [data]);

  const startTrip = (direction: Direction) => {
    if (!starting) return;
    const t: BusTripState = { clientId: `trip_${newClientId()}`, direction, startedAt: new Date().toISOString(), startedBy: starting.name, taps: {} };
    if (trip) push({ t: "end", client_id: trip.clientId, at: t.startedAt });
    push({ t: "start", client_id: t.clientId, direction, staff_uid: starting.uid, at: t.startedAt });
    setTrip(t);
    setStarting(null);
    play("saved");
    show({ kind: "info", text: `${DIRECTION_SHORT[direction]} trip started. Children tap on now.` });
    void flush();
  };

  const endTrip = () => {
    if (!trip) return;
    push({ t: "end", client_id: trip.clientId, at: new Date().toISOString() });
    setTrip(null);
    setEnding(false);
    play("saved");
    show({ kind: "info", text: "Trip ended. Well done." });
    void flush().then(refresh);
  };

  const onCard = async (uid: string) => {
    if (starting || ending) return;
    const k = keyOf(uid);
    if (!k) return;
    const at = new Date();
    const crew = crewByKey.get(k);
    const kid = byKey.get(k);

    if (!trip) {
      if (kid) { play("error"); return show({ kind: "no", text: `${kid.first}, please wait: the escort starts the trip first.` }, 3500); }
      if (crew) { play("read"); return setStarting({ uid, name: crew }); }
      // Another staff member's card: TapIn checks it when the trip is saved. Without signal, only the bus's own crew can start.
      if (!online) { play("error"); return show({ kind: "no", text: "No signal: only this bus's driver or escort can start a trip now." }, 4000); }
      play("read");
      return setStarting({ uid, name: null });
    }

    if (crew) { play("read"); return setEnding(true); }

    if (kid) {
      const last = trip.taps[kid.id] ?? null;
      const action = nextTap(last, at);
      if (action === "same") { play("duplicate"); return show({ kind: "same", name: nameOf(kid) }); }
      setTrip({ ...trip, taps: { ...trip.taps, [kid.id]: { kind: action, at: at.toISOString() } } });
      push({ t: "tap", client_id: newClientId(), trip: trip.clientId, uid, at: at.toISOString() });
      play(action === "on" ? "signIn" : "signOut");
      show({ kind: action, name: nameOf(kid), stop: kid.stop, offline: !online, offList: false });
      void flush();
      return;
    }

    // Not on this bus's list (or a staff card): ask TapIn now; without signal, save it to check later.
    const clientId = newClientId();
    try {
      await flush();
      const res = await api("/api/bus/tap", token, { method: "POST", body: JSON.stringify({ uid, client_id: clientId, trip: trip.clientId, tapped_at: at.toISOString() }) });
      const body = await res.json().catch(() => ({}));
      if (res.status >= 500 || res.status === 409) throw new Error("retry");
      if (!res.ok) { if (!authFailed(res.status, body.error)) { play("error"); show({ kind: "no", text: body.error ?? "Couldn't read that card." }); } return; }
      setOnline(true);
      const r = body as BusTapResult;
      if (r.kind === "student") {
        if (r.action === "same") { play("duplicate"); return show({ kind: "same", name: nameOf(r) }); }
        setTrip({ ...trip, taps: { ...trip.taps, [r.id]: { kind: r.action, at: at.toISOString() } } });
        play(r.action === "on" ? "signIn" : "signOut");
        return show({ kind: r.action, name: nameOf(r), stop: r.stop, offline: false, offList: !r.onList }, 4500);
      }
      if (r.kind === "staff") { play("read"); return show({ kind: "info", text: `${r.name}: only this bus's driver or escort ends the trip here.` }, 3500); }
      play("error");
      return show({ kind: "no", text: r.kind === "inactive" ? "This card is blocked or no longer active. Please see the office." : "This card isn't registered at this school." }, 4000);
    } catch {
      setOnline(false);
      push({ t: "tap", client_id: clientId, trip: trip.clientId, uid, at: at.toISOString() });
      play("saved");
      show({ kind: "no", text: "Card not on this bus's list. Saved: TapIn checks it when there's signal. Tell the office." }, 4500);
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

  if (fatal) return <Setup message={fatal} key="fatal" />;
  if (!data) return <Waiting loading={loading} onRetry={() => { setLoading(true); void flush().then(refresh); }} />;

  const onBoard = trip ? students.filter((s) => trip.taps[s.id]?.kind === "on") : [];
  const off = trip ? students.filter((s) => trip.taps[s.id]?.kind === "off") : [];
  const notYet = trip ? students.filter((s) => !trip.taps[s.id]) : students;
  const extraOn = trip ? Object.entries(trip.taps).filter(([id, t]) => t.kind === "on" && !students.some((s) => s.id === id)).length : 0;
  const waiting = queue.length;

  return (
    <main id="main" className="theme-light relative min-h-dvh bg-background pb-28">
      <header className="sticky top-0 z-10 border-b border-white/10 bg-[#0b2533] px-4 py-3 text-white">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10"><Bus className="size-5" aria-hidden /></span>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold leading-tight">{data.bus.name}{data.bus.plate ? <span className="ml-2 font-mono text-sm font-normal text-white/70">{data.bus.plate}</span> : null}</h1>
              <p className="truncate text-sm text-white/75">
                {trip ? <>{DIRECTION_SHORT[trip.direction]} · since {clock(trip.startedAt)}{trip.startedBy ? ` · ${trip.startedBy}` : ""}</> : data.routes.map((r) => r.name).join(", ") || "No route yet"}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-sm">
            {(!online || waiting > 0) && (
              <span className="flex items-center gap-1.5 rounded-full bg-amber-400/20 px-3 py-1 text-amber-100">
                <CloudOff className="size-4" aria-hidden />{online ? `${waiting} sending` : `No signal${waiting ? ` · ${waiting} saved` : ""}`}
              </span>
            )}
          </div>
        </div>
        {nfcSupported() && !scanning && (
          <button type="button" onClick={() => void startScan()} className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-white font-semibold text-[#0b2533]">
            <Nfc className="size-5" aria-hidden /> Start reading cards
          </button>
        )}
      </header>
      {nfcError && <p role="alert" className="bg-red-50 px-4 py-2 text-sm text-red-800">{NFC_ERROR_MESSAGES[nfcError]}</p>}

      {!trip ? (
        <section className="mx-auto max-w-xl px-4 pt-10 text-center">
          <span className="mx-auto grid size-20 place-items-center rounded-full bg-brand-light text-brand"><Nfc className="size-9" aria-hidden /></span>
          <h2 className="mt-5 font-heading text-2xl font-semibold text-ink">No trip running</h2>
          <p className="mt-2 text-muted-foreground">Driver or escort: tap your staff card to start a trip.</p>
          <p className="mt-6 text-sm text-muted-foreground">{students.length} {students.length === 1 ? "child" : "children"} on this bus{scanning ? " · ready for cards" : ""}</p>
        </section>
      ) : (
        <>
          <section className="mx-auto grid max-w-xl grid-cols-3 gap-3 px-4 pt-4" aria-label="This trip">
            <Stat label="On board" value={onBoard.length + extraOn} tone="on" />
            <Stat label={trip.direction === "home" ? "Got off" : "At school"} value={off.length} tone="off" />
            <Stat label="Not on yet" value={notYet.length} tone="wait" />
          </section>
          <section className="mx-auto max-w-xl space-y-4 px-4 pt-4">
            <List title="On board" empty="Nobody yet. Children tap on as they get on." rows={onBoard} tone="on" />
            <List title="Not on yet" rows={notYet} tone="wait" empty="Everyone has tapped." />
            {off.length > 0 && <List title={trip.direction === "home" ? "Got off" : "Arrived at school"} rows={off} tone="off" />}
          </section>
          <div className="fixed inset-x-0 bottom-0 border-t border-border bg-card/95 p-4 backdrop-blur">
            <button type="button" onClick={() => setEnding(true)} className="mx-auto flex h-12 w-full max-w-xl items-center justify-center rounded-xl border border-border bg-card font-semibold text-ink">
              End trip
            </button>
          </div>
        </>
      )}

      {starting && (
        <Sheet onClose={() => setStarting(null)} title={starting.name ? `${starting.name}, which trip is this?` : "Which trip is this?"}>
          {trip && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">The {DIRECTION_SHORT[trip.direction].toLowerCase()} trip is still running. Starting a new one ends it.</p>}
          <div className="grid gap-3">
            {(["to_school", "home"] as Direction[]).map((d) => (
              <button key={d} type="button" onClick={() => startTrip(d)}
                className={cn("motion-press flex min-h-16 items-center gap-3 rounded-xl border px-4 text-left text-lg font-semibold", d === data.suggested ? "border-brand bg-brand-light text-ink" : "border-border bg-card text-ink")}>
                {d === "to_school" ? <Sun className="size-6 text-brand" aria-hidden /> : <Sunset className="size-6 text-brand" aria-hidden />}
                {DIRECTION_LABEL[d]}
              </button>
            ))}
          </div>
        </Sheet>
      )}

      {ending && trip && (
        <Sheet onClose={() => setEnding(false)} title={onBoard.length + extraOn ? "Children are still on board" : "End this trip?"}>
          {onBoard.length + extraOn > 0 ? (
            <>
              <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> Walk through the bus. Each child getting off taps their card. If you end now, the Director is told at once.
              </p>
              <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
                {onBoard.map((s) => <li key={s.id} className="flex justify-between gap-3 px-3 py-2.5"><span className="font-medium text-ink">{nameOf(s)}</span><span className="text-sm text-muted-foreground">{s.stop ?? ""}</span></li>)}
                {extraOn > 0 && <li className="px-3 py-2.5 text-sm text-muted-foreground">{extraOn} not on this bus&apos;s list</li>}
              </ul>
              <div className="mt-4 grid gap-2">
                <button type="button" onClick={() => setEnding(false)} className="h-12 rounded-xl bg-brand font-semibold text-white">Keep the trip open</button>
                <button type="button" onClick={endTrip} className="h-12 rounded-xl border border-red-300 font-semibold text-red-800">End anyway and tell the Director</button>
              </div>
            </>
          ) : (
            <div className="grid gap-2">
              <p className="text-sm text-muted-foreground">Nobody is tapped on. {off.length} got off.</p>
              <button type="button" onClick={endTrip} className="mt-2 h-12 rounded-xl bg-brand font-semibold text-white">End trip</button>
              <button type="button" onClick={() => setEnding(false)} className="h-12 rounded-xl border border-border font-semibold text-ink">Cancel</button>
            </div>
          )}
        </Sheet>
      )}

      {flash && <FlashCard flash={flash} direction={trip?.direction ?? null} />}
    </main>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: "on" | "off" | "wait" }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("mt-1 font-heading text-3xl font-semibold tabular-nums", tone === "on" ? "text-brand" : tone === "off" ? "text-ink" : "text-muted-foreground")}>{value}</p>
    </div>
  );
}

function List({ title, rows, tone, empty }: { title: string; rows: BusStudent[]; tone: "on" | "off" | "wait"; empty?: string }) {
  return (
    <section className="rounded-2xl border border-border bg-card" aria-label={title}>
      <h3 className="flex items-center justify-between border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">{title}<span className="tabular-nums text-muted-foreground">{rows.length}</span></h3>
      {rows.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y divide-border">
          {rows.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="flex shrink-0 items-center gap-2.5">
                <span className={cn("size-2 shrink-0 rounded-full", tone === "on" ? "bg-brand" : tone === "off" ? "bg-ink/40" : "bg-amber-400")} aria-hidden />
                <span className="font-medium text-ink">{nameOf(s)}</span>
              </span>
              {s.stop && <span className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground"><MapPin className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{s.stop}</span></span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Sheet({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-lg rounded-t-3xl bg-card p-5 shadow-2xl sm:rounded-3xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 className="font-heading text-xl font-semibold text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted"><XCircle className="size-5" aria-hidden /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function FlashCard({ flash, direction }: { flash: Flash; direction: Direction | null }) {
  const tone = flash.kind === "on" ? "bg-brand text-white" : flash.kind === "off" ? "bg-[#0b2533] text-white" : flash.kind === "no" ? "bg-red-700 text-white" : "bg-card text-ink border border-border";
  return (
    <div className="pointer-events-none fixed inset-x-0 top-24 z-20 flex justify-center px-4" role="status" aria-live="assertive">
      <div className={cn("motion-rise w-full max-w-lg rounded-3xl p-6 shadow-2xl", tone)}>
        {flash.kind === "on" || flash.kind === "off" ? (
          <>
            <p className="flex items-center gap-2 text-base font-medium opacity-90">
              {flash.kind === "on" ? <ArrowUpFromLine className="size-5" aria-hidden /> : <ArrowDownToLine className="size-5" aria-hidden />}
              {flash.kind === "on" ? "On the bus" : direction === "to_school" ? "Arrived at school" : "Got off"}{flash.offline ? " (saved, no signal)" : ""}
            </p>
            <p className="mt-1 font-heading text-4xl font-semibold leading-tight">{flash.name}</p>
            {flash.stop && <p className="mt-2 flex items-center gap-1.5 text-lg opacity-90"><MapPin className="size-5" aria-hidden />{flash.stop}</p>}
            {flash.offList && <p className="mt-3 rounded-lg bg-amber-300 px-3 py-2 text-sm font-semibold text-amber-950">Not on this bus&apos;s list. Please tell the office.</p>}
          </>
        ) : flash.kind === "same" ? (
          <p className="font-heading text-2xl font-semibold">{flash.name}: already done</p>
        ) : (
          <p className="text-lg font-semibold">{"text" in flash ? flash.text : ""}</p>
        )}
      </div>
    </div>
  );
}
