import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { MessageSquare } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { RECIPIENT_LABEL, unreadForParent } from "@/lib/parent-portal";
import { myFamily, parentThreads } from "@/lib/parent-portal-server";
import { PortalFrame } from "@/components/parent/portal-frame";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { NewMessage } from "./new-message";

export const metadata: Metadata = { title: "Messages" };

const when = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" });

async function Messages({ searchParams }: { searchParams: Promise<{ child?: string; new?: string }> }) {
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const sp = await searchParams;
  const threads = await parentThreads(createAdminClient(), fam.guardianIds);
  const name = new Map(fam.kids.map((k) => [k.student_id, k.first_name]));
  const writing = sp.new === "1" || threads.length === 0;
  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-3">
        <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Messages</h1>
        {!writing && <Link href="/parent/messages?new=1" className="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90">New message</Link>}
      </div>
      {writing && (
        <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="new-h">
          <h2 id="new-h" className="font-semibold text-ink">Write to the school</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">To your child&apos;s class teacher or the school office. They reply here, in the portal.</p>
          <NewMessage kids={fam.kids.map((k) => ({ id: k.student_id, name: `${k.first_name} ${k.last_name}` }))} preset={sp.child} />
        </section>
      )}
      {threads.length > 0 && (
        <section className="motion-rise overflow-hidden rounded-2xl border border-border bg-card" aria-label="Conversations">
          <ul className="divide-y divide-border">
            {threads.map((t) => {
              const unread = unreadForParent(t);
              return (
                <li key={t.id}>
                  <Link href={`/parent/messages/${t.id}`} className="flex items-start gap-3 px-5 py-4 transition-colors hover:bg-muted/50">
                    <span aria-hidden className={cn("mt-2 size-2 shrink-0 rounded-full", unread ? "bg-brand" : "bg-transparent")} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className={cn("truncate text-sm text-ink", unread && "font-semibold")}>{t.subject}</p>
                        <span className="shrink-0 text-xs text-muted-foreground">{when(t.last_message_at)}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">To {RECIPIENT_LABEL[t.recipient].toLowerCase()} · about {name.get(t.student_id) ?? "your child"}</p>
                      <div className="mt-1.5 flex gap-1.5">
                        {unread && <Badge>New reply</Badge>}
                        {t.status === "closed" && <Badge variant="secondary">Done</Badge>}
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {threads.length === 0 && !writing && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><MessageSquare className="size-4" aria-hidden /> No messages yet.</p>
      )}
    </div>
  );
}

export default function ParentMessagesPage(props: { searchParams: Promise<{ child?: string; new?: string }> }) {
  return <PortalFrame><Messages {...props} /></PortalFrame>;
}
