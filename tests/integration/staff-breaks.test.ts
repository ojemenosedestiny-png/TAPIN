/**
 * Office stepping out against a real Supabase project (throwaway office, cleaned up).
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/staff-breaks.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";
import { resetRateLimits } from "@/lib/rate-limit";
import { emergencyCounts, startEmergency } from "@/lib/emergency-server";
import { localDate } from "@/lib/time";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;

let db: SupabaseClient;
type Handler = (req: NextRequest) => Promise<Response>;
let TAP: Handler, BREAK: Handler;
const ids: Record<string, string> = {};
const token = generateDeviceToken();
const stamp = Date.now().toString(16).toUpperCase().slice(-8);
const CARD = `6A${stamp}`, CARD2 = `6B${stamp}`;
let n = 0;

async function post(h: Handler, path: string, body: Record<string, unknown>) {
  const res = await h(new NextRequest(`http://localhost${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}
const tap = (uid: string, at = new Date()) => post(TAP, "/api/tap", { uid, tapped_at: at.toISOString(), client_id: `breaks-${stamp}-${++n}` });
const choose = (body: Record<string, unknown>) => post(BREAK, "/api/kiosk/break", body);
/** Moves everything this person did back, so the next tap isn't "the same tap". */
async function wait(staff: string, minutes: number) {
  const back = (t: string) => new Date(new Date(t).getTime() - minutes * 60_000).toISOString();
  for (const t of (await db.from("tap_events").select("id, tapped_at").eq("holder_id", staff)).data ?? []) await db.from("tap_events").update({ tapped_at: back(t.tapped_at) }).eq("id", t.id);
  for (const b of (await db.from("staff_breaks").select("id, out_at").eq("staff_id", staff).is("in_at", null)).data ?? []) await db.from("staff_breaks").update({ out_at: back(b.out_at) }).eq("id", b.id);
}

