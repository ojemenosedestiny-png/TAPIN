import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireSafetyPerson } from "@/lib/safety-guard";
import { readSafetyAudit } from "@/lib/safety-server";

export const metadata: Metadata = { title: "Safety audit" };

const ACTION: Record<string, string> = {
  "help.created": "A child asked for help", "help.list": "Opened the Safety page", "help.view": "Opened a help request",
  "help.escalated": "Not opened in time: sent to the principal", "help.closed_parent_told": "Closed (parents told)",
  "help.closed_parent_not_told": "Closed (parents not told)", "audit.view": "Opened the safety audit", "people.saved": "Changed the safety leads",
  "incident.reported": "An incident was reported", "incident.list": "Opened the incidents list", "incident.view": "Opened an incident",
  "incident.notice_sent": "Sent an incident notice to parents", "incident.closed": "Closed an incident", "incident.call_requested": "A parent asked for a call",
  "student.history": "Opened a child's safety history",
  "checkin.view": "A class teacher saw a check-in note", "checkin.fine": "A class teacher checked in: fine", "checkin.raised": "A class teacher raised a check-in",
  "checkin.list": "Opened the pattern changes",
};

/** The insert-only record of every view and action. For the principal (viewing it is recorded too). */
export default async function SafetyAuditPage() {
  const { user, role, db } = await requireSafetyPerson();
  if (role !== "principal") notFound();
  const [{ data: school }, rows] = await Promise.all([db.from("schools").select("timezone").eq("id", user.schoolId).single(), readSafetyAudit(db, user.schoolId, user.id)]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  return (
    <>
      <Link href="/safety" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Safety</Link>
      <h1 className="font-heading text-2xl font-semibold text-ink">Safety audit</h1>
      <p className="mt-1 text-sm text-muted-foreground">Every view and action on help requests and incidents. Nobody can change or delete these rows.</p>
      <ul className="surface mt-6 divide-y divide-border overflow-hidden rounded-xl">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
            <span className="text-ink">{ACTION[r.action] ?? r.action}{r.entity === "help_request" && r.entityId ? <Link href={`/safety/help/${r.entityId}`} className="ml-2 text-xs text-brand hover:underline">request</Link> : null}{r.entity === "incident" && r.entityId ? <Link href={`/safety/incidents/${r.entityId}`} className="ml-2 text-xs text-brand hover:underline">incident</Link> : null}</span>
            <span className="text-xs text-muted-foreground">{r.who} · {new Date(r.at).toLocaleString("en-NG", { timeZone: tz, dateStyle: "medium", timeStyle: "short" })}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
