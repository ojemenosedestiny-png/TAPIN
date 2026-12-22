"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CloudOff, Delete } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { createClient } from "@/lib/supabase/client";
import { COVERAGE, minutesOf, type BoardPayload, type BoardResource } from "@/lib/lesson-loop";
import type { Coverage } from "@/lib/scheme";
import { cn } from "@/lib/utils";

const TOKEN_KEY = "tapin.board.token";
const dataKey = (room: string) => `tapin.board.data.v1.${room}`;
/** A fallback in case a Realtime ping is missed (the ping normally arrives within a second). */
const POLL_MS = 15_000;

const tokenListeners = new Set<() => void>();
const readToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const writeToken = (t: string | null) => {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked */ }
  tokenListeners.forEach((l) => l());
};
const subscribeToken = (cb: () => void) => { tokenListeners.add(cb); return () => { tokenListeners.delete(cb); }; };
function load<T>(key: string): T | null { try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : null; } catch { return null; } }
function save(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* full */ } }

async function api(path: string, token: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    return await fetch(path, { ...init, signal: ctrl.signal, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  } finally { clearTimeout(t); }
}

export function BoardApp({ classroom }: { classroom: string }) {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  if (!token) return <Setup classroom={classroom} />;
  return <Board classroom={classroom} token={token} />;
}

function Setup({ classroom, message }: { classroom: string; message?: string }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(message ?? null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = value.trim();
    if (!t) return;
    setBusy(true);
    try {
      const res = await api(`/api/board?classroom=${encodeURIComponent(classroom)}`, t);
      if (res.ok) { save(dataKey(classroom), await res.json()); writeToken(t); }
      else setError((await res.json().catch(() => ({}))).error ?? "That token didn't work.");
    } catch { setError("No connection. Connect the board to the internet and try again."); }
    finally { setBusy(false); }
  };
  return (
    <main className="theme-light flex min-h-dvh items-center justify-center bg-[#03201e] p-6">
      <form onSubmit={submit} className="w-full max-w-lg rounded-2xl bg-card p-8 shadow-2xl">
        <Logo className="size-14" />
        <h1 className="mt-4 text-2xl font-semibold text-ink">Set up this classroom board</h1>
        <p className="mt-2 text-muted-foreground">
          In the TapIn dashboard, go to <strong>Devices → Register device</strong>, choose <strong>Smart board in</strong> this room, then paste the token here. You only do this once.
        </p>
        <label htmlFor="token" className="mt-6 block text-sm font-medium text-ink">Device token</label>
        <input id="token" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false}
          className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" placeholder="tapin_dev_…" />
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={busy || !value.trim()} className="mt-6 h-12 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-50">{busy ? "Checking…" : "Start the board"}</button>
      </form>
    </main>
  );
}

type Panel = null | { step: "who" } | { step: "pin"; staffId: string; name: string } | { step: "end" };

