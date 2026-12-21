/**
 * A school's look, worked out from the one or two colours it chose. Whatever they pick, text stays readable: the main
 * colour is darkened (or lightened, in dark mode) until it passes. Plain module, also used by the preview on /platform.
 */
export type SchoolBrand = {
  id: string; slug: string | null; name: string; kind: string; motto: string | null; phone: string | null;
  logo: string | null; primary: string | null; accent: string | null;
};

type Rgb = [number, number, number];
export const isColour = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/.test(v);

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (c: number[]) => `#${c.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
/** `share` of a, the rest b. */
function mix(a: string, b: string, share: number): string {
  const y = rgb(b);
  return toHex(rgb(a).map((n, i) => n * share + y[i]! * (1 - share)));
}

function luminance(c: string): number {
  const [r, g, b] = rgb(c).map((n) => { const v = n / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Moves a colour towards black or white until it reads on the background. */
function until(colour: string, towards: string, on: string, ratio: number): string {
  for (let keep = 1; keep > 0; keep -= 0.04) {
    const c = mix(colour, towards, keep);
    if (contrast(c, on) >= ratio) return c;
  }
  return towards;
}

const WHITE = "#ffffff", BLACK = "#000000", NIGHT = "#0b1312", PAGE = "#f4f6f5";

export function brandColours(primary: string | null, accent: string | null) {
  const light: Record<string, string> = {}, dark: Record<string, string> = {};
  if (isColour(primary)) {
    const main = until(primary, BLACK, PAGE, 4.9), deep = mix(main, BLACK, 0.8), tint = mix(main, WHITE, 0.15), wash = mix(main, WHITE, 0.07);
    Object.assign(light, {
      "--brand": main, "--brand-dark": deep, "--brand-light": tint, "--primary": main, "--primary-foreground": WHITE,
      "--accent": wash, "--accent-foreground": deep, "--sidebar-primary": main, "--sidebar-primary-foreground": WHITE,
      "--sidebar-accent": tint, "--sidebar-accent-foreground": deep,
    });
    const glow = until(primary, WHITE, NIGHT, 7), pale = mix(glow, WHITE, 0.55), shade = mix(glow, NIGHT, 0.16), ink = mix(glow, BLACK, 0.12);
    Object.assign(dark, {
      "--brand": glow, "--brand-dark": pale, "--brand-light": shade, "--primary": glow, "--primary-foreground": ink,
      "--accent": shade, "--accent-foreground": pale, "--sidebar-primary": glow, "--sidebar-primary-foreground": ink,
      "--sidebar-accent": shade, "--sidebar-accent-foreground": pale,
    });
  }
  if (isColour(accent)) {
    const l = until(accent, BLACK, WHITE, 2.1), d = until(accent, WHITE, NIGHT, 3);
    Object.assign(light, { "--ring": l, "--sidebar-ring": l });
    Object.assign(dark, { "--ring": d, "--sidebar-ring": d });
  }
  return { light, dark };
}

/** The CSS that gives a page the school's colours, or "" for TapIn's own. Only checked hex values ever go into it. */
export function brandCss(primary: string | null, accent: string | null): string {
  const { light, dark } = brandColours(primary, accent);
  const body = (v: Record<string, string>) => Object.entries(v).map(([k, c]) => `${k}:${c}`).join(";");
  if (!Object.keys(light).length) return "";
  // Things that stay light inside dark mode (ID cards, QR codes) keep the light set.
  return `:root,.theme-light{${body(light)}}@media screen{.dark{${body(dark)}}.dark .theme-light{${body(light)}}}`;
}

/** The dark side panel of the sign-in page: the school's colour, nearly black, so white text always reads. */
export function panelColour(primary: string | null): string {
  return isColour(primary) ? until(mix(primary, BLACK, 0.4), BLACK, WHITE, 11) : "#06302c";
}
