import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { routeList, transportStudents } from "@/lib/transport-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { ChildrenPicker } from "../forms";

export const metadata: Metadata = { title: "Children per bus" };

const select = "h-9 rounded-md border border-input bg-card px-3 text-sm text-ink shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export default async function TransportChildrenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireSchoolArea("transport");
  await requireFeature(user.schoolId, "transport");
  const sp = await searchParams;
  const classId = uuid(sp.class);
  const routeId = uuid(sp.route);
  const show = sp.show === "bus" ? "bus" : "all";
  const db = createAdminClient();
  const [{ data: classes }, routes, students] = await Promise.all([
    db.from("classes").select("id, name").eq("school_id", user.schoolId).order("name"),
    routeList(db, user.schoolId),
    transportStudents(db, user.schoolId, { classId, routeId, onlyBus: show === "bus" }),
  ]);

  return (
    <>
      <Link href="/transport" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Transport</Link>
      <PageHeader title="Children per bus" description="Choose children, then place them on a route and stop. They're marked “School bus” for the gate too." />
      <form className="mb-4 flex flex-wrap items-end gap-2" aria-label="Filter children">
        <label className="space-y-1 text-sm"><span className="block font-medium text-ink">Class</span>
          <select name="class" defaultValue={classId ?? ""} className={select}><option value="">All classes</option>{(classes ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="space-y-1 text-sm"><span className="block font-medium text-ink">Route</span>
          <select name="route" defaultValue={routeId ?? ""} className={select}><option value="">Any</option>{routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        </label>
        <label className="space-y-1 text-sm"><span className="block font-medium text-ink">Show</span>
          <select name="show" defaultValue={show} className={select}><option value="all">Everyone</option><option value="bus">On a bus only</option></select>
        </label>
        <Button type="submit" variant="outline" size="sm" className="h-9">Show</Button>
      </form>
      <ChildrenPicker students={students} routes={routes.map((r) => ({ id: r.id, name: r.name, bus: r.bus, stops: r.stops.map((s) => ({ id: s.id, name: s.name })) }))} />
    </>
  );
}
