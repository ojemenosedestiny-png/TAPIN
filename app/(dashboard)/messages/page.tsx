import type { Metadata } from "next";
import Link from "next/link";
import { Inbox } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { inbox, type InboxFilter } from "@/lib/messages-server";
import { RECIPIENT_LABEL } from "@/lib/parent-portal";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Messages" };

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" }) === d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  return today ? d.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" }) : d.toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" });
};

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ box?: string; show?: string }> }) {
  const user = await requireSchoolArea("messages");
  await requireFeature(user.schoolId, "parent_portal");
  const sp = await searchParams;
  const admin = user.role === "school_admin" || user.role === "director";
  const box: InboxFilter = admin ? (sp.box === "class_teacher" ? "class_teacher" : sp.box === "all" ? "all" : "office") : "all";
  const show = sp.show === "closed" ? "closed" : "open";
  const threads = await inbox(createAdminClient(), { id: user.id, role: user.role, schoolId: user.schoolId }, box, show);
  const tab = (href: string, label: string, on: boolean) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={cn("rounded-lg px-3 py-1.5 text-sm font-medium transition-colors", on ? "bg-card text-ink shadow-sm" : "text-muted-foreground hover:text-ink")}>{label}</Link>
  );
  const q = (b: string, s: string) => `/messages?${admin ? `box=${b}&` : ""}show=${s}`;
  return (
    <>
      <PageHeader title="Messages" description={admin ? "Parents' messages to the school office and to class teachers." : "Parents' messages to you as class teacher."} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {admin ? (
          <nav aria-label="Inbox" className="flex gap-1 rounded-xl bg-muted p-1">
            {tab(q("office", show), "School office", box === "office")}
            {tab(q("class_teacher", show), "Class teachers", box === "class_teacher")}
            {tab(q("all", show), "All", box === "all")}
          </nav>
        ) : <span />}
        <nav aria-label="Status" className="flex gap-1 rounded-xl bg-muted p-1">
          {tab(q(box, "open"), "Open", show === "open")}
          {tab(q(box, "closed"), "Closed", show === "closed")}
        </nav>
      </div>
      <section className="surface overflow-hidden rounded-xl" aria-label="Conversations">
        {threads.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <span className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground"><Inbox className="size-5" aria-hidden /></span>
            <p className="font-medium text-ink">{show === "open" ? "No open conversations" : "No closed conversations"}</p>
            <p className="max-w-sm text-sm text-muted-foreground">When a parent writes from the parent portal, it appears here.</p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {threads.map((t) => (
              <li key={t.id}>
                <Link href={`/messages/${t.id}`} className="flex items-start gap-3 px-5 py-4 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                  <span aria-hidden className={cn("mt-2 size-2 shrink-0 rounded-full", t.unread ? "bg-brand" : "bg-transparent")} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className={cn("truncate text-sm text-ink", t.unread && "font-semibold")}>{t.subject}</p>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{when(t.last_message_at)}</span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {t.parent} about {t.child}{t.class_name ? ` · ${t.class_name}` : ""}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {admin && <Badge variant="outline">{RECIPIENT_LABEL[t.recipient]}</Badge>}
                      {t.unread ? <Badge>New</Badge> : t.last_sender === "staff" ? <Badge variant="secondary">Replied</Badge> : null}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
