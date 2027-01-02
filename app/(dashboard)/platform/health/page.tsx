import type { Metadata } from "next";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";
import { BACKUP_BUCKET } from "@/lib/backup";
import { smsEnabled } from "@/lib/termii";
import { templateChecklist } from "@/lib/whatsapp-templates";
import { OwnerAlertsForm, type OwnerAlertSettings } from "./owner-alerts";
import { whatsappHealth, type ProblemRow } from "@/lib/whatsapp-problems";
import { setAppErrorStatus } from "./actions";

/** The newest nightly backup: when it finished, from its manifest. Null when none was found. */
async function lastBackup(): Promise<{ at: Date; hoursAgo: number; tables: number } | null> {
  const store = createAdminClient().storage.from(BACKUP_BUCKET);
  const { data: folders } = await store.list("", { limit: 100, sortBy: { column: "name", order: "desc" } });
  const day = (folders ?? []).map((f) => f.name).filter((n) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(n)).sort().reverse()[0];
  if (!day) return null;
  const { data } = await store.download(`${day}/manifest.json`);
  if (!data) return null; // started but not finished: treated as missing
  try {
    const m = JSON.parse(await data.text()) as { created_at: string; tables: Record<string, number> };
    const at = new Date(m.created_at);
    return { at, hoursAgo: (Date.now() - at.getTime()) / 3_600_000, tables: Object.keys(m.tables).length };
  } catch {
    return null;
  }
}

export const metadata: Metadata = { title: "System health" };

type Health = {
  db_bytes: number; max_connections: number; connections: number; active_connections: number;
  schools: number; students: number; taps_last_hour: number; taps_last_24h: number; peak_taps_per_minute: number;
  messages_queued: number; messages_failed_24h: number;
  tables: { name: string; rows: number; bytes: number }[];
};

/** Supabase plan sizes for the database, to show how full it is. Change PLAN_GB when the plan changes. */
const PLAN_GB = Number(process.env.SUPABASE_PLAN_DB_GB ?? 8);

