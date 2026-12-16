"use client";

/**
 * The children's check-in desk: /kiosk on a church's tablet. A parent taps their family card, picks the children who
 * came, and each child gets a wristband with the family's pickup code for this service. Works with no internet.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HandHelping, KeyRound, LogOut, Maximize, Nfc, Phone, QrCode, Settings, Volume2 } from "lucide-react";
import { parsePickupQr, passHash } from "@/lib/pickup-qr";
import { NFC_ERROR_MESSAGES, createTapDebouncer, nfcSupported, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { newClientId } from "@/lib/offline-queue";
import { play, unlockAudio } from "@/lib/sound";
import { clock } from "@/lib/church";
import {
  childRoom, currentServices, familyCodes, listNames, nextService, sendQueue, whoIsIn,
  type CheckinRequest, type CheckinResult, type CurrentService, type DeskData, type DeskPerson, type DeskStatus,
} from "@/lib/church-desk";
import {
  PASS_ENDED, REFUSED_TEXT, WORKER_IDLE_MS, offlineOffer, stillIn,
  type PickupAnswer, type PickupOffer, type ReleaseAnswer, type ReleaseRequest, type Worker, type WorkerAnswer,
} from "@/lib/church-pickup";
import type { Band } from "@/lib/wristband";
import type { TapResponse } from "@/app/api/tap/route";
import { CodeEntry, QrScan, StaffCheck, api } from "./kiosk-app";
import { writeKind, writeToken } from "./kiosk-store";
import { clearRoster } from "./roster";
import { findPerson, forgetDesk, issuedCodes, loadCheckins, loadDesk, loadReleases, loadStatus, rememberCodes, saveCheckins, saveReleases, saveStatus, syncDesk, syncDeskPhotos } from "./desk-store";
import { ChooseScreen, DoneScreen, MessageScreen, type DoneKid, type PrintState, type Tone } from "./desk-screens";
import { DeskSettings } from "./desk-settings";
import { ReleaseScreen, WorkerScreen } from "./pickup-screens";
import { printBands, printerChosen } from "./printer";
import { C, FooterButton, WaitingScreen } from "./screens";

const STATUS_MS = 20_000;
const DESK_MS = 3 * 60_000;
const CHOOSE_MS = 60_000;
const RELEASE_MS = 120_000;
const DONE_MS = 15_000;
const MESSAGE_MS = 7000;
const STOP_MS = 30_000; // "Do not release" stays until the worker has read it
const DOUBLE_READ_MS = 3000;
const LOGO_MS = 50 * 60_000; // its link lasts an hour

type Done = { service: string; date: string; kids: DoneKid[]; offline: boolean; note?: string };
type Screen =
  | { kind: "idle" }
  | { kind: "choose"; key: number; person: DeskPerson; options: CurrentService[]; error?: string; busy?: boolean }
  | { kind: "done"; key: number; done: Done }
  | { kind: "message"; tone: Tone; eyebrow: string; title: string; text: string }
  | { kind: "staff"; uid: string; data: TapResponse; error?: string }
  // Pickup: a worker signs in, then each collector proves who they are.
  | { kind: "worker"; error?: string }
  | { kind: "worker_pin"; uid: string; first: string; error?: string }
  | { kind: "pad"; ask: "phone" | "code"; error?: string }
  | { kind: "otp"; pickup: string; to: string; error?: string }
  | { kind: "qr"; error?: string; tries?: number }
  | { kind: "release"; key: number; offer: PickupOffer; uid: string | null; error?: string; busy?: boolean };

const STOP = "Do not release";
const noop = () => () => {};
const shortDate = (d: string) => new Intl.DateTimeFormat("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

export function ChurchDesk({ token }: { token: string }) {
  const [data, setData] = useState<DeskData | null>(null);
  const [status, setStatus] = useState<DeskStatus | null>(loadStatus);
  const [queue, setQueue] = useState<CheckinRequest[]>(loadCheckins);
  const [releases, setReleases] = useState<ReleaseRequest[]>(loadReleases);
  /** Signed in to release children. Never saved: closing the page signs them out. */
  const [worker, setWorker] = useState<Worker | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: "idle" });
  const [print, setPrint] = useState<PrintState>({ is: "off" });
  const [now, setNow] = useState(() => new Date());
  const [scanning, setScanning] = useState(false);
  const [nfcError, setNfcError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState(0);
  const [fatal, setFatal] = useState<string | null>(null);
  /** Check-in is switched off for this church: said on the waiting screen until it's back on. */
  const [off, setOff] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const supported = useSyncExternalStore(noop, nfcSupported, () => false);

  // Card taps arrive through the reader's own callbacks, so they read the latest values from here.
  const latest = useRef({ data, status, queue, releases, worker, screen });
  const workerUsed = useRef(0);
  const tapSeq = useRef(0);
  const beatSeq = useRef(0);
  const busy = useRef(false);
  const flushing = useRef(false);
  const lastDesk = useRef(0);
  const logo = useRef<{ url: string | null; at: number }>({ url: null, at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopNfc = useRef<(() => void) | null>(null);

  const keepData = (d: DeskData) => { latest.current.data = d; setData(d); };
  const keepStatus = (fresh: DeskStatus) => {
    const s = { ...fresh, in: stillIn(fresh.in, latest.current.releases) };
    latest.current.status = s; setStatus(s); saveStatus(s);
  };
  const keepReleases = (q: ReleaseRequest[]) => { latest.current.releases = q; setReleases(q); return saveReleases(q); };
  const keepWorker = (w: Worker | null) => { latest.current.worker = w; workerUsed.current = Date.now(); setWorker(w); };
  const keepQueue = (q: CheckinRequest[]) => { latest.current.queue = q; setQueue(q); return saveCheckins(q); };
  const fetcher = (path: string, init?: RequestInit) => api(path, token, init);

  const show = (s: Screen) => {
    latest.current.screen = s;
    setScreen(s);
    if (timer.current) clearTimeout(timer.current);
    const ms = { idle: 0, choose: CHOOSE_MS, done: DONE_MS, message: s.kind === "message" && s.title === STOP ? STOP_MS : MESSAGE_MS, staff: CHOOSE_MS, worker: CHOOSE_MS, worker_pin: CHOOSE_MS, pad: CHOOSE_MS, otp: RELEASE_MS * 2, qr: CHOOSE_MS, release: RELEASE_MS }[s.kind];
    timer.current = ms ? setTimeout(() => show({ kind: "idle" }), ms) : null;
  };
  const message = (tone: Tone, eyebrow: string, title: string, text: string) => show({ kind: "message", tone, eyebrow, title, text });

  /** True when the server turned this tablet away, rather than this request. */
  const turnedAway = async (res: Response): Promise<boolean> => {
    const error = ((await res.clone().json().catch(() => ({}))) as { error?: string }).error;
    if (res.status === 401) { void clearRoster(); forgetDesk(); writeToken(null); return true; }
    if (res.status === 403) { setFatal(error ?? "This tablet has been revoked. Ask your church admin to register it again."); return true; }
    if (res.status === 409) {
      setOff(error ?? "Children's check-in is switched off.");
      show({ kind: "idle" });
      // A tablet now registered to a school goes back to the gate screen.
      void fetcher("/api/kiosk").then(async (r) => { if (r.ok) writeKind((await r.json()).school?.kind); }).catch(() => {});
      return true;
    }
    return false;
  };

  /* ---------------------------------------------------------------- keeping up with the server */

  const refreshDesk = async () => {
    lastDesk.current = Date.now();
    const fresh = await syncDesk(fetcher);
    if (fresh) keepData(fresh);
    if (latest.current.data) void syncDeskPhotos(fetcher, latest.current.data);
  };

  const flush = async () => {
    const sending = latest.current.queue;
    if (flushing.current || !(sending.length || latest.current.releases.length)) return;
    flushing.current = true;
    try {
      const { left, refused: no } = await sendQueue(sending, async (r) => {
        const res = await api("/api/church/checkin", token, { method: "POST", body: JSON.stringify(r) });
        if (!res.ok && (await turnedAway(res))) return null;
        return res.status;
      });
      const sent = new Set(sending.slice(0, sending.length - left.length));
      if (sent.size) keepQueue(latest.current.queue.filter((r) => !sent.has(r))); // keeps any saved meanwhile
      if (no) setRefused((n) => n + no);
      // A child must be in before they can be released.
      const leaving = latest.current.releases;
      if (left.length || !leaving.length) return;
      const out = await sendQueue(leaving, async (r) => {
        const res = await api("/api/church/release", token, { method: "POST", body: JSON.stringify(r) });
        if (!res.ok && (await turnedAway(res))) return null;
        return res.status;
      });
      const told = new Set(leaving.slice(0, leaving.length - out.left.length));
      if (told.size) keepReleases(latest.current.releases.filter((r) => !told.has(r)));
      if (out.refused) setRefused((n) => n + out.refused);
    } finally {
      flushing.current = false;
    }
  };

  const beat = async () => {
    const mine = ++beatSeq.current;
    setNow(new Date());
    if (latest.current.worker && Date.now() - workerUsed.current > WORKER_IDLE_MS) finishPickup();
    try {
      await flush();
      const wantLogo = Date.now() - logo.current.at > LOGO_MS;
      const res = await fetcher(`/api/church/status${wantLogo ? "?logo=1" : ""}`);
      if (!res.ok) {
        if (!(await turnedAway(res))) setOnline(false);
        return;
      }
      const body = (await res.json()) as DeskStatus;
      if (wantLogo) logo.current = { url: body.logo_url, at: Date.now() };
      setOnline(true);
      setOff(null);
      if (mine === beatSeq.current) keepStatus({ ...body, logo_url: logo.current.url });
      if (!latest.current.data || Date.now() - lastDesk.current > DESK_MS) await refreshDesk();
    } catch (e) {
      if (e instanceof Response) void turnedAway(e);
      else setOnline(false);
    }
  };

  useEffect(() => {
    document.documentElement.classList.remove("dark"); // the kiosk has its own colours
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { scope: "/kiosk" }).catch(() => {});
    void loadDesk().then((saved) => { if (saved && !latest.current.data) keepData(saved); }).finally(() => void beat());
    const t = setInterval(() => void beat(), STATUS_MS);
    const back = () => void beat();
    const gone = () => setOnline(false);
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    return () => {
      clearInterval(t);
      if (timer.current) clearTimeout(timer.current);
      stopNfc.current?.();
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  /* ---------------------------------------------------------------- pickup */

  const post = async <T,>(path: string, body: unknown): Promise<T | null> => {
    let res: Response;
    try { res = await api(path, token, { method: "POST", body: JSON.stringify(body) }); } catch { setOnline(false); return null; }
    if (!res.ok) {
      if (!(await turnedAway(res)) && res.status < 500 && res.status !== 429) throw new Error("refused");
      return null;
    }
    setOnline(true);
    return (await res.json()) as T;
  };

  /** A function, not a constant: beat() above uses it. */
  function finishPickup() {
    const w = latest.current.worker;
    keepWorker(null);
    show({ kind: "idle" });
    if (w) void api("/api/church/worker", token, { method: "DELETE", body: JSON.stringify({ worker: w.id }) }).catch(() => {});
  }

  const signIn = async (uid: string, pin?: string) => {
    const was = latest.current.screen;
    const answer = await post<WorkerAnswer>("/api/church/worker", { uid, pin }).catch(() => null);
    if (latest.current.screen !== was) return; // cancelled meanwhile
    if (!answer) {
      play("error");
      return show({ kind: "worker", error: "No connection. Signing in needs the internet." });
    }
    if (answer.result === "pin") {
      play(answer.error ? "error" : "read");
      return show({ kind: "worker_pin", uid, first: answer.first, error: answer.error });
    }
    if (answer.result === "no") { play("error"); return show({ kind: "worker", error: answer.error }); }
    play("signIn");
    keepWorker(answer.worker);
    show({ kind: "idle" });
  };

  const doNotRelease = (text: string) => { play("error"); message("red", "STOP", STOP, text); };
  const offerScreen = (offer: PickupOffer, key: number, uid: string | null) => { play("read"); show({ kind: "release", key, offer, uid }); };

  /** Asks the server who is collecting. again: the screen to go back to when what was typed is wrong. */
  const ask = async (what: Record<string, unknown>, again: (error: string) => Screen) => {
    const w = latest.current.worker;
    if (!w) return;
    workerUsed.current = Date.now();
    const key = ++tapSeq.current;
    const answer = await post<PickupAnswer>("/api/church/pickup", { ...what, worker: w.id }).catch(() => null);
    if (key !== tapSeq.current) return;
    if (!answer) { play("error"); return show(again("No connection. This needs the internet. Use a family card, or call the other parent.")); }
    handle(answer, key, null, again);
  };

  const handle = (answer: PickupAnswer, key: number, uid: string | null, again: (error: string) => Screen) => {
    if (answer.result === "offer") return offerScreen(answer.offer, key, uid);
    if (answer.result === "refused") return doNotRelease(REFUSED_TEXT[answer.reason]);
    if (answer.result === "sent") { play("read"); return show({ kind: "otp", pickup: answer.pickup, to: answer.to }); }
    if (answer.result === "invalid") { play("error"); return show(again(answer.error)); }
    if (answer.result === "signed_out") return signedOut();
    play("duplicate");
    message("amber", "ALREADY COLLECTED", `${answer.name} has gone home`, `${answer.by ? `Collected by ${answer.by}` : "Collected"} at ${answer.time}. No other child on this card is here.`);
  };

  /** The pass in this QR code, if this tablet has it saved. */
  const savedPass = async (text: string) => {
    const qr = parsePickupQr(text);
    if (qr?.kind !== "pass") return null;
    const hash = await passHash(qr.token);
    return latest.current.data?.people.find((p) => p.uid === hash) ?? null;
  };
  const hasEnded = (p: DeskPerson) => !!p.until && Date.parse(p.until) <= Date.now();

  /** Pickup with a QR pass or the QR of a one-day code. With no internet, a pass saved on this tablet works like a card. */
  const pickupQr = async (text: string, again: (error: string) => Screen) => {
    const w = latest.current.worker;
    if (!w) return;
    workerUsed.current = Date.now();
    const key = ++tapSeq.current;
    const answer = await post<PickupAnswer>("/api/church/pickup", { by: "qr", text, worker: w.id }).catch(() => null);
    const pass = answer ? null : await savedPass(text).catch(() => null);
    if (key !== tapSeq.current) return;
    if (answer) return handle(answer, key, null, again);
    const { data: d, status: s, queue: q } = latest.current;
    const offer = d && pass && !hasEnded(pass) ? offlineOffer(d, s, q, latest.current.releases, pass, "qr") : null;
    if (offer) return offerScreen(offer, key, pass!.uid);
    play("error");
    show(again(pass && hasEnded(pass) ? PASS_ENDED : "No connection, and this pass isn't saved on this tablet. Call the other parent or a leader."));
  };

  const signedOut = () => {
    keepWorker(null);
    play("error");
    show({ kind: "worker", error: "Your sign-in has ended. Tap your staff card to go on releasing children." });
  };

  const pickupTap = async (raw: string, key: number) => {
    const w = latest.current.worker!;
    workerUsed.current = Date.now();
    const current = () => key === tapSeq.current;
    const person = findPerson(latest.current.data, raw);
    const uid = person?.uid ?? raw;
    setReading(true);
    try {
      const answer = await post<PickupAnswer>("/api/church/pickup", { by: "card", uid, worker: w.id });
      if (!current()) return;
      if (answer) return handle(answer, key, uid, (error) => ({ kind: "message", tone: "amber", eyebrow: "TRY AGAIN", title: "Tap the card again", text: error }));
      // No internet: the cards and children saved on this tablet, for a worker who signed in while it was connected.
      const { data: d, status: s, queue: q } = latest.current;
      const offer = d && person ? offlineOffer(d, s, q, latest.current.releases, person) : null;
      if (offer) return offerScreen(offer, key, uid);
      play("error");
      if (person) return message("amber", "NO CONNECTION", "Can't check this card", "This tablet doesn't show a child checked in on this card, and Tapin can't be reached. Keep the child with you and call a leader.");
      doNotRelease("This card isn't saved on this tablet and there is no internet to check it. Keep the child with you and call a leader.");
    } catch {
      if (current()) doNotRelease("This card couldn't be checked. Keep the child with you and call a leader.");
    } finally {
      if (current()) setReading(false);
    }
  };

  const release = async (s: Extract<Screen, { kind: "release" }>, ids: string[]) => {
    const w = latest.current.worker;
    if (!w || busy.current || !ids.length) return;
    busy.current = true;
    workerUsed.current = Date.now();
    show({ ...s, busy: true, error: undefined });
    const failed = (error: string) => { play("error"); show({ ...s, busy: false, error }); };
    try {
      const going = s.offer.children.filter((c) => ids.includes(c.id));
      const request: ReleaseRequest = {
        worker: w.id, pickup: s.offer.id, uid: s.uid, at: new Date().toISOString(), offline: false, items: going.map((c) => ({ child_id: c.id, code: c.code })),
      };
      const names = listNames(going.map((c) => c.first));
      const left = (gone: (id: string, code: string) => boolean) => { const st = latest.current.status; if (st) keepStatus({ ...st, in: st.in.filter((r) => !gone(r.child, r.code)) }); };
      const answer = s.offer.id ? await post<ReleaseAnswer>("/api/church/release", request) : null;
      if (!answer) {
        // The worker has checked the card and the wristbands: let them go, and tell the server later. Sending it twice is safe.
        const saved = keepReleases([...latest.current.releases, { ...request, offline: true }]);
        const st = latest.current.status;
        if (st) keepStatus(st);
        play("saved");
        return message("green", "RELEASED", `${names} can go`, saved ? "Saved on this tablet. The message to the parents goes when the internet is back." : "This tablet has no space to save. Write down these names and the time.");
      }
      if (answer.result !== "ok") {
        if (answer.result === "signed_out") return signedOut();
        if (answer.result === "refused") return doNotRelease(REFUSED_TEXT.stopped);
        return failed("That took too long. Ask them to tap their card or show their code again.");
      }
      const done = answer.children.filter((c) => c.state === "released" || c.state === "again").map((c) => c.child_id);
      left((id) => done.includes(id));
      const stay = going.filter((c) => !done.includes(c.id));
      if (stay.length) {
        const gone = answer.children.some((c) => c.state === "gone");
        play("error");
        return message(gone ? "amber" : "red", done.length ? "NOT EVERY CHILD WAS RELEASED" : "NOT RELEASED", `Not released: ${listNames(stay.map((c) => c.first))}`,
          gone ? "Another worker has already released them, or they are no longer checked in." : "The code has changed or this person isn't linked to them. Ask them to tap again and check the wristband.");
      }
      play("signOut");
      message("green", "RELEASED", `${names} can go`, "We are telling the parents on WhatsApp.");
      void beat();
    } catch {
      failed("That didn't work. Please try again.");
    } finally {
      busy.current = false;
    }
  };

  /* ---------------------------------------------------------------- a card is tapped */

  const open = (person: DeskPerson, key: number) => {
    setReading(false);
    const d = latest.current.data!;
    const sessions = latest.current.status?.sessions ?? [];
    const at = new Date();
    const options = currentServices(d.services, sessions, at, d.timezone);
    if (!options.length) {
      const next = nextService(d.services, sessions, at, d.timezone);
      play("duplicate");
      return message("amber", "CHECK-IN IS CLOSED", `Hello, ${person.first}`, next ? `Check-in for ${next.service.name} opens at ${clock(next.service.checkin_opens_at)}.` : "There is no service to check in to right now.");
    }
    if (!d.children.some((c) => person.children.includes(c.id))) {
      play("duplicate");
      return message("amber", "NO CHILDREN ON THIS CARD", `Hello, ${person.first}`, "Please see the welcome desk to add your children.");
    }
    show({ kind: "choose", key, person, options });
  };

  const showTap = (uid: string, t: TapResponse) => {
    const name = t.first_name ?? t.name ?? "";
    if (t.action === "staff_check") { play("duplicate"); return show({ kind: "staff", uid, data: t }); }
    if (t.action === "signed_in") { play("signIn"); return message("green", "SIGNED IN", `Welcome, ${name}`, `You signed in at ${t.time}.`); }
    if (t.action === "signed_out") { play("signOut"); return message("green", "SIGNED OUT", `Goodbye, ${name}`, `You signed out at ${t.time}.`); }
    if (t.action === "duplicate") { play("duplicate"); return message("green", "ALREADY DONE", `Thank you, ${name}`, "You have already tapped."); }
    play("error");
    const blocked = t.action === "blocked" || t.action === "not_authorised" || t.action === "staff_refused";
    message("red", blocked ? "CARD BLOCKED" : "CARD NOT RECOGNISED", "Please see the welcome desk",
      blocked ? "This card can't be used here today." : "This card isn't linked to a family. Try once more, or ask the welcome desk.");
  };

  const onTap = async (uid: string) => {
    if (busy.current) return; // a check-in is being saved
    play("read");
    const key = ++tapSeq.current;
    const current = () => key === tapSeq.current;
    const at = latest.current.screen.kind;
    if (at === "worker" || at === "worker_pin") return void signIn(uid);
    if (latest.current.worker) return void pickupTap(uid, key);
    const known = findPerson(latest.current.data, uid);
    if (known) return open(known, key);
    setReading(true);
    try {
      // Perhaps a family registered a minute ago.
      await refreshDesk();
      if (!current()) return;
      const fresh = findPerson(latest.current.data, uid);
      if (fresh) return open(fresh, key);
      // A worker's card, a blocked card, or one TapIn doesn't know: the server decides, and logs it.
      const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({ uid, tapped_at: new Date().toISOString(), client_id: newClientId() }) });
      if (!current()) return;
      if (!res.ok && (await turnedAway(res))) return;
      if (res.status >= 500 || res.status === 429) throw new Error("server");
      showTap(uid, res.ok ? ((await res.json()) as TapResponse) : { action: "unknown", time: "" });
    } catch (e) {
      if (e instanceof Response && (await turnedAway(e))) return;
      if (!current()) return;
      play("error");
      message("amber", "NO CONNECTION", "Please see the welcome desk", "This card isn't saved on this tablet, and TapIn can't be reached to look it up.");
    } finally {
      if (current()) setReading(false);
    }
  };

  /** Check-in with a first-timer's pass, scanned from their phone. */
  const scanPass = async (text: string) => {
    const key = ++tapSeq.current;
    const again = (error: string) => {
      if (key !== tapSeq.current) return;
      play("error");
      const s = latest.current.screen;
      show({ kind: "qr", error, tries: (s.kind === "qr" ? s.tries ?? 0 : 0) + 1 });
    };
    if (parsePickupQr(text)?.kind !== "pass") return again("That isn't a Tapin pass. Ask them to open the pass on their phone.");
    try {
      let person = await savedPass(text);
      if (!person) {
        await refreshDesk(); // the welcome desk may have registered them a minute ago
        person = await savedPass(text);
      }
      if (key !== tapSeq.current) return;
      if (!person || hasEnded(person)) return again("This pass isn't working. Please see the welcome desk.");
      play("read");
      open(person, key);
    } catch (e) {
      if (e instanceof Response && (await turnedAway(e))) return;
      again("No connection, and this pass isn't saved on this tablet. Please see the welcome desk.");
    }
  };

  const submitStaff = async (uid: string, was: TapResponse, pin: string | undefined, photo: string) => {
    try {
      const res = await api("/api/tap", token, { method: "POST", body: JSON.stringify({ uid, tapped_at: new Date().toISOString(), client_id: newClientId(), pin, photo }) });
      if (!res.ok && (await turnedAway(res))) return;
      const out = (await res.json().catch(() => ({}))) as TapResponse & { error?: string };
      if (!res.ok || out.action === "staff_check") {
        play("error");
        return show({ kind: "staff", uid, data: res.ok ? out : was, error: out.error ?? out.notice ?? "Please try again." });
      }
      showTap(uid, out);
    } catch {
      show({ kind: "staff", uid, data: was, error: "No connection. This needs the internet." });
    }
  };

  /* ---------------------------------------------------------------- check in and print */

  const printFor = async (key: number, done: Done) => {
    const d = latest.current.data!;
    if (!d.print) return setPrint({ is: "off" });
    if (!printerChosen()) return setPrint({ is: "failed", error: "No printer is set up on this tablet." });
    setPrint({ is: "printing" });
    const service = d.services.find((s) => s.id === done.service)?.name ?? "";
    const date = shortDate(done.date);
    const bands: Band[] = done.kids.map((k) => ({ type: "child", name: k.first, room: k.room ?? "Ask a leader", code: k.code, allergy: k.allergy, service, date }));
    if (d.parent_tag) for (const code of new Set(done.kids.map((k) => k.code))) bands.push({ type: "parent", code, service, date });
    const result: PrintState = await printBands(bands).then(() => ({ is: "printed" as const }), (e) => ({ is: "failed" as const, error: (e as Error).message }));
    if (key !== tapSeq.current) return;
    setPrint(result);
    if (result.is === "failed") show({ kind: "done", key, done }); // more time to write the code by hand
  };

  const finish = (key: number, done: Done) => {
    rememberCodes(done.service, done.date, done.kids.map((k) => k.code));
    play(done.offline ? "saved" : "signIn");
    show({ kind: "done", key, done });
    void printFor(key, done);
  };

  /** room undefined: not known from the server, so worked out from the child's age. */
  const kidsFrom = (d: DeskData, date: string, rows: readonly { child: string; code: string; room?: string | null }[]): DoneKid[] =>
    rows.flatMap((r) => {
      const c = d.children.find((x) => x.id === r.child);
      if (!c) return [];
      const room = r.room === undefined ? childRoom(d.rooms, c.dob, date) : d.rooms.find((x) => x.id === r.room);
      return [{ id: c.id, first: c.first, allergy: c.allergy, code: r.code, room: room?.name ?? null }];
    });

  const checkIn = async (s: Extract<Screen, { kind: "choose" }>, at: CurrentService, picked: string[]) => {
    const d = latest.current.data;
    if (!d || busy.current || !picked.length) return;
    busy.current = true;
    show({ ...s, busy: true, error: undefined });
    const failed = (error: string) => { play("error"); show({ ...s, busy: false, error }); };
    try {
      const service = at.service.id;
      const date = at.date;
      const chosen = d.children.filter((c) => picked.includes(c.id));
      const families = chosen.map((c) => c.family);
      const rows = whoIsIn(d, latest.current.status, latest.current.queue, service, date);
      const own = familyCodes(families, rows, d.desk, issuedCodes(service, date));
      // A tablet with no letter of its own can only suggest one: the server makes sure it is free.
      const codes = own ?? familyCodes(families, rows, 1 + Math.floor(Math.random() * 23), []);
      if (!codes) return failed("No more codes are free for this service. Please tell a leader.");
      const request: CheckinRequest = {
        service_id: service, date, uid: s.person.uid, at: new Date().toISOString(), printed: false,
        items: chosen.map((c) => ({ child_id: c.id, client_id: newClientId(), code: codes.get(c.family)! })),
      };
      let res: Response | null = null;
      let body: CheckinResult | null = null;
      try {
        res = await api("/api/church/checkin", token, { method: "POST", body: JSON.stringify(request) });
        if (res.status >= 500 || res.status === 429) res = null;
        if (res?.ok) body = (await res.json()) as CheckinResult;
      } catch {
        res = null;
      }

      if (res && !res.ok) return (await turnedAway(res)) ? undefined : failed("That didn't save. Please try again.");
      if (!body) {
        // Can't reach TapIn: this tablet's code goes on the wristband, and the check-in is sent later. The ids stay the
        // same, so if it did get through it isn't counted twice.
        setOnline(false);
        if (!own) return failed("No connection, and this tablet can't make its own codes. Please use another tablet.");
        const saved = keepQueue([...latest.current.queue, { ...request, printed: true }]);
        return finish(s.key, {
          service, date, offline: true, kids: kidsFrom(d, date, request.items.map((i) => ({ child: i.child_id, code: i.code }))),
          note: saved ? undefined : "This tablet has no space to save. Write down these children and their code before closing this page.",
        });
      }
      setOnline(true);
      if (body.result !== "ok") {
        play("error");
        void beat();
        return body.result === "closed"
          ? message("amber", "CHECK-IN IS CLOSED", `${at.service.name} is closed`, "Please speak to a children's church leader.")
          : body.result === "ended" ? message("amber", "PASS HAS ENDED", "Please see the welcome desk", "This pass was for an earlier service.")
          : message("red", "CARD BLOCKED", "Please see the welcome desk", "This card or pass can't be used to check children in.");
      }
      const ok = body.children.filter((c) => c.code);
      if (!ok.length) {
        play("error");
        void refreshDesk().catch(() => {});
        return message("red", "NOT ON THIS CARD", "Please see the welcome desk", "These children are no longer linked to this card.");
      }
      // Show them as in at once; the server's next answer replaces this.
      const st = latest.current.status;
      const session = st?.sessions.find((x) => x.service_id === service && x.date === date);
      if (st && session) {
        keepStatus({
          ...st,
          in: [
            ...st.in.filter((r) => r.session_id !== session.id || !ok.some((c) => c.child_id === r.child)),
            ...ok.map((c) => ({ session_id: session.id, child: c.child_id, family: c.family_id!, code: c.code!, room: c.room_id ?? null })),
          ],
        });
      }
      finish(s.key, {
        service, date, offline: false, kids: kidsFrom(d, date, ok.map((c) => ({ child: c.child_id, code: c.code!, room: c.room_id ?? null }))),
        note: ok.length < body.children.length ? "Not every child was checked in: some are no longer linked to this card. Please see the welcome desk." : undefined,
      });
      void beat();
    } catch {
      failed("That didn't work. Please try again.");
    } finally {
      busy.current = false;
    }
  };

  /* ---------------------------------------------------------------- readers */

  // USB keyboard-style readers. The same card within 3 seconds is one tap.
  useEffect(() => {
    const first = createTapDebouncer(DOUBLE_READ_MS);
    const read = createWedgeReader((uid) => { if (first(uid)) void onTap(uid); });
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (read(e.key, e.timeStamp)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // The screen stays awake while scanning.
  useEffect(() => {
    if (!scanning) return;
    let lock: { release: () => Promise<void> } | null = null;
    const acquire = async () => {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      lock = (await nav.wakeLock?.request("screen").catch(() => null)) ?? null;
    };
    const onVis = () => { if (document.visibilityState === "visible") void acquire(); };
    void acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      void lock?.release().catch(() => {});
    };
  }, [scanning]);

  const startScanning = async () => {
    setNfcError(null);
    // NFC first: Chrome only asks for permission during the press itself.
    let failed = false;
    const nfc = supported
      ? startNfcScan({
          onUid: (uid: string) => void onTap(uid),
          debounceMs: DOUBLE_READ_MS,
          onError: (kind: NfcErrorKind) => {
            if (kind === "read_failed") return;
            failed = true;
            setNfcError(NFC_ERROR_MESSAGES[kind]);
            setScanning(false);
          },
        })
      : null;
    unlockAudio();
    if (nfc) {
      stopNfc.current = await nfc;
      if (failed) return;
    }
    setScanning(true);
    document.documentElement.requestFullscreen?.().catch(() => {});
  };

  /* ---------------------------------------------------------------- what is on screen */

  if (fatal) {
    return (
      <main id="main">
        <MessageScreen tone="red" eyebrow="TABLET NOT ACTIVE" title="This tablet can't check children in" text={fatal} button="Set up again" onClose={() => { writeToken(null); setFatal(null); }} />
      </main>
    );
  }

  const name = status?.name ?? "TapIn";
  const sessions = status?.sessions ?? [];
  const running = data ? currentServices(data.services, sessions, now, data.timezone)[0] ?? null : null;
  const waiting = new Set((status?.in ?? []).map((r) => r.child)).size;
  const next = data && !running ? nextService(data.services, sessions, now, data.timezone) : null;
  const unsent = queue.length + releases.length;
  const rowsFor = (c: CurrentService) => (data ? stillIn(whoIsIn(data, status, queue, c.service.id, c.date), releases) : []);
  const line = off ?? (!data ? "Getting your families and services…"
    : running ? "No card? Please see the welcome desk."
    : next ? `Check-in for ${next.service.name} opens at ${clock(next.service.checkin_opens_at)}.` : "There is no service to check in to right now.");

  return (
    <main id="main" className="theme-light relative min-h-dvh select-none overflow-hidden">
      {screen.kind === "idle" && (
        <WaitingScreen schoolName={name} logoUrl={status?.logo_url} deviceName={status?.device ?? ""} timeZone={status?.timezone ?? "Africa/Lagos"}
          today={null} handover={false} scanning={scanning} error={nfcError}
          notice={worker ? `${worker.first} is signed in. Check every wristband before you press Release.` : scanning && !supported ? `${line} USB card reader mode: tap cards on the reader.` : line}
          words={worker ? {
            sub: "Children's pickup", badge: "PICKUP", title: <>Tap to collect<br />your child</>,
            line: "Hold your family card flat on the reader.", card: "FAMILY CARD",
            count: <>Still here <span className="ml-1.5 font-bold tabular-nums" style={{ color: C.text }}>{waiting}</span></>,
          } : {
            sub: "Children's check-in", badge: running ? running.service.name.toUpperCase() : "CHILDREN'S CHECK-IN", title: <>Tap your<br />family card</>,
            line: "Hold it flat on the reader, then choose the children with you today.", card: "FAMILY CARD",
            count: <>Checked in <span className="ml-1.5 font-bold tabular-nums" style={{ color: C.text }}>{running ? rowsFor(running).length : "–"}</span></>,
          }}
          controls={worker ? <>
            <FooterButton onClick={finishPickup}><LogOut className="size-4" aria-hidden /> Finish pickup</FooterButton>
          </> : <>
            <FooterButton onClick={() => show({ kind: "worker" })}><HandHelping className="size-4" aria-hidden /> Pickup</FooterButton>
            <FooterButton onClick={() => { unlockAudio(); play("signIn"); }}><Volume2 className="size-4" aria-hidden /> Test sound</FooterButton>
            <FooterButton onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}><Maximize className="size-4" aria-hidden /><span className="sr-only">Full screen</span></FooterButton>
            <FooterButton onClick={() => setSettings(true)}><Settings className="size-4" aria-hidden /> Printer and settings</FooterButton>
          </>}
          startButton={scanning ? (worker ? (
            <div>
              <p className="text-[21px]" style={{ color: C.soft }}>Hold your family card flat on the reader. No card?</p>
              <div className="mt-4 flex gap-3">
                {([["phone", "Phone number", Phone], ["qr", "QR pass", QrCode], ["code", "One-day code", KeyRound]] as const).map(([k, label, Icon]) => (
                  <button key={k} type="button" onClick={() => show(k === "qr" ? { kind: "qr" } : { kind: "pad", ask: k })}
                    className="inline-flex h-14 items-center gap-2.5 whitespace-nowrap rounded-xl px-4 text-[17px] font-semibold transition-transform active:scale-95" style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.text }}>
                    <Icon className="size-5" aria-hidden /> {label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div>
              <p className="max-w-[480px] text-[21px] leading-[1.55]" style={{ color: C.soft }}>Hold it flat on the reader, then choose the children with you today.</p>
              <button type="button" onClick={() => show({ kind: "qr" })} className="mt-5 inline-flex h-14 items-center gap-2.5 whitespace-nowrap rounded-xl px-4 text-[17px] font-semibold transition-transform active:scale-95" style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.text }}>
                <QrCode className="size-5" aria-hidden /> First time here? Scan your pass
              </button>
            </div>
          )) : (
            <button type="button" onClick={() => void startScanning()} className="inline-flex h-16 items-center gap-3 rounded-xl px-8 text-[22px] font-bold transition-transform active:scale-95" style={{ background: C.green, color: "#052E16" }}>
              <Nfc className="size-7" aria-hidden /> Start scanning
            </button>
          )} />
      )}
      {screen.kind === "choose" && data && (
        <ChooseScreen key={screen.key} data={data} person={screen.person} options={screen.options} rowsFor={rowsFor} busy={!!screen.busy} error={screen.error}
          churchName={name} logoUrl={status?.logo_url} canPrint={data.print}
          onActivity={() => { if (!screen.busy) show(screen); }} onCancel={() => show({ kind: "idle" })}
          onCheckIn={(c, ids) => void checkIn(screen, c, ids)}
          onReprint={(c, rows) => finish(screen.key, { service: c.service.id, date: c.date, offline: false, kids: kidsFrom(data, c.date, rows), note: "Already checked in. This is the same code as before." })} />
      )}
      {screen.kind === "done" && (
        <DoneScreen done={screen.done} service={data?.services.find((s) => s.id === screen.done.service)?.name ?? ""} churchName={name} logoUrl={status?.logo_url}
          print={print} ms={DONE_MS} onPrint={() => { show(screen); void printFor(screen.key, screen.done); }} onClose={() => show({ kind: "idle" })} />
      )}
      {screen.kind === "message" && <MessageScreen key={screen.title} tone={screen.tone} eyebrow={screen.eyebrow} title={screen.title} text={screen.text} ms={screen.title === STOP ? STOP_MS : MESSAGE_MS} button="OK" onClose={() => show({ kind: "idle" })} />}
      {screen.kind === "staff" && (
        <StaffCheck key={`${screen.uid}:${screen.error ?? ""}`} data={screen.data} error={screen.error} onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })}
          onSubmit={(pin, photo) => void submitStaff(screen.uid, screen.data, pin, photo)} />
      )}

      {screen.kind === "worker" && <WorkerScreen error={screen.error} churchName={name} logoUrl={status?.logo_url} onCancel={() => show({ kind: "idle" })} />}
      {screen.kind === "worker_pin" && (
        <StaffCheck key={`${screen.uid}:${screen.error ?? ""}`} data={{ action: "staff_check", time: "", name: screen.first, first_name: screen.first, needs_pin: true }} error={screen.error}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })} onSubmit={(pin) => void signIn(screen.uid, pin)} />
      )}
      {screen.kind === "pad" && (
        <CodeEntry key={`${screen.ask}:${screen.error ?? ""}`} error={screen.error} length={screen.ask === "phone" ? 11 : 6}
          title={screen.ask === "phone" ? "Parent's phone number" : "One-day code"}
          text={screen.ask === "phone" ? "We send a code to their WhatsApp. No phone either? Keep the child here and call the other parent." : "Type the 6-digit code the parent sent them."}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })}
          onSubmit={(v) => ask(screen.ask === "phone" ? { by: "phone", phone: v } : { by: "code", code: v }, (error) => ({ kind: "pad", ask: screen.ask, error }))} />
      )}
      {screen.kind === "otp" && (
        <CodeEntry key={screen.error ?? "otp"} error={screen.error} title="Code from WhatsApp" text={`We sent a code to the phone ending ${screen.to}. Ask them to read it from their own phone.`}
          onActivity={() => show(screen)} onCancel={() => show({ kind: "idle" })}
          onSubmit={(v) => ask({ by: "otp", pickup: screen.pickup, otp: v }, (error) => ({ ...screen, error }))} />
      )}
      {screen.kind === "qr" && (
        <QrScan key={screen.tries ?? 0} error={screen.error} title={worker ? undefined : "Scan your pass"} onCancel={() => show({ kind: "idle" })}
          onCodeEntry={worker ? () => show({ kind: "pad", ask: "code" }) : undefined}
          onCode={(text) => void (worker ? pickupQr(text, (error) => ({ kind: "qr", error, tries: (screen.tries ?? 0) + 1 })) : scanPass(text))} />
      )}
      {screen.kind === "release" && (
        <ReleaseScreen key={screen.key} offer={screen.offer} busy={!!screen.busy} error={screen.error} churchName={name} logoUrl={status?.logo_url}
          onActivity={() => { if (!screen.busy) show(screen); }} onCancel={() => show({ kind: "idle" })} onRelease={(ids) => void release(screen, ids)}
          onMismatch={() => {
            const said = "The wristband doesn't match. Keep the child with you and call a leader.";
            doNotRelease(said);
            const shown = latest.current.screen;
            void post<PickupAnswer>("/api/church/pickup", { by: "mismatch", worker: latest.current.worker?.id, pickup: screen.offer.id, uid: screen.uid }).catch(() => null).then((a) => {
              if (latest.current.screen === shown) message("red", "STOP", STOP, a ? REFUSED_TEXT.mismatch : `${said} There is no internet, so please tell the church office yourself.`);
            });
          }} />
      )}

      {reading && (
        <span role="status" className="pointer-events-none fixed inset-x-0 bottom-8 z-30 mx-auto w-fit rounded-full px-6 py-3 text-lg font-semibold" style={{ background: C.panel, color: C.text, border: `1px solid ${C.border}` }}>Reading card…</span>
      )}
      {(!online || unsent > 0 || refused > 0) && (
        <span className="pointer-events-none fixed left-3 top-3 z-30 flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold" role="status"
          style={{ background: "rgba(15,23,42,0.85)", color: "#FCD34D", border: "1px solid rgba(251,191,36,0.35)" }}>
          <span className="size-2 rounded-full bg-amber-400" aria-hidden />
          {refused > 0 ? `${refused} saved ${refused === 1 ? "record" : "records"} not accepted: tell the church office`
            : online ? `Sending ${unsent} saved ${unsent === 1 ? "record" : "records"}` : `Offline – ${worker ? "releases" : "check-ins"} saved${unsent ? ` (${unsent})` : ""}`}
        </span>
      )}

      {settings && (
        <DeskSettings device={status?.device ?? "This tablet"} church={name} waiting={unsent} cards={data?.people.filter((p) => p.until === undefined).length ?? 0} printing={data?.print ?? false}
          onClose={() => setSettings(false)}
          onDisconnect={() => { void clearRoster(); forgetDesk(); writeKind(null); writeToken(null); }} />
      )}
    </main>
  );
}
