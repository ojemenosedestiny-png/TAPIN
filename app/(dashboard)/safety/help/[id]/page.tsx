import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { openHelpRequest } from "@/lib/safety-server";
import { HELP_WORD_LABEL } from "@/lib/safety";
import { CloseHelpForm } from "./close-form";

export const metadata: Metadata = { title: "Help request" };

/** One help request. Opening it is recorded, and stops it going to the principal. */
export default async function HelpRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, db } = await requireSafetyPerson();
  const r = await openHelpRequest(db, user.schoolId, id, user.id);
  if (!r) notFound();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });

  return (
    <>
      <Link href="/safety" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Safety</Link>
      <div className="surface rounded-xl p-6 shadow-sm">
        <h1 className="font-heading text-2xl font-semibold text-ink">{r.child}{r.className && <span className="font-normal text-muted-foreground"> · {r.className}</span>}</h1>
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">When</dt><dd className="text-ink">{when(r.created_at)}</dd></div>
          <div><dt className="text-muted-foreground">Where</dt><dd className="text-ink">{r.place ?? "TapIn"} ({r.source === "gate" ? "gate kiosk" : "class reader"})</dd></div>
          <div><dt className="text-muted-foreground">The child chose</dt><dd className="text-ink">{r.word ? `“${HELP_WORD_LABEL[r.word]}”` : "No word (just “I need to talk”)"}</dd></div>
          <div><dt className="text-muted-foreground">Opened</dt><dd className="text-ink">{r.opened_at ? `${when(r.opened_at)}${r.openedBy ? ` by ${r.openedBy}` : ""}` : "Now"}{r.escalated_at ? " · it had gone to the principal" : ""}</dd></div>
        </dl>
        <p className="mt-5 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Talk to the child somewhere private, soon. Don&apos;t tell the parents or other staff until you have: some children ask for help about things happening at home.
        </p>
      </div>

      {r.status === "closed" ? (
        <div className="surface mt-6 rounded-xl p-6 shadow-sm">
          <h2 className="font-semibold text-ink">Closed{r.closedBy ? ` by ${r.closedBy}` : ""}{r.closed_at ? `, ${when(r.closed_at)}` : ""}</h2>
          <p className="mt-3 whitespace-pre-wrap text-sm text-ink">{r.outcome}</p>
          <p className="mt-3 text-sm text-ink"><strong>Parents:</strong> {r.parent_told ? `told by ${r.parent_told_by}` : "not told"}. {r.parent_reason}</p>
        </div>
      ) : <CloseHelpForm id={r.id} />}
    </>
  );
}
