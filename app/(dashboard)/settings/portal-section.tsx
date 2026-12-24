import { KeyRound, Unplug } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { friendlyTime } from "@/lib/time";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { PortalLinkForm, PortalResendButton, PortalSecret, PortalTestButton, type PortalLinkView } from "./portal-form";
import { removePortalLink, rotatePortalSecret } from "./portal-actions";
import { resendSince } from "@/lib/portal-link";
import { isPortalEvent, PORTAL_EVENT_LABEL } from "@/lib/portal-events";

type Delivery = { id: number; event: string | null; status: string; result: string | null; message: string | null; error: string | null; created_at: string; students: { first_name: string; last_name: string } | null };

const RESULT: Record<string, { label: string; tone: PillTone }> = {
  present: { label: "Marked present", tone: "green" },
  late: { label: "Marked late", tone: "amber" },
  already: { label: "Already marked", tone: "slate" },
  unknown_card: { label: "Card not linked in portal", tone: "red" },
  inactive: { label: "Not active in portal", tone: "red" },
  refused: { label: "Refused", tone: "red" },
  recorded: { label: "Recorded", tone: "green" },
  unknown_student: { label: "Not found in portal", tone: "red" },
};

/** Settings → School portal: sends arrivals (and, if chosen, departures, absences and pickups) to the school's own portal. */
export async function PortalSection({ tz }: { tz: string }) {
  const supabase = await createClient(); // RLS: admins of this school; the key column is not readable
  const [{ data: link, error }, { data: recent }] = await Promise.all([
    supabase.from("portal_links").select("url, key_tail, match_by, enabled, events, last_ok_at, last_error").maybeSingle(),
    supabase.from("portal_deliveries").select("id, event, status, result, message, error, created_at, students(first_name, last_name)").order("created_at", { ascending: false }).limit(12),
  ]);
  // Sends from the last week the portal turned down: they can go again once the portal is fixed.
  const { count: toResend } = await supabase.from("portal_deliveries").select("id", { count: "exact", head: true })
    .in("status", ["rejected", "failed"]).gte("created_at", resendSince());
  if (error && (error.code === "42P01" || error.code === "PGRST205")) return null; // before the migration
  const rows = (recent ?? []) as unknown as Delivery[];
  const waiting = rows.filter((r) => r.status === "pending").length;

  const state: { tone: PillTone; text: string } = !link ? { tone: "slate", text: "Not connected" }
    : !link.enabled ? { tone: "slate", text: "Paused" }
    : link.last_error ? { tone: "red", text: "Problem" }
    : link.last_ok_at ? { tone: "green", text: "Connected" }
    : { tone: "amber", text: "Not tested yet" };

  return (
    <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="portal">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="portal" className="text-lg font-semibold text-ink">School portal</h2>
        <StatusPill tone={state.tone}>{state.text}</StatusPill>
      </div>
      <p className="mb-5 mt-1 max-w-3xl text-sm text-muted-foreground">
        If your school has its own portal, TapIn can send it what happens at the gate, so parents see it there too: arrivals, and if you choose,
        departures, absences and pickups. Each goes within seconds; if the portal is down, TapIn keeps it and tries again.
      </p>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <PortalLinkForm link={link ? (link as PortalLinkView) : null} />

        <div className="space-y-4">
          {link && (
            <div className="space-y-3 rounded-xl border border-border p-4 text-sm">
              {link.last_error
                ? <p className="text-red-800"><strong>Last problem:</strong> {link.last_error}</p>
                : link.last_ok_at ? <p className="text-muted-foreground">Last reached the portal {friendlyTime(link.last_ok_at, tz)}, {new Date(link.last_ok_at).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: tz })}.</p>
                : <p className="text-muted-foreground">Press <strong className="text-ink">Test connection</strong> to check the address and key.</p>}
              {waiting > 0 && <p className="text-amber-900">{waiting} tap{waiting === 1 ? "" : "s"} waiting to be sent. TapIn retries automatically.</p>}
              {(toResend ?? 0) > 0 && (
                <div className="space-y-2 rounded-lg bg-muted/40 p-3">
                  <p className="text-muted-foreground">{toResend} send{toResend === 1 ? "" : "s"} from the last week {toResend === 1 ? "was" : "were"} turned down. Once the portal is fixed (for example, the cards are linked there), send {toResend === 1 ? "it" : "them"} again.</p>
                  <PortalResendButton count={toResend ?? 0} />
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <PortalTestButton />
                <ConfirmAction action={removePortalLink} fields={{}} title="Disconnect the school portal?"
                  description="TapIn deletes the saved key and stops sending sign-ins to the portal. Taps already sent stay in the portal."
                  confirmLabel="Disconnect" trigger={<Button variant="ghost"><Unplug className="size-4" aria-hidden /> Disconnect</Button>} />
              </div>
            </div>
          )}

          {link && (
            <div className="space-y-2 rounded-xl border border-border p-4 text-sm">
              <h3 className="flex items-center gap-2 font-semibold text-ink"><KeyRound className="size-4" aria-hidden /> Signing secret</h3>
              <p className="text-muted-foreground">TapIn signs everything it sends with this secret, so the portal can check it really came from TapIn. Paste it into the portal&apos;s settings.</p>
              <div className="flex flex-wrap items-start gap-2">
                <PortalSecret />
                <ConfirmAction action={rotatePortalSecret} fields={{}} title="Make a new signing secret?"
                  description="The old secret stops working at once. Until the portal has the new one, it may refuse what TapIn sends (TapIn keeps retrying)."
                  confirmLabel="Make a new secret" trigger={<Button variant="ghost" size="sm">Make a new secret</Button>} />
              </div>
            </div>
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">Latest sent</h3>
            {rows.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                Nothing sent yet. Sends appear here once the portal is connected and a student taps in.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border text-sm">
                {rows.map((r) => {
                  const name = r.students ? `${r.students.first_name} ${r.students.last_name}` : "A student";
                  const pill = r.status === "pending" ? { label: "Waiting", tone: "amber" as PillTone }
                    : r.status === "failed" ? { label: "Not sent", tone: "red" as PillTone }
                    : RESULT[r.result ?? ""] ?? { label: r.result ?? "Sent", tone: "teal" as PillTone };
                  return (
                    <li key={r.id} className="flex items-start justify-between gap-3 px-4 py-2.5">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{name}<span className="font-normal text-muted-foreground"> · {isPortalEvent(r.event) ? PORTAL_EVENT_LABEL[r.event] : PORTAL_EVENT_LABEL.arrival}</span></span>
                        <span className="block text-xs text-muted-foreground">
                          {friendlyTime(r.created_at, tz)}{r.status === "failed" || r.status === "pending" ? (r.error ? ` · ${r.error}` : "") : r.message ? ` · ${r.message}` : ""}
                        </span>
                      </span>
                      <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                    </li>
                  );
                })}
              </ul>
            )}
            {rows.some((r) => r.result === "unknown_card") && (
              <p className="mt-2 text-xs text-muted-foreground">
                &ldquo;Card not linked in portal&rdquo;: open the portal&apos;s <strong>Card tap-in → New cards</strong>, pick the child and press Link. Their next tap will mark them.
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
