import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { childSafetyHistory } from "@/lib/incidents-server";
import { HELP_WORD_LABEL, INCIDENT_LABEL, ROLE_LABEL } from "@/lib/safety";

export const metadata: Metadata = { title: "Child's safety history" };

/** Every incident and help request for one child, to spot repeated targeting. Viewing it is recorded. */
export default async function ChildHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, db } = await requireSafetyPerson();
  const h = await childSafetyHistory(db, user.schoolId, id, user.id);
  if (!h) notFound();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  const affected = h.incidents.filter((i) => i.role === "affected").length;
  return (
    <>
      <Link href="/safety" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Safety</Link>
      <h1 className="font-heading text-2xl font-semibold text-ink">{h.child}{h.className && <span className="font-normal text-muted-foreground"> · {h.className}</span>}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{h.incidents.length} incident{h.incidents.length === 1 ? "" : "s"} ({affected} as affected) · {h.help.length} help request{h.help.length === 1 ? "" : "s"}</p>
      <section className="surface mt-6 overflow-hidden rounded-xl" aria-labelledby="inc">
        <h2 id="inc" className="px-5 pb-2 pt-4 font-semibold text-ink">Incidents</h2>
        {h.incidents.length === 0 ? <p className="px-5 pb-4 text-sm text-muted-foreground">None.</p> : (
          <ul className="divide-y divide-border">
            {h.incidents.map((i) => (
              <li key={i.id}><Link href={`/safety/incidents/${i.id}`} className="flex flex-wrap justify-between gap-2 px-5 py-2.5 text-sm hover:bg-muted/50">
                <span className="text-ink">{INCIDENT_LABEL[i.type]} · {i.place} · {ROLE_LABEL[i.role].toLowerCase()}</span>
                <span className="text-xs text-muted-foreground">{when(i.at)} · {i.status}</span>
              </Link></li>
            ))}
          </ul>
        )}
      </section>
      <section className="surface mt-6 overflow-hidden rounded-xl" aria-labelledby="help">
        <h2 id="help" className="px-5 pb-2 pt-4 font-semibold text-ink">Help requests</h2>
        {h.help.length === 0 ? <p className="px-5 pb-4 text-sm text-muted-foreground">None.</p> : (
          <ul className="divide-y divide-border">
            {h.help.map((r) => (
              <li key={r.id}><Link href={`/safety/help/${r.id}`} className="flex flex-wrap justify-between gap-2 px-5 py-2.5 text-sm hover:bg-muted/50">
                <span className="text-ink">{r.word ? `“${HELP_WORD_LABEL[r.word]}”` : "I need to talk"}</span>
                <span className="text-xs text-muted-foreground">{when(r.at)} · {r.status}</span>
              </Link></li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
