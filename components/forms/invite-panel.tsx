"use client";

import { Copy, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { Invite } from "@/lib/invites";

/** A personal set-up link, shown once, with a ready WhatsApp message for the person who pressed the button to send. */
export function InvitePanel({ invite, note = "They choose their own password with it." }: { invite: Pick<Invite, "link" | "name" | "phone" | "message">; note?: string }) {
  const copy = () => navigator.clipboard.writeText(invite.link).then(() => toast.success("Link copied."), () => toast.error("Could not copy. Select the link instead."));
  const to = invite.phone ? invite.phone.replace(/\D/g, "") : "";
  return (
    <div className="space-y-3 rounded-xl border border-brand/25 bg-brand-light/60 p-4">
      <div>
        <p className="text-sm font-semibold text-ink">Link for {invite.name}</p>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{note} It works once and lasts 7 days. Copy or send it now: it isn&apos;t shown again.</p>
      </div>
      <p className="break-all rounded-lg bg-card px-3 py-2 font-mono text-xs text-ink select-all">{invite.link}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm"><a href={`https://wa.me/${to}?text=${encodeURIComponent(invite.message)}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" aria-hidden /> Open in WhatsApp</a></Button>
        <Button type="button" size="sm" variant="outline" onClick={copy}><Copy className="size-4" aria-hidden /> Copy link</Button>
      </div>
    </div>
  );
}
