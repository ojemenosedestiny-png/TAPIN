import type { Metadata } from "next";
import Link from "next/link";
import { ShoppingCart, Smartphone } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { deviceStatus, type DeviceStatus } from "@/lib/devices";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { RegisterDevice } from "./register-device";
import { ClassroomForm } from "../timetable/forms";
import { deleteClassroom } from "../timetable/actions";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { revokeDevice, unlockCodeEntry } from "./actions";
import { codeLockedNow } from "@/lib/handover";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Devices" };

const STATUS: Record<DeviceStatus, [PillTone, string]> = {
  online: ["green", "Online"],
  offline: ["red", "Offline"],
  never: ["slate", "Not connected yet"],
  revoked: ["slate", "Revoked"],
};

export default async function DevicesPage() {
  const user = await requireSchoolArea("devices");
  const supabase = await createClient();
  const walletOn = await schoolHas(createAdminClient(), user.schoolId, "wallet");
  const { data: vendors } = walletOn ? await supabase.from("vendors").select("id, name").order("name") : { data: [] as { id: string; name: string }[] };
  const shop = new Map((vendors ?? []).map((v) => [v.id, v.name]));
  const readersOn = await schoolHas(createAdminClient(), user.schoolId, "class_mode");
  const { data: classes } = readersOn ? await supabase.from("classes").select("id, name").order("name") : { data: [] as { id: string; name: string }[] };
  const room = new Map((classes ?? []).map((c) => [c.id, c.name]));
  const { data: devices } = await supabase.from("devices").select("id, name, last_seen, revoked_at, created_at, code_locked_until, vendor_id, class_id, shared_room").order("revoked_at", { nullsFirst: true }).order("name");
  // Student sign-in laptops (once the sign-in update is on the database).
  const laptopRows = await supabase.from("devices").select("id").eq("student_login", true);
  const laptopsOn = !laptopRows.error;
  const laptops = new Set((laptopRows.data ?? []).map((d) => d.id));
  // The lesson loop: classrooms, their boards, and readers placed in a room.
  const loopOn = await schoolHas(createAdminClient(), user.schoolId, "lesson_loop");
  const { data: classrooms } = loopOn
    ? await createAdminClient().from("classrooms").select("id, name, class_id").eq("school_id", user.schoolId).order("name")
    : { data: [] as { id: string; name: string; class_id: string | null }[] };
  const roomName = new Map((classrooms ?? []).map((r) => [r.id, r.name]));
  const placed = loopOn ? await supabase.from("devices").select("id, board, classroom_id").not("classroom_id", "is", null) : { data: [] };
  const where = new Map(((placed.data ?? []) as { id: string; board: boolean; classroom_id: string }[]).map((d) => [d.id, d]));
  // Transport: bus readers.
  const transportOn = await schoolHas(createAdminClient(), user.schoolId, "transport");
  const { data: buses } = transportOn
    ? await createAdminClient().from("buses").select("id, name").eq("school_id", user.schoolId).eq("active", true).order("name")
    : { data: [] as { id: string; name: string }[] };
  const busRows = transportOn ? await supabase.from("devices").select("id, bus_id").not("bus_id", "is", null) : { data: [] };
  const allBuses = transportOn ? await createAdminClient().from("buses").select("id, name").eq("school_id", user.schoolId) : { data: [] };
  const busName = new Map(((allBuses.data ?? []) as { id: string; name: string }[]).map((b) => [b.id, b.name]));
  const busOf = new Map(((busRows.data ?? []) as { id: string; bus_id: string }[]).map((d) => [d.id, d.bus_id]));
  const { data: allClasses } = loopOn && !readersOn ? await supabase.from("classes").select("id, name").order("name") : { data: classes };

  return (
    <>
      <PageHeader title="Devices" description={walletOn || readersOn ? `Gate kiosks${walletOn ? ", tuck-shop tills" : ""}${readersOn ? ", class readers" : ""}. A device counts as offline after 10 minutes without checking in.` : "Gate kiosks. A kiosk counts as offline after 10 minutes without checking in."}>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/orders"><ShoppingCart className="size-4" /> Order another kiosk</Link></Button>
          <RegisterDevice vendors={vendors ?? []} classes={classes ?? []} studentLaptops={laptopsOn} classrooms={classrooms ?? []} buses={buses ?? []} />
        </div>
      </PageHeader>

      {(devices ?? []).length === 0 ? (
        <EmptyState icon={<Smartphone className="size-7" aria-hidden />} title="No kiosks yet"
          body="Register the Android phone or tablet at your gate to get its device token." action={<RegisterDevice vendors={vendors ?? []} classes={classes ?? []} studentLaptops={laptopsOn} classrooms={classrooms ?? []} buses={buses ?? []} />} />
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {(devices ?? []).map((d) => {
            const st = deviceStatus(d);
            const [tone, label] = STATUS[st];
            return (
              <li key={d.id} className="surface rounded-xl p-5 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="flex size-10 items-center justify-center rounded-full bg-brand-light text-brand"><Smartphone className="size-5" aria-hidden /></span>
                    <div>
                      <p className="font-semibold text-ink [overflow-wrap:anywhere]">{d.name}{d.vendor_id && <span className="font-normal text-muted-foreground"> · Till for {shop.get(d.vendor_id) ?? "a shop"}</span>}{d.class_id && <span className="font-normal text-muted-foreground"> · Class reader for {room.get(d.class_id) ?? "a class"}</span>}{d.shared_room && <span className="font-normal text-muted-foreground"> · Shared-room reader</span>}{laptops.has(d.id) && <span className="font-normal text-muted-foreground"> · Student sign-in laptop</span>}{busOf.has(d.id) && <span className="font-normal text-muted-foreground"> · Bus reader for {busName.get(busOf.get(d.id)!) ?? "a bus"}</span>}{where.get(d.id)?.board ? <span className="font-normal text-muted-foreground"> · Smart board in {roomName.get(where.get(d.id)!.classroom_id) ?? "a room"}</span> : where.has(d.id) ? <span className="font-normal text-muted-foreground"> · in {roomName.get(where.get(d.id)!.classroom_id) ?? "a room"}</span> : null}</p>
                      {where.get(d.id)?.board && !d.revoked_at && <p className="text-xs text-muted-foreground">Opens at <span className="font-mono break-all">/board/{where.get(d.id)!.classroom_id}</span></p>}
                      <p className="text-xs text-muted-foreground">
                        {d.last_seen ? `Last seen ${new Date(d.last_seen).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}` : `Registered ${new Date(d.created_at).toLocaleDateString("en-NG", { dateStyle: "medium" })}`}
                      </p>
                    </div>
                  </div>
                  <StatusPill tone={tone}>{label}</StatusPill>
                </div>
                {!d.revoked_at && d.code_locked_until && codeLockedNow(d.code_locked_until) && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <span>Pickup code entry locked until {new Date(d.code_locked_until).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Lagos" })} after 5 wrong codes.</span>
                    <ConfirmAction action={unlockCodeEntry} fields={{ id: d.id }} title={`Unlock pickup codes on ${d.name}?`} destructive={false}
                      description="Only unlock once you've checked who was trying codes. Five more wrong codes lock it again."
                      confirmLabel="Unlock" trigger={<Button variant="outline" size="sm">Unlock</Button>} />
                  </div>
                )}
                {!d.revoked_at && (
                  <div className="mt-4 flex justify-end">
                    <ConfirmAction action={revokeDevice} fields={{ id: d.id }} title={`Revoke ${d.name}?`}
                      description="Use this if the device is lost or stolen. Its token stops working immediately and taps from it are refused. Register a new kiosk to replace it."
                      confirmLabel="Revoke device" trigger={<Button variant="outline" size="sm" className="text-red-700">Revoke</Button>} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {loopOn && (
        <section className="mt-8 grid gap-6 lg:grid-cols-[1fr_360px]" aria-labelledby="rooms-title">
          <div className="surface rounded-xl">
            <div className="border-b border-border px-5 py-4">
              <h2 id="rooms-title" className="font-semibold text-ink">Classrooms</h2>
              <p className="text-sm text-muted-foreground">A room can have a smart board and a class reader. Its board shows the lesson running in it.</p>
            </div>
            {(classrooms ?? []).length === 0 ? <p className="p-5 text-sm text-muted-foreground">No classrooms yet.</p> : (
              <ul className="divide-y divide-border">
                {(classrooms ?? []).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3">
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer text-sm text-ink">
                        {r.name}{r.class_id ? <span className="text-muted-foreground"> · home room of {(allClasses ?? []).find((c) => c.id === r.class_id)?.name ?? "a class"}</span> : null}
                      </summary>
                      <div className="mt-3 max-w-sm"><ClassroomForm room={r} classes={allClasses ?? []} /></div>
                    </details>
                    <ConfirmDelete action={deleteClassroom} id={r.id} label="Delete" title={`Delete ${r.name}?`} body="Lessons on the timetable in this room go back to the class's home room." />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <aside className="surface h-fit rounded-xl p-5">
            <h2 className="mb-4 font-semibold text-ink">Add a classroom</h2>
            <ClassroomForm classes={allClasses ?? []} />
          </aside>
        </section>
      )}
    </>
  );
}
