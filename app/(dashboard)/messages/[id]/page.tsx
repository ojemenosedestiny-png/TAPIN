import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { markStaffRead, staffThread } from "@/lib/messages-server";
import { RECIPIENT_LABEL } from "@/lib/parent-portal";
import { Badge } from "@/components/ui/badge";
import { Conversation } from "@/components/messages/conversation";
import { ReplyForm } from "@/components/messages/reply-form";
import { replyToParent } from "../actions";
import { StatusButton } from "./status-button";

export const metadata: Metadata = { title: "Conversation" };

export default async function ThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSchoolArea("messages");
  await requireFeature(user.schoolId, "parent_portal");
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = createAdminClient();
  const me = { id: user.id, role: user.role, schoolId: user.schoolId };
  const t = await staffThread(db, me, id);
  if (!t) notFound();
  if (t.unread) await markStaffRead(db, me, id);
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/messages" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-ink"><ChevronLeft className="size-4" aria-hidden /> Messages</Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-semibold text-ink sm:text-[28px]">{t.subject}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t.parent} about {t.child}{t.class_name ? ` · ${t.class_name}` : ""}</p>
          <div className="mt-2 flex gap-1.5">
            <Badge variant="outline">{RECIPIENT_LABEL[t.recipient]}</Badge>
            {t.status === "closed" && <Badge variant="secondary">Done</Badge>}
          </div>
        </div>
        <StatusButton threadId={t.id} status={t.status} />
      </div>
      <section className="surface rounded-xl p-4 sm:p-6">
        <Conversation messages={t.messages} mine="staff" parentName={t.parent} />
        <div className="mt-6 border-t border-border pt-4">
          <ReplyForm action={replyToParent} threadId={t.id} placeholder={`Reply to ${t.parent}…`} />
          <p className="mt-2 text-xs text-muted-foreground">The parent sees your reply, with your name, the next time they open the parent portal.</p>
        </div>
      </section>
    </div>
  );
}
