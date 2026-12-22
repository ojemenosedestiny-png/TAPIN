"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { selectClass } from "@/components/forms/field";
import { cn } from "@/lib/utils";

/** Switches the page's ?term= (keeps the other parameters). */
export function TermPicker({ terms, value, className }: { terms: { id: string; name: string }[]; value: string; className?: string }) {
  const router = useRouter(), path = usePathname(), sp = useSearchParams();
  if (terms.length < 2) return null;
  return (
    <label className={cn("flex items-center gap-2 text-sm text-muted-foreground print:hidden", className)}>
      Term
      <select className={cn(selectClass, "w-auto min-w-40")} value={value} onChange={(e) => {
        const q = new URLSearchParams(sp.toString());
        q.set("term", e.target.value);
        router.push(`${path}?${q.toString()}`);
      }}>
        {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
  );
}