describe.skipIf(!enabled)("office stepping out", () => {
  beforeAll(async () => {
    ({ POST: TAP } = await import("@/app/api/tap/route"));
    ({ POST: BREAK } = await import("@/app/api/kiosk/break/route"));
    resetRateLimits();
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const ins = async (t: string, row: Record<string, unknown>) => {
      const { data, error } = await db.from(t).insert(row).select("id").single();
      if (error) throw new Error(`${t}: ${error.message}`);
      return data.id as string;
    };
    ids.school = await ins("schools", { name: `breaks-test-${Date.now()}`, kind: "organisation", plan: "standard", resumption_time: "00:00", closing_time: "23:59", absence_cutoff_time: "23:58" });
    ids.ada = await ins("staff", { school_id: ids.school, name: "Ada Office" });
    ids.bayo = await ins("staff", { school_id: ids.school, name: "Bayo Office" });
    await ins("cards", { school_id: ids.school, uid: CARD, holder_type: "staff", holder_id: ids.ada });
    await ins("cards", { school_id: ids.school, uid: CARD2, holder_type: "staff", holder_id: ids.bayo });
    ids.device = await ins("devices", { school_id: ids.school, name: "Front desk", token_hash: hashDeviceToken(token) });
  }, 90_000);
  afterAll(async () => { if (db && ids.school) await db.from("schools").delete().eq("id", ids.school); }, 90_000);

  it("arrives, steps out for lunch and comes back", async () => {
    expect((await tap(CARD)).body.action).toBe("signed_in");
    expect((await tap(CARD)).body).toMatchObject({ action: "duplicate", reason: "recent_tap" });
    await wait(ids.ada!, 5);
    const menu = (await tap(CARD)).body;
    expect(menu).toMatchObject({ action: "break_menu", class: "Staff", breaks: [{ reason: "lunch", minutes: 60 }, { reason: "meeting", minutes: 120 }, { reason: "errand", minutes: 45 }, { reason: "other", minutes: 30 }] });
    const out = await choose({ choice: "out", tap_id: menu.tap_id, reason: "lunch" });
    expect(out.body).toMatchObject({ action: "stepped_out", first_name: "Ada", break_label: "Lunch", allowed: 60 });
    expect((await choose({ choice: "out", tap_id: menu.tap_id, reason: "lunch" })).body).toMatchObject({ action: "stepped_out" }); // sent twice
    expect((await choose({ choice: "home", tap_id: menu.tap_id })).status).toBe(409);
    await wait(ids.ada!, 70);
    expect((await tap(CARD)).body).toMatchObject({ action: "staff_back", break_label: "Lunch", minutes: 70, over: 10 });
    expect((await db.from("staff_breaks").select("id").eq("staff_id", ids.ada!)).data).toHaveLength(1);
  });

  it("one quiet note past the limit, and no message", async () => {
    await tap(CARD2);
    await wait(ids.bayo!, 5);
    const menu = (await tap(CARD2)).body;
    await choose({ choice: "out", tap_id: menu.tap_id, reason: "other" });
    const b = (await db.from("staff_breaks").select("out_at").eq("staff_id", ids.bayo!).single()).data!;
    const at = (m: number) => new Date(new Date(b.out_at).getTime() + m * 60_000).toISOString();
    for (const m of [44, 45, 46]) await db.rpc("check_staff_breaks", { p_now: at(m), p_school: ids.school });
    const { data: notes } = await db.from("notifications").select("message").eq("school_id", ids.school).eq("kind", "staff_break");
    const pastClosing = localDate(new Date(at(45)), "Africa/Lagos") !== localDate(new Date(b.out_at), "Africa/Lagos");
    if (!pastClosing) {
      expect(notes).toHaveLength(1);
      expect(notes![0]!.message).toContain("isn't back after 45 minutes (limit 30)");
    }
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school)).data).toHaveLength(0);
  });

  it("a roll call lists them as Out, and their tap brings them back", async () => {
    const em = await startEmergency(db, { id: ids.school!, timezone: "Africa/Lagos" }, { kind: "drill" });
    expect(await emergencyCounts(db, em!.id)).toEqual({ total: 1, safe: 0, missing: 1, out: 1 });
    expect((await tap(CARD2)).body).toMatchObject({ action: "safe", counts: { total: 2, safe: 1, missing: 1, out: 0 } });
    expect((await db.from("staff_breaks").select("in_at").eq("staff_id", ids.bayo!).single()).data!.in_at).not.toBeNull();
    await db.from("emergencies").update({ ended_at: new Date().toISOString() }).eq("id", em!.id);
  });

  it("goes home, and the kiosk can't choose twice", async () => {
    await wait(ids.ada!, 5);
    const menu = (await tap(CARD)).body;
    expect(menu.action).toBe("break_menu");
    expect((await choose({ choice: "home", tap_id: menu.tap_id })).body).toMatchObject({ action: "signed_out", class: "Staff" });
    expect((await choose({ choice: "out", tap_id: menu.tap_id, reason: "lunch" })).status).toBe(409);
    await wait(ids.ada!, 5);
    expect((await tap(CARD)).body).toMatchObject({ action: "duplicate", reason: "already_signed_out" });
  });

  it("switched off: no menu, but anyone already out is still welcomed back", async () => {
    await wait(ids.bayo!, 10);
    const menu = (await tap(CARD2)).body;
    await choose({ choice: "out", tap_id: menu.tap_id, reason: "errand" });
    await db.from("school_features").upsert({ school_id: ids.school, feature: "staff_breaks", enabled: false });
    await wait(ids.bayo!, 10);
    expect((await tap(CARD2)).body.action).toBe("staff_back");
    await wait(ids.bayo!, 10);
    expect((await tap(CARD2)).body).toMatchObject({ action: "duplicate", reason: "already_signed_in" });
    expect((await choose({ choice: "out", tap_id: menu.tap_id, reason: "errand" })).status).toBe(409);
  });
});
