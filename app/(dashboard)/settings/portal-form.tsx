"use client";

import { useActionState, useState } from "react";
import { Copy, Eye, PlugZap, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { PORTAL_EVENTS, PORTAL_EVENT_HINT, PORTAL_EVENT_LABEL, type PortalEvent } from "@/lib/portal-events";
import { resendPortalDeliveries, revealPortalSecret, savePortalLink, testPortalLink } from "./portal-actions";

export type PortalLinkView = { url: string; key_tail: string; match_by: "card" | "admission"; enabled: boolean; events: PortalEvent[] | null };

export function PortalLinkForm({ link }: { link: PortalLinkView | null }) {
  const [state, action, pending] = useActionState(savePortalLink, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const on = new Set<PortalEvent>(link?.events ?? ["arrival"]);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <Field name="url" label="Portal tap address" defaultValue={link?.url ?? ""} placeholder="https://yourschool.com/api/kiosk/tap"
        error={e.url} hint="From the portal's kiosk guide. The website address alone also works." autoComplete="off" spellCheck={false} />
      <Field name="api_key" label="Kiosk key" type="password" autoComplete="new-password" spellCheck={false}
        placeholder={link ? `Saved (ends …${link.key_tail}). Leave blank to keep it.` : "Paste the key from the portal (starts nwek_)"}
        error={e.api_key} hint="In the portal: Manage → Card tap-in → Add kiosk. Shown only once there." />
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-ink">Match children by</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {([
            ["card", "Card number", "The portal links each new card once (under New cards)."],
            ["admission", "Admission number", "Only if TapIn's admission numbers are the portal's student IDs."],
          ] as const).map(([value, title, hint]) => (
            <label key={value} className="flex cursor-pointer gap-3 rounded-xl border border-border p-3 text-sm has-[:checked]:border-brand has-[:checked]:bg-brand-light/40">
              <input type="radio" name="match_by" value={value} defaultChecked={(link?.match_by ?? "card") === value} className="mt-1 accent-brand" />
              <span><span className="block font-medium text-ink">{title}</span><span className="text-xs text-muted-foreground">{hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset aria-describedby={e.events ? "events-error" : undefined}>
        <legend className="mb-1.5 text-sm font-medium text-ink">What to send</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {PORTAL_EVENTS.map((ev) => (
            <label key={ev} className="flex cursor-pointer gap-3 rounded-xl border border-border p-3 text-sm has-[:checked]:border-brand has-[:checked]:bg-brand-light/40">
              <input type="checkbox" name="events" value={ev} defaultChecked={on.has(ev)} className="mt-1 size-4 accent-brand" />
              <span><span className="block font-medium text-ink">{PORTAL_EVENT_LABEL[ev]}</span><span className="text-xs text-muted-foreground">{PORTAL_EVENT_HINT[ev]}</span></span>
            </label>
          ))}
        </div>
        {e.events && <p id="events-error" className="mt-1.5 text-xs text-red-700">{e.events}</p>}
        <p className="mt-1.5 text-xs text-muted-foreground">Departures, absences and pickups go to the portal&apos;s event address (…/api/kiosk/event). The portal must support it first.</p>
      </fieldset>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="enabled" defaultChecked={link?.enabled ?? true} className="size-4 accent-brand" />
        Send to the portal
      </label>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : link ? "Save changes" : "Connect portal"}</Button>
    </form>
  );
}

export function PortalTestButton() {
  const [state, action, pending] = useActionState(testPortalLink, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-2">
      <Button type="submit" variant="outline" disabled={pending}><PlugZap className="size-4" aria-hidden /> {pending ? "Testing…" : "Test connection"}</Button>
      <FormError state={state} />
    </form>
  );
}

export function PortalResendButton({ count }: { count: number }) {
  const [state, action, pending] = useActionState(resendPortalDeliveries, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-2">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        <Send className="size-4" aria-hidden /> {pending ? "Sending…" : `Send ${count === 1 ? "it" : `these ${count}`} again`}
      </Button>
      <FormError state={state} />
    </form>
  );
}

/** Shows the signing secret once, for pasting into the portal. Nothing is kept in the page afterwards. */
export function PortalSecret() {
  const [state, action, pending] = useActionState(revealPortalSecret, {});
  const [copied, setCopied] = useState(false);
  const secret = (state.data as { secret?: string } | undefined)?.secret;
  return (
    <form action={action} className="space-y-2">
      <FormError state={state} />
      {secret ? (
        <div className="flex gap-2">
          <input readOnly value={secret} aria-label="Signing secret" onFocus={(ev) => ev.currentTarget.select()}
            className="min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-ink" />
          <Button type="button" variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(secret).then(() => setCopied(true))}>
            <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      ) : (
        <Button type="submit" variant="outline" size="sm" disabled={pending}><Eye className="size-4" aria-hidden /> {pending ? "Opening…" : "Show signing secret"}</Button>
      )}
    </form>
  );
}