function Board({ classroom, token }: { classroom: string; token: string }) {
  const [data, setData] = useState<BoardPayload | null>(() => load<BoardPayload>(dataKey(classroom)));
  const [online, setOnline] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [panel, setPanel] = useState<Panel>(null);
  const loading = useRef(false);

  const refresh = async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const res = await api(`/api/board?classroom=${encodeURIComponent(classroom)}`, token);
      if (res.status === 401) { writeToken(null); return; }
      if (res.status === 403 || res.status === 404 || res.status === 409) { setFatal((await res.json().catch(() => ({}))).error ?? "This board can't show lessons."); return; }
      if (!res.ok) { setOnline(false); return; }
      const body = (await res.json()) as BoardPayload;
      save(dataKey(classroom), body);
      setData(body);
      setOnline(true);
      setFatal(null);
    } catch { setOnline(false); }
    finally { loading.current = false; }
  };
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; });

  useEffect(() => {
    document.documentElement.classList.remove("dark");
    const first = setTimeout(() => void refreshRef.current(), 0);
    const poll = setInterval(() => void refreshRef.current(), POLL_MS);
    const tick = setInterval(() => setClock(new Date()), 10_000);
    const onOnline = () => void refreshRef.current();
    window.addEventListener("online", onOnline);
    // Keep the screen on while the board is open.
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const wake = () => { nav.wakeLock?.request("screen").then((l) => { lock = l; }).catch(() => {}); };
    wake();
    const onVisible = () => { if (document.visibilityState === "visible") { wake(); void refreshRef.current(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first); clearInterval(poll); clearInterval(tick);
      window.removeEventListener("online", onOnline); document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, []);

  // The Realtime ping: "something changed, fetch again". It carries no lesson content.
  const channel = data?.channel;
  useEffect(() => {
    if (!channel) return;
    const sb = createClient();
    const ch = sb.channel(channel).on("broadcast", { event: "refresh" }, () => void refreshRef.current()).subscribe();
    return () => { void sb.removeChannel(ch); };
  }, [channel]);

  if (fatal) return <Message text={fatal} />;
  if (!data) return <Message text={online ? "Loading the board…" : "No connection. The board will start when it's back online."} />;

  const tz = data.timezone;
  const time = clock.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz });
  const lesson = data.lesson;

  if (lesson && data.state.blank) {
    return <main className="min-h-dvh bg-black" aria-label="Screen blanked by the teacher" />;
  }

  return (
    <main className="theme-light relative flex min-h-dvh flex-col bg-[#03201e] text-white">
      <header className="flex items-center justify-between gap-6 px-[3vw] py-[2vh]">
        <div className="flex min-w-0 items-center gap-4">
          {data.school.logo_url
            ? <img src={data.school.logo_url} alt="" className="size-[5vh] min-h-10 min-w-10 rounded-lg bg-white object-contain p-1" />
            : <Logo variant="inverse" className="size-[5vh] min-h-10" />}
          <p className="truncate text-[clamp(1rem,1.6vw,1.6rem)] font-medium text-white/85">{data.school.name}</p>
        </div>
        <div className="flex items-center gap-5">
          {!online && <span className="flex items-center gap-2 rounded-full bg-amber-400 px-3 py-1 text-sm font-medium text-amber-950"><CloudOff className="size-4" aria-hidden /> Offline</span>}
          <p className="text-[clamp(1.4rem,2.4vw,2.6rem)] font-semibold tabular-nums" aria-label={`Time ${time}`}>{time}</p>
        </div>
      </header>

      {lesson ? <LessonView data={data} /> : <IdleView data={data} time={time} />}

      <footer className="flex items-center justify-end gap-3 px-[3vw] py-[2vh]">
        {lesson ? (
          <button type="button" onClick={() => setPanel({ step: "end" })} className="h-12 rounded-xl bg-white/10 px-5 font-medium text-white hover:bg-white/20">End lesson</button>
        ) : data.teachersNow.length > 0 && online ? (
          <button type="button" onClick={() => setPanel({ step: "who" })} className="h-12 rounded-xl bg-white px-6 font-semibold text-[#03201e]">Start your lesson</button>
        ) : null}
      </footer>

      {panel && <ActionPanel panel={panel} setPanel={setPanel} data={data} token={token} classroom={classroom} onDone={() => { setPanel(null); void refresh(); }} />}
    </main>
  );
}

function Message({ text }: { text: string }) {
  return (
    <main className="theme-light flex min-h-dvh flex-col items-center justify-center gap-6 bg-[#03201e] p-6 text-center text-white">
      <Logo variant="inverse" className="size-16" />
      <p className="max-w-xl text-xl">{text}</p>
    </main>
  );
}

