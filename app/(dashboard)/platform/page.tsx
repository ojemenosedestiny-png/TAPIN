import { BrandingDialog, type BrandingRow } from "./branding";
import { schoolAddress } from "@/lib/school-site";
import type { Metadata } from "next";
import { Building2 } from "lucide-react";
import { requireArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { CreateSchoolForm, CreateUserForm, DeleteSchoolButton, DemoHandledButton, EditSchoolDialog, SchoolFeaturesDialog, SchoolModulesDialog, type SchoolFeatureRow, type SchoolModuleRow } from "./forms";
import { FEATURE_LABEL, FEATURE_PLAN, planLabel, accessFor, featureForKind, isFeature, isPlan, type Feature, type Plan } from "@/lib/plans";
import { formatNgPhone } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { BACKUP_BUCKET, backupIsStale } from "@/lib/backup";
import { DatabaseBackup, ShoppingCart } from "lucide-react";
import { subscriptionStatus } from "@/lib/subscriptions";
import Link from "next/link";

export const metadata: Metadata = { title: "Schools" };

export default async function PlatformPage() {
  await requireArea("platform");
  const supabase = await createClient(); // RLS: super admin can read schools, users and devices — not students

  const [{ data: schools }, { data: users }, { data: devices }, { data: demos }, { data: plans }, { data: subs }] = await Promise.all([
    supabase.from("schools").select("id, name, kind, timezone, resumption_time, absence_cutoff_time, closing_time, sms_sender_name, created_at").order("name"),
    supabase.from("school_members").select("school_id, role"),
    supabase.from("devices").select("school_id, last_seen, revoked_at"),
    supabase.from("demo_requests").select("id, name, school, phone, pupils, kind, created_at, handled_at").order("created_at", { ascending: false }).limit(50),
    supabase.from("schools").select("id, plan"), // separate, so a database without plans still lists schools
    supabase.from("subscriptions").select("school_id, renews_on, suspended"),
  ]);
  // The feature catalogue and each school's exceptions (read with the service role: platform page only).
  const admin = createAdminClient();
  const [{ data: catalogue }, { data: overrides }, { data: moduleList }, { data: switches }, { data: looks }, access] = await Promise.all([
    admin.from("features").select("*").order("sort"),
    admin.from("school_features").select("school_id, feature, enabled"),
    admin.from("modules").select("key, name, description, package, addon_in, built").order("sort"),
    admin.from("school_modules").select("school_id, module, enabled, starts_on, ends_on"),
    admin.from("schools").select("id, slug, motto, primary_color, accent_color, address, phone, email"), // separate, as with plan above
    // What each school has right now, worked out by the database (package, switches and dates).
    Promise.all((schools ?? []).filter((s) => s.kind === "school").map(async (s) => {
      const { data } = await admin.rpc("school_access", { p_school: s.id });
      return [s.id as string, data as { features?: Record<string, boolean>; modules?: Record<string, boolean> } | null] as const;
    })).then((rows) => new Map(rows)),
  ]);
  const featureRows = ((catalogue ?? []) as { key: string; name: string; package: string; status: string }[])
    .filter((f) => isFeature(f.key) && isPlan(f.package)) as { key: Feature; name: string; package: Plan; status: "live" | "coming_soon" }[];
  const featurePlan = Object.fromEntries(featureRows.map((f) => [f.key, f.package])) as Record<Feature, Plan>;
  const featuresFor = (schoolId: string, plan: Plan, kind: string): SchoolFeatureRow[] => {
    const mine = new Map(((overrides ?? []) as { school_id: string; feature: string; enabled: boolean }[]).filter((o) => o.school_id === schoolId).map((o) => [o.feature, o.enabled]));
    const access = accessFor(plan, Object.fromEntries(mine) as Partial<Record<Feature, boolean>>, { ...FEATURE_PLAN, ...featurePlan });
    return featureRows.filter((f) => featureForKind(f.key, kind)).map((f) => ({ key: f.key, name: f.name || FEATURE_LABEL[f.key], package: f.package, status: f.status, override: mine.has(f.key) ? mine.get(f.key)! : null, on: access.features[f.key] }));
  };
  const moduleOf = new Map(((catalogue ?? []) as { key: string; module?: string | null }[]).map((f) => [f.key, f.module ?? null]));
  const modulesFor = (schoolId: string, plan: Plan): SchoolModuleRow[] => {
    const now = access.get(schoolId);
    const features = featuresFor(schoolId, plan, "school").map((f) => ({ ...f, on: now?.features?.[f.key] ?? f.on }));
    return ((moduleList ?? []) as { key: string; name: string; description: string | null; package: Plan; addon_in: string[]; built: boolean }[]).map((m) => {
      const own = ((switches ?? []) as { school_id: string; module: string; enabled: boolean; starts_on: string | null; ends_on: string | null }[]).find((x) => x.school_id === schoolId && x.module === m.key);
      return {
        key: m.key, name: m.name, description: m.description, package: m.package, built: m.built, addon: m.addon_in.includes(plan),
        enabled: own?.enabled ?? null, starts_on: own?.starts_on ?? null, ends_on: own?.ends_on ?? null,
        on: now?.modules?.[m.key] === true, features: features.filter((f) => moduleOf.get(f.key) === m.key),
      };
    });
  };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const subStatus = new Map(((subs ?? []) as { school_id: string; renews_on: string; suspended: boolean }[]).map((x) => [x.school_id, subscriptionStatus(x.renews_on, x.suspended, today)]));
  const planOf = new Map(((plans ?? []) as { id: string; plan: string }[]).map((p) => [p.id, p.plan]));
  const planOfSchool = (id: string): Plan => { const p = planOf.get(id); return isPlan(p) ? p : "standard"; };

  const look = new Map(((looks ?? []) as (BrandingRow & { id: string })[]).map((l) => [l.id, l]));
  const list = schools ?? [];
  const count = (schoolId: string, role: string) => (users ?? []).filter((u) => u.school_id === schoolId && u.role === role).length;
  const deviceCount = (schoolId: string) => (devices ?? []).filter((d) => d.school_id === schoolId && !d.revoked_at).length;

  return (
    <>
      <PageHeader title="Schools" description="Create schools, organisations and churches, and their admin accounts." />
      <BackupStatus />
      <OpenOrders />

      {list.length === 0 ? (
        <EmptyState
          icon={<Building2 className="size-7" aria-hidden />}
          title="No schools yet"
          body="Create the first school below, then give it a school admin account."
        />
      ) : (
        <div className="overflow-x-auto surface rounded-xl">
          <table className="w-full min-w-[560px] text-sm tabular-nums">
            <thead className="bg-muted/60 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">School</th>
                <th scope="col" className="px-4 py-3 font-medium">Hours</th>
                <th scope="col" className="px-4 py-3 font-medium">Admins</th>
                <th scope="col" className="px-4 py-3 font-medium">Teachers</th>
                <th scope="col" className="px-4 py-3 font-medium">Kiosks</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} className={`border-t border-border ${subStatus.get(s.id) === "overdue" ? "bg-red-50/60" : ""}`}>
                  <td className="px-4 py-3 font-medium text-ink">{s.name}{look.get(s.id)?.slug && <span className="block text-xs font-normal text-muted-foreground">{schoolAddress(look.get(s.id)!.slug!)}</span>}{s.kind === "organisation" && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-900">Organisation</span>}{s.kind === "church" && <span className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-900">Church</span>}{(() => { const p = planOf.get(s.id); return isPlan(p) && <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${p === "premium" ? "bg-amber-100 text-amber-900" : p === "basic" ? "bg-muted text-muted-foreground" : "bg-emerald-100 text-emerald-900"}`}>{planLabel(p, s.kind)}</span>; })()}
                    {subStatus.get(s.id) === "overdue" && <Link href="/platform/subscriptions" className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-red-800 hover:underline">Overdue</Link>}
                    {subStatus.get(s.id) === "due" && <Link href="/platform/subscriptions" className="ml-2 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-900 hover:underline">Renews soon</Link>}</td>
                  <td className="px-4 py-3 text-muted-foreground">{s.resumption_time.slice(0, 5)}–{s.closing_time.slice(0, 5)}</td>
                  <td className="px-4 py-3">{count(s.id, "school_admin") + count(s.id, "director")}</td>
                  <td className="px-4 py-3">{count(s.id, "teacher")}</td>
                  <td className="px-4 py-3">{deviceCount(s.id)}</td>
                  <td className="px-4 py-2 text-right"><div className="flex justify-end gap-1">{s.kind === "school" && moduleList?.length
                    ? <SchoolModulesDialog school={s} plan={planOfSchool(s.id)} modules={modulesFor(s.id, planOfSchool(s.id))} />
                    : <SchoolFeaturesDialog school={s} plan={planOfSchool(s.id)} features={featuresFor(s.id, planOfSchool(s.id), s.kind)} />}{look.has(s.id) && <BrandingDialog school={s} branding={look.get(s.id)!} />}<EditSchoolDialog school={{ ...s, plan: planOfSchool(s.id) }} /><DeleteSchoolButton school={s} /></div></td>
                </tr>
              ))}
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

      <div className="mt-10 grid grid-cols-1 gap-6 xl:grid-cols-2">
        <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="new-school">
          <h2 id="new-school" className="mb-4 font-heading text-lg font-semibold text-ink">New school, organisation or church</h2>
          <CreateSchoolForm />
        </section>
        <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="new-user">
          <h2 id="new-user" className="mb-4 font-heading text-lg font-semibold text-ink">New staff account</h2>
          <CreateUserForm schools={list.map(({ id, name, kind }) => ({ id, name, kind }))} />
        </section>
      </div>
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
