import type { Metadata } from "next";
import { DoorOpen, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolTeam } from "@/lib/team";
import { ageGaps, ageInMonths, roomAgesText, roomForAge, type Room } from "@/lib/church";
import { fetchAllPages } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { RoomDialog, type Leader } from "./room-dialog";
import { deleteRoom } from "./actions";

export const metadata: Metadata = { title: "Rooms" };

export default async function RoomsPage() {
  const user = await requireSchoolArea("rooms");
  await requireFeature(user.schoolId, "church_checkin");
  const db = await createClient();
  const [{ data: church }, { data }, kids, logins, { data: leads }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("rooms").select("id, name, min_age_months, max_age_months, capacity").order("min_age_months").order("name"),
    fetchAllPages<{ date_of_birth: string | null }>((from, to) => db.from("students").select("date_of_birth").eq("status", "active").order("id").range(from, to)),
    schoolTeam(createAdminClient(), user.schoolId, "teacher"),
    db.from("room_leaders").select("room_id, user_id"),
  ]);
  const people = logins as Leader[];
  const leading = (room: string) => (leads ?? []).filter((l) => l.room_id === room).map((l) => l.user_id as string);
  const names = (room: string) => people.filter((p) => leading(room).includes(p.id)).map((p) => p.name).join(", ");
  const rooms = (data ?? []) as Room[];
  const today = localDate(new Date(), church?.timezone ?? "Africa/Lagos");
  const registered = new Map<string, number>();
  let without = 0;
  for (const k of kids) {
    const room = k.date_of_birth ? roomForAge(rooms, ageInMonths(k.date_of_birth, today)) : null;
    if (room) registered.set(room.id, (registered.get(room.id) ?? 0) + 1);
    else without++;
  }
  const gaps = ageGaps(rooms);

  return (
    <>
      <PageHeader title="Rooms" description="Each child goes to the room for their age. A leader can move a child for the day."><RoomDialog people={people} /></PageHeader>
      {rooms.length > 0 && (gaps.length > 0 || without > 0) && (
        <p role="status" className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
          {gaps.length > 0 && <>No room covers age {gaps.join(", ")}. </>}
          {without > 0 && <>{without} registered {without === 1 ? "child has" : "children have"} no room for their age.</>}
        </p>
      )}
      {rooms.length === 0 ? (
        <EmptyState icon={<DoorOpen className="size-7" aria-hidden />} title="No rooms yet" body="Add your rooms, for example Crèche for ages 0 to 2 and Toddlers for ages 3 to 5." action={<RoomDialog people={people} />} />
      ) : (
        <div className="surface overflow-x-auto rounded-xl">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/60 text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">Room</th>
                <th scope="col" className="px-4 py-3 font-medium">Ages</th>
                <th scope="col" className="px-4 py-3 font-medium">Most children</th>
                <th scope="col" className="px-4 py-3 font-medium">Registered at this age</th>
                <th scope="col" className="px-4 py-3 font-medium">Leaders</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {rooms.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-4 py-3 font-medium text-ink">{r.name}</td>
                  <td className="px-4 py-3">{roomAgesText(r)}</td>
                  <td className="px-4 py-3">{r.capacity}</td>
                  <td className="px-4 py-3">{registered.get(r.id) ?? 0}</td>
                  <td className="px-4 py-3">{names(r.id) || <span className="text-muted-foreground">None yet</span>}</td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-1">
                      <RoomDialog existing={r} people={people} leading={leading(r.id)} />
                      <ConfirmAction action={deleteRoom} fields={{ id: r.id }} title={`Delete ${r.name}?`} description="Children of this age will have no room until you add another." confirmLabel="Delete room"
                        trigger={<Button variant="ghost" size="sm" aria-label={`Delete ${r.name}`}><Trash2 className="size-4" aria-hidden /></Button>} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
