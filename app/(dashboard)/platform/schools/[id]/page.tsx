import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, PauseCircle } from "lucide-react";
import { requireArea } from "@/lib/auth/session";
import { isAdminRole, isOrgKind, roleLabel, type OrgKind } from "@/lib/auth/roles";
import { createAdminClient } from "@/lib/supabase/admin";
import { signPhotos } from "@/lib/photos";
import { PLATFORM_ACTIONS, auditDetail, auditLabel } from "@/lib/audit-labels";
import { formatNgPhone } from "@/lib/phone";
import { schoolAddress } from "@/lib/school-site";
import { isPlan, planLabel, type Plan } from "@/lib/plans";
import { schoolTeam } from "@/lib/team";
import { idSchema } from "@/lib/validation";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandingDialog } from "../../branding";
import { DeleteSchoolButton, EditSchoolDialog, SchoolFeaturesDialog, SchoolModulesDialog, type SchoolModuleRow } from "../../forms";
import { loadSchoolStates } from "../../load";
import { SchoolLogoForm } from "../../logo";
import { AddLoginDialog, NewLinkDialog } from "../../people";
import { StatusDialog } from "../../status";

export const metadata: Metadata = { title: "School" };

type School = { id: string; name: string; kind: OrgKind };
const day = (iso: string) => new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
const dates = (m: SchoolModuleRow) => [m.starts_on && `from ${day(m.starts_on)}`, m.ends_on && `until ${day(m.ends_on)}`].filter(Boolean).join(" ");
const linkClass = "text-brand hover:underline";

