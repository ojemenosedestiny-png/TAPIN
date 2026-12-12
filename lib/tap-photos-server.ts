/**
 * Photo at every tap, server side. The kiosk sends the photo it took at a tap (by the tap's client id);
 * it is kept only when the rules allow (lib/tap-photos.ts), stored privately with the tap, and any alert
 * waiting for it is released at once. Photos older than the school's retention period are deleted nightly.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import type { KioskDevice } from "@/lib/kiosk-auth";
import { PHOTO_BUCKET } from "@/lib/photos";
import { decodeKioskPhoto } from "@/lib/staff-security";
import { localDate } from "@/lib/time";
import { schoolHas } from "@/lib/plans";
import { processOutbox } from "@/lib/alerts";
import { DEFAULT_RETENTION_DAYS, photoAllowed, retentionCutoff, tapPhotoPath } from "@/lib/tap-photos";

type Db = ReturnType<typeof createAdminClient>;

export type PhotoSettings = { retentionDays: number; snapAdults: boolean };

export async function photoSettings(db: Db, schoolId: string): Promise<PhotoSettings> {
  const { data } = await db.from("photo_snap_settings").select("retention_days, snap_adults").eq("school_id", schoolId).maybeSingle();
  return { retentionDays: (data?.retention_days as number | undefined) ?? DEFAULT_RETENTION_DAYS, snapAdults: (data?.snap_adults as boolean | undefined) ?? true };
}

export type SavePhotoResult = "saved" | "not_kept" | "no_tap" | "bad_photo" | "off";

/**
 * A photo (JPEG data URL, or "" when the camera failed) for one of this kiosk's taps.
 * Whatever happens, alerts waiting for this tap's photo go out now (with or without it).
 */
export async function saveTapPhoto(db: Db, device: KioskDevice, clientId: string, photo: string): Promise<SavePhotoResult> {
  const school = device.school;
  const { data: tap } = await db.from("tap_events").select("id, holder_type, holder_id, result, tapped_at, photo_path")
    .eq("device_id", device.id).eq("client_id", clientId).maybeSingle();
  if (!tap) return "no_tap";

  let outcome: SavePhotoResult = "not_kept";
  if (!(await schoolHas(db, school.id, "photo_snap"))) outcome = "off";
  else if (photo && !tap.photo_path) {
    const bytes = decodeKioskPhoto(photo);
    if (!bytes) outcome = "bad_photo";
    else {
      const [settings, consent] = await Promise.all([
        photoSettings(db, school.id),
        tap.holder_type === "student"
          ? db.from("students").select("consent_at").eq("id", tap.holder_id).eq("school_id", school.id).maybeSingle().then((r) => !!r.data?.consent_at)
          : Promise.resolve(false),
      ]);
      if (photoAllowed({ holder_type: tap.holder_type as string | null, result: tap.result as string }, { consent, snapAdults: settings.snapAdults })) {
        const path = tapPhotoPath(school.id, localDate(new Date(tap.tapped_at as string), school.timezone), tap.id as number);
        const { error } = await db.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: true });
        if (error) console.error("tap photo upload", error.message);
        else {
          await db.from("tap_events").update({ photo_path: path }).eq("id", tap.id).is("photo_path", null);
          outcome = "saved";
        }
      }
    }
  } else if (tap.photo_path) outcome = "saved";

  // Release the alerts held for this photo, and send them.
  const { data: released } = await db.from("sms_logs").update({ next_attempt_at: new Date().toISOString() })
    .eq("school_id", school.id).eq("status", "queued").eq("vars->>photo_tap", String(tap.id)).select("id");
  if (released?.length) await processOutbox(db, { limit: 20, schoolId: school.id });
  return outcome;
}

/** Nightly: deletes tap photos older than each school's retention period (and unlinks them from the taps). */
export async function purgeOldTapPhotos(db: Db, now: Date): Promise<number> {
  const [{ data: schools }, { data: settings }] = await Promise.all([
    db.from("schools").select("id"),
    db.from("photo_snap_settings").select("school_id, retention_days"),
  ]);
  const daysOf = new Map(((settings ?? []) as { school_id: string; retention_days: number }[]).map((s) => [s.school_id, s.retention_days]));
  let removed = 0;
  for (const s of schools ?? []) {
    const cutoff = retentionCutoff(now, daysOf.get(s.id as string) ?? DEFAULT_RETENTION_DAYS);
    const { data: days } = await db.storage.from(PHOTO_BUCKET).list(`${s.id}/tap-photos`, { limit: 1000 });
    for (const day of (days ?? []).filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.name) && f.name < cutoff)) {
      const folder = `${s.id}/tap-photos/${day.name}`;
      for (;;) {
        const { data: files } = await db.storage.from(PHOTO_BUCKET).list(folder, { limit: 1000 });
        const paths = (files ?? []).map((f) => `${folder}/${f.name}`);
        if (!paths.length) break;
        const { error } = await db.storage.from(PHOTO_BUCKET).remove(paths);
        if (error) break;
        await db.from("tap_events").update({ photo_path: null }).in("photo_path", paths);
        removed += paths.length;
        if (paths.length < 1000) break;
      }
    }
  }
  return removed;
}
