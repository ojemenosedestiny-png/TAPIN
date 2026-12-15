"use client";

/** The check-in desk's screens, on the kiosk's 1280×800 stage. Presentation only; church-desk.tsx decides. */
import { useEffect, useState } from "react";
import { AlertTriangle, Check, Printer } from "lucide-react";
import { cn } from "@/lib/utils";
import { childRoom, type CurrentService, type DeskData, type DeskPerson, type InRow } from "@/lib/church-desk";
import { localPhoto } from "./roster";
import { C, Countdown, SchoolHeader, Stage } from "./screens";

export type Tone = "green" | "amber" | "red";
export type DoneKid = { id: string; first: string; allergy: boolean; code: string; room: string | null };
export type PrintState = { is: "off" | "printing" | "printed" } | { is: "failed"; error: string };

export const pad = { padding: "40px 56px 32px" };
export const heading = "[font-family:inherit] font-extrabold tracking-[-1.5px]";

export function BigButton({ children, onClick, disabled, quiet, className }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; quiet?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={cn("inline-flex h-[72px] items-center justify-center gap-3 rounded-[14px] px-9 text-[24px] font-bold transition-transform active:scale-[0.98] disabled:opacity-40", className)}
      style={quiet ? { border: `1px solid ${C.border}`, color: C.soft, background: C.panel } : { background: C.green, color: "#052E16" }}>
      {children}
    </button>
  );
}

function AllergyMark() {
  return <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[15px] font-bold" style={{ background: "#DC2626", color: "#fff" }}><AlertTriangle className="size-4" aria-hidden /> Allergy</span>;
}

