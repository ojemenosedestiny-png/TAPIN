"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, CloudOff, Download, LogOut, Minus, Nfc, Plus, Trash2, XCircle } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { NFC_ERROR_MESSAGES, createTapDebouncer, nfcSupported, startNfcScan, type NfcErrorKind } from "@/lib/nfc";
import { createWedgeReader } from "@/lib/keyboard-wedge";
import { newClientId } from "@/lib/offline-queue";
import { play, unlockAudio } from "@/lib/sound";
import { formatKobo } from "@/lib/money";
import {
  CATEGORY_LABEL, declineText, isCategory, matchTillCard, offlineDecision, offlineDeclineText, offlineSpent,
  type QueuedSale, type SaleResult, type TillCard, type TillProduct,
} from "@/lib/pos";
import { cn } from "@/lib/utils";

const TOKEN_KEY = "tapin.till.token";
const DATA_KEY = "tapin.till.data.v1";
const QUEUE_KEY = "tapin.till.queue.v1";
const REQUEST_TIMEOUT_MS = 6000;
const REFRESH_MS = 60_000;
const FLUSH_MS = 30_000;
const APPROVED_MS = 3500;
const DECLINED_MS = 6000;
const MAX_QUEUE = 500;

type TillData = {
  school: { name: string; logo_url: string | null };
  device: { name: string };
  vendor: { name: string; open: boolean };
  products: TillProduct[];
  offline_limit_kobo: number;
  cards: TillCard[];
};
type Line = { product: TillProduct; qty: number };
type Screen =
  | { kind: "sell" }
  | { kind: "tap" }
  | { kind: "busy" }
  | { kind: "approved"; name: string; total: number; photo: string | null; offline: boolean }
  | { kind: "declined"; text: string; name?: string }
  | { kind: "sales" };

// ---------------------------------------------------------------------------
// Device storage (token, last data, waiting sales)
// ---------------------------------------------------------------------------
const tokenListeners = new Set<() => void>();
function subscribeToken(cb: () => void) {
  tokenListeners.add(cb);
  return () => { tokenListeners.delete(cb); };
}
function readToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function writeToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(DATA_KEY); }
  } catch {
    // storage blocked: the till asks for the token again after a reload
  }
  tokenListeners.forEach((l) => l());
}
function load<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

