import type { Metadata } from "next";
import Link from "next/link";
import { CreditCard, Printer, ShoppingCart } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { CardPill, cardState } from "@/components/dashboard/status-pill";
import { BlockCardButton } from "@/components/enroll/card-actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Cards" };

const FILTERS = [
  { key: "", label: "All" },
  { key: "unverified", label: "Not verified" },
  { key: "blocked", label: "Blocked" },
  { key: "replaced", label: "Replaced" },
] as const;

const PAGE_SIZE = 100;

export default async function CardsPage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  const { status, page: pageParam } = await searchParams;
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
  const user = await requireSchoolArea("cards");
  const pupils = user.schoolKind === "school"; // offices and churches have staff cards here only
  const supabase = await createClient();

  let q = supabase.from("cards").select("id, uid, holder_type, holder_id, status, verified_at, created_at").order("created_at", { ascending: false }).order("id")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE); // one extra row tells us there is a next page
  if (status === "unverified") q = q.eq("status", "active").is("verified_at", null);
  else if (status === "blocked" || status === "replaced") q = q.eq("status", status);
  const { data: found } = await q;
  const hasNext = (found ?? []).length > PAGE_SIZE;
  const cards = (found ?? []).slice(0, PAGE_SIZE);
  const pageHref = (n: number) => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (n > 1) p.set("page", String(n));
    const qs = p.toString();
    return qs ? `/cards?${qs}` : "/cards";
  };

  const studentIds = (cards ?? []).filter((c) => c.holder_type === "student").map((c) => c.holder_id);
  const staffIds = (cards ?? []).filter((c) => c.holder_type === "staff").map((c) => c.holder_id);
  const [{ data: students }, { data: classes }, { data: staff }] = await Promise.all([
    studentIds.length ? supabase.from("students").select("id, first_name, last_name, class_id").in("id", studentIds) : Promise.resolve({ data: [] }),
    studentIds.length ? supabase.from("classes").select("id, name") : Promise.resolve({ data: [] }),
    staffIds.length ? supabase.from("staff").select("id, name").in("id", staffIds) : Promise.resolve({ data: [] }),
  ]);
  const className = new Map(((classes ?? []) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  const holder = new Map<string, { name: string; sub: string; href: string }>();
  for (const s of (students ?? []) as { id: string; first_name: string; last_name: string; class_id: string | null }[])
    holder.set(s.id, { name: `${s.first_name} ${s.last_name}`, sub: (s.class_id && className.get(s.class_id)) || "Student", href: `/students?student=${s.id}` });
  for (const s of (staff ?? []) as { id: string; name: string }[]) holder.set(s.id, { name: s.name, sub: "Staff", href: `/staff?person=${s.id}` });

  return (
    <>
      <PageHeader title="Cards" description={pupils ? "Every card linked in your school. Block lost cards here in one click." : user.schoolKind === "church" ? "Staff cards. Family cards are on each family's page." : "Every staff card. Block lost cards here in one click."}>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/orders"><ShoppingCart className="size-4" /> Order more cards</Link></Button>
          <Button asChild variant="outline"><Link href={pupils ? "/cards/print" : "/cards/print?who=staff"}><Printer className="size-4" /> Print ID cards</Link></Button>
          {pupils && <Button asChild><Link href="/enroll"><CreditCard className="size-4" /> Enrol cards</Link></Button>}
        </div>
      </PageHeader>

      <nav aria-label="Card filters" className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const active = (status ?? "") === f.key;
          return (
            <Link key={f.key} href={f.key ? `/cards?status=${f.key}` : "/cards"} aria-current={active ? "page" : undefined}
              className={cn("rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset", active ? "bg-primary text-primary-foreground ring-brand" : "bg-card text-muted-foreground ring-border hover:text-ink")}>
              {f.label}
            </Link>
          );
        })}
      </nav>

      {cards.length === 0 ? (
        <EmptyState icon={<CreditCard className="size-7" aria-hidden />} title={status ? "No cards match" : "No cards yet"}
          body={pupils ? "Link cards to students and staff from class enrollment or from a person's profile." : "Link a card to each staff member from their profile."}
          action={<Button asChild><Link href={pupils ? "/enroll" : "/staff"}>{pupils ? "Enrol cards" : "Go to staff"}</Link></Button>} />
      ) : (
        <div className="overflow-x-auto surface rounded-xl">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/60 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Card</th>
                <th scope="col" className="px-4 py-3 font-medium">Holder</th>
                <th scope="col" className="px-4 py-3 font-medium">Status</th>
                <th scope="col" className="px-4 py-3 font-medium">Linked</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {cards.map((c) => {
                const h = holder.get(c.holder_id);
                return (
                  <tr key={c.id} className="border-t border-border">
                    <td className="px-4 py-2.5 font-mono">••••{c.uid.slice(-4)}</td>
                    <td className="px-4 py-2.5">
                      {h ? <Link href={h.href} className="font-medium text-ink hover:underline">{h.name}</Link> : <span className="text-muted-foreground">Removed</span>}
                      {h && <span className="block text-xs text-muted-foreground">{h.sub}</span>}
                    </td>
                    <td className="px-4 py-2.5"><CardPill state={cardState(c)} /></td>
                    <td className="px-4 py-2.5 tabular-nums text-muted-foreground">{new Date(c.created_at).toLocaleDateString("en-NG", { dateStyle: "medium" })}</td>
                    <td className="px-4 py-2.5 text-right">
                      {(c.status === "active" || c.status === "blocked") && (
                        <BlockCardButton cardId={c.id} holderName={h?.name ?? "this person"} blocked={c.status === "blocked"} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(page > 1 || hasNext) && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Page {page}</span>
          <div className="flex gap-2">
            <Button asChild variant="outline" size="sm" aria-disabled={page <= 1} className={page <= 1 ? "pointer-events-none opacity-50" : ""}>
              <Link href={pageHref(page - 1)}>Previous</Link>
            </Button>
            <Button asChild variant="outline" size="sm" aria-disabled={!hasNext} className={!hasNext ? "pointer-events-none opacity-50" : ""}>
              <Link href={pageHref(page + 1)}>Next</Link>
            </Button>
          </div>
        </nav>
      )}
    </>
  );
}
