import type { Metadata } from "next";
import Link from "next/link";
import { HousePlus, QrCode, Search, Sparkles, TriangleAlert } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { familySchema, ageInMonths, ageText } from "@/lib/church";
import { formatNgPhone, normaliseNgPhone } from "@/lib/phone";
import { fetchAllPages } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { approveSignup, declineSignup } from "./actions";

export const metadata: Metadata = { title: "Families" };

type Family = {
  id: string; family_name: string; first_timer: boolean; created_at: string;
  students: { first_name: string; date_of_birth: string | null; allergy_note: string | null }[];
  guardians: { name: string; phone: string; pickup_people: { card_uid: string | null }[] | { card_uid: string | null } | null }[];
};

const SHOW = 200;

export default async function FamiliesPage({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const sp = await searchParams;
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  const db = await createClient();
  const [{ data: church }, families, { data: signups }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    fetchAllPages<Family>((from, to) => db.from("families")
      .select("id, family_name, first_timer, created_at, students(first_name, date_of_birth, allergy_note), guardians(name, phone, pickup_people!pickup_people_guardian_id_fkey(card_uid))")
      .order("family_name").order("id").range(from, to)),
    db.from("family_signups").select("id, family, created_at").order("created_at").limit(50),
  ]);
  const tz = church?.timezone ?? "Africa/Lagos";
  const today = localDate(new Date(), tz);

  const q = (sp.q ?? "").trim().toLowerCase().slice(0, 80);
  const qPhone = normaliseNgPhone(q);
  const hasCard = (g: Family["guardians"][number]) => [g.pickup_people ?? []].flat().some((p) => p.card_uid);
  const noCard = families.filter((f) => !f.guardians.some(hasCard));
  const onlyNoCard = sp.show === "no-card";
  const list = (onlyNoCard ? noCard : families).filter((f) => !q
    || f.family_name.toLowerCase().includes(q)
    || f.students.some((s) => s.first_name.toLowerCase().includes(q))
    || f.guardians.some((g) => g.name.toLowerCase().includes(q) || (qPhone !== null && g.phone === qPhone)));
  const children = families.reduce((n, f) => n + f.students.length, 0);

  return (
    <>
      <PageHeader title="Families" description={`${families.length} ${families.length === 1 ? "family" : "families"}, ${children} ${children === 1 ? "child" : "children"}`}>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/families/first-timers"><Sparkles className="size-4" aria-hidden /> First-timers</Link></Button>
          <Button asChild variant="outline"><Link href="/families/poster"><QrCode className="size-4" aria-hidden /> Registration poster</Link></Button>
          <Button asChild><Link href="/families/new"><HousePlus className="size-4" aria-hidden /> Register a family</Link></Button>
        </div>
      </PageHeader>

      {(signups ?? []).length > 0 && (
        <section aria-labelledby="forms-h" className="mb-8">
          <h2 id="forms-h" className="text-lg font-semibold text-ink">Waiting for you</h2>
          <p className="mt-1 text-sm text-muted-foreground">Families who filled in the poster&apos;s form. Check you know who they are, then register them. Forms nobody answers are deleted after 60 days.</p>
          <ul className="surface mt-3 divide-y divide-border rounded-xl">
            {(signups ?? []).map((s) => {
              const f = familySchema.safeParse(s.family).data;
              return (
                <li key={s.id} className="flex flex-col gap-3 px-4 py-4 text-sm sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{f ? `${f.family_name} family` : "Details that can't be read"}{f?.first_timer && <FirstTimer />}</p>
                    {f && <p className="mt-0.5 text-muted-foreground">{f.parents.map((p) => `${p.name}, ${formatNgPhone(p.phone)}`).join(" · ")}</p>}
                    {f && <p className="mt-0.5 text-muted-foreground">{f.children.map((c) => `${c.first_name} (${ageText(ageInMonths(c.date_of_birth, today))})`).join(", ")}</p>}
                    <p className="mt-0.5 text-xs text-muted-foreground">Sent {new Date(s.created_at).toLocaleString("en-NG", { timeZone: tz, dateStyle: "medium", timeStyle: "short" })}</p>
                  </div>
                  <div className="flex gap-2">
                    {f && <ConfirmAction action={approveSignup} fields={{ id: s.id }} destructive={false} title={`Register the ${f.family_name} family?`} description="Their children and parents are added. You can give them family cards straight away."
                      confirmLabel="Register" trigger={<Button size="sm">Register</Button>} />}
                    <ConfirmAction action={declineSignup} fields={{ id: s.id }} title="Remove this form?" description="The details are deleted. The family can fill in the form again."
                      confirmLabel="Remove" trigger={<Button size="sm" variant="ghost" className="text-red-700">Remove</Button>} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {families.length === 0 ? (
        <EmptyState icon={<HousePlus className="size-7" aria-hidden />} title="No families yet" body="Register families at the welcome desk, or print the poster so they can do it on their own phones."
          action={<Button asChild><Link href="/families/new">Register a family</Link></Button>} />
      ) : (
        <>
          <form method="get" className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input name="q" defaultValue={sp.q ?? ""} placeholder="Name or phone number" aria-label="Search families"
                className="h-9 w-full rounded-md border border-input bg-card pl-9 pr-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
            </div>
            {onlyNoCard && <input type="hidden" name="show" value="no-card" />}
            <Button type="submit" variant="outline">Search</Button>
            {noCard.length > 0 && <Link href={onlyNoCard ? "/families" : "/families?show=no-card"} className="text-sm font-medium text-brand hover:underline">{onlyNoCard ? "Show all families" : `${noCard.length} without a family card`}</Link>}
          </form>
          <div className="surface overflow-x-auto rounded-xl">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-muted/60 text-left text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Family</th>
                  <th scope="col" className="px-4 py-3 font-medium">Children</th>
                  <th scope="col" className="px-4 py-3 font-medium">Parents</th>
                  <th scope="col" className="px-4 py-3 font-medium">Family cards</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, SHOW).map((f) => (
                  <tr key={f.id} className="border-t border-border align-top">
                    <td className="px-4 py-3 font-medium text-ink"><Link href={`/families/${f.id}`} className="hover:underline">{f.family_name}</Link>{f.first_timer && <FirstTimer />}</td>
                    <td className="px-4 py-3">
                      {f.students.map((s, i) => (
                        <span key={i} className="mr-2 inline-flex items-center gap-1">{s.first_name}{s.date_of_birth ? `, ${ageText(ageInMonths(s.date_of_birth, today))}` : ""}
                          {s.allergy_note && <TriangleAlert className="size-3.5 text-red-700" role="img" aria-label="Has an allergy" />}</span>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{f.guardians.map((g) => g.name).join(", ")}</td>
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">{f.guardians.filter(hasCard).length} of {f.guardians.length}</td>
                  </tr>
                ))}
                {list.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">No family matches.</td></tr>}
              </tbody>
            </table>
          </div>
          {list.length > SHOW && <p className="mt-3 text-sm text-muted-foreground">Showing the first {SHOW} of {list.length}. Search to find the others.</p>}
        </>
      )}
    </>
  );
}

function FirstTimer() {
  return <span className="ml-2 whitespace-nowrap rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-900">First-timer</span>;
}
