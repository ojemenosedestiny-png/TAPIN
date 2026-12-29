/**
 * Owner alerts against a real Supabase project, with a FAKE WhatsApp sender (nothing is sent to anyone).
 * Throwaway school and kiosk, cleaned up afterwards. The real owner settings are never read or changed.
 *   RUN_RLS_TESTS=1 npm run test:rls -- tests/integration/owner-alerts.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SendResult } from "@/lib/termii";
import { hashDeviceToken, generateDeviceToken } from "@/lib/devices";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;

let db: SupabaseClient;
let sweep: typeof import("@/lib/owner-alerts-server").ownerAlertSweep;
const ids: Record<string, string> = {};
const FAKE = "+2347000000001";

// A past Wednesday, so it's a school day and no real kiosk was last seen before it.
const DAY = "2026-11-04";
const lagos = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+01:00`);
const sent: string[] = [];
const fake = async (to: string, text: string): Promise<SendResult> => { expect(to).toBe(FAKE); sent.push(text); return { ok: true, messageId: `fake-${sent.length}` }; };
const run = (hhmm: string) => sweep(db, { now: lagos(hhmm), send: fake, test: { schoolId: ids.school, phone: FAKE } });
const seen = (hhmm: string) => db.from("devices").update({ last_seen: lagos(hhmm).toISOString() }).eq("id", ids.device);

describe.skipIf(!enabled)("owner alerts", () => {
  beforeAll(async () => {
    sweep = (await import("@/lib/owner-alerts-server")).ownerAlertSweep;
    db = createClient(url!, service!, { auth: { persistSession: false } });
    const { data: s, error } = await db.from("schools").insert({ name: `Owner Alert Test ${Date.now()}`, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "14:00" }).select("id").single();
    if (error) throw error;
    ids.school = s.id;
    const { data: d, error: e2 } = await db.from("devices").insert({ school_id: ids.school, name: "Test Gate", token_hash: hashDeviceToken(generateDeviceToken()) }).select("id").single();
    if (e2) throw e2;
    ids.device = d.id;
  });

  afterAll(async () => {
    if (ids.school) await db.from("schools").delete().eq("id", ids.school); // cascades to the kiosk and its incidents
  });

  it("an offline kiosk: one message when it goes, none while it stays off, one when it's back", async () => {
    await seen("09:30");
    expect((await run("09:35")).opened).toBe(0); // 5 min: fine
    const r1 = await run("09:45"); // 15 min silent
    expect(r1.opened).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/Owner Alert Test \d+ – Test Gate kiosk is offline\. Last seen 09:30 \(15 min ago\)/);
    await run("10:00");
    expect(sent).toHaveLength(1); // no repeat
    await seen("10:20");
    const r2 = await run("10:21");
    expect(r2.resolved).toBe(1);
    expect(sent[1]).toMatch(/– Test Gate is back online at 10:21 \(after 51 min\)\./);
    const { data: inc } = await db.from("owner_incidents").select("kind, sent_at, resolved_at, resolved_sent_at").eq("school_id", ids.school);
    expect(inc).toHaveLength(1);
    expect(inc![0]).toMatchObject({ kind: "device_offline" });
    expect(inc![0].resolved_sent_at).not.toBeNull();
  });

  it("a kiosk not switched on today waits until 15 minutes after opening", async () => {
    sent.length = 0;
    await db.from("devices").update({ last_seen: new Date("2026-11-03T15:00:00+01:00").toISOString() }).eq("id", ids.device);
    await run("07:30"); // before opening + 15
    expect(sent).toHaveLength(0);
    await run("08:01");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Test Gate kiosk hasn't come on today");
  });

  it("someone not signed in can't read the owner's number or incidents", async () => {
    const anon = createClient(url!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", { auth: { persistSession: false } });
    const { data: a } = await anon.from("owner_alert_settings").select("phone");
    const { data: b } = await anon.from("owner_incidents").select("id");
    expect(a ?? []).toEqual([]);
    expect(b ?? []).toEqual([]);
  });
});
