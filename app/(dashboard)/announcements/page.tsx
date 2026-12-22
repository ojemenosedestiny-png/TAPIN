import type { Metadata } from "next";
import { Megaphone } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolAnnouncements } from "@/lib/messages-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { AnnouncementForm } from "./form";
import { removeAnnouncementAction } from "./actions";

export const metadata: Metadata = { title: "Announcements" };

const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" });

export default async function AnnouncementsPage() {
  const user = await requireSchoolArea("announcements");
  await requireFeature(user.schoolId, "parent_portal");
  const db = createAdminClient();
  const [list, { data: classes }] = await Promise.all([
    schoolAnnouncements(db, user.schoolId),
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name").limit(500),
  ]);
  return (
    <>
      <PageHeader title="Announcements" description="Notices for parents in the parent portal: to every parent, or to one class." />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className="surface order-2 rounded-xl p-5 lg:order-1" aria-labelledby="posted-h">
          <h2 id="posted-h" className="font-semibold text-ink">Posted</h2>
          {list.length === 0 ? (
            <div className="mt-6 flex flex-col items-center gap-2 py-8 text-center">
              <span className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground"><Megaphone className="size-5" aria-hidden /></span>
              <p className="font-medium text-ink">Nothing posted yet</p>
              <p className="max-w-sm text-sm text-muted-foreground">Post your first announcement: it shows at the top of the parent portal for the parents you choose.</p>
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {list.map((a) => (
                <li key={a.id} className="py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{a.title}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <Badge variant="outline" className="mr-2">{a.audience === "school" ? "Every parent" : a.class_name ?? "One class"}</Badge>
                        {when(a.posted_at)}{a.posted_by ? ` · ${a.posted_by}` : ""}
                      </p>
                    </div>
                    <ConfirmDelete action={removeAnnouncementAction} id={a.id} label="Remove" title="Remove this announcement?" body="Parents will no longer see it in the portal." variant="ghost" />
                  </div>
                  <p className="mt-2 whitespace-pre-line text-sm text-ink">{a.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="surface order-1 h-fit rounded-xl p-5 lg:order-2" aria-labelledby="new-h">
          <h2 id="new-h" className="mb-4 font-semibold text-ink">New announcement</h2>
          <AnnouncementForm classes={(classes ?? []) as { id: string; name: string }[]} />
        </section>
      </div>
    </>
  );
}
