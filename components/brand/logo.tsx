import { cn } from "@/lib/utils";

export const TAGLINE = "Keeping every child safe and accounted for.";

type Variant = "brand" | "inverse" | "mono";

/** TapIn brand colours (logo selection, December 2026). */
export const NAVY = "#0B1B3F";
/** "In" of the wordmark on light backgrounds. */
export const TEXT_GREEN = "#16A34A";
/** The tap wave, and "In" on dark backgrounds. */
export const SAFE_GREEN = "#22C55E";
export const MIST = "#F4F7FC";

const COLORS: Record<Variant, { bg: string; t: string; wave: string; ring?: string }> = {
  brand: { bg: NAVY, t: "#FFFFFF", wave: SAFE_GREEN }, // navy tile, on light backgrounds
  inverse: { bg: "#FFFFFF", t: NAVY, wave: SAFE_GREEN }, // white tile, on navy or dark backgrounds
  mono: { bg: "#FFFFFF", t: NAVY, wave: NAVY, ring: NAVY }, // one colour (print, stamps)
};

// The mark on a 48 × 48 grid: a rounded tile, a T with softly rounded corners, and two tap waves.
const TILE_RX = 10.5;
const T_BAR = { x: 8.75, y: 11, w: 19.75, h: 6, rx: 1.3 };
const T_STEM = { x: 15.65, y: 11, w: 6, h: 26, rx: 1.3 };
const WAVE_1 = "M30.9 21.4a5.4 5.4 0 0 1 0 8.8";
const WAVE_2 = "M33.6 18.1a8.3 8.3 0 0 1 0 15.4";
const WAVE_W = 2.5;

/** The raw mark as an SVG string (for favicons and generated icons). */
export function logoSvg(variant: Variant = "brand", size = 48): string {
  const c = COLORS[variant];
  const tile = c.ring
    ? `<rect x="1.5" y="1.5" width="45" height="45" rx="${TILE_RX - 1.5}" fill="${c.bg}" stroke="${c.ring}" stroke-width="3"/>`
    : `<rect width="48" height="48" rx="${TILE_RX}" fill="${c.bg}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48">${tile}`
    + `<rect x="${T_BAR.x}" y="${T_BAR.y}" width="${T_BAR.w}" height="${T_BAR.h}" rx="${T_BAR.rx}" fill="${c.t}"/>`
    + `<rect x="${T_STEM.x}" y="${T_STEM.y}" width="${T_STEM.w}" height="${T_STEM.h}" rx="${T_STEM.rx}" fill="${c.t}"/>`
    + `<path d="${WAVE_1} ${WAVE_2}" fill="none" stroke="${c.wave}" stroke-width="${WAVE_W}" stroke-linecap="round"/></svg>`;
}

/** "Signal T" mark: the T of TapIn sending out a tap wave. `animated` makes the waves pulse out, one after the other. */
export function Logo({ className, variant = "brand", title = "TapIn", animated = false }: { className?: string; variant?: Variant; title?: string; animated?: boolean }) {
  const c = COLORS[variant];
  return (
    <svg viewBox="0 0 48 48" role="img" aria-label={title || undefined} aria-hidden={title ? undefined : true} className={cn("shrink-0", className)}>
      {c.ring
        ? <rect x="1.5" y="1.5" width="45" height="45" rx={TILE_RX - 1.5} fill={c.bg} stroke={c.ring} strokeWidth="3" />
        : <rect width="48" height="48" rx={TILE_RX} fill={c.bg} />}
      <rect x={T_BAR.x} y={T_BAR.y} width={T_BAR.w} height={T_BAR.h} rx={T_BAR.rx} fill={c.t} />
      <rect x={T_STEM.x} y={T_STEM.y} width={T_STEM.w} height={T_STEM.h} rx={T_STEM.rx} fill={c.t} />
      <path d={WAVE_1} fill="none" stroke={c.wave} strokeWidth={WAVE_W} strokeLinecap="round" className={cn(animated && "logo-wave")} />
      <path d={WAVE_2} fill="none" stroke={c.wave} strokeWidth={WAVE_W} strokeLinecap="round" className={cn(animated && "logo-wave logo-wave-2")} />
    </svg>
  );
}

/** The word "TapIn": "Tap" in navy (white on dark), "In" in green. */
export function TapInWord({ onDark = false, className }: { onDark?: boolean; className?: string }) {
  return (
    <span className={cn("font-wordmark font-semibold tracking-[-0.01em]", className)} aria-label="TapIn">
      <span aria-hidden style={{ color: onDark ? "#FFFFFF" : "var(--wordmark-tap)" }}>Tap</span>
      <span aria-hidden style={{ color: onDark ? SAFE_GREEN : "var(--wordmark-in)" }}>In</span>
    </span>
  );
}

/** Mark + "TapIn" wordmark. `onDark` for navy or dark backgrounds. */
export function Wordmark({ className, markClassName, onDark = false, animated = true }: { className?: string; markClassName?: string; onDark?: boolean; animated?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <Logo className={cn("size-9", markClassName)} variant={onDark ? "inverse" : "brand"} title="" animated={animated} />
      <TapInWord onDark={onDark} className="text-[1.35em] leading-none" />
    </span>
  );
}
