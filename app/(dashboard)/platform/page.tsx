import { schoolAddress } from "@/lib/school-site";
import type { Metadata } from "next";
import { Building2 } from "lucide-react";
import { requireArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { Button } from "@/components/ui/button";
import { DemoHandledButton } from "./forms";
import { loadSchoolStates } from "./load";
import { planLabel, isPlan, type Plan } from "@/lib/plans";
import { formatNgPhone } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { BACKUP_BUCKET, backupIsStale } from "@/lib/backup";
import { DatabaseBackup, Plus, ShoppingCart } from "lucide-react";
import { subscriptionStatus } from "@/lib/subscriptions";
import Link from "next/link";

export const metadata: Metadata = { title: "Schools" };

export default async function PlatformPage() {
  await requireArea("platform");
  const supabase = await createClient(); // RLS: super admin can read schools, users and devices — not students

  const [{ data: schools }, { data: users }, { data: devices }, { data: demos }, { data: plans }, { data: subs }, { data: more }] = await Promise.all([
    supabase.from("schools").select("id, name, kind, timezone, resumption_time, absence_cutoff_time, closing_time, sms_sender_name, created_at").order("name"),
    supabase.from("school_members").select("school_id, role"),
    supabase.from("devices").select("school_id, last_seen, revoked_at"),
    supabase.from("demo_requests").select("id, name, school, phone, pupils, kind, created_at, handled_at").order("created_at", { ascending: false }).limit(50),
    supabase.from("schools").select("id, plan"), // separate, so a database without plans still lists schools
    supabase.from("subscriptions").select("school_id, renews_on, suspended"),
    createAdminClient().from("schools").select("*"), // address and status, which a database not updated yet doesn't have
  ]);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const subStatus = new Map(((subs ?? []) as { school_id: string; renews_on: string; suspended: boolean }[]).map((x) => [x.school_id, subscriptionStatus(x.renews_on, x.suspended, today)]));
  const planOf = new Map(((plans ?? []) as { id: string; plan: string }[]).map((p) => [p.id, p.plan]));
  const planOfSchool = (id: string): Plan => { const p = planOf.get(id); return isPlan(p) ? p : "standard"; };

  const list = schools ?? [];
  const extra = new Map((more ?? []).map((m) => [m.id as string, m as { slug?: string | null; status?: string }]));
  const states = await loadSchoolStates(list.map((s) => ({ id: s.id, kind: s.kind, plan: planOfSchool(s.id) })));
  const count = (schoolId: string, role: string) => (users ?? []).filter((u) => u.school_id === schoolId && u.role === role).length;
  const deviceCount = (schoolId: string) => (devices ?? []).filter((d) => d.school_id === schoolId && !d.revoked_at).length;

  return (
    <>
      <PageHeader title="Schools" description="Every school, organisation and church on TapIn.">
        <Button asChild><Link href="/platform/new"><Plus className="size-4" aria-hidden /> New school</Link></Button>
      </PageHeader>
      <BackupStatus />
      <OpenOrders />

      {list.length === 0 ? (
        <EmptyState
          icon={<Building2 className="size-7" aria-hidden />}
          title="No schools yet"
          body="Add the first one and send its Director a link to sign in."
        />
      ) : (
        <div className="overflow-x-auto surface rounded-xl">
          <table className="w-full min-w-[760px] text-sm tabular-nums">
            <thead className="bg-muted/60 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">School</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                <th scope="col" className="px-4 py-3 font-medium">Package</th>
                <th scope="col" className="px-4 py-3 font-medium">On now</th>
                <th scope="col" className="px-4 py-3 font-medium">Team</th>
                <th scope="col" className="px-4 py-3 font-medium">Kiosks</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => {
                const more = extra.get(s.id);
                const state = states.get(s.id);
                const on = (s.kind === "school" && state?.modules.length ? state.modules.filter((m) => m.built) : (state?.features ?? [])).filter((m) => m.on).map((m) => m.name);
                const sub = subStatus.get(s.id);
                const admins = count(s.id, "school_admin") + count(s.id, "director");
                const teachers = count(s.id, "teacher");
                return (
                  <tr key={s.id} className="border-t border-border align-top hover:bg-muted/40">
                    <td className="px-4 py-3 font-medium text-ink">
                      <Link href={`/platform/schools/${s.id}`} className="text-brand underline-offset-4 hover:underline">{s.name}</Link>
                      <span className="block text-xs font-normal text-muted-foreground">{[s.kind === "church" ? "Church" : s.kind === "organisation" ? "Organisation" : null, more?.slug ? schoolAddress(more.slug) : null].filter(Boolean).join(" · ")}</span>
                    </td>
                    <td className="px-4 py-3">
                      {more?.status === "suspended" ? <StatusPill tone="red">Suspended</StatusPill>
                        : sub === "overdue" ? <Link href="/platform/subscriptions"><StatusPill tone="amber">Payment overdue</StatusPill></Link>
                        : sub === "due" ? <Link href="/platform/subscriptions"><StatusPill tone="teal">Renews soon</StatusPill></Link>
                        : <StatusPill tone="green">Active</StatusPill>}
                    </td>
                    <td className="px-4 py-3 text-ink">{planLabel(planOfSchool(s.id), s.kind)}</td>
                    <td className="max-w-72 px-4 py-3 text-xs leading-5 text-muted-foreground"><span className="text-sm text-ink">{on.length}</span> {on.join(", ")}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{admins} {admins === 1 ? "admin" : "admins"}{teachers > 0 && `, ${teachers} ${teachers === 1 ? "teacher" : "teachers"}`}</td>
                    <td className="px-4 py-3">{deviceCount(s.id)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <section className="mt-10" aria-labelledby="demos">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 id="demos" className="font-heading text-lg font-semibold text-ink">Demo requests</h2>
          <p className="text-xs text-muted-foreground">From the &ldquo;Book a demo&rdquo; slip on the home page</p>
        </div>
        {(demos ?? []).length === 0 ? (
          <p className="surface rounded-xl px-4 py-6 text-center text-sm text-muted-foreground">No requests yet. They appear here as soon as a school sends the slip.</p>
        ) : (
          <div className="surface overflow-x-auto rounded-xl">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-normal">School</th>
                  <th scope="col" className="px-4 py-3 font-normal">Contact</th>
                  <th scope="col" className="px-4 py-3 text-right font-normal">Size</th>
                  <th scope="col" className="px-4 py-3 font-normal">Received</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Status</span></th>
                </tr>
              </thead>
              <tbody>
                {(demos ?? []).map((d) => (
                  <tr key={d.id} className={`border-t border-border ${d.handled_at ? "text-muted-foreground" : ""}`}>
                    <td className="px-4 py-3 font-medium text-ink">{d.school}{d.kind === "organisation" && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-900">Office</span>}</td>
                    <td className="px-4 py-3">
                      {d.name}
                      <span className="block text-xs">
                        <a href={`tel:${d.phone}`} className="text-brand hover:underline">{formatNgPhone(d.phone)}</a>
                        {" · "}
                        <a href={`https://wa.me/${d.phone.replace("+", "")}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">WhatsApp</a>
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{d.pupils ? `${d.pupils} ${d.kind === "organisation" ? "staff" : "pupils"}` : "—"}</td>
                    <td className="px-4 py-3 tabular-nums">{new Date(d.created_at).toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })}</td>
                    <td className="px-4 py-3 text-right">
                      {d.handled_at && <span className="mr-2 text-xs">Called</span>}
                      <DemoHandledButton id={d.id} handled={!!d.handled_at} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

/** Platform health: when the last nightly backup ran. */
async function BackupStatus() {
  const { data } = await createAdminClient().storage.from(BACKUP_BUCKET).list("", { limit: 100, sortBy: { column: "name", order: "desc" } });
  const days = (data ?? []).map((f) => f.name).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse();
  const latest = days[0];
  const stale = backupIsStale(latest);
  return (
    <p className={`mb-6 flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${stale ? "border-amber-200 bg-amber-50 text-amber-950" : "border-border bg-card text-ink"}`} role="status">
      <DatabaseBackup className="size-4 shrink-0" aria-hidden />
      {latest
        ? <>Last nightly backup: <strong className="font-semibold tabular-nums">{latest}</strong> · {days.length} kept{stale ? " — older than 2 days, check the scheduled job." : ""}</>
        : <>No backup yet. The first runs tonight at 01:30 UTC once this version is deployed.</>}
    </p>
  );
}

/** Schools' card and kiosk orders that need TapIn: waiting for payment, or paid and waiting for delivery. */
async function OpenOrders() {
  const db = createAdminClient();
  const [{ count: unpaid }, { count: toDeliver }] = await Promise.all([
    db.from("school_orders").select("id", { count: "exact", head: true }).eq("status", "awaiting_payment"),
    db.from("school_orders").select("id", { count: "exact", head: true }).eq("status", "paid"),
  ]);
  if (!unpaid && !toDeliver) return null;
  const parts = [unpaid ? `${unpaid} waiting for payment` : null, toDeliver ? `${toDeliver} paid, to deliver` : null].filter(Boolean).join(" · ");
  return (
    <p className="-mt-3 mb-6 flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm text-ink" role="status">
      <ShoppingCart className="size-4 shrink-0" aria-hidden />
      Card and kiosk orders: {parts}. <Link href="/platform/billing" className="font-medium text-brand hover:underline">Open Billing</Link>
    </p>
  );
}
