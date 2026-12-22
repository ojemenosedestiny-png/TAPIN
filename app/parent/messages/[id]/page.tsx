import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { RECIPIENT_LABEL, unreadForParent } from "@/lib/parent-portal";
import { markParentRead, myFamily, parentThread } from "@/lib/parent-portal-server";
import { PortalFrame } from "@/components/parent/portal-frame";
import { Conversation } from "@/components/messages/conversation";
import { ReplyForm } from "@/components/messages/reply-form";
import { Badge } from "@/components/ui/badge";
import { replyAsParent } from "../actions";

export const metadata: Metadata = { title: "Conversation" };

async function Thread({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const db = createAdminClient();
  const t = await parentThread(db, id, fam.guardianIds);
  if (!t) notFound();
  if (unreadForParent(t)) await markParentRead(db, id, fam.guardianIds);
  const kid = fam.kids.find((k) => k.student_id === t.student_id);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading text-2xl font-semibold leading-tight text-ink sm:text-[28px]">{t.subject}</h1>
        <p className="mt-1 text-sm text-muted-foreground">To {RECIPIENT_LABEL[t.recipient].toLowerCase()} · about {kid?.first_name ?? "your child"}</p>
        {t.status === "closed" && <Badge variant="secondary" className="mt-2">The school marked this done. You can still reply.</Badge>}
      </div>
      {sp.sent === "1" && <p role="status" className="rounded-xl bg-brand-light px-4 py-3 text-sm text-brand-dark">Sent. The school will reply here.</p>}
      <section className="motion-rise rounded-2xl border border-border bg-card p-4 sm:p-5">
        <Conversation messages={t.messages} mine="parent" parentName="You" />
        <div className="mt-6 border-t border-border pt-4">
          <ReplyForm action={replyAsParent} threadId={t.id} />
        </div>
      </section>
    </div>
  );
}

export default function ParentThreadPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ sent?: string }> }) {
  return <PortalFrame back={{ href: "/parent/messages", label: "Messages" }}><Thread {...props} /></PortalFrame>;
}