function IdleView({ data, time }: { data: BoardPayload; time: string }) {
  // Offline, the next lesson comes from the morning's copy of today's timetable.
  const later = data.today.find((s) => minutesOf(s.startsAt) > minutesOf(time));
  const next = later ? { period: later.period, startsAt: later.startsAt, subject: later.subject, teacher: later.teacher } : null;
  return (
    <section className="grid flex-1 gap-[3vw] px-[3vw] pb-[2vh] lg:grid-cols-[1.4fr_1fr]">
      <div className="flex flex-col justify-center">
        <h1 className="text-[clamp(2.6rem,7vw,8rem)] font-semibold leading-none tracking-tight">{data.classroom.name}</h1>
        {data.classroom.className && <p className="mt-[1.5vh] text-[clamp(1.2rem,2.4vw,2.6rem)] text-white/75">{data.classroom.className}</p>}
        <div className="mt-[5vh] rounded-2xl bg-white/[0.06] p-[2.5vw]">
          <p className="text-[clamp(0.9rem,1.2vw,1.3rem)] font-medium uppercase tracking-wide text-[#E8A317]">Next lesson</p>
          {next ? (
            <p className="mt-2 text-[clamp(1.5rem,3vw,3.2rem)] font-semibold leading-tight">
              {next.subject} <span className="font-normal text-white/70">at {next.startsAt}</span>
              <span className="mt-1 block text-[clamp(1rem,1.6vw,1.8rem)] font-normal text-white/70">{next.period}{next.teacher ? ` · ${next.teacher}` : ""}</span>
            </p>
          ) : <p className="mt-2 text-[clamp(1.3rem,2.4vw,2.6rem)] text-white/75">No more lessons in this room today.</p>}
        </div>
      </div>
      {data.today.length > 0 && (
        <div className="self-center rounded-2xl bg-white/[0.04] p-[2vw]">
          <h2 className="mb-3 text-[clamp(1rem,1.4vw,1.5rem)] font-semibold text-white/85">Today in this room</h2>
          <ol className="space-y-2">
            {data.today.map((s) => {
              const past = minutesOf(s.endsAt) <= minutesOf(time);
              return (
                <li key={`${s.startsAt}-${s.className}`} className={cn("flex items-baseline gap-4 text-[clamp(0.95rem,1.3vw,1.4rem)]", past && "text-white/40")}>
                  <span className="w-[5.5ch] shrink-0 tabular-nums">{s.startsAt}</span>
                  <span className="min-w-0">
                    <span className="font-medium">{s.subject}</span>
                    <span className="text-white/60"> · {s.className}{s.topic ? ` · ${s.topic}` : ""}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

function LessonView({ data }: { data: BoardPayload }) {
  const l = data.lesson!;
  const resource = data.state.resourceId ? l.resources.find((r) => r.id === data.state.resourceId) ?? null : null;
  const slide = l.slides[data.state.slide] ?? null;
  return (
    <section className="flex flex-1 flex-col px-[3vw] pb-[1vh]">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <h1 className="text-[clamp(1.6rem,3vw,3.4rem)] font-semibold leading-tight">{l.subject}</h1>
        <p className="text-[clamp(1rem,1.6vw,1.8rem)] text-white/70">
          {l.className} · {l.teacher}{l.weekNo ? ` · Week ${l.weekNo}` : ""}
        </p>
        {l.carried && <span className="rounded-full bg-[#E8A317] px-3 py-0.5 text-sm font-semibold text-[#03201e]">Continued from last lesson</span>}
      </div>

      <div className="mt-[2vh] flex flex-1 flex-col rounded-2xl bg-white text-ink">
        {resource ? <ResourceView r={resource} /> : slide ? (
          <article className="flex flex-1 flex-col p-[3vw]">
            <h2 className="text-[clamp(1.8rem,3.6vw,4.2rem)] font-semibold leading-tight text-[#03201e]">{slide.title}</h2>
            {slide.body && <p className="mt-[2.5vh] whitespace-pre-wrap text-[clamp(1.2rem,2.2vw,2.6rem)] leading-snug">{slide.body}</p>}
            {l.slides.length > 1 && <p className="mt-auto pt-4 text-right text-base text-muted-foreground">{data.state.slide + 1} / {l.slides.length}</p>}
          </article>
        ) : (
          <article className="flex flex-1 flex-col justify-center p-[3vw]">
            <h2 className="text-[clamp(1.8rem,3.6vw,4.2rem)] font-semibold leading-tight text-[#03201e]">{l.topic ?? l.subject}</h2>
            {l.objectives.length > 0 && (
              <>
                <p className="mt-[3vh] text-[clamp(1rem,1.4vw,1.5rem)] font-semibold uppercase tracking-wide text-brand">By the end of this lesson you will</p>
                <ul className="mt-2 list-disc space-y-1 pl-[1.2em] text-[clamp(1.2rem,2.2vw,2.6rem)] leading-snug">
                  {l.objectives.map((o) => <li key={o}>{o}</li>)}
                </ul>
              </>
            )}
            {!l.topic && <p className="mt-4 text-xl text-muted-foreground">{l.unscheduled ? "Unscheduled lesson." : "No scheme of work for this week yet."}</p>}
          </article>
        )}
      </div>
    </section>
  );
}

function ResourceView({ r }: { r: BoardResource }) {
  if (!r.href) return <p className="m-auto p-8 text-2xl text-muted-foreground">{r.title}: not available offline.</p>;
  if (r.mime?.startsWith("image/")) return <img src={r.href} alt={r.title} className="m-auto max-h-[70vh] max-w-full object-contain p-4" />;
  if (r.mime?.startsWith("video/")) return <video src={r.href} controls autoPlay className="m-auto max-h-[70vh] max-w-full" />;
  if (r.mime === "application/pdf") return <iframe src={r.href} title={r.title} className="h-[70vh] w-full flex-1 rounded-2xl" />;
  return (
    <div className="m-auto p-8 text-center">
      <p className="text-3xl font-semibold text-[#03201e]">{r.title}</p>
      <p className="mt-3 break-all font-mono text-xl text-muted-foreground">{r.href}</p>
    </div>
  );
}

function ActionPanel({ panel, setPanel, data, token, classroom, onDone }: {
  panel: NonNullable<Panel>; setPanel: (p: Panel) => void; data: BoardPayload; token: string; classroom: string; onDone: () => void;
}) {
  const [pin, setPin] = useState("");
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => setPanel(null);
  useEffect(() => { const t = setTimeout(close, 90_000); return () => clearTimeout(t); });

  const send = async () => {
    setBusy(true); setError(null);
    try {
      const body = panel.step === "pin"
        ? { action: "start", classroom, staff_id: panel.staffId, pin }
        : { action: "end", classroom, pin, coverage, coverage_note: note.trim() || null };
      const res = await api("/api/board", token, { method: "POST", body: JSON.stringify(body) });
      if (res.ok) return onDone();
      setError((await res.json().catch(() => ({}))).error ?? "That didn't work. Try again.");
      setPin("");
    } catch { setError("No connection. Try again when the board is back online."); }
    finally { setBusy(false); }
  };

  const pad = (
    <div className="mx-auto mt-4 w-full max-w-xs">
      <p className="mb-2 text-center text-3xl tracking-[0.5em]" aria-live="polite" aria-label={`${pin.length} digits entered`}>{"•".repeat(pin.length) || " "}</p>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => setPin((p) => (p.length < 6 ? p + d : p))} className="h-14 rounded-xl border border-border text-2xl font-semibold text-ink">{d}</button>
        ))}
        <span />
        <button type="button" onClick={() => setPin((p) => (p.length < 6 ? `${p}0` : p))} className="h-14 rounded-xl border border-border text-2xl font-semibold text-ink">0</button>
        <button type="button" onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete a digit" className="flex h-14 items-center justify-center rounded-xl border border-border text-ink"><Delete className="size-6" /></button>
      </div>
    </div>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label={panel.step === "end" ? "End the lesson" : "Start your lesson"} className="fixed inset-0 z-10 flex items-center justify-center bg-black/60 p-6">
      <div className="theme-light w-full max-w-lg rounded-2xl bg-card p-8 text-ink shadow-2xl">
        {panel.step === "who" && (
          <>
            <h2 className="text-2xl font-semibold">Who are you?</h2>
            <div className="mt-4 grid gap-2">
              {data.teachersNow.map((t) => (
                <button key={t.id} type="button" onClick={() => { setPin(""); setPanel({ step: "pin", staffId: t.id, name: t.name }); }} className="h-14 rounded-xl border border-border px-4 text-left text-lg font-medium">{t.name}</button>
              ))}
            </div>
          </>
        )}
        {panel.step === "pin" && (
          <>
            <h2 className="text-2xl font-semibold">{panel.name.split(" ")[0]}, enter your staff PIN</h2>
            {pad}
          </>
        )}
        {panel.step === "end" && (
          <>
            <h2 className="text-2xl font-semibold">How much of today&apos;s topic did you cover?</h2>
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              {COVERAGE.map((c) => (
                <button key={c.value} type="button" aria-pressed={coverage === c.value} onClick={() => setCoverage(c.value)}
                  className={cn("min-h-12 rounded-xl border px-3 font-medium", coverage === c.value ? "border-brand bg-brand-light text-brand-dark" : "border-border")}>{c.label}</button>
              ))}
            </div>
            {coverage && coverage !== "full" && (
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="What's left? (optional)" aria-label="What's left (optional)"
                className="mt-3 h-11 w-full rounded-lg border border-input px-3 text-base" />
            )}
            {coverage && <><p className="mt-5 text-center font-medium">Your staff PIN</p>{pad}</>}
          </>
        )}
        {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={close} className="h-12 rounded-lg border border-border px-5 font-medium">Cancel</button>
          {panel.step !== "who" && (
            <button type="button" disabled={busy || pin.length < 4 || (panel.step === "end" && !coverage)} onClick={() => void send()} className="h-12 rounded-lg bg-brand px-6 font-semibold text-white disabled:opacity-50">
              {busy ? "…" : panel.step === "end" ? "End lesson" : "Start lesson"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
