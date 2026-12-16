import type { createAdminClient } from "@/lib/supabase/admin";
import { hashQrToken, newQrToken } from "@/lib/pickup";
import { SITE_URL } from "@/lib/site";
import { whatsappTemplateFor } from "@/lib/termii";
import { localDate } from "@/lib/time";

type Db = ReturnType<typeof createAdminClient>;

/** The service day a pass is for: it ends at noon on the day after. */
export function passDay(until: string, tz: string): string {
  return localDate(new Date(Date.parse(until) - 86_400_000), tz);
}
export const passLink = (token: string) => `${SITE_URL}/pass/${token}`;

/**
 * Gives a parent a pass for the next service day and sends them its link on WhatsApp. token: the one already on the
 * phone that filled in the form. Null when they aren't a parent here, or may no longer collect.
 */
export async function issuePass(db: Db, o: { schoolId: string; schoolName: string; guardianId: string; actorId: string; token?: string | null }): Promise<{ link: string; until: string; queued: boolean } | null> {
  const token = o.token ?? newQrToken();
  const { data: until, error } = await db.rpc("church_issue_pass", { p_school: o.schoolId, p_guardian: o.guardianId, p_hash: hashQrToken(token), p_actor: o.actorId });
  if (error) console.error("church pass", error.code);
  if (error || !until) return null;
  const link = passLink(token);
  let queued = false;
  const { data: parent } = await db.from("guardians").select("phone").eq("id", o.guardianId).eq("school_id", o.schoolId).single();
  if (parent) {
    const { error: e } = await db.from("sms_logs").insert({
      school_id: o.schoolId, guardian_id: o.guardianId, phone: parent.phone, type: "church_pass", vars: { "1": o.schoolName, "2": link },
      message: `Tapin: your ${o.schoolName} pass is ready. Open ${link} and show it at the children's desk.`,
      dedupe_key: `church_pass:${o.guardianId}:${hashQrToken(token).slice(0, 16)}`,
    });
    if (e) console.error("church pass message", e.code);
    queued = !e;
    if (!whatsappTemplateFor("church_pass")) console.warn("WHATSAPP_TEMPLATE_CHURCH_PASS is not set: first-timers' passes go by SMS, or not at all.");
  }
  return { link, until: until as string, queued };
}