export function TilePhoto({ path, first }: { path: string | null; first: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    void localPhoto(path).then((u) => { if (on) setUrl(u); });
    return () => { on = false; };
  }, [path]);
  return (
    <span className="flex h-[132px] w-full shrink-0 items-center justify-center overflow-hidden" style={{ background: "linear-gradient(160deg,#334155 0%,#1E293B 100%)" }}>
      {url
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={url} alt="" className="size-full object-cover object-[50%_22%]" />
        : <span aria-hidden className="text-[56px] font-extrabold" style={{ color: C.soft }}>{first.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

/** "Who is with you today?": the card's children as tiles, with their rooms. */
export function ChooseScreen({ data, person, options, rowsFor, busy, error, churchName, logoUrl, canPrint, onActivity, onCancel, onCheckIn, onReprint }: {
  data: DeskData; person: DeskPerson; options: CurrentService[]; rowsFor: (c: CurrentService) => InRow[]; busy: boolean; error?: string;
  churchName: string; logoUrl?: string | null; canPrint: boolean;
  onActivity: () => void; onCancel: () => void; onCheckIn: (c: CurrentService, children: string[]) => void; onReprint: (c: CurrentService, rows: InRow[]) => void;
}) {
  const [at, setAt] = useState(0);
  const service = options[at]!;
  const rows = rowsFor(service);
  const kids = data.children.filter((c) => person.children.includes(c.id));
  const inRow = new Map(rows.map((r) => [r.child, r]));
  const free = kids.filter((k) => !inRow.has(k.id));
  // Everyone is in: this tap is probably to collect them.
  const collecting = !free.length;
  const [picked, setPicked] = useState<string[]>(() => (kids.length === 1 ? kids.map((k) => k.id) : []));
  const going = picked.filter((id) => free.some((k) => k.id === id));
  const already = kids.flatMap((k) => inRow.get(k.id) ?? []);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <Stage>
      <div className="flex h-full flex-col" style={pad} onPointerDown={onActivity}>
        <div className="flex min-h-12 items-center justify-between gap-6 text-[16px]" style={{ color: C.muted }}>
          <SchoolHeader schoolName={churchName} logoUrl={logoUrl} />
          {options.length > 1 ? (
            <div className="flex shrink-0 gap-2" role="group" aria-label="Service">
              {options.slice(0, 3).map((o, i) => (
                <button key={`${o.service.id}:${o.date}`} type="button" aria-pressed={i === at} disabled={busy} onClick={() => setAt(i)} className="h-12 max-w-[260px] truncate rounded-[10px] px-5 text-[17px] font-semibold"
                  style={i === at ? { background: C.text, color: C.bg } : { border: `1px solid ${C.border}`, color: C.soft }}>{o.service.name}</button>
              ))}
            </div>
          ) : <div className="max-w-[420px] shrink-0 truncate text-[18px] font-semibold" style={{ color: C.soft }}>{service.service.name}</div>}
        </div>
        <h1 className={cn(heading, "mt-5 truncate text-[46px] leading-[1.15]")}>Hello, {person.first}</h1>
        <p className="mt-1 text-[22px]" style={{ color: C.soft }}>{collecting ? "Everyone on this card is checked in. Collecting them? See the worker at pickup." : "Choose the children with you today."}</p>

        <ul className="mt-5 grid min-h-0 flex-1 auto-rows-min grid-cols-4 gap-5 overflow-y-auto pb-2">
          {kids.map((k) => {
            const here = inRow.get(k.id);
            const on = going.includes(k.id);
            const room = here ? data.rooms.find((r) => r.id === here.room) ?? null : childRoom(data.rooms, k.dob, service.date);
            const count = room ? rows.filter((r) => r.room === room.id).length : 0;
            const full = !here && !!room && count >= room.capacity;
            return (
              <li key={k.id}>
                <button type="button" aria-pressed={on} disabled={!!here || busy} onClick={() => toggle(k.id)}
                  className="relative flex h-full w-full flex-col overflow-hidden rounded-[18px] text-left transition-transform active:scale-[0.98]"
                  style={{ background: C.panel, border: `4px solid ${on ? C.green : C.border}`, opacity: here ? 0.75 : 1 }}>
                  <TilePhoto path={k.photo} first={k.first} />
                  {on && <span className="absolute right-3 top-3 flex size-11 items-center justify-center rounded-full" style={{ background: C.green, color: "#052E16" }}><Check className="size-7" strokeWidth={3} aria-hidden /></span>}
                  <span className="block w-full px-4 pb-3.5 pt-3">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[25px] font-bold leading-tight">{k.first}</span>
                      {k.allergy && <AllergyMark />}
                    </span>
                    <span className="mt-1 block text-[18px] leading-snug" style={{ color: here ? C.green : full || !room ? C.amber : C.soft }}>
                      {here ? <>In {room?.name ?? "church"}, code <b>{here.code}</b></> : !room ? "No room for this age. Ask a leader." : full ? `${room.name} is full (${count} of ${room.capacity})` : room.name}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {error && <p role="alert" className="mt-3 rounded-[12px] px-5 py-3 text-[18px] font-medium" style={{ background: "rgba(248,113,113,0.12)", color: "#FECACA", border: "1px solid rgba(248,113,113,0.35)" }}>{error}</p>}
        <div className="mt-5 flex items-center justify-between gap-4">
          <BigButton quiet onClick={onCancel} disabled={busy}>Cancel</BigButton>
          <div className="flex gap-4">
            {already.length > 0 && <BigButton quiet disabled={busy} onClick={() => onReprint(service, already)}>{canPrint ? "Print wristbands again" : "Show the code again"}</BigButton>}
            {free.length > 1 && <BigButton quiet disabled={busy} onClick={() => setPicked(going.length === free.length ? [] : free.map((k) => k.id))}>{going.length === free.length ? "Clear" : "All of them"}</BigButton>}
            {free.length > 0 && <BigButton className="min-w-[300px]" disabled={busy || !going.length} onClick={() => onCheckIn(service, going)}>{busy ? "Checking in…" : going.length > 1 ? `Check in ${going.length} children` : "Check in"}</BigButton>}
          </div>
        </div>
      </div>
    </Stage>
  );
}

/** The pickup code, large enough to read across the desk, and which room each child goes to. */
export function DoneScreen({ done, service, churchName, logoUrl, print, ms, onPrint, onClose }: {
  done: { kids: DoneKid[]; offline: boolean; note?: string }; service: string; churchName: string; logoUrl?: string | null;
  print: PrintState; ms: number; onPrint: () => void; onClose: () => void;
}) {
  const codes = [...new Set(done.kids.map((k) => k.code))];
  const failed = print.is === "failed";
  return (
    <Stage>
      <div className="flex h-full flex-col" style={pad} role="status">
        <div className="flex min-h-12 items-center justify-between gap-6 text-[18px]" style={{ color: C.muted }}>
          <SchoolHeader schoolName={churchName} logoUrl={logoUrl} />
          <div className="max-w-[420px] shrink-0 truncate font-semibold" style={{ color: C.soft }}>{service}</div>
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-16">
          <div className="flex-none" style={{ width: 500 }}>
            <p className="text-[24px] font-semibold" style={{ color: C.soft }}>{codes.length > 1 ? "Your pickup codes" : "Your pickup code"}</p>
            {codes.map((c) => <p key={c} className="font-extrabold leading-none tabular-nums" style={{ fontSize: codes.length > 2 ? 90 : codes.length > 1 ? 130 : 220, color: C.green }}>{c}</p>)}
            <p className="mt-6 text-[20px] leading-snug" style={{ color: C.soft }}>
              {done.offline ? "Please remember this code. There is no internet, so the message to your phone may come late or not at all." : "Show it when you collect your children. We are sending it to your phone too."}
            </p>
          </div>
          <div className="min-w-0 flex-1">
            <ul className="max-h-[380px] overflow-y-auto">
              {done.kids.map((k) => (
                <li key={k.id} className="flex items-center justify-between gap-4 py-3.5" style={{ borderBottom: `1px solid ${C.border}` }}>
                  <span className="min-w-0">
                    <span className="block truncate text-[30px] font-bold leading-tight">{k.first}</span>
                    <span className="block truncate text-[22px]" style={{ color: k.room ? C.soft : C.amber }}>
                      {k.room ? `Go to ${k.room}` : "Ask a leader which room"}{codes.length > 1 && <>, code <b style={{ color: C.green }}>{k.code}</b></>}
                    </span>
                  </span>
                  {k.allergy && <AllergyMark />}
                </li>
              ))}
            </ul>
            <p role={failed ? "alert" : undefined} className="mt-6 flex items-start gap-3 text-[20px] leading-snug" style={{ color: failed ? C.amber : C.soft }}>
              <Printer className="mt-0.5 size-6 shrink-0" aria-hidden />
              <span>{print.is === "printing" ? "Printing wristbands…" : print.is === "printed" ? "Put a wristband on each child."
                : `${failed ? `${print.error} ` : ""}Write ${codes.length > 1 ? "each child's code" : codes[0]} on a blank wristband for each child.`}</span>
            </p>
            {done.note && <p className="mt-4 text-[20px] leading-snug" style={{ color: C.amber }}>{done.note}</p>}
          </div>
        </div>
        <div className="flex items-center justify-between gap-4">
          {print.is === "off" ? <span /> : <BigButton quiet disabled={print.is === "printing"} onClick={onPrint}>Print again</BigButton>}
          <BigButton onClick={onClose}>Done</BigButton>
        </div>
      </div>
      <Countdown key={print.is} ms={ms} color={C.green} />
    </Stage>
  );
}

const TONE: Record<Tone, string> = { green: C.green, amber: C.amber, red: C.red };

export function MessageScreen({ tone, eyebrow, title, text, button, ms, onClose }: { tone: Tone; eyebrow: string; title: string; text: string; button: string; ms?: number; onClose: () => void }) {
  return (
    <Stage background={tone === "red" ? "#3B0A0A" : undefined}>
      <div className="flex h-full flex-col items-center justify-center text-center" style={{ padding: "56px 120px" }} role="alert">
        <p className="text-[20px] font-bold tracking-[2px]" style={{ color: TONE[tone] }}>{eyebrow}</p>
        <h1 className={cn(heading, "mt-4 max-w-[980px] text-[64px] leading-[1.06]")}>{title}</h1>
        <p className="mt-6 max-w-[800px] text-[26px] leading-normal" style={{ color: C.soft }}>{text}</p>
        <BigButton quiet className="mt-12" onClick={onClose}>{button}</BigButton>
      </div>
      {ms && <Countdown ms={ms} color={TONE[tone]} />}
    </Stage>
  );
}
