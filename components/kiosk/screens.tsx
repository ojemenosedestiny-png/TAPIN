"use client";

/**
 * The gate kiosk's main screens (design/kiosk: waiting, tap-in, tap-out, not-recognised).
 * Drawn on a fixed 1280×800 landscape stage that scales to fit any screen without scrolling.
 * Presentation only: the kiosk app decides what to show and supplies the data.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

export const STAGE_W = 1280;
export const STAGE_H = 800;
/** How long a person's screen stays up before the kiosk returns to waiting (the bottom bar counts it down). */
export const PERSON_MS = 6000;
export const UNKNOWN_MS = 5000;

export const C = {
  bg: "#0B1220", panel: "#0F172A", border: "#1E293B", text: "#F8FAFC", muted: "#94A3B8", soft: "#CBD5E1",
  green: "#4ADE80", amber: "#FBBF24", red: "#F87171", slate: "#94A3B8",
} as const;

export type Accent = "in" | "out" | "neutral";
const ACCENT: Record<Accent, { color: string; ink: string }> = {
  in: { color: C.green, ink: "#052E16" },
  out: { color: C.amber, ink: "#451A03" },
  neutral: { color: "#CBD5E1", ink: "#0F172A" },
};

/* ------------------------------------------------------------------ stage */

function subscribeResize(cb: () => void) {
  window.addEventListener("resize", cb);
  window.addEventListener("orientationchange", cb);
  return () => {
    window.removeEventListener("resize", cb);
    window.removeEventListener("orientationchange", cb);
  };
}
const scaleSnapshot = () => Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);

