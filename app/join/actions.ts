"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { JOIN_CODE, parseFamilyForm } from "@/lib/church";
import { newQrToken } from "@/lib/pickup";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

const THANKS = "The church has your details. Please go to the welcome desk to collect your family card.";
/** A queue this long means nobody is answering, or someone is flooding it. */
const MAX_WAITING = 500;

/**
 * A family's own registration, from the QR poster. It waits for the church to approve it: nothing here creates a
 * child's record, and the answer never says whether a phone number is already registered.
 */
export async function submitFamily(_prev: ActionState, fd: FormData): Promise<ActionState> {
  if (fd.get("website")) return { ok: THANKS }; // a bot: say thanks, save nothing
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  // A whole church can share one Wi-Fi address, so this is generous.
  if (!(await checkRateLimitShared(`join:${ip}`, { max: 80, windowMs: 60 * 60_000 })).ok) {
    return { errors: { _form: "Too many forms from here just now. Please ask at the welcome desk." } };
  }
  const parsed = parseFamilyForm(fd.get("family"));
  const errors = parsed.success ? {} : fieldErrors(parsed.error);
  if (fd.get("agree") !== "on") errors.agree = "Please tick this so the church may keep your details.";
  if (!parsed.success || errors.agree) return { errors };

  const closed: ActionState = { errors: { _form: "This form isn't open at the moment. Please ask at the welcome desk." } };
  const code = String(fd.get("code") ?? "");
  if (!JOIN_CODE.test(code)) return closed;
  const db = createAdminClient();
  const { data: church } = await db.from("church_settings").select("school_id, join_open").eq("join_code", code).maybeSingle();
  if (!church?.join_open || !(await schoolHas(db, church.school_id, "church_checkin"))) return closed;
  const { count } = await db.from("family_signups").select("id", { count: "exact", head: true }).eq("school_id", church.school_id);
  if ((count ?? 0) >= MAX_WAITING) return closed;
  const pass = parsed.data.first_timer ? newQrToken() : null;
  const { error } = await db.from("family_signups").insert({ school_id: church.school_id, family: parsed.data, pass_token: pass });
  if (error) return { errors: { _form: "Something went wrong. Please try again, or ask at the welcome desk." } };
  // First-timers get a pass on this phone instead of a card. It starts to work when the welcome desk registers them.
  if (pass) redirect(`/pass/${pass}`);
  return { ok: THANKS };
}
