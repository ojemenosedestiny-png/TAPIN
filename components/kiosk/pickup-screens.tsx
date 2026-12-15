"use client";

/** Pickup at the check-in desk, on the kiosk's 1280×800 stage. Presentation only; church-desk.tsx decides. */
import { useState } from "react";
import { Check, IdCard } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PickupMethod, PickupOffer } from "@/lib/church-pickup";
import { BigButton, TilePhoto, heading, pad } from "./desk-screens";
import { C, SchoolHeader, Stage } from "./screens";

const PROOF: Record<PickupMethod, string> = { card: "Family card", otp: "Code sent to their own phone", qr: "QR pass", code: "One-day code from the parent" };

/** A worker signs in before any child can be released. */
export function WorkerScreen({ error, churchName, logoUrl, onCancel }: { error?: string; churchName: string; logoUrl?: string | null; onCancel: () => void }) {
  return (
    <Stage>
      <div className="flex h-full flex-col" style={pad}>
        <div className="text-[16px]" style={{ color: C.muted }}><SchoolHeader schoolName={churchName} logoUrl={logoUrl} /></div>
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <IdCard className="size-20" style={{ color: C.green }} aria-hidden />
          <h1 className={cn(heading, "mt-6 text-[60px] leading-[1.08]")}>Tap your staff card</h1>
          <p className="mt-5 max-w-[760px] text-[24px] leading-normal" style={{ color: C.soft }}>Only children&apos;s church workers can release children. You will type your own PIN next.</p>
          {error && <p role="alert" className="mt-8 max-w-[820px] rounded-[12px] px-6 py-4 text-[21px] font-medium" style={{ background: "rgba(248,113,113,0.12)", color: "#FECACA", border: "1px solid rgba(248,113,113,0.35)" }}>{error}</p>}
        </div>
        <div><BigButton quiet onClick={onCancel}>Back to check-in</BigButton></div>
      </div>
    </Stage>
  );
}

/** The children this person may take. The worker reads each wristband and marks the ones that match. */
export function ReleaseScreen({ offer, busy, error, churchName, logoUrl, onActivity, onCancel, onRelease, onMismatch }: {
  offer: PickupOffer; busy: boolean; error?: string; churchName: string; logoUrl?: string | null;
  onActivity: () => void; onCancel: () => void; onRelease: (children: string[]) => void; onMismatch: () => void;
}) {
  const [ok, setOk] = useState<string[]>([]);
  const toggle = (id: string) => setOk((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Stage>
      <div className="flex h-full flex-col" style={pad} onPointerDown={onActivity}>
        <div className="flex min-h-12 items-center justify-between gap-6 text-[16px]" style={{ color: C.muted }}>
          <SchoolHeader schoolName={churchName} logoUrl={logoUrl} />
          <div className="shrink-0 text-[18px] font-semibold" style={{ color: C.soft }}>{PROOF[offer.method]}</div>
        </div>
        <div className="mt-5 flex items-center gap-5">
          {offer.photo_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={offer.photo_url} alt="" className="size-[96px] shrink-0 rounded-[18px] object-cover" />
          )}
          <div className="min-w-0">
            <h1 className={cn(heading, "truncate text-[46px] leading-[1.15]")}>{offer.name}{offer.relationship && <span className="ml-4 text-[24px] font-semibold tracking-normal" style={{ color: C.soft }}>{offer.relationship}</span>}</h1>
            <p className="mt-1 text-[22px]" style={{ color: C.soft }}>Read each wristband. Tap a child when the code is the same.</p>
          </div>
        </div>

        <ul className="mt-5 grid min-h-0 flex-1 auto-rows-min grid-cols-4 gap-5 overflow-y-auto pb-2">
          {offer.children.map((k) => {
            const on = ok.includes(k.id);
            return (
              <li key={k.id}>
                <button type="button" aria-pressed={on} disabled={busy} onClick={() => toggle(k.id)} aria-label={`${k.first}, code ${k.code}${on ? ", wristband matches" : ""}`}
                  className="relative flex w-full flex-col overflow-hidden rounded-[18px] text-left transition-transform active:scale-[0.98]"
                  style={{ background: C.panel, border: `4px solid ${on ? C.green : C.border}` }}>
                  <TilePhoto path={k.photo} first={k.first} />
                  {on && <span className="absolute right-3 top-3 flex size-11 items-center justify-center rounded-full" style={{ background: C.green, color: "#052E16" }}><Check className="size-7" strokeWidth={3} aria-hidden /></span>}
                  <span className="block px-4 pb-3 pt-2.5">
                    <span className="block text-[64px] font-extrabold leading-none tabular-nums" style={{ color: on ? C.green : C.text }}>{k.code}</span>
                    <span className="mt-2 block truncate text-[25px] font-bold leading-tight">{k.first}</span>
                    <span className="block truncate text-[18px]" style={{ color: C.soft }}>{k.room ?? "No room"}</span>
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
            <button type="button" disabled={busy} onClick={onMismatch} className="h-[72px] rounded-[14px] px-8 text-[22px] font-bold transition-transform active:scale-[0.98] disabled:opacity-40" style={{ border: "1px solid #F87171", color: "#FECACA", background: "rgba(248,113,113,0.12)" }}>Wristband doesn&apos;t match</button>
            <BigButton className="min-w-[280px]" disabled={busy || !ok.length} onClick={() => onRelease(ok)}>{busy ? "Releasing…" : ok.length > 1 ? `Release ${ok.length} children` : "Release"}</BigButton>
          </div>
        </div>
      </div>
    </Stage>
  );
}
