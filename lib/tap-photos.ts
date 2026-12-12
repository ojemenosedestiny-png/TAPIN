/**
 * Photo at every tap: pure rules, unit tested. lib/tap-photos-server.ts does the work.
 *
 * Who is snapped: a child whose parents gave photo consent (students.consent_at), at a tap in or out;
 * and, if the school allows it, the adult whose card opens a pickup or completes a drop-off.
 * Never staff (they have their own check-in photo), never a child without consent.
 */

/** How long a child's alert waits for the kiosk's photo before going without it. */
export const PHOTO_HOLD_MS = 15_000;
export const DEFAULT_RETENTION_DAYS = 30;

/** Tap results whose photo is kept: the child's sign-in/out, and the adult's pickup or drop-off tap. */
const CHILD_RESULTS = new Set(["signed_in", "signed_out", "pickup", "held", "handover"]);
const ADULT_RESULTS = new Set(["pickup", "dropped_off"]);

export type TapForPhoto = { holder_type: string | null; result: string };

/** Whether a tap's photo may be kept, given the child's consent and the school's adult setting. */
export function photoAllowed(tap: TapForPhoto, o: { consent: boolean; snapAdults: boolean }): boolean {
  if (tap.holder_type === "student") return o.consent && CHILD_RESULTS.has(tap.result);
  if (tap.holder_type === null) return o.snapAdults && ADULT_RESULTS.has(tap.result);
  return false;
}

/** <school>/tap-photos/<date>/<tap id>.jpg in the private photos bucket. */
export function tapPhotoPath(schoolId: string, date: string, tapId: number): string {
  return `${schoolId}/tap-photos/${date}/${tapId}.jpg`;
}

/** Day folders strictly older than this (YYYY-MM-DD) are deleted. */
export function retentionCutoff(now: Date, days: number): string {
  const d = Math.min(365, Math.max(1, Math.floor(days || DEFAULT_RETENTION_DAYS)));
  return new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
}

/** The alert type that carries a photo, e.g. "arrival" → "arrival_photo" (its own approved WhatsApp template). */
export function photoTemplateType(type: string): string {
  return `${type}_photo`;
}
