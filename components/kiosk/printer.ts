"use client";

/**
 * The wristband printer of the check-in desk: draws each band, then sends it over Bluetooth, or hands it to Android's
 * own printing. Chrome on Android only reaches Bluetooth Low Energy printers; others work through Android printing.
 */
import { DEFAULT_PRINTER, DOTS_PER_MM, escpos, readPrinter, toBitmap, tspl, turn, type Band, type PrinterSettings } from "@/lib/wristband";

const KEY = "tapin.church.printer.v1";

// Minimal Web Bluetooth typings (not in TypeScript's DOM lib).
type Char = { properties: { write: boolean; writeWithoutResponse: boolean }; writeValueWithResponse(d: BufferSource): Promise<void>; writeValueWithoutResponse(d: BufferSource): Promise<void> };
type Server = { connected: boolean; connect(): Promise<Server>; getPrimaryServices(): Promise<{ getCharacteristics(): Promise<Char[]> }[]> };
type Device = { name?: string; gatt?: Server };
type Bluetooth = { requestDevice(o: { acceptAllDevices: true; optionalServices: (string | number)[] }): Promise<Device>; getDevices?(): Promise<Device[]> };

/** The printing services of common small thermal printers. Chrome only opens services that are named in advance. */
const SERVICES = [
  0x18f0, 0xff00, 0xffe0, 0xfff0, 0xae30, 0xff80,
  "49535343-fe7d-4ae5-8fa9-9fafd205e455", "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
];

let device: Device | null = null;
let channel: Char | null = null;

const bluetooth = () => (typeof navigator === "undefined" ? undefined : (navigator as Navigator & { bluetooth?: Bluetooth }).bluetooth);
export const bluetoothSupported = () => !!bluetooth();

export function printerSettings(): PrinterSettings {
  try { return readPrinter(localStorage.getItem(KEY)) ?? DEFAULT_PRINTER; } catch { return DEFAULT_PRINTER; }
}
/** Whether someone has set a printer up on this tablet. */
export function printerChosen(): boolean {
  try { return !!readPrinter(localStorage.getItem(KEY)); } catch { return false; }
}
export function savePrinter(s: PrinterSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked: the defaults are used */ }
}
export const printerName = () => device?.name ?? null;

async function open(d: Device): Promise<void> {
  const server = await d.gatt!.connect();
  for (const s of await server.getPrimaryServices()) {
    const chars = await s.getCharacteristics();
    const c = chars.find((x) => x.properties.writeWithoutResponse) ?? chars.find((x) => x.properties.write);
    if (c) { device = d; channel = c; return; }
  }
  throw new Error("That device isn't a printer TapIn can use. Choose “Printer set up in Android” instead.");
}

/** Asks which printer to use. Must be called from a button press. */
export async function connectPrinter(): Promise<string> {
  const b = bluetooth();
  if (!b) throw new Error("This browser can't use Bluetooth. Use Chrome on Android.");
  const d = await b.requestDevice({ acceptAllDevices: true, optionalServices: SERVICES });
  await open(d);
  return d.name ?? "Printer";
}

async function send(bytes: Uint8Array) {
  if (!channel || !device?.gatt?.connected) {
    channel = null;
    // After a restart Chrome may remember the printer; otherwise it has to be chosen again in the settings.
    const known = device ?? (await bluetooth()?.getDevices?.().catch(() => []))?.[0];
    if (!known) throw new Error("No printer connected. Open the settings and connect it.");
    await open(known);
  }
  const c = channel!;
  for (let i = 0; i < bytes.length; i += 180) {
    const part = bytes.slice(i, i + 180);
    if (c.properties.writeWithoutResponse) {
      await c.writeValueWithoutResponse(part);
      if (i % 1800 === 0) await new Promise((r) => setTimeout(r, 15)); // small printers fall behind
    } else await c.writeValueWithResponse(part);
  }
}

/** Draws one band on a canvas of w × h millimetres, longest side across. */
export function drawBand(band: Band, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w * DOTS_PER_MM;
  c.height = h * DOTS_PER_MM;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#000";
  g.textBaseline = "alphabetic";
  const pad = Math.round(c.height * 0.07);
  // On a long wristband everything stays together near the start, so it can be read at a glance on a small wrist.
  const W = Math.min(c.width, Math.max(60 * DOTS_PER_MM, c.height * 2.4)) - pad * 2;
  const write = (t: string, x: number, y: number, size: number, max: number, weight = 700, align: CanvasTextAlign = "left") => {
    let s = size;
    const font = () => { g.font = `${weight} ${s}px Arial, sans-serif`; };
    font();
    while (g.measureText(t).width > max && s > size * 0.55) { s -= 2; font(); }
    while (g.measureText(t).width > max && t.length > 2) t = `${t.replace(/…$/, "").slice(0, -1)}…`;
    g.textAlign = align;
    g.fillText(t, x, y);
    return g.measureText(t).width;
  };
  const H = c.height;
  if (band.type === "parent") {
    write("PICKUP CODE", pad, H * 0.2, H * 0.13, W);
    write(band.code, pad, H * 0.66, H * 0.5, W, 900);
    write(`${band.service} · ${band.date}`, pad, H * 0.9, H * 0.13, W, 400);
    return c;
  }
  // The name has the whole width, so a long one still prints in full.
  const codeW = W * 0.45;
  write(band.name, pad, H * 0.22, H * 0.2, W, 900);
  write(band.room, pad, H * 0.45, H * 0.14, W - codeW - pad);
  write(band.code, pad + W, H * 0.5, H * 0.32, codeW, 900, "right");
  if (band.allergy) {
    // Thermal paper prints one colour: white on black stands out the most.
    g.fillRect(pad, H * 0.57, W, H * 0.2);
    g.fillStyle = "#fff";
    write("! ALLERGY !", pad + W / 2, H * 0.73, H * 0.17, W, 900, "center");
    g.fillStyle = "#000";
  }
  write(`${band.service} · ${band.date}`, pad, H * 0.93, H * 0.12, W, 400);
  return c;
}

/** Prints the bands one after another. Throws a message to show when it can't. */
export async function printBands(bands: Band[], s: PrinterSettings = printerSettings()): Promise<void> {
  const long = Math.max(s.across, s.length), short = Math.min(s.across, s.length);
  const pictures = bands.map((b) => drawBand(b, long, short));
  if (s.kind === "android") return androidPrint(pictures, long, short);
  for (const c of pictures) {
    let bits = toBitmap(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    if (s.length > s.across) bits = turn(bits);
    await send(s.kind === "tspl" ? tspl(bits, s) : escpos(bits));
  }
}

/** Android's print window, one band a page, in a hidden frame so the desk's screen stays as it is. */
async function androidPrint(pictures: HTMLCanvasElement[], w: number, h: number) {
  document.getElementById("band-print")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "band-print";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const style = doc.createElement("style");
  style.textContent = `@page{size:${w}mm ${h}mm;margin:0}body{margin:0}img{display:block;width:${w}mm;height:${h}mm;break-after:page}img:last-child{break-after:auto}`;
  doc.head.append(style);
  await Promise.all(pictures.map((c) => { const i = doc.createElement("img"); i.src = c.toDataURL("image/png"); doc.body.append(i); return i.decode().catch(() => {}); }));
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
}