const gb = (b: number) => b / 1024 ** 3;
const size = (b: number) => (b >= 1024 ** 3 ? `${gb(b).toFixed(2)} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const num = (n: number) => n.toLocaleString("en-NG");

/** Super admin: is the database keeping up? Size, connections, the morning rush and the message queue. */
export default async function HealthPage() {
  await requireArea("platform");
  const [{ data, error }, backup] = await Promise.all([createAdminClient().rpc("platform_health"), lastBackup().catch(() => null)]);
  if (error || !data) {
    return (
      <>
        <PageHeader title="System health" />
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">Couldn&apos;t read the database&apos;s health right now. Try again in a minute.</p>
      </>
    );
  }
  const h = data as Health;
  const usedPct = Math.round((gb(h.db_bytes) / PLAN_GB) * 100);
  const connPct = Math.round((h.connections / Math.max(1, h.max_connections)) * 100);
  const peakPerSec = h.peak_taps_per_minute / 60;

  // The backup runs every night (1:30 am UTC): over 26 hours old means last night's didn't happen.
  const backupHours = backup ? backup.hoursAgo : null;
  const cards: { label: string; value: string; note: string; level: "ok" | "watch" | "act" }[] = [
    {
      label: "Database size", value: size(h.db_bytes), note: `${usedPct}% of ${PLAN_GB} GB on your plan`,
      level: usedPct >= 85 ? "act" : usedPct >= 65 ? "watch" : "ok",
    },
    {
      label: "Connections", value: `${h.connections} / ${h.max_connections}`, note: `${h.active_connections} busy right now`,
      level: connPct >= 85 ? "act" : connPct >= 65 ? "watch" : "ok",
    },
    {
      label: "Busiest minute (24 h)", value: `${num(h.peak_taps_per_minute)} taps`, note: `≈ ${peakPerSec.toFixed(1)} a second · ${num(h.taps_last_24h)} taps in 24 h`,
      level: peakPerSec >= 60 ? "watch" : "ok",
    },
    {
      label: "Messages waiting", value: num(h.messages_queued), note: `${num(h.messages_failed_24h)} failed in the last 24 h`,
      level: h.messages_queued > 2000 || h.messages_failed_24h > 200 ? "act" : h.messages_queued > 300 || h.messages_failed_24h > 20 ? "watch" : "ok",
    },
    {
      label: "Last backup",
      value: backup ? backup.at.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }) : "None found",
      note: backup ? `${Math.round(backupHours!)} hours ago · ${backup.tables} tables` : "The nightly backup hasn't saved anything yet",
      level: backupHours === null || backupHours > 50 ? "act" : backupHours > 26 ? "watch" : "ok",
    },
  ];
  const tone = { ok: "border-border", watch: "border-amber-300 bg-amber-50/40", act: "border-red-300 bg-red-50/50" } as const;
  const dot = { ok: "bg-green-500", watch: "bg-amber-500", act: "bg-red-500" } as const;
  const word = { ok: "Fine", watch: "Keep an eye on it", act: "Act now" } as const;

  return (
    <>
      <PageHeader title="System health" description={`${num(h.schools)} schools · ${num(h.students)} active students · taps in the last hour: ${num(h.taps_last_hour)}`} />

      <WhatsAppStatus />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {cards.map((c) => (
          <div key={c.label} className={cn("surface rounded-xl border p-5", tone[c.level])}>
            <p className="text-sm text-muted-foreground">{c.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{c.value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{c.note}</p>
            <p className="mt-3 flex items-center gap-2 text-xs font-medium text-ink"><span className={cn("size-2 rounded-full", dot[c.level])} aria-hidden />{word[c.level]}</p>
          </div>
        ))}
      </div>

      <OwnerAlerts />

      <AppErrors />
      <AgentJobs />

      <WhatsAppChecklist />

      <section className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
        <div className="surface rounded-xl p-5">
          <h2 className="text-base font-semibold text-ink">Largest tables</h2>
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr><th className="py-2 pr-3 font-medium">Table</th><th className="py-2 pr-3 text-right font-medium">Rows</th><th className="py-2 text-right font-medium">Size</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {h.tables.map((t) => (
                <tr key={t.name}>
                  <td className="py-2 pr-3 font-mono text-xs text-ink">{t.name}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{num(t.rows)}</td>
                  <td className="py-2 text-right tabular-nums">{size(t.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-muted-foreground">Card taps are kept 13 months and message logs 6 months; older ones are cleared every night at 2:47 am. Attendance is kept.</p>
        </div>

        <div className="surface rounded-xl p-5 text-sm text-ink">
          <h2 className="text-base font-semibold">When to upgrade</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-muted-foreground">
            <li><strong className="text-ink">Database over 85% full:</strong> Supabase → Organization → Billing (more space), or check the largest tables above.</li>
            <li><strong className="text-ink">Connections over 85%, or mornings feel slow:</strong> Supabase → Project Settings → Compute and Disk → one size up (Micro → Small → Medium → Large). Do it after school hours: the database restarts for a minute or two.</li>
            <li><strong className="text-ink">Messages piling up:</strong> check WhatsApp (Meta) and the Alerts page for errors.</li>
            <li>Busy minutes of 60+ taps a second are normal at 100+ schools; watch CPU in Supabase → Reports → Database while it happens.</li>
          </ul>
        </div>
      </section>
    </>
  );
}

/** Which messages go out on WhatsApp, and with which template. Nothing goes by SMS unless SMS_ENABLED=1. */
function WhatsAppChecklist() {
  const c = templateChecklist();
  const groups = [...new Set(c.kinds.map((k) => k.group))];
  const missing = c.kinds.filter((k) => k.status === "missing").length;
  const pill = { own: "bg-emerald-100 text-emerald-900", notice: "bg-sky-100 text-sky-900", missing: "bg-red-100 text-red-800" } as const;
  const said = { own: "Own template", notice: "General notice", missing: "Not sent" } as const;
  return (
    <section className="surface mt-8 rounded-xl p-5" aria-labelledby="wa-h">
      <h2 id="wa-h" className="text-base font-semibold text-ink">WhatsApp messages</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {c.metaReady ? "Meta WhatsApp is connected." : "Meta WhatsApp isn't connected: add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in Vercel."}{" "}
        {smsEnabled() ? "SMS is also on (SMS_ENABLED=1)." : "SMS is off: every message goes by WhatsApp."}
      </p>
      <ul className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <li className={cn("rounded-lg border px-4 py-3", c.notice ? "border-border" : "border-red-300 bg-red-50/50")}>
          <p className="font-medium text-ink">General notice: {c.notice ?? "not set"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Carries every message that has no template of its own. Vercel: WHATSAPP_TEMPLATE_NOTICE = tapin_notice:2</p>
        </li>
        <li className={cn("rounded-lg border px-4 py-3", c.otp ? "border-border" : "border-red-300 bg-red-50/50")}>
          <p className="font-medium text-ink">Sign-in codes: {c.otp ?? "not set"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Without it, nobody can sign in with their phone number. Vercel: WHATSAPP_TEMPLATE_OTP</p>
        </li>
      </ul>
      <p className="mt-4 text-sm text-ink">{missing === 0 ? "Every kind of message can be sent." : `${missing} kinds of message can't be sent until the general notice template is set.`}</p>
      <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-4 lg:grid-cols-2">
        {groups.map((g) => (
          <div key={g}>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g}</h3>
            <ul className="mt-1 divide-y divide-border">
              {c.kinds.filter((k) => k.group === g).map((k) => (
                <li key={k.type} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <span className="min-w-0 text-ink">{k.label}<span className="ml-2 font-mono text-[11px] text-muted-foreground">{k.template ?? k.type}</span></span>
                  <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", pill[k.status])}>{said[k.status]}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

type IncidentRow = { id: number; kind: string; summary: string; opened_at: string; resolved_at: string | null; sent_at: string | null; last_error: string | null };

/** Kiosk problems sent to the owner's own WhatsApp: the number, and the latest problems. */
async function OwnerAlerts() {
  const db = createAdminClient();
  const [{ data: settings, error }, { data: incidents }] = await Promise.all([
    db.from("owner_alert_settings").select("phone, enabled, daily_report").eq("id", true).maybeSingle(),
    db.from("owner_incidents").select("id, kind, summary, opened_at, resolved_at, sent_at, last_error").order("opened_at", { ascending: false }).limit(15),
  ]);
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  return (
    <section className="surface mt-8 rounded-xl p-5" aria-labelledby="owner-h">
      <h2 id="owner-h" className="text-base font-semibold text-ink">Alerts to your WhatsApp</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Checked every 2 minutes. You get a message when a kiosk goes offline in school or church hours, hasn&apos;t come on by opening time,
        when WhatsApp messages keep failing or the nightly backup is missed, and again when it&apos;s fixed. No children&apos;s names are sent.
      </p>
      {error ? (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">Run the owner alerts database update (supabase db push) to turn this on.</p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.2fr]">
          <OwnerAlertsForm settings={(settings ?? { phone: null, enabled: true, daily_report: true }) as OwnerAlertSettings} />
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Latest problems</h3>
            {(incidents ?? []).length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="mt-1 divide-y divide-border">
                {((incidents ?? []) as IncidentRow[]).map((i) => (
                  <li key={i.id} className="py-2 text-sm">
                    <p className="text-ink">{i.summary.replace(/^⚠️ /, "")}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {when(i.opened_at)} · {i.resolved_at ? `fixed ${when(i.resolved_at)}` : <span className="font-medium text-red-700">still open</span>}
                      {!i.sent_at && i.last_error ? <> · <span className="text-red-700">not sent: {i.last_error}</span></> : null}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

type AppErrorRow = { id: number; ref: string; source: string; route: string; message: string; count: number; first_seen: string; last_seen: string; status: string };

/** Server errors TapIn caught itself: pages, API routes, server actions and background jobs. */
async function AppErrors() {
  const { data, error } = await createAdminClient().from("app_errors")
    .select("id, ref, source, route, message, count, first_seen, last_seen, status").order("last_seen", { ascending: false }).limit(25);
  if (error) return null; // database not updated yet
  const rows = (data ?? []) as AppErrorRow[];
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  const pill = { open: "bg-red-100 text-red-800", ignored: "bg-muted text-muted-foreground", fixed: "bg-emerald-100 text-emerald-900" } as const;
  const act = (id: number, status: string, label: string) => (
    <form action={setAppErrorStatus}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="status" value={status} />
      <button type="submit" className="text-xs font-medium text-brand hover:underline">{label}</button>
    </form>
  );
  return (
    <section className="surface mt-8 rounded-xl p-5" aria-labelledby="errors-h">
      <h2 id="errors-h" className="text-base font-semibold text-ink">Errors</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Server errors TapIn caught itself, grouped (the same error with different numbers counts once). A new one is sent to your WhatsApp;
        one still happening is sent again after 6 hours. <strong className="text-ink">Ignore</strong> stops the messages; <strong className="text-ink">Mark fixed</strong> reopens it if it comes back.
      </p>
      {rows.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">No errors recorded.</p> : (
        <ul className="mt-3 divide-y divide-border">
          {rows.map((e) => (
            <li key={e.id} className="flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <p className="text-ink"><span className="font-mono text-xs font-semibold">{e.ref}</span> · <span className="font-mono text-xs text-muted-foreground">{e.route}</span></p>
                <p className="mt-0.5 break-words text-ink">{e.message}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{e.count} time{e.count === 1 ? "" : "s"} · first {when(e.first_seen)} · last {when(e.last_seen)} · {e.source}</p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", pill[e.status as keyof typeof pill] ?? pill.open)}>{e.status}</span>
                {e.status === "open" ? <>{act(e.id, "fixed", "Mark fixed")}{act(e.id, "ignored", "Ignore")}</> : act(e.id, "open", "Reopen")}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type AgentJobRow = { id: number; error_ref: string; status: string; pr_url: string | null; pr_number: number | null; summary: string | null; failure: string | null; touches_money: boolean | null; requested_at: string };

/** The Claude fixes started from WhatsApp ("FIX E1A2B3"), newest first. */
async function AgentJobs() {
  const { data, error } = await createAdminClient().from("agent_jobs")
    .select("id, error_ref, status, pr_url, pr_number, summary, failure, touches_money, requested_at").order("id", { ascending: false }).limit(10);
  if (error) return null; // database not updated yet
  const rows = (data ?? []) as AgentJobRow[];
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  const pill: Record<string, string> = {
    requested: "bg-amber-100 text-amber-900", running: "bg-amber-100 text-amber-900", ready: "bg-sky-100 text-sky-900",
    shipped: "bg-emerald-100 text-emerald-900", failed: "bg-red-100 text-red-800", undone: "bg-muted text-muted-foreground", expired: "bg-muted text-muted-foreground",
  };
  return (
    <section className="surface mt-8 rounded-xl p-5" aria-labelledby="fixes-h">
      <h2 id="fixes-h" className="text-base font-semibold text-ink">Claude fixes</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Reply <strong className="text-ink">FIX</strong> and an error&apos;s code on WhatsApp and Claude writes a fix on GitHub, runs the checks and opens a pull request.
        Reply <strong className="text-ink">SHIP</strong> and the code in the fix message to put it live once the checks pass, or <strong className="text-ink">UNDO</strong> within 24 hours to take it back. Fixes to money code are only merged from the laptop.
      </p>
      {rows.length === 0 ? <p className="mt-4 text-sm text-muted-foreground">No fixes yet.</p> : (
        <ul className="mt-3 divide-y divide-border">
          {rows.map((j) => (
            <li key={j.id} className="flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <p className="text-ink">
                  <span className="font-mono text-xs font-semibold">{j.error_ref}</span> · <span className="text-xs text-muted-foreground">{when(j.requested_at)}</span>
                  {j.touches_money ? <span className="text-xs text-muted-foreground"> · money code</span> : null}
                </p>
                {j.summary || j.failure ? <p className="mt-0.5 break-words text-ink">{j.summary ?? j.failure}</p> : null}
                {j.pr_url ? <a href={j.pr_url} target="_blank" rel="noreferrer" className="mt-0.5 inline-block text-xs font-medium text-brand hover:underline">Pull request #{j.pr_number}</a> : null}
              </div>
              <span className={cn("shrink-0 self-start rounded-full px-2 py-0.5 text-[11px] font-medium", pill[j.status] ?? pill.expired)}>{j.status}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Is WhatsApp delivering? What Meta said when it wouldn't (an unpaid bill, an expired token…) and what to do. */
async function WhatsAppStatus() {
  const { data, error } = await createAdminClient().from("whatsapp_problems").select("code, title, details, link, count, first_seen, last_seen, alerted_at");
  if (error) return null; // database not updated yet
  const health = whatsappHealth((data ?? []) as ProblemRow[], new Date());
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
  const box = {
    blocked: "border-red-300 bg-red-50", warning: "border-amber-300 bg-amber-50", ok: "border-emerald-200 bg-emerald-50", unknown: "border-border bg-muted/40",
  }[health.state];
  const heading = {
    blocked: "WhatsApp isn't delivering messages",
    warning: "WhatsApp couldn't deliver some messages",
    ok: "WhatsApp is delivering",
    unknown: "WhatsApp: no delivery reports yet",
  }[health.state];
  return (
    <section className={cn("mt-6 rounded-xl border p-5", box)} aria-labelledby="wa-status-h" role={health.state === "blocked" ? "alert" : undefined}>
      <h2 id="wa-status-h" className="text-base font-semibold text-ink">{heading}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {health.lastDelivered ? <>Last message delivered {when(health.lastDelivered)}.</> : <>Delivery reports appear here once WhatsApp sends them.</>}
        {health.state === "blocked" ? " Parents' alerts and sign-in codes are not arriving until this is fixed." : null}
      </p>
      {health.problems.length > 0 && (
        <ul className="mt-4 space-y-4">
          {health.problems.map((p) => {
            const link = p.link ?? p.fallbackLink;
            return (
              <li key={p.code} className="rounded-lg border border-border bg-background p-4 text-sm">
                <p className="font-semibold text-ink">{p.headline} <span className="font-mono text-xs font-normal text-muted-foreground">#{p.code}</span></p>
                <p className="mt-0.5 text-xs text-muted-foreground">Since {when(p.first_seen)} · {p.count} message{p.count === 1 ? "" : "s"} not delivered · last {when(p.last_seen)}</p>
                <p className="mt-2 text-ink"><strong>What to do:</strong> {p.whatToDo}</p>
                {p.details ? <p className="mt-1 text-xs text-muted-foreground">Meta says: {p.title}. {p.details}</p> : <p className="mt-1 text-xs text-muted-foreground">Meta says: {p.title}.</p>}
                {link ? (
                  <a href={link} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">
                    {p.link && p.code === "131042" ? "Open WhatsApp billing" : (p.linkLabel ?? "Open in Meta")}
                  </a>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
