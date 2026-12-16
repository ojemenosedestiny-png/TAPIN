/**
 * The choice after a staff menu tap (server only), shared by lessons (/api/lesson) and stepping out (/api/kiosk/break).
 * Only valid for a menu tap made on this same kiosk in the last two minutes, so a kiosk can't act for someone who didn't tap.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import type { KioskDevice } from "@/lib/kiosk-auth";
import { MENU_CHOICE_MS } from "@/lib/lessons";
import { greetingForHour } from "@/lib/greeting";
import { PHOTO_BUCKET } from "@/lib/photos";
import { friendlyTime, localHour } from "@/lib/time";

type Db = ReturnType<typeof createAdminClient>;
export type MenuPerson = { name: string; first_name: string; photo_url: string | null; time: string; greeting: string };

export async function staffFromMenuTap(db: Db, device: KioskDevice, tapId: number, now: Date): Promise<
  { ok: true; staffId: string; tapId: number; person: MenuPerson } | { ok: false; status: number; error: string }
> {
  const school = device.school;
  const { data: tap } = await db.from("tap_events").select("id, holder_id, tapped_at")
    .eq("id", tapId).eq("device_id", device.id).eq("school_id", school.id).eq("holder_type", "staff").eq("result", "menu").maybeSingle();
  if (!tap?.holder_id || now.getTime() - new Date(tap.tapped_at).getTime() > MENU_CHOICE_MS) {
    return { ok: false, status: 409, error: "That took too long. Please tap your card again." };
  }
  const { data: staff } = await db.from("staff").select("name, photo_url, status").eq("id", tap.holder_id).maybeSingle();
  if (!staff || staff.status !== "active") return { ok: false, status: 403, error: "This card is not active." };
  let photo_url: string | null = null;
  if (staff.photo_url) {
    const { data } = await db.storage.from(PHOTO_BUCKET).createSignedUrl(staff.photo_url, 120);
    photo_url = data?.signedUrl ?? null;
  }
  return {
    ok: true, staffId: tap.holder_id as string, tapId: tap.id as number,
    person: {
      name: staff.name as string, first_name: (staff.name as string).split(" ")[0]!, photo_url,
      time: friendlyTime(now, school.timezone), greeting: greetingForHour(localHour(now, school.timezone)),
    },
  };
}
