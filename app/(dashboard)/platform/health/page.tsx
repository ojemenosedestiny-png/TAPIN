import type { Metadata } from "next";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";
import { BACKUP_BUCKET } from "@/lib/backup";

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
