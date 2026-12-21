import { isAdminRole } from "@/lib/auth/roles";
import type { Metadata } from "next";
import Link from "next/link";
import { Baby, Siren, TriangleAlert } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { callState, type RoomChild } from "@/lib/church-room";
import { hallReady, roomsFor, roomView } from "@/lib/church-room-server";
import { activeEmergency } from "@/lib/emergency-server";
import { getSchoolAccess } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { EmptyState } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { BringHere, ChildCard } from "./child-card";

export const metadata: Metadata = { title: "Room list" };

/**
 * A room leader's page, on their own phone: the children in their room now. Read with the server key, because a leader
 * can't read family records directly: roomsFor decides which rooms, and only those rooms' notes are ever read.
 */
export default async function RoomPage({ searchParams }: { searchParams: Promise<{ room?: string }> }) {
  const user = await requireSchoolArea("room");
  await requireFeature(user.schoolId, "church_checkin");
  const db = createAdminClient();
  const [{ rooms }, { data: church }, access, sp] = await Promise.all([
    roomsFor(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single(), getSchoolAccess(db, user.schoolId), searchParams,
  ]);
  const room = rooms.find((r) => r.id === sp.room) ?? rooms[0];
  if (!room) {
    const admin = isAdminRole(user.role);
    return <EmptyState icon={<Baby className="size-7" aria-hidden />} title="No room yet"
      body={admin ? "Add your rooms first, then choose who leads each one." : "Ask your church admin to choose your room. It will show here by itself."}
      action={admin ? <Button asChild><Link href="/rooms">Add rooms</Link></Button> : undefined} />;
  }
  const tz = (church?.timezone as string | undefined) ?? "Africa/Lagos";
  const now = new Date();
  const [view, emergency, hall] = await Promise.all([
    roomView(db, { id: user.schoolId, timezone: tz }, room.id, now),
    access.features.emergency ? activeEmergency(db, user.schoolId) : Promise.resolve(null),
    access.features.call_parent ? hallReady(db, user.schoolId) : Promise.resolve(false),
  ]);
  const count = view.rooms.find((r) => r.id === room.id)?.inside ?? 0;
  const full = count >= room.capacity;
  const waiting = view.children.filter((c) => c.state !== "in");
  const late = waiting.some((c) => c.state === "late");
  const allergies = view.children.filter((c) => c.allergy);
  const others = view.rooms.filter((r) => r.id !== room.id);
  const card = (c: RoomChild) => (
    <ChildCard key={c.checkin} child={c} others={others} canCall={access.features.call_parent} hall={hall}
      call={c.call && { id: c.call.id, reason: c.call.reason, state: callState(c.call, now), time: friendlyTime(c.call.sent_at ?? c.call.at, tz) }} />
  );
  const inRoom = view.children.filter((c) => c.state === "in");

  return (
    <div className="mx-auto max-w-2xl">
      <AutoRefresh seconds={10} />
      {emergency && (
        <Link href="/emergency" className="mb-5 flex items-center gap-3 rounded-2xl bg-red-700 px-4 py-4 text-white">
          <Siren className="size-6 shrink-0" aria-hidden />
          <span><span className="block font-semibold">{emergency.kind === "drill" ? "Drill in progress" : "Emergency roll call"}</span><span className="text-sm">Open the list and tick each child safe</span></span>
        </Link>
      )}

      {rooms.length > 1 && (
        <nav aria-label="Your rooms" className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {rooms.map((r) => (
            <Link key={r.id} href={`/room?room=${r.id}`} aria-current={r.id === room.id ? "page" : undefined}
              className={cn("flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm font-medium ring-1 ring-inset", r.id === room.id ? "bg-brand text-primary-foreground ring-brand" : "bg-card text-ink ring-border")}>{r.name}</Link>
          ))}
        </nav>
      )}

      <header className="mb-5 flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate font-heading text-[28px] font-semibold leading-tight text-ink">{room.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{view.services.length ? view.services.map((s) => `${s.name}, ends ${friendlyTime(s.ends_at, tz)}`).join(" · ") : "No service now"}</p>
        </div>
        <p className={cn("shrink-0 text-right text-sm", full ? "text-amber-800" : "text-muted-foreground")}>
          <span className={cn("block font-heading text-3xl font-semibold leading-none tabular-nums", full ? "text-amber-800" : "text-ink")}>{count}</span>
          of {room.capacity}{full ? ", full" : ""}
        </p>
      </header>

      {allergies.length > 0 && (
        <div className="mb-5 rounded-2xl bg-red-50 px-4 py-3 text-red-900 ring-1 ring-red-200">
          <p className="flex items-center gap-2 font-semibold"><TriangleAlert className="size-5 shrink-0" aria-hidden /> Before you give a snack</p>
          <ul className="mt-1.5 space-y-0.5 text-sm">
            {allergies.map((c) => <li key={c.checkin}><span className="font-semibold">{c.first}</span> ({c.code}): {c.allergy}</li>)}
          </ul>
        </div>
      )}

      {view.unplaced.length > 0 && (
        <section aria-labelledby="loose" className="mb-6">
          <h2 id="loose" className="mb-2 text-base font-semibold text-ink">No room for their age</h2>
          <ul className="surface divide-y divide-border rounded-2xl">
            {view.unplaced.map((c) => (
              <li key={c.checkin} className="flex items-center justify-between gap-3 px-4 py-3">
                <p className="min-w-0 truncate font-medium text-ink">{c.first} <span className="font-mono text-sm text-muted-foreground">{c.code}</span></p>
                <BringHere checkin={c.checkin} room={room.id} first={c.first} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {waiting.length > 0 && (
        <section aria-labelledby="waiting" className="mb-6">
          <h2 id="waiting" className={cn("mb-2 text-base font-semibold", late ? "text-red-800" : "text-ink")}>Not collected yet ({waiting.length})</h2>
          <ul className="space-y-3">{waiting.map(card)}</ul>
        </section>
      )}

      {inRoom.length > 0 ? (
        <section aria-labelledby="in"><h2 id="in" className="mb-2 text-base font-semibold text-ink">In the room ({inRoom.length})</h2><ul className="space-y-3">{inRoom.map(card)}</ul></section>
      ) : waiting.length === 0 && (
        <EmptyState icon={<Baby className="size-7" aria-hidden />} title="Nobody in this room" body={view.services.length ? "Children show here as soon as they are checked in at the desk." : "Children show here once check-in opens for a service."} />
      )}
    </div>
  );
}
