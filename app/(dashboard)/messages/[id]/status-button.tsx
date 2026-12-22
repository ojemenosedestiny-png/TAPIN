"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setConversation } from "../actions";

export function StatusButton({ threadId, status }: { threadId: string; status: "open" | "closed" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const to = status === "open" ? "closed" : "open";
  return (
    <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => start(async () => {
      const r = await setConversation(threadId, to);
      if (r.errors) toast.error(r.errors._form ?? "Couldn't change it.");
      else { toast.success(r.ok ?? "Done."); router.refresh(); }
    })}>
      {to === "closed" ? <><Check className="size-4" aria-hidden /> Mark as done</> : <><RotateCcw className="size-4" aria-hidden /> Reopen</>}
    </Button>
  );
}
