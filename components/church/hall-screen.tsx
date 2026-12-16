"use client";

import { useEffect, useState } from "react";
import type { HallView } from "@/lib/church-reports";

/** How often to ask: quickly while a service is on, slowly the rest of the week. */
const LIVE_MS = 4_000, IDLE_MS = 30_000;

type Shown = { code: string; until: number };

/** A pickup code stays until its time is up, even if the internet drops: this screen counts for itself. */
export function HallScreen({ link }: { link: string }) {
  const [church, setChurch] = useState("");
  const [codes, setCodes] = useState<Shown[]>([]);
  const [problem, setProblem] = useState<"link" | "offline" | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    let failures = 0;
    const ask = async () => {
      let wait = LIVE_MS;
      try {
        const res = await fetch("/api/church/hall", { headers: { "x-hall": link }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
        if (over) return;
        if (res.status === 404) {
          setProblem("link"); setCodes([]);
          wait = IDLE_MS;
        } else if (!res.ok) throw new Error(String(res.status));
        else {
          const v = (await res.json()) as HallView;
          if (over) return;
          failures = 0;
          setProblem(null); setChurch(v.church);
          setCodes(v.codes.map((c) => ({ code: c.code, until: performance.now() + c.left * 1000 })));
          if (!v.live) wait = IDLE_MS;
        }
      } catch {
        if (++failures >= 3 && !over) setProblem("offline");
      }
      if (!over) timer = setTimeout(ask, wait);
    };
    void ask();
    const clear = setInterval(() => setCodes((now) => (now.some((c) => c.until <= performance.now()) ? now.filter((c) => c.until > performance.now()) : now)), 1_000);
    return () => { over = true; clearTimeout(timer); clearInterval(clear); };
  }, [link]);

  // A projector computer mustn't fall asleep mid-service.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const hold = () => { if (document.visibilityState === "visible") navigator.wakeLock?.request("screen").then((l) => { lock = l; }, () => undefined); };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => { document.removeEventListener("visibilitychange", hold); void lock?.release(); };
  }, []);

  const n = codes.length;
  const size = n === 1 ? "min(32vw,58vh)" : n === 2 ? "min(21vw,50vh)" : n <= 4 ? "min(19vw,30vh)" : "min(13vw,22vh)";
  return (
    <div className="flex min-h-dvh cursor-default select-none flex-col items-center justify-center px-[4vw] py-[6vh] text-center text-white" onDoubleClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)}>
      <div aria-live="assertive" className="w-full">
        {n > 0 && (
          <>
            <ul className="flex flex-wrap items-center justify-center gap-x-[5vw] gap-y-[2vh]">
              {codes.map((c) => <li key={c.code} className="font-mono font-bold leading-none tracking-tight" style={{ fontSize: size }}>{c.code}</li>)}
            </ul>
            <p className="mt-[5vh] text-[clamp(1.25rem,3.4vw,4rem)] font-medium">Please come to the children&apos;s church</p>
          </>
        )}
      </div>
      {n === 0 && problem === "link" && <p className="max-w-xl text-xl text-white/80">This link doesn&apos;t work any more. Open the new one from Settings, Hall screen.</p>}
      {n === 0 && problem !== "link" && church && <p className="text-[clamp(1rem,2vw,2rem)] text-white/50">{church}</p>}
      {problem === "offline" && <p role="status" className="fixed bottom-4 right-5 text-sm text-white/60">No internet. Trying again.</p>}
    </div>
  );
}