async function api(path: string, token: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(path, {
      ...init, signal: ctrl.signal, cache: "no-store",
      headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
  } finally {
    clearTimeout(t);
  }
}

const noop = () => () => {};

export function TillApp() {
  const token = useSyncExternalStore(subscribeToken, readToken, () => null);
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  if (!hydrated) return <div className="min-h-dvh bg-[#03201e]" />;
  if (!token) return <Setup />;
  return <Till token={token} />;
}

// ---------------------------------------------------------------------------
// First-time setup: paste the till's token from Dashboard → Devices
// ---------------------------------------------------------------------------
function Setup({ message }: { message?: string }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(message ?? null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = value.trim();
    setBusy(true);
    setError(null);
    try {
      const res = await api("/api/pos", t);
      if (res.ok) { save(DATA_KEY, await res.json()); writeToken(t); }
      else setError((await res.json().catch(() => ({}))).error ?? "That token didn't work.");
    } catch {
      setError("No connection to TapIn. Check the internet and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main id="main" className="theme-light flex min-h-dvh flex-col items-center justify-center gap-8 bg-[#03201e] p-6">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-card p-8 shadow-2xl">
        <Logo className="size-14" />
        <h1 className="mt-4 text-2xl font-semibold text-ink">Set up this till</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          In the TapIn dashboard, go to <strong>Devices → Register device</strong>, choose <strong>Till for</strong> your shop, then paste the token here. You only do this once.
        </p>
        <label htmlFor="token" className="mt-6 block text-sm font-medium text-ink">Device token</label>
        <input id="token" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false}
          className="mt-1.5 h-11 w-full rounded-lg border border-input px-3 font-mono text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" placeholder="tapin_dev_…" />
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={busy || value.trim().length < 20} className="mt-6 h-12 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-50">
          {busy ? "Checking…" : "Connect till"}
        </button>
      </form>
      <PoweredBy onDark />
    </main>
  );
}

// ---------------------------------------------------------------------------
// The till
// ---------------------------------------------------------------------------
function Till({ token }: { token: string }) {
  const [data, setData] = useState<TillData | null>(() => load<TillData | null>(DATA_KEY, null));
  const [online, setOnline] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [basket, setBasket] = useState<Line[]>([]);
  const [screen, setScreen] = useState<Screen>({ kind: "sell" });
  const [queued, setQueued] = useState(() => load<QueuedSale[]>(QUEUE_KEY, []).length);
  const [scanning, setScanning] = useState(false);
  const [nfcError, setNfcError] = useState<NfcErrorKind | null>(null);
  const queueRef = useRef<QueuedSale[]>([]);
  const etag = useRef<string | null>(null);
  const flushing = useRef(false);
  const screenRef = useRef(screen);
  const basketRef = useRef(basket);
  const dataRef = useRef(data);
  useEffect(() => { screenRef.current = screen; basketRef.current = basket; dataRef.current = data; }, [screen, basket, data]);
  const back = useRef<ReturnType<typeof setTimeout> | null>(null);

  const authFailed = (status: number, error?: string) => {
    if (status === 401) { writeToken(null); return true; }
    if (status === 403) { setFatal(error ?? "This till has been revoked. Ask the school admin to register it again."); return true; }
    return false;
  };

  const setQueue = (q: QueuedSale[]) => {
    queueRef.current = q;
    save(QUEUE_KEY, q);
    setQueued(q.length);
  };

  // Sends waiting sales, oldest first. A sale the server already has comes back as a duplicate: that's fine.
  const flush = async () => {
    if (flushing.current || queueRef.current.length === 0) return;
    flushing.current = true;
    try {
      for (const sale of [...queueRef.current]) {
        let res: Response;
        try {
          res = await api("/api/pos/sale", token, { method: "POST", body: JSON.stringify({ uid: sale.uid, items: sale.items, client_id: sale.client_id, sold_at: sale.sold_at, offline: true }) });
        } catch {
          setOnline(false);
          return;
        }
        if (res.status >= 500) {
          const left = queueRef.current.map((q) => q.client_id === sale.client_id ? { ...q, attempts: q.attempts + 1 } : q);
          setQueue(left);
          return;
        }
        if (authFailed(res.status)) return;
        // Answered (approved, unpaid or refused as bad): it's recorded or can never be, so it leaves the queue.
        setQueue(queueRef.current.filter((q) => q.client_id !== sale.client_id));
      }
      setOnline(true);
    } finally {
      flushing.current = false;
    }
  };

  // Loads the shop, items and card list; refreshed every minute (a quick "nothing changed" otherwise).
  useEffect(() => {
    document.documentElement.classList.remove("dark");
    queueRef.current = load<QueuedSale[]>(QUEUE_KEY, []);
    let cancelled = false;
    const refresh = async () => {
      try {
        const res = await api("/api/pos", token, etag.current ? { headers: { "If-None-Match": etag.current } } : undefined);
        if (cancelled) return;
        if (res.status === 304) { setOnline(true); void flush(); return; }
        if (!res.ok) {
          if (!authFailed(res.status, (await res.json().catch(() => ({}))).error)) setOnline(false);
          return;
        }
        etag.current = res.headers.get("ETag");
        const body = (await res.json()) as TillData;
        save(DATA_KEY, body);
        setData(body);
        setOnline(true);
        // Items taken off the till leave the basket.
        setBasket((b) => b.filter((l) => body.products.some((p) => p.id === l.product.id)));
        void flush();
      } catch {
        if (!cancelled) setOnline(false);
      }
    };
    void refresh();
    const r = setInterval(refresh, REFRESH_MS);
    const f = setInterval(() => void flush(), FLUSH_MS);
    const onOnline = () => void refresh();
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      cancelled = true;
      clearInterval(r);
      clearInterval(f);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const finish = (s: Screen, ms: number) => {
    setScreen(s);
    if (back.current) clearTimeout(back.current);
    back.current = setTimeout(() => setScreen({ kind: "sell" }), ms);
  };

  const sellOffline = (uid: string, lines: Line[], soldAt: string, clientId: string) => {
    const d = dataRef.current;
    if (!d) return finish({ kind: "declined", text: "The till has no card list yet. Connect to the internet once." }, DECLINED_MS);
    const card = matchTillCard(d.cards, uid);
    const r = offlineDecision(card, lines, offlineSpent(queueRef.current, card?.uid ?? uid), d.offline_limit_kobo);
    if (!r.ok) {
      play("error");
      return finish({ kind: "declined", text: offlineDeclineText(r, card?.first), name: card?.first }, DECLINED_MS);
    }
    if (queueRef.current.length >= MAX_QUEUE) {
      play("error");
      return finish({ kind: "declined", text: "Too many sales are waiting to send. Connect to the internet." }, DECLINED_MS);
    }
    setQueue([...queueRef.current, {
      client_id: clientId, uid: card!.uid, items: lines.map((l) => ({ product_id: l.product.id, qty: l.qty })), total_kobo: r.totalKobo, sold_at: soldAt, attempts: 0,
    }]);
    play("signIn");
    setBasket([]);
    finish({ kind: "approved", name: card!.first, total: r.totalKobo, photo: null, offline: true }, APPROVED_MS);
  };

  // A card was read while waiting for it: ask the server; if it can't be reached, decide on the till.
  const onCard = async (uid: string) => {
    if (screenRef.current.kind !== "tap") return;
    const lines = basketRef.current;
    if (lines.length === 0) return;
    setScreen({ kind: "busy" });
    const soldAt = new Date().toISOString();
    const clientId = newClientId();
    const items = lines.map((l) => ({ product_id: l.product.id, qty: l.qty }));
    let res: Response;
    try {
      res = await api("/api/pos/sale", token, { method: "POST", body: JSON.stringify({ uid, items, client_id: clientId, sold_at: soldAt }) });
    } catch {
      setOnline(false);
      return sellOffline(uid, lines, soldAt, clientId);
    }
    if (res.status >= 500) return sellOffline(uid, lines, soldAt, clientId);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (authFailed(res.status, body.error)) return;
      play("error");
      return finish({ kind: "declined", text: body.error ?? "Couldn't complete the sale." }, DECLINED_MS);
    }
    setOnline(true);
    const r = body as SaleResult & { photo: string | null; student: { first_name: string; last_name: string } | null };
    const first = r.student?.first_name ?? null;
    if (r.ok) {
      play("signIn");
      setBasket([]);
      finish({ kind: "approved", name: r.student ? `${r.student.first_name} ${r.student.last_name}` : "Paid", total: r.total_kobo, photo: r.photo, offline: false }, APPROVED_MS);
    } else {
      play("error");
      finish({ kind: "declined", text: declineText(r, first), name: first ?? undefined }, DECLINED_MS);
    }
    void flush();
  };
  const onCardRef = useRef(onCard);
  useEffect(() => { onCardRef.current = onCard; });

  // USB keyboard-style readers work at all times.
  useEffect(() => {
    const shouldHandle = createTapDebouncer(3000);
    const read = createWedgeReader((uid) => { if (shouldHandle(uid)) void onCardRef.current(uid); });
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (read(e.key, e.timeStamp)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Phone NFC: started once from a button (Chrome asks for permission on the first tap).
  const startScan = async () => {
    unlockAudio();
    setNfcError(null);
    await startNfcScan({ onUid: (uid) => void onCardRef.current(uid), onError: (k) => { if (k !== "read_failed") { setNfcError(k); setScanning(false); } }, debounceMs: 3000 });
    if (nfcSupported()) setScanning(true);
  };

  // Keep the screen awake while selling.
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const acquire = async () => { try { lock = (await nav.wakeLock?.request("screen")) ?? null; } catch { /* not supported */ } };
    void acquire();
    const onVis = () => { if (document.visibilityState === "visible") void acquire(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { document.removeEventListener("visibilitychange", onVis); void lock?.release().catch(() => {}); };
  }, []);

  if (fatal) return <Setup message={fatal} />;
  if (!data) {
    return (
      <main className="theme-light flex min-h-dvh items-center justify-center bg-[#03201e] p-6 text-center text-white">
        <p>{online ? "Loading the till…" : "No connection. The till needs the internet the first time it starts."}</p>
      </main>
    );
  }

  const total = basket.reduce((n, l) => n + l.product.price_kobo * l.qty, 0);
  const add = (p: TillProduct) => setBasket((b) => {
    const at = b.findIndex((l) => l.product.id === p.id);
    if (at < 0) return b.length >= 30 ? b : [...b, { product: p, qty: 1 }];
    return b.map((l, i) => (i === at ? { ...l, qty: Math.min(l.qty + 1, 20) } : l));
  });
  const change = (id: string, by: number) => setBasket((b) => b.map((l) => (l.product.id === id ? { ...l, qty: l.qty + by } : l)).filter((l) => l.qty > 0));

  if (screen.kind === "sales") return <SalesView token={token} onBack={() => setScreen({ kind: "sell" })} />;
  if (screen.kind === "approved") {
    return (
      <Full tone="green" onClick={() => setScreen({ kind: "sell" })}>
        {screen.photo
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={screen.photo} alt="" className="size-48 rounded-full border-4 border-white/80 object-cover shadow-xl" />
          : <span className="flex size-40 items-center justify-center rounded-full bg-white/15 text-6xl font-semibold">{screen.name.slice(0, 1)}</span>}
        <p className="mt-6 text-4xl font-semibold">{screen.name}</p>
        <p className="mt-2 text-5xl font-bold tabular-nums">{formatKobo(screen.total)}</p>
        <p className="mt-3 text-lg text-white/85">{screen.offline ? "Sold offline. It will be sent when the till is back online." : "Paid. Check the photo matches the child."}</p>
      </Full>
    );
  }
  if (screen.kind === "declined") {
    return (
      <Full tone="red" onClick={() => setScreen({ kind: "sell" })}>
        <XCircle className="size-24" aria-hidden />
        <p className="mt-6 text-4xl font-semibold">Not sold</p>
        <p className="mt-4 max-w-md text-xl text-white/90">{screen.text}</p>
        <p className="mt-8 text-sm text-white/70">Tap the screen to go back. The basket is kept.</p>
      </Full>
    );
  }
  if (screen.kind === "tap" || screen.kind === "busy") {
    return (
      <Full tone="brand">
        <Nfc className={cn("size-28", screen.kind === "tap" && "animate-pulse")} aria-hidden />
        <p className="mt-6 text-3xl font-semibold">{screen.kind === "busy" ? "Checking…" : "Tap the child's card"}</p>
        <p className="mt-2 text-5xl font-bold tabular-nums">{formatKobo(total)}</p>
        {!scanning && screen.kind === "tap" && !nfcSupported() && <p className="mt-4 text-white/80">Use the USB card reader.</p>}
        {screen.kind === "tap" && (
          <button onClick={() => setScreen({ kind: "sell" })} className="mt-10 h-12 rounded-full bg-white/15 px-8 text-lg font-medium">Cancel</button>
        )}
      </Full>
    );
  }

  const byCategory = new Map<string, TillProduct[]>();
  for (const p of data.products) byCategory.set(p.category, [...(byCategory.get(p.category) ?? []), p]);

  return (
    <main id="main" className="theme-light flex min-h-dvh flex-col bg-muted text-ink lg:flex-row">
      <section className="flex-1 overflow-y-auto p-4" aria-label="Items">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xl font-semibold">{data.vendor.name}</p>
            <p className="text-sm text-muted-foreground">{data.school.name} · {data.device.name}</p>
          </div>
          <div className="flex items-center gap-2 text-sm">
            {!online && <span className="flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-amber-900"><CloudOff className="size-4" aria-hidden /> Offline</span>}
            {queued > 0 && <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-900">{queued} waiting to send</span>}
            {!scanning && nfcSupported() && (
              <button onClick={() => void startScan()} className="flex items-center gap-1 rounded-full bg-brand px-4 py-2 font-medium text-white"><Nfc className="size-4" aria-hidden /> Start card reader</button>
            )}
            <button onClick={() => setScreen({ kind: "sales" })} className="rounded-full bg-muted px-4 py-2 font-medium">Sales</button>
            <button onClick={() => { if (confirm("Disconnect this till? You'll need a new token to set it up again.")) writeToken(null); }}
              className="rounded-full p-2 text-muted-foreground" aria-label="Disconnect till"><LogOut className="size-4" /></button>
          </div>
        </header>
        {nfcError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{NFC_ERROR_MESSAGES[nfcError]}</p>}
        {!data.vendor.open && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">This shop is closed in TapIn. Ask the school admin to open it.</p>}
        {data.products.length === 0 && <p className="rounded-lg bg-card p-6 text-center text-muted-foreground">No items yet. The school admin adds them under Tuck shop.</p>}
        {[...byCategory].map(([cat, items]) => (
          <div key={cat} className="mb-5">
            <h2 className="mb-2 text-sm font-medium text-muted-foreground">{isCategory(cat) ? CATEGORY_LABEL[cat] : cat}</h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
              {items.map((p) => {
                const inBasket = basket.find((l) => l.product.id === p.id)?.qty ?? 0;
                return (
                  <button key={p.id} onClick={() => add(p)}
                    className={cn("relative flex min-h-20 flex-col items-start justify-between rounded-xl bg-card p-3 text-left shadow-sm active:scale-[0.98]", inBasket > 0 && "ring-2 ring-brand")}>
                    <span className="font-medium leading-tight">{p.name}</span>
                    <span className="mt-2 tabular-nums text-muted-foreground">{formatKobo(p.price_kobo)}</span>
                    {inBasket > 0 && <span className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">{inBasket}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </section>

      <aside className="flex flex-col border-t border-border bg-card p-4 lg:w-96 lg:border-l lg:border-t-0" aria-label="Basket">
        <ul className="max-h-[30vh] flex-1 space-y-2 overflow-y-auto lg:max-h-none">
          {basket.map((l) => (
            <li key={l.product.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate">{l.product.name}</span>
              <span className="flex items-center gap-1">
                <button onClick={() => change(l.product.id, -1)} className="rounded-full bg-muted p-2" aria-label={`One less ${l.product.name}`}>{l.qty === 1 ? <Trash2 className="size-4" /> : <Minus className="size-4" />}</button>
                <span className="w-6 text-center tabular-nums">{l.qty}</span>
                <button onClick={() => change(l.product.id, 1)} disabled={l.qty >= 20} className="rounded-full bg-muted p-2" aria-label={`One more ${l.product.name}`}><Plus className="size-4" /></button>
              </span>
              <span className="w-20 text-right tabular-nums">{formatKobo(l.product.price_kobo * l.qty)}</span>
            </li>
          ))}
          {basket.length === 0 && <li className="py-4 text-center text-muted-foreground">Tap items to add them.</li>}
        </ul>
        <div className="mt-4 flex items-center justify-between text-2xl font-semibold"><span>Total</span><span className="tabular-nums">{formatKobo(total)}</span></div>
        <div className="mt-3 flex gap-2">
          {basket.length > 0 && <button onClick={() => setBasket([])} className="h-14 rounded-xl bg-muted px-4 font-medium">Clear</button>}
          <button onClick={() => { unlockAudio(); setScreen({ kind: "tap" }); }} disabled={basket.length === 0 || (!data.vendor.open && online)}
            className="h-14 flex-1 rounded-xl bg-brand text-lg font-semibold text-white disabled:opacity-40">
            Charge {total ? formatKobo(total) : ""}
          </button>
        </div>
      </aside>
    </main>
  );
}

function Full({ tone, children, onClick }: { tone: "green" | "red" | "brand"; children: React.ReactNode; onClick?: () => void }) {
  const bg = tone === "green" ? "bg-green-700" : tone === "red" ? "bg-red-700" : "bg-[#0F766E]";
  return (
    <main id="main" onClick={onClick} className={cn("theme-light flex min-h-dvh flex-col items-center justify-center p-6 text-center text-white", bg)}>
      {children}
    </main>
  );
}

type SalesData = {
  today: { count: number; total_kobo: number; refunds: number };
  owed_kobo: number;
  being_paid_kobo: number;
  refund_window_minutes: number;
  /** Server time of this answer: refund windows are measured on the server's clock. */
  now: string;
  sales: { id: string; total_kobo: number; status: string; sold_at: string; offline: boolean; this_till: boolean; first: string | null; items: string }[];
  payouts: { id: string; net_kobo: number; status: string; created_at: string; paid_at: string | null }[];
};

const PAYOUT_WORDS: Record<string, string> = { pending_approval: "waiting for the school", approved: "being paid", paid: "paid", failed: "failed", cancelled: "cancelled" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit" });

/** The vendor's own figures: today's sales, refunds within the window, what the shop is owed, payouts, statement. */
function SalesView({ token, onBack }: { token: string; onBack: () => void }) {
  const [data, setData] = useState<SalesData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await api("/api/pos/sales", token);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return setError(body.error ?? "Couldn't load the sales.");
      setError(null);
      setData(body as SalesData);
    } catch {
      setError("No connection. Sales show when the till is back online.");
    }
  };
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api("/api/pos/sales", token);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setError(body.error ?? "Couldn't load the sales.");
        else setData(body as SalesData);
      } catch {
        if (!cancelled) setError("No connection. Sales show when the till is back online.");
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const refund = async (id: string, amount: number) => {
    if (!confirm(`Refund ${formatKobo(amount)} to the child's wallet?`)) return;
    setBusy(id);
    try {
      const res = await api("/api/pos/refund", token, { method: "POST", body: JSON.stringify({ sale_id: id }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) alert(body.error ?? "Couldn't refund the sale.");
      await load();
    } catch {
      alert("No connection. Try the refund again when the till is online.");
    } finally {
      setBusy(null);
    }
  };

  const statement = async () => {
    setBusy("statement");
    try {
      const res = await api("/api/pos/statement", token);
      if (!res.ok) { alert((await res.json().catch(() => ({}))).error ?? "Couldn't download the statement."); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "statement.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      alert("No connection. Try again when the till is online.");
    } finally {
      setBusy(null);
    }
  };

  const windowMs = (data?.refund_window_minutes ?? 60) * 60_000;
  return (
    <main id="main" className="theme-light min-h-dvh bg-muted p-4 text-ink">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button onClick={onBack} className="flex items-center gap-2 rounded-full bg-card px-4 py-2 font-medium"><ArrowLeft className="size-4" aria-hidden /> Back to selling</button>
        <button onClick={() => void statement()} disabled={busy === "statement"} className="flex items-center gap-2 rounded-full bg-card px-4 py-2 font-medium disabled:opacity-50">
          <Download className="size-4" aria-hidden /> This week&apos;s statement
        </button>
      </header>
      {error && <p role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{error}</p>}
      {data && (
        <>
          <dl className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl bg-card p-3"><dt className="text-xs text-muted-foreground">Sales today</dt><dd className="text-2xl font-semibold tabular-nums">{data.today.count}</dd></div>
            <div className="rounded-xl bg-card p-3"><dt className="text-xs text-muted-foreground">Taken today</dt><dd className="text-2xl font-semibold tabular-nums">{formatKobo(data.today.total_kobo)}</dd></div>
            <div className="rounded-xl bg-card p-3"><dt className="text-xs text-muted-foreground">Owed to the shop</dt><dd className="text-2xl font-semibold tabular-nums">{formatKobo(data.owed_kobo)}</dd></div>
            <div className="rounded-xl bg-card p-3"><dt className="text-xs text-muted-foreground">Being paid out</dt><dd className="text-2xl font-semibold tabular-nums">{formatKobo(data.being_paid_kobo)}</dd></div>
          </dl>
          {data.payouts.length > 0 && (
            <ul className="mb-4 space-y-1 rounded-xl bg-card p-3 text-sm">
              {data.payouts.map((p) => (
                <li key={p.id} className="flex justify-between gap-2"><span>Payout {formatKobo(p.net_kobo)}</span><span className="text-muted-foreground">{PAYOUT_WORDS[p.status] ?? p.status}</span></li>
              ))}
            </ul>
          )}
          <p className="mb-2 text-sm text-muted-foreground">Refunds at the till are allowed for {data.refund_window_minutes} minutes after a sale. After that, the school office can refund.</p>
          <ul className="divide-y divide-border rounded-xl bg-card">
            {data.sales.length === 0 && <li className="p-4 text-center text-muted-foreground">No sales yet today.</li>}
            {data.sales.map((s) => {
              const canRefund = s.status === "approved" && s.this_till && Date.parse(data.now) - Date.parse(s.sold_at) < windowMs;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block font-medium">{s.first ?? "Unknown"} · {formatKobo(s.total_kobo)}</span>
                    <span className="text-xs text-muted-foreground">{time(s.sold_at)} · {s.items}{s.offline ? " · offline" : ""}{s.status === "refunded" ? " · refunded" : s.status === "unpaid" ? " · unpaid" : ""}</span>
                  </span>
                  {canRefund && (
                    <button onClick={() => void refund(s.id, s.total_kobo)} disabled={busy === s.id} className="rounded-full bg-muted px-4 py-2 text-sm font-medium disabled:opacity-50">
                      {busy === s.id ? "Refunding…" : "Refund"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </main>
  );
}