function Card({ id, title, action, children }: { id: string; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby={id}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="font-heading text-lg font-semibold text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 border-t border-border py-2.5 text-sm first:border-t-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

const none = <span className="text-muted-foreground">Not set</span>;

function Colour({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">TapIn&apos;s own</span>;
  return <span className="inline-flex items-center gap-2 font-mono text-xs"><span aria-hidden className="size-4 rounded border border-border" style={{ background: value }} />{value}</span>;
}

/** One school, for TapIn's own team: its status, package and modules, look, logins and history. */
export default async function SchoolPage({ params }: { params: Promise<{ id: string }> }) {
  await requireArea("platform");
  const id = idSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const db = createAdminClient();
  const { data: s } = await db.from("schools").select("*").eq("id", id.data).maybeSingle();
  if (!s) notFound();
  const plan: Plan = isPlan(s.plan) ? s.plan : "standard";
  const school: School = { id: s.id, name: s.name, kind: isOrgKind(s.kind) ? s.kind : "school" };
  const { kind } = school;
  const suspended = s.status === "suspended";
  const [states, urls, { data: sub }] = await Promise.all([
    loadSchoolStates([{ id: school.id, kind, plan }]),
    signPhotos(db, [s.logo_url as string | null]),
    db.from("subscriptions").select("renews_on, subscription_plans(name)").eq("school_id", school.id).maybeSingle(),
  ]);
  const { modules, features } = states.get(school.id)!;
  const ready = modules.filter((m) => m.built);
  const planName = (sub?.subscription_plans as unknown as { name: string } | null)?.name ?? "Plan";

  return (
    <>
      <Link href="/platform" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeft className="size-4" aria-hidden /> Schools</Link>
      <PageHeader title={school.name} description={[planLabel(plan, kind), s.slug ? schoolAddress(s.slug) : null, `since ${day(s.created_at)}`].filter(Boolean).join(" · ")}>
        <div className="flex flex-wrap items-center gap-3">
          {suspended ? <StatusPill tone="red">Suspended</StatusPill> : <StatusPill tone="green">Active</StatusPill>}
          {"status" in s && <StatusDialog school={school} suspended={suspended} />}
        </div>
      </PageHeader>
      {suspended && (
        <p role="status" className="mb-6 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <PauseCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          Dashboards and paid extras are off. Safety carries on, and nothing has been deleted.
        </p>
      )}

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <Card id="modules" title={ready.length ? "Package and modules" : "Package and features"}
          action={ready.length ? <SchoolModulesDialog school={school} plan={plan} modules={modules} /> : <SchoolFeaturesDialog school={school} plan={plan} features={features} />}>
          <dl>
            <Fact label="Package">{planLabel(plan, kind)}</Fact>
            <Fact label="Subscription"><Link href="/platform/subscriptions" className={linkClass}>{sub ? `${planName}, renews ${day(sub.renews_on as string)}` : "None yet"}</Link></Fact>
          </dl>
          <ul className="divide-y divide-border border-t border-border text-sm">
            {(ready.length ? ready : features.filter((f) => f.status === "live")).map((m) => (
              <li key={m.key} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className={m.on ? "font-medium text-ink" : "text-muted-foreground"}>{m.name}</span>
                  {"starts_on" in m && m.enabled !== null && <span className="block text-xs text-muted-foreground">Switched {m.enabled ? "on" : "off"} for this school{dates(m) && `, ${dates(m)}`}</span>}
                </span>
                <StatusPill tone={m.on ? "green" : "slate"}>{m.on ? "On" : "Off"}</StatusPill>
              </li>
            ))}
          </ul>
        </Card>

        <div className="space-y-6">
          <Card id="look" title="Address and look" action={<BrandingDialog school={school} branding={{ slug: s.slug, motto: s.motto, primary_color: s.primary_color, accent_color: s.accent_color, address: s.address, phone: s.phone, email: s.email }} />}>
            <SchoolLogoForm schoolId={school.id} url={s.logo_url ? urls.get(s.logo_url) ?? null : null} />
            <dl className="mt-4 border-t border-border">
              <Fact label="Web address">{s.slug ? <a href={`https://${schoolAddress(s.slug)}`} target="_blank" rel="noreferrer" className={linkClass}>{schoolAddress(s.slug)}</a> : none}</Fact>
              <Fact label="Main colour"><Colour value={s.primary_color} /></Fact>
              <Fact label="Second colour"><Colour value={s.accent_color} /></Fact>
              <Fact label="Motto">{s.motto ?? none}</Fact>
              <Fact label="Contact">{[s.phone && formatNgPhone(s.phone), s.email, s.address].filter(Boolean).join(" · ") || none}</Fact>
            </dl>
          </Card>
          <Card id="details" title="Details" action={<EditSchoolDialog school={{ id: s.id, name: s.name, timezone: s.timezone, resumption_time: s.resumption_time, absence_cutoff_time: s.absence_cutoff_time, closing_time: s.closing_time, sms_sender_name: s.sms_sender_name, plan, kind }} />}>
            <dl>
              <Fact label="Type">{kind === "school" ? "School" : kind === "church" ? "Church" : "Organisation"}</Fact>
              <Fact label="Hours">{String(s.resumption_time).slice(0, 5)} to {String(s.closing_time).slice(0, 5)}</Fact>
              <Fact label="Timezone">{s.timezone}</Fact>
            </dl>
          </Card>
        </div>
      </div>

      <div className="mt-6 space-y-6">
        <Suspense fallback={<Skeleton className="h-48 rounded-xl" />}><Logins school={school} /></Suspense>
        <Suspense fallback={<Skeleton className="h-64 rounded-xl" />}><SchoolHistory schoolId={school.id} /></Suspense>
      </div>
      <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5 text-sm text-muted-foreground">
        <p>Deleting removes the {kind} and everything in it for good.</p>
        <DeleteSchoolButton school={school} />
      </div>
    </>
  );
}

/** The people who run it, and whether they have signed in. Other logins are only counted: the school looks after them. */
async function Logins({ school }: { school: School }) {
  const db = createAdminClient();
  const team = await schoolTeam(db, school.id);
  const heads = team.filter((m) => isAdminRole(m.role));
  const seen = new Map(await Promise.all([...new Set(heads.map((m) => m.id))].map(async (id) => {
    const { data } = await db.auth.admin.getUserById(id);
    return [id, data.user?.last_sign_in_at ?? null] as const;
  })));
  const others = team.length - heads.length;
  return (
    <Card id="logins" title="Logins" action={<AddLoginDialog school={school} />}>
      {heads.length === 0 && <p className="text-sm text-muted-foreground">Nobody can run this {school.kind} yet. Add its {school.kind === "school" ? "Director" : "admin"} and send them the link.</p>}
      <ul className="divide-y divide-border">
        {heads.map((m) => {
          const last = seen.get(m.id);
          return (
            <li key={`${m.id}:${m.role}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm first:pt-0">
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-medium text-ink">{m.name} <span className="font-normal text-muted-foreground">{roleLabel(m.role, school.kind, m.title)}</span></p>
                <p className="truncate text-xs text-muted-foreground">{m.email}</p>
              </div>
              {last
                ? <span className="text-xs text-muted-foreground">Last signed in {day(last)}</span>
                : <><StatusPill tone="amber">Not signed in yet</StatusPill><NewLinkDialog schoolId={school.id} person={{ id: m.id, name: m.name }} /></>}
            </li>
          );
        })}
      </ul>
      {others > 0 && <p className="mt-3 text-xs text-muted-foreground">And {others} {others === 1 ? "other login" : "other logins"} the {school.kind} looks after itself.</p>}
    </Card>
  );
}

/** Every change made to the school's account: who, what and when. Kept in audit_logs, which nobody can edit. */
async function SchoolHistory({ schoolId }: { schoolId: string }) {
  const db = createAdminClient();
  const { data } = await db.from("audit_logs").select("id, actor_id, action, details, created_at").eq("school_id", schoolId).in("action", PLATFORM_ACTIONS).order("created_at", { ascending: false }).limit(50);
  const rows = data ?? [];
  const ids = [...new Set(rows.map((r) => r.actor_id as string | null).filter((x): x is string => !!x))];
  const { data: people } = ids.length ? await db.from("users").select("id, name").in("id", ids) : { data: [] };
  const name = new Map((people ?? []).map((p) => [p.id as string, p.name as string]));
  return (
    <Card id="history" title="History">
      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>}
      <ol className="divide-y divide-border">
        {rows.map((r) => {
          const what = auditDetail(r.details as Record<string, unknown>, 20);
          return (
            <li key={r.id} className="grid gap-x-6 gap-y-0.5 py-3 text-sm first:pt-0 sm:grid-cols-[11rem_minmax(0,1fr)]">
              <time dateTime={r.created_at} className="tabular-nums text-muted-foreground">{new Date(r.created_at).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" })}</time>
              <div className="min-w-0">
                <p className="text-ink"><span className="font-medium">{auditLabel(r.action)}</span> <span className="text-muted-foreground">by {r.actor_id ? name.get(r.actor_id) ?? "former staff" : "TapIn itself"}</span></p>
                {what && <p className="mt-0.5 break-words text-xs text-muted-foreground">{what}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
