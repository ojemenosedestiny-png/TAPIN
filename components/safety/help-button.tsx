"use client";

import { useState } from "react";
import { newClientId } from "@/lib/offline-queue";
import { HELP_WORDS, HELP_WORD_LABEL, type HelpWord } from "@/lib/safety";
import { cn } from "@/lib/utils";

/**
 * The silent "I need to talk" option under a child's normal tap screen. Pressing it sends the request at once (so
 * it's never lost if the screen moves on); the child can then add one word. Afterwards it simply disappears, so to
 * anyone watching it looks like an ordinary tap.
 */
export function HelpButton({ send, onDark = true }: { send: (word: HelpWord | null, clientId: string) => Promise<void>; onDark?: boolean }) {
  const [step, setStep] = useState<"button" | "words" | "done">("button");
  const [clientId] = useState(() => newClientId());
  if (step === "done") return null;
  const quiet = onDark ? "border-white/30 text-white/80 hover:bg-white/10" : "border-border text-muted-foreground hover:bg-muted";
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  if (step === "button") {
    return (
      <span onClick={stop} className="mt-6 inline-block">
        <button type="button" onClick={() => { setStep("words"); void send(null, clientId); }}
          className={cn("rounded-full border px-4 py-1.5 text-sm", quiet)}>
          I need to talk
        </button>
      </span>
    );
  }
  return (
    <span onClick={stop} className="mt-6 flex max-w-xl flex-wrap justify-center gap-2" role="group" aria-label="Choose one, if you like">
      {HELP_WORDS.map((w) => (
        <button key={w} type="button" onClick={() => { setStep("done"); void send(w, clientId); }} className={cn("rounded-full border px-4 py-1.5 text-sm", quiet)}>
          {HELP_WORD_LABEL[w]}
        </button>
      ))}
      <button type="button" onClick={() => setStep("done")} className={cn("rounded-full border px-4 py-1.5 text-sm", quiet)}>OK</button>
    </span>
  );
}