/** The 1280×800 design, scaled to fit the screen and centred on the kiosk background. */
export function Stage({ children, background }: { children: React.ReactNode; background?: string }) {
  const scale = useSyncExternalStore(subscribeResize, scaleSnapshot, () => 1);
  return (
    <div className="kiosk-v2 fixed inset-0 flex items-center justify-center overflow-hidden" style={{ background: C.bg }}>
      <div
        className="relative shrink-0 overflow-hidden"
        style={{
          width: STAGE_W, height: STAGE_H, transform: `scale(${scale})`, transformOrigin: "center",
          background: background ?? C.bg, color: C.text, fontFamily: "var(--font-inter), Inter, sans-serif",
        }}
      >
        {children}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ clock */

function subscribeSecond(cb: () => void) {
  const id = setInterval(cb, 1000);
  return () => clearInterval(id);
}
const secondSnapshot = () => Math.floor(Date.now() / 1000);

function useNow() {
  const s = useSyncExternalStore(subscribeSecond, secondSnapshot, () => 0);
  return s ? new Date(s * 1000) : null;
}

const fmt = (d: Date, timeZone: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone, ...o }).format(d);
const hourIn = (d: Date, timeZone: string) => Number(fmt(d, timeZone, { hour: "2-digit", hourCycle: "h23" }));

/** "Mon, 1 Dec · 7:42 AM" for the top right of a result screen. */
function useStamp(timeZone: string, time?: string) {
  const now = useNow();
  if (!now) return "";
  const day = fmt(now, timeZone, { weekday: "short", day: "numeric", month: "short" });
  const t = time || new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(now);
  return `${day} · ${t.toUpperCase()}`;
}

/* ------------------------------------------------------------------ icons */

const Waves = ({ size, color, width = 2.4 }: { size: number; color: string; width?: number }) => (
  <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 8.5a8 8 0 0 1 0 7" /><path d="M9.5 6a12 12 0 0 1 0 12" /><path d="M13 3.5a16 16 0 0 1 0 17" />
  </svg>
);
const Bubble = ({ color }: { color: string }) => (
  <svg aria-hidden width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);

/* ------------------------------------------------------------------ school mark */

/**
 * The school's logo on a white tile (logos are drawn for light backgrounds), or the TapIn mark when the school
 * has none or the logo can't load (offline start).
 */
function SchoolMark({ logoUrl, size }: { logoUrl?: string | null; size: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (logoUrl && failed !== logoUrl) {
    return (
      <div className="flex shrink-0 items-center justify-center overflow-hidden bg-white" style={{ width: size, height: size, borderRadius: size * 0.22, padding: size * 0.1 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoUrl} alt="" className="size-full object-contain" onError={() => setFailed(logoUrl)} />
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center justify-center" style={{ width: size, height: size, borderRadius: size * 0.22, background: C.green }}>
      <Waves size={Math.round(size * 0.55)} color={C.bg} width={2.6} />
    </div>
  );
}

/** "[logo] School name · TapIn" along the top of the result screens. */
export function SchoolHeader({ schoolName, logoUrl }: { schoolName: string; logoUrl?: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 font-bold tracking-[0.5px]" style={{ color: "#E2E8F0" }}>
      {logoUrl ? <SchoolMark logoUrl={logoUrl} size={30} /> : null}
      <span className="min-w-0 truncate">
        {logoUrl ? schoolName : <>TapIn <span className="font-medium" style={{ color: C.muted }}>· {schoolName}</span></>}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ waiting */

export function WaitingScreen({ schoolName, logoUrl, deviceName, timeZone, today, handover, scanning, notice, error, words, controls, startButton }: {
  schoolName: string; deviceName: string; timeZone: string;
  /** The school's own logo (Settings); the TapIn mark when there is none. */
  logoUrl?: string | null;
  today: { arrived: number; total: number } | null; handover: boolean; scanning: boolean;
  /** A short line under the hint, e.g. "USB card reader mode". */
  notice?: string; error?: string | null;
  /** Other words for the same screen (a church's check-in desk). */
  words?: { sub: string; badge: string; title: React.ReactNode; line: string; card: string; count: React.ReactNode };
  /** Small staff buttons (Test sound, Pickup code, …) along the bottom. */
  controls?: React.ReactNode;
  /** Shown instead of the hint until scanning has started. */
  startButton?: React.ReactNode;
}) {
  const now = useNow();
  const morning = now ? hourIn(now, timeZone) < 12 : true;
  const time = now ? new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).format(now).toUpperCase() : "";
  const [hm, ampm] = time.split(" ");
  const date = now ? fmt(now, timeZone, { weekday: "long", day: "numeric", month: "long" }) : "";

  return (
    <Stage background={`radial-gradient(900px 600px at 78% 55%, #12233A 0%, ${C.bg} 60%)`}>
      <div className="flex h-full flex-col" style={{ padding: "44px 56px" }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3.5">
            <SchoolMark logoUrl={logoUrl} size={logoUrl ? 56 : 44} />
            {logoUrl ? (
              <div className="min-w-0">
                <div className="max-w-[560px] truncate text-[22px] font-extrabold tracking-[-0.3px]">{schoolName}</div>
                <div className="text-[14px]" style={{ color: C.muted }}>{words?.sub ?? "TapIn attendance"}</div>
              </div>
            ) : (
              <div>
                <div className="text-[20px] font-extrabold tracking-[-0.2px]">TapIn</div>
                <div className="max-w-[520px] truncate text-[14px]" style={{ color: C.muted }}>{schoolName}</div>
              </div>
            )}
          </div>
          <div className="text-right">
            <div className="text-[40px] font-bold leading-none tracking-[-1px] tabular-nums">
              {hm} <span className="text-[18px] font-semibold" style={{ color: C.muted }}>{ampm}</span>
            </div>
            <div className="mt-1.5 text-[15px]" style={{ color: C.muted }}>{date}</div>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-between gap-12">
          <div className="max-w-[560px]">
            <div className="k-fade inline-flex items-center gap-2.5 rounded-lg px-3.5 py-2 text-[14px] font-semibold tracking-[1.2px]"
              style={{ border: `1px solid ${C.border}`, background: "rgba(15,23,42,0.8)", color: C.soft }}>
              <span className="k-blink size-2 rounded-full" style={{ background: scanning ? C.green : C.amber }} />
              {words?.badge ?? (morning ? "MORNING ARRIVAL" : "AFTERNOON DEPARTURE")} · {scanning ? "READY" : "NOT STARTED"}
            </div>
            <h1 className="[font-family:inherit] k-fade k-f2 mt-[26px] text-[72px] font-extrabold leading-[1.02] tracking-[-2.5px]">
              {words?.title ?? <>Tap your card<br />{morning ? "to sign in" : "to sign out"}</>}
            </h1>
            {startButton ? (
              <div className="k-fade k-f3 mt-8">{startButton}</div>
            ) : (
              <p className="k-fade k-f3 mt-[22px] max-w-[480px] text-[21px] leading-[1.55]" style={{ color: C.soft }}>
                {words?.line ?? "Hold your TapIn card flat on the reader until the screen changes."}
              </p>
            )}
            {error ? (
              <p role="alert" className="mt-6 max-w-[500px] rounded-lg px-4 py-3 text-[17px] font-medium" style={{ background: "rgba(248,113,113,0.12)", color: "#FECACA", border: `1px solid rgba(248,113,113,0.35)` }}>{error}</p>
            ) : handover ? (
              <div className="k-fade k-f3 mt-[34px] flex items-center gap-3 text-[16px]" style={{ color: C.muted }}>
                <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={C.muted} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><circle cx="17.5" cy="9.5" r="2.5" /><path d="M16 14.2c3 .2 5.5 2.2 5.5 5.3" /></svg>
                Parents: tap your card after your child to record drop-off.
              </div>
            ) : notice ? (
              <div className="k-fade k-f3 mt-[34px] text-[16px]" style={{ color: C.muted }}>{notice}</div>
            ) : null}
          </div>

          <div className="relative flex size-[520px] flex-none items-center justify-center">
            {[0, 1, 2].map((i) => (
              <div key={i} className={cn("k-ring absolute size-[440px] rounded-full", i === 1 && "k-r2", i === 2 && "k-r3")} style={{ border: `2px solid ${C.green}`, opacity: scanning ? undefined : 0.15 }} />
            ))}
            <div className="absolute size-[260px] rounded-full" style={{ background: "radial-gradient(circle, rgba(74,222,128,0.16) 0%, rgba(74,222,128,0) 70%)" }} />
            <div className="k-shadow absolute top-[350px] h-[30px] w-[250px] rounded-full" style={{ background: "rgba(0,0,0,0.55)", filter: "blur(10px)" }} />
            <div className="k-card relative flex h-[202px] w-[320px] flex-col justify-between overflow-hidden rounded-[18px] px-6 py-[22px]"
              style={{ background: "linear-gradient(135deg,#1F2A44 0%,#111A2E 100%)", border: "1px solid rgba(255,255,255,0.14)", boxShadow: "0 30px 60px rgba(0,0,0,0.45)" }}>
              <div className="k-sheen absolute inset-y-0 left-0 w-[90px]" style={{ background: "linear-gradient(90deg,rgba(255,255,255,0) 0%,rgba(255,255,255,0.14) 50%,rgba(255,255,255,0) 100%)" }} />
              <div className="flex items-center justify-between">
                {logoUrl ? <SchoolMark logoUrl={logoUrl} size={34} /> : <div className="text-[18px] font-extrabold tracking-[-0.2px]">TapIn</div>}
                <Waves size={26} color={C.green} width={2.2} />
              </div>
              <div className="h-[34px] w-11 rounded-md" style={{ background: "linear-gradient(135deg,#E5C77A,#B8923F)" }} />
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold tracking-[1.5px]" style={{ color: C.muted }}>{words?.card ?? "STUDENT ID"}</div>
                  <div className="mt-1 truncate text-[15px] font-semibold tracking-[1px]">{schoolName.toUpperCase()}</div>
                </div>
                <div className="text-[11px] font-semibold tracking-[1.5px]" style={{ color: C.green }}>TAPIN</div>
              </div>
            </div>
            <div className="absolute bottom-10 flex items-center gap-2 text-[14px] font-semibold tracking-[1.5px]" style={{ color: C.muted }}>
              <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={C.muted} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14" /><path d="M6 13l6 6 6-6" /></svg>
              HOLD YOUR CARD TO THE READER
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-6 pt-5 text-[15px]" style={{ color: C.muted, borderTop: `1px solid ${C.border}` }}>
          <div className="shrink-0">
            {words ? words.count : <>
              Arrived today{" "}
              <span className="ml-1.5 font-bold tabular-nums" style={{ color: C.text }}>{today ? today.arrived : "–"}</span>{" "}
              <span style={{ color: "#64748B" }}>/ {today ? today.total : "–"}</span>
            </>}
          </div>
          {controls && <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">{controls}</div>}
          <div className="shrink-0 truncate">TapIn · {deviceName || "Kiosk"}</div>
        </div>
      </div>
    </Stage>
  );
}

/** A small staff button for the waiting screen's footer. */
export function FooterButton({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick}
      className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-[14px] font-semibold transition-colors active:scale-95"
      style={danger
        ? { border: "1px solid rgba(248,113,113,0.5)", color: "#FCA5A5", background: "rgba(248,113,113,0.08)" }
        : { border: `1px solid ${C.border}`, color: C.soft, background: C.panel }}>
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ tap in / tap out */

export type Field = { label: string; value: string; color?: string };

/** The person's screen: photo on the left half, greeting, name and four details on the right. */
export function PersonScreen({ accent, badge, badgeIcon, greeting, name, subtitle, fields, photoUrl, schoolName, logoUrl, timeZone, time, footer }: {
  accent: Accent; badge: string; badgeIcon: "in" | "out" | "none";
  greeting: string; name: string; subtitle: string; fields: Field[];
  photoUrl?: string | null; schoolName: string; logoUrl?: string | null; timeZone: string; time?: string;
  footer?: React.ReactNode;
}) {
  const a = ACCENT[accent];
  const stamp = useStamp(timeZone, time);
  return (
    <Stage>
      <div className="flex h-full" role="status">
        <div className="k-photo relative h-[800px] w-[600px] flex-none overflow-hidden" style={{ background: "linear-gradient(160deg,#334155 0%,#1E293B 100%)" }}>
          <Silhouette />
          {photoUrl && <PhotoFill key={photoUrl} src={photoUrl} />}
          <div className="absolute inset-x-0 bottom-0 h-[200px]" style={{ background: "linear-gradient(180deg,rgba(11,18,32,0) 0%,rgba(11,18,32,0.92) 100%)" }} />
          {/* Pops once when the person appears; "Checking…" then changes to the answer in place, so one tap never looks like two. */}
          <div className="k-badge absolute bottom-8 left-8 flex items-center gap-3 rounded-[10px] px-[18px] py-3 text-[18px] font-extrabold tracking-[1.5px] transition-colors duration-200"
            style={{ background: a.color, color: a.ink }}>
            {badgeIcon === "in" && <svg aria-hidden width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={a.ink} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
            {badgeIcon === "out" && <svg aria-hidden width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={a.ink} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" /></svg>}
            {badge}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col" style={{ padding: "44px 56px" }}>
          <div className="flex items-center justify-between gap-6 text-[16px]" style={{ color: C.muted }}>
            <SchoolHeader schoolName={schoolName} logoUrl={logoUrl} />
            <div className="shrink-0 tabular-nums">{stamp}</div>
          </div>

          <div className="flex flex-1 flex-col justify-center">
            {greeting && <div className="k-up k-d1 text-[16px] font-bold tracking-[2px]" style={{ color: a.color }}>{greeting}</div>}
            <h1 className="[font-family:inherit] k-up k-d2 mt-3.5 line-clamp-2 text-[72px] font-extrabold leading-[1.02] tracking-[-2px]" style={{ fontSize: name.length > 18 ? 60 : 72 }}>{name}</h1>
            {subtitle && <div className="k-up k-d3 mt-3.5 truncate text-[24px]" style={{ color: C.soft }}>{subtitle}</div>}

            {fields.length > 0 && (
              <div className="mt-11 grid grid-cols-2 gap-px overflow-hidden rounded-[14px]" style={{ background: C.border, border: `1px solid ${C.border}` }}>
                {fields.map((f, i) => (
                  <div key={f.label} className={cn("k-up px-6 py-[22px]", ["k-d4", "k-d5", "k-d6", "k-d7"][i] ?? "k-d7")} style={{ background: C.panel }}>
                    <div className="text-[13px] font-semibold tracking-[1.5px]" style={{ color: C.muted }}>{f.label.toUpperCase()}</div>
                    <div className="mt-1.5 truncate text-[30px] font-bold" style={f.color ? { color: f.color } : undefined}>{f.value}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="k-up k-d8 flex min-h-[46px] items-center gap-3 pt-[22px] text-[17px]" style={{ color: C.soft, borderTop: `1px solid ${C.border}` }}>
            {footer}
          </div>
        </div>
      </div>
      <Countdown key={badge} ms={PERSON_MS} color={a.color} />
    </Stage>
  );
}

/** The grey head-and-shoulders placeholder, also shown under a photo while it loads (no blank, no jump). */
function Silhouette() {
  return (
    <svg aria-hidden className="absolute bottom-0 left-1/2 -translate-x-1/2" width="520" height="620" viewBox="0 0 520 620" fill="#475569">
      <circle cx="260" cy="210" r="130" /><path d="M20 620c0-150 108-250 240-250s240 100 240 250z" />
    </svg>
  );
}

/** The photo fills the left half, face-centred; it fades in over the silhouette once it has loaded. */
function PhotoFill({ src }: { src: string }) {
  const [ready, setReady] = useState(false);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" decoding="async" onLoad={() => setReady(true)}
      className="absolute inset-0 size-full object-cover object-[center_22%] transition-opacity duration-150"
      style={{ opacity: ready ? 1 : 0 }} />
  );
}

export function Countdown({ ms, color }: { ms: number; color: string }) {
  return (
    <div aria-hidden className="absolute inset-x-0 bottom-0 h-[5px]" style={{ background: "rgba(255,255,255,0.06)" }}>
      <div className="k-bar h-[5px]" style={{ background: color, animationDuration: `${ms}ms` }} />
    </div>
  );
}

/**
 * "Parent notified on WhatsApp at 7:42 AM", only once the server says the message was really sent.
 * Asks for up to ~10 seconds; if it hasn't gone by then (quiet hours, no connection), says the alert is pending.
 */
export function ParentAlertLine({ check, accent }: {
  check: () => Promise<{ status: "sent"; at: string; channel: "whatsapp" | "sms" } | { status: "pending" | "failed" | "none" } | null>;
  accent: Accent;
}) {
  const [state, setState] = useState<{ kind: "checking" } | { kind: "sent"; at: string; channel: string } | { kind: "pending" } | { kind: "none" }>({ kind: "checking" });
  // One round of asking per screen (the parent keys this by tap), whatever the kiosk re-renders meanwhile.
  const checkRef = useRef(check);
  useEffect(() => { checkRef.current = check; });
  useEffect(() => {
    let stop = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      if (stop) return;
      tries++;
      const r = await checkRef.current().catch(() => null);
      if (stop) return;
      if (r?.status === "sent") return setState({ kind: "sent", at: r.at, channel: r.channel });
      if (r?.status === "none" && tries >= 3) return setState({ kind: "none" });
      if (r?.status === "failed" || tries >= 8) return setState({ kind: "pending" });
      timer = setTimeout(ask, 1200);
    };
    timer = setTimeout(ask, 700);
    return () => { stop = true; clearTimeout(timer); };
  }, []);

  const color = ACCENT[accent].color;
  if (state.kind === "sent") {
    return <><Bubble color={color} /><span>Parent notified {state.channel === "sms" ? "by SMS" : "on WhatsApp"} at {state.at}</span></>;
  }
  if (state.kind === "pending") return <><Bubble color={C.muted} /><span style={{ color: C.muted }}>Parent alert pending</span></>;
  if (state.kind === "none") return null;
  return <><Bubble color={C.muted} /><span style={{ color: C.muted }}>Notifying parent…</span></>;
}

/* ------------------------------------------------------------------ not recognised */

export function NotRecognisedScreen({ cardId, blocked, schoolName, logoUrl, timeZone, time }: {
  cardId?: string; blocked?: boolean; schoolName: string; logoUrl?: string | null; timeZone: string; time?: string;
}) {
  const stamp = useStamp(timeZone, time);
  return (
    <Stage>
      <div className="flex h-full flex-col" style={{ padding: "44px 56px" }} role="alert">
        <div className="flex items-center justify-between text-[16px]" style={{ color: C.muted }}>
          <SchoolHeader schoolName={schoolName} logoUrl={logoUrl} />
          <div className="tabular-nums">{stamp}</div>
        </div>
        <div className="flex flex-1 items-center justify-center">
          <div className="flex max-w-[720px] flex-col items-center text-center">
            <div className="k-shake flex size-[132px] items-center justify-center rounded-full" style={{ border: `2px solid ${C.red}`, background: "rgba(248,113,113,0.1)" }}>
              <svg aria-hidden width="60" height="60" viewBox="0 0 24 24" fill="none" stroke={C.red} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></svg>
            </div>
            <div className="k-up k-e1 mt-8 text-[16px] font-bold tracking-[2px]" style={{ color: C.red }}>{blocked ? "CARD BLOCKED" : "CARD NOT RECOGNISED"}</div>
            <h1 className="[font-family:inherit] k-up k-e2 mt-3.5 text-[60px] font-extrabold leading-[1.05] tracking-[-1.5px]">Please see the front desk</h1>
            <p className="k-up k-e3 mt-[18px] text-[22px] leading-normal" style={{ color: C.soft }}>
              {blocked
                ? "This card has been blocked. Ask the front desk for help."
                : "This card isn’t linked to a student, parent or staff member. Try tapping again, or ask the front desk to register it."}
            </p>
            <div className="k-up k-e4 mt-9 flex gap-3 text-[16px]" style={{ color: C.muted }}>
              {cardId && <div className="rounded-[10px] px-[18px] py-3" style={{ border: `1px solid ${C.border}`, background: C.panel }}>Card ID <span className="font-semibold tabular-nums" style={{ color: "#E2E8F0" }}>{cardId}</span></div>}
              <div className="rounded-[10px] px-[18px] py-3" style={{ border: `1px solid ${C.border}`, background: C.panel }}>Logged for admin review</div>
            </div>
          </div>
        </div>
        <div className="pt-[22px] text-center text-[15px]" style={{ color: C.muted, borderTop: `1px solid ${C.border}` }}>Returning to the tap screen in 5 seconds</div>
      </div>
      <Countdown ms={UNKNOWN_MS} color={C.red} />
    </Stage>
  );
}

/** "04A26F1B9C3180" → "04:A2:6F:1B:9C:31:80", as printed on the design. */
export function formatCardId(uid?: string): string | undefined {
  return uid ? uid.match(/.{1,2}/g)?.join(":") : undefined;
}

/** "6 h 33 min" between a sign-in and now. */
export function durationSince(isoStart?: string, end = new Date()): string {
  if (!isoStart) return "—";
  const mins = Math.max(0, Math.round((end.getTime() - new Date(isoStart).getTime()) / 60_000));
  const h = Math.floor(mins / 60);
  return h ? `${h} h ${mins % 60} min` : `${mins} min`;
}

/** "Good morning" / "Good afternoon" / "Good evening" now, at the school. */
export function greetingNow(timeZone: string): string {
  const h = hourIn(new Date(), timeZone);
  return h < 12 ? "Good morning" : h < 16 ? "Good afternoon" : "Good evening";
}

/* ------------------------------------------------------------------ no card */

export type NoCardMatch = { id: string; name: string; class: string | null; idNo: string | null };

/** Forgot their card, step 1: find the student by name or admission number (from the kiosk's own list). */
export function NoCardFindScreen({ search, onPick, onCancel, onActivity }: {
  search: (q: string) => NoCardMatch[]; onPick: (m: NoCardMatch) => void; onCancel: () => void; onActivity: () => void;
}) {
  const [q, setQ] = useState("");
  const results = search(q);
  return (
    <Stage>
      <div className="flex h-full flex-col" style={{ padding: "44px 56px" }} onPointerDown={onActivity}>
        <div className="text-[16px] font-bold tracking-[2px]" style={{ color: C.amber }}>NO CARD TODAY</div>
        <h1 className="[font-family:inherit] mt-3 text-[52px] font-extrabold leading-[1.05] tracking-[-1.5px]">Find the student</h1>
        <p className="mt-3 text-[20px]" style={{ color: C.soft }}>Type their name or admission number. A member of staff confirms with their own card next.</p>
        <input
          autoFocus value={q} inputMode="search" autoComplete="off" spellCheck={false} aria-label="Name or admission number"
          onChange={(e) => { setQ(e.target.value); onActivity(); }}
          placeholder="e.g. Amara, or NWE-0421"
          className="mt-7 h-[72px] w-full rounded-[14px] px-6 text-[28px] font-semibold outline-none placeholder:font-normal"
          style={{ background: C.panel, border: `2px solid ${C.border}`, color: C.text }}
        />
        <ul className="mt-5 flex flex-1 flex-col gap-2.5 overflow-hidden">
          {results.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onPick(m)}
                className="flex w-full items-center justify-between gap-6 rounded-[14px] px-6 py-4 text-left transition-colors active:scale-[0.99]"
                style={{ background: C.panel, border: `1px solid ${C.border}` }}>
                <span className="min-w-0">
                  <span className="block truncate text-[26px] font-bold">{m.name}</span>
                  <span className="block text-[18px]" style={{ color: C.muted }}>{[m.class, m.idNo ? `ID ${m.idNo}` : null].filter(Boolean).join(" · ")}</span>
                </span>
                <span className="shrink-0 text-[18px] font-bold" style={{ color: C.green }}>Choose →</span>
              </button>
            </li>
          ))}
          {q.trim().length >= 2 && results.length === 0 && (
            <li className="rounded-[14px] px-6 py-5 text-[20px]" style={{ background: C.panel, color: C.muted }}>No student found. Check the spelling, or sign them in later from the dashboard.</li>
          )}
        </ul>
        <div className="flex justify-end pt-4">
          <button type="button" onClick={onCancel} className="rounded-[12px] px-7 py-3.5 text-[20px] font-semibold" style={{ border: `1px solid ${C.border}`, color: C.soft }}>Cancel</button>
        </div>
      </div>
    </Stage>
  );
}

/** Forgot their card, step 2: check the face, then a member of staff taps their own staff card to confirm. */
export function NoCardConfirmScreen({ name, subtitle, photoUrl, error, busy, onCancel, onActivity }: {
  name: string; subtitle: string; photoUrl: string | null; error?: string; busy?: boolean; onCancel: () => void; onActivity: () => void;
}) {
  return (
    <Stage>
      <div className="flex h-full" onPointerDown={onActivity}>
        <div className="relative h-[800px] w-[600px] flex-none overflow-hidden" style={{ background: "linear-gradient(160deg,#334155 0%,#1E293B 100%)" }}>
          <Silhouette />
          {photoUrl && <PhotoFill key={photoUrl} src={photoUrl} />}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center" style={{ padding: "44px 56px" }}>
          <div className="text-[16px] font-bold tracking-[2px]" style={{ color: C.amber }}>CHECK THE FACE</div>
          <h1 className="[font-family:inherit] mt-3 line-clamp-2 text-[60px] font-extrabold leading-[1.03] tracking-[-1.5px]">{name}</h1>
          {subtitle && <div className="mt-3 text-[24px]" style={{ color: C.soft }}>{subtitle}</div>}
          <div className="mt-10 flex items-center gap-5 rounded-[14px] px-6 py-5" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
            <span className={cn("flex size-14 shrink-0 items-center justify-center rounded-full", !busy && "k-blink")} style={{ background: "rgba(74,222,128,0.12)" }}>
              <Waves size={30} color={C.green} />
            </span>
            <span className="text-[24px] font-bold leading-snug">{busy ? "Signing in…" : "Staff: tap your own staff card to confirm"}</span>
          </div>
          {error && <p role="alert" className="mt-4 rounded-[12px] px-5 py-3.5 text-[18px] font-medium" style={{ background: "rgba(248,113,113,0.12)", color: "#FECACA", border: "1px solid rgba(248,113,113,0.35)" }}>{error}</p>}
          <div className="mt-8">
            <button type="button" onClick={onCancel} className="rounded-[12px] px-7 py-3.5 text-[20px] font-semibold" style={{ border: `1px solid ${C.border}`, color: C.soft }}>Cancel</button>
          </div>
        </div>
      </div>
    </Stage>
  );
}
