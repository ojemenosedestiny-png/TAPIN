"use client";

import { useState, useSyncExternalStore } from "react";
import { PRINTER_KINDS, type PrinterKind, type PrinterSettings } from "@/lib/wristband";
import { bluetoothSupported, connectPrinter, printBands, printerName, printerSettings, savePrinter } from "./printer";
import { rosterProgress, subscribeRoster } from "./roster";

const button = "h-11 rounded-lg border border-border px-4 font-semibold disabled:opacity-50";
const input = "mt-1 h-11 w-full rounded-lg border border-input bg-card px-3 text-sm";
const valid = (v: string, max: number) => Number.isInteger(Number(v)) && Number(v) >= 15 && Number(v) <= max;

/** The desk's settings: the wristband printer, what is saved on the tablet, and disconnecting it. */
export function DeskSettings({ device, church, waiting, cards, printing, onClose, onDisconnect }: {
  device: string; church: string; waiting: number; cards: number; printing: boolean; onClose: () => void; onDisconnect: () => void;
}) {
  const [s, setS] = useState(printerSettings);
  const [size, setSize] = useState({ across: String(s.across), length: String(s.length) });
  const [connected, setConnected] = useState(printerName);
  const [busy, setBusy] = useState(false);
  const photos = useSyncExternalStore(subscribeRoster, rosterProgress, rosterProgress);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const sizeOk = valid(size.across, 110) && valid(size.length, 300);
  const change = (next: PrinterSettings) => { setS(next); savePrinter(next); setNote(null); };
  const changeSize = (next: typeof size) => {
    setSize(next);
    if (valid(next.across, 110) && valid(next.length, 300)) change({ ...s, across: Number(next.across), length: Number(next.length) });
  };
  const run = async (job: () => Promise<string>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await job() });
    } catch (e) {
      // Closing Chrome's list of printers is not a fault.
      setNote((e as Error).name === "NotFoundError" ? null : { ok: false, text: (e as Error).message || "That didn't work." });
    } finally {
      setConnected(printerName());
      setBusy(false);
    }
  };
  const connect = () => run(async () => {
    const name = await connectPrinter();
    savePrinter(s);
    return `${name} is connected. Print a test wristband.`;
  });
  const test = () => run(async () => {
    savePrinter(s);
    await printBands([{ type: "child", name: "Ada", room: "Juniors", code: "K47", allergy: true, service: "Test", date: "Today" }], s);
    return "Sent. Check that the name, code and allergy mark are clear and nothing is cut off.";
  });

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/70 p-4" role="dialog" aria-modal="true" aria-labelledby="desk-settings">
      <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-card p-6 text-ink shadow-xl">
        <h2 id="desk-settings" className="text-xl font-semibold">Printer and settings</h2>
        <p className="mt-1 text-sm text-muted-foreground">{device} · {church}</p>
        <p className="mt-1 text-sm text-muted-foreground">Saved on this tablet: {cards} family {cards === 1 ? "card" : "cards"}{photos.total > 0 && <>, {photos.saved} of {photos.total} photos</>}.</p>

        {printing && (
          <div className="mt-5 border-t border-border pt-5">
            <label htmlFor="printer-kind" className="block text-sm font-medium">Wristband printer</label>
            <select id="printer-kind" className={input} value={s.kind} onChange={(e) => change({ ...s, kind: e.target.value as PrinterKind })}>
              {Object.entries(PRINTER_KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">Paper width (mm)
                <input className={input} inputMode="numeric" value={size.across} onChange={(e) => changeSize({ ...size, across: e.target.value })} />
              </label>
              <label className="text-sm font-medium">Length of one band (mm)
                <input className={input} inputMode="numeric" value={size.length} onChange={(e) => changeSize({ ...size, length: e.target.value })} />
              </label>
            </div>
            {!sizeOk && <p role="alert" className="mt-2 text-sm text-red-700">Width is 15 to 110 mm and length is 15 to 300 mm.</p>}
            {s.kind !== "android" && !bluetoothSupported() && <p className="mt-2 text-sm text-amber-800">This browser can&apos;t use Bluetooth. Use Chrome on Android, or choose “{PRINTER_KINDS.android}”.</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {s.kind !== "android" && <button type="button" className={button} disabled={busy || !bluetoothSupported()} onClick={() => void connect()}>{connected ? "Change printer" : "Connect printer"}</button>}
              <button type="button" className={button} disabled={busy || !sizeOk} onClick={() => void test()}>{busy ? "Working…" : "Print a test"}</button>
            </div>
            {connected && s.kind !== "android" && <p className="mt-2 text-sm text-muted-foreground">Connected to {connected}.</p>}
            {note && <p role={note.ok ? "status" : "alert"} className={note.ok ? "mt-3 text-sm text-emerald-800" : "mt-3 text-sm text-red-700"}>{note.text}</p>}
          </div>
        )}

        {waiting > 0 && <p className="mt-5 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">{waiting === 1 ? "1 check-in is" : `${waiting} check-ins are`} waiting to be sent. Connect this tablet to the internet before you disconnect it from TapIn.</p>}
        <div className="mt-6 flex flex-col gap-2">
          <button type="button" className="h-11 rounded-lg bg-brand font-semibold text-white" onClick={onClose}>Back to check-in</button>
          <button type="button" disabled={waiting > 0} className="h-11 rounded-lg border border-red-200 font-semibold text-red-700 disabled:opacity-50"
            onClick={() => { if (confirm("Disconnect this tablet? You'll need a device token to set it up again.")) onDisconnect(); }}>
            Disconnect tablet
          </button>
        </div>
      </div>
    </div>
  );
}
