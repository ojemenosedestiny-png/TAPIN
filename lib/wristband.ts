/**
 * Wristbands and parent tags: what is on them, and the bytes a Bluetooth thermal printer understands. Pure and unit
 * tested; components/kiosk/printer.ts draws the picture and talks to the printer.
 *
 * The label is sent as a picture, so any name prints correctly whatever fonts the printer has. Two languages cover
 * nearly every small printer: TSPL (label and wristband printers) and ESC/POS (receipt printers).
 */
export type PrinterKind = "tspl" | "escpos" | "android";
/** across = the width of the paper (along the print head); length = one label, in the direction it feeds. */
export type PrinterSettings = { kind: PrinterKind; across: number; length: number };
export const PRINTER_KINDS: Record<PrinterKind, string> = {
  tspl: "Bluetooth label or wristband printer", escpos: "Bluetooth receipt printer", android: "Printer set up in Android",
};
export const DEFAULT_PRINTER: PrinterSettings = { kind: "tspl", across: 50, length: 30 };
export const DOTS_PER_MM = 8; // 203 dpi, the usual thermal print head

/** First name, room, code, allergy mark, service and date. Never a surname, a phone number or what the allergy is. */
export type Band = { type: "child"; name: string; room: string; code: string; allergy: boolean; service: string; date: string }
  | { type: "parent"; code: string; service: string; date: string };

export function readPrinter(raw: string | null): PrinterSettings | null {
  try {
    const p = JSON.parse(raw ?? "null") as PrinterSettings | null;
    const ok = (n: unknown, max: number) => typeof n === "number" && n >= 15 && n <= max;
    return p && p.kind in PRINTER_KINDS && ok(p.across, 110) && ok(p.length, 300) ? { kind: p.kind, across: p.across, length: p.length } : null;
  } catch {
    return null;
  }
}

export type Bitmap = { width: number; height: number; /** One byte per dot: 1 = black. */ dots: Uint8Array };

/** RGBA pixels to black and white. */
export function toBitmap(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Bitmap {
  const dots = new Uint8Array(width * height);
  for (let i = 0; i < dots.length; i++) {
    const p = i * 4;
    const light = (rgba[p]! * 299 + rgba[p + 1]! * 587 + rgba[p + 2]! * 114) / 1000;
    dots[i] = rgba[p + 3]! > 127 && light < 140 ? 1 : 0;
  }
  return { width, height, dots };
}

/** A quarter turn clockwise: a long wristband is drawn lying down and printed along the paper. */
export function turn(b: Bitmap): Bitmap {
  const dots = new Uint8Array(b.dots.length);
  for (let y = 0; y < b.height; y++) for (let x = 0; x < b.width; x++) dots[x * b.height + (b.height - 1 - y)] = b.dots[y * b.width + x]!;
  return { width: b.height, height: b.width, dots };
}

function pack(b: Bitmap, from: number, rows: number, black: 0 | 1): Uint8Array {
  const stride = Math.ceil(b.width / 8);
  const out = new Uint8Array(stride * rows).fill(black ? 0 : 0xff);
  for (let y = 0; y < rows; y++) for (let x = 0; x < b.width; x++) {
    if (b.dots[(from + y) * b.width + x]) out[y * stride + (x >> 3)]! ^= 0x80 >> (x & 7);
  }
  return out;
}
const text = (s: string) => new TextEncoder().encode(s);
function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** TSPL: one label the size of the settings, with the usual 2 mm gap. In TSPL a 0 bit is a black dot. */
export function tspl(b: Bitmap, s: PrinterSettings): Uint8Array {
  return join([
    text(`SIZE ${s.across} mm,${s.length} mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nBITMAP 0,0,${Math.ceil(b.width / 8)},${b.height},0,`),
    pack(b, 0, b.height, 0), text("\r\nPRINT 1,1\r\n"),
  ]);
}

/** ESC/POS: the picture in strips (small printers have little memory), then enough feed to tear it off. */
export function escpos(b: Bitmap): Uint8Array {
  const stride = Math.ceil(b.width / 8);
  const parts: Uint8Array[] = [new Uint8Array([0x1b, 0x40])];
  for (let y = 0; y < b.height; y += 128) {
    const rows = Math.min(128, b.height - y);
    parts.push(new Uint8Array([0x1d, 0x76, 0x30, 0, stride & 255, stride >> 8, rows & 255, rows >> 8]), pack(b, y, rows, 1));
  }
  parts.push(new Uint8Array([0x1b, 0x64, 4]));
  return join(parts);
}
