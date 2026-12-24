import { describe, expect, it, vi } from "vitest";
import { eventUrl, newSigningSecret, postPortalEvent, postPortalTap, signatureHeaders } from "@/lib/portal-link";
import { portalEventsFrom, isPortalEvent } from "@/lib/portal-events";
import { verifyStandardWebhook } from "@/lib/standard-webhooks";

type Call = [string, RequestInit];
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const calls = (f: typeof fetch) => (f as unknown as { mock: { calls: Call[] } }).mock.calls;

describe("connected portal", () => {
  it("puts events next to the tap address", () => {
    expect(eventUrl("https://newworldemeraldprivateschool.com/api/kiosk/tap")).toBe("https://newworldemeraldprivateschool.com/api/kiosk/event");
    expect(eventUrl("https://school.ng/hooks/tapin")).toBe("https://school.ng/api/kiosk/event");
  });

  it("reads the ticked events in a fixed order and ignores anything else", () => {
    expect(portalEventsFrom(["pickup", "arrival", "nonsense", "pickup"])).toEqual(["arrival", "pickup"]);
    expect(portalEventsFrom([])).toEqual([]);
    expect(isPortalEvent("absent")).toBe(true);
    expect(isPortalEvent("late")).toBe(false);
  });

  it("makes secrets the database accepts", () => {
    const s = newSigningSecret();
    expect(s).toMatch(/^whsec_[A-Za-z0-9+/]{40,}={0,2}$/);
    expect(newSigningSecret()).not.toBe(s);
  });

  it("signs a request the portal can check, and a changed body fails", () => {
    const secret = newSigningSecret();
    const body = JSON.stringify({ event: "departure", eventId: "tapin-departure-9" });
    const h = signatureHeaders(secret, "tapin-departure-9", body);
    const check = (b: string, s = secret) => verifyStandardWebhook({ secret: s, id: h["webhook-id"]!, timestamp: h["webhook-timestamp"]!, signature: h["webhook-signature"]!, body: b });
    expect(check(body)).toBe(true);
    expect(check(body.replace("9", "8"))).toBe(false);
    expect(check(body, newSigningSecret())).toBe(false);
  });

  it("sends an event to the event address, with the key, the signature and the event id as webhook-id", async () => {
    const secret = newSigningSecret();
    const f = reply(200, { ok: true, result: "recorded", message: "Departure recorded at 14:05." });
    const payload = { event: "departure" as const, eventId: "tapin-departure-77", at: "2026-12-24T13:05:00.000Z", cardId: "04AABB", details: {} };
    expect(await postPortalEvent("https://school.ng/api/kiosk/tap", "nwek_secret", payload, f, secret)).toEqual({ kind: "sent", result: "recorded", message: "Departure recorded at 14:05." });
    const [url, init] = calls(f)[0]!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("https://school.ng/api/kiosk/event");
    expect(headers.Authorization).toBe("Bearer nwek_secret");
    expect(headers["webhook-id"]).toBe("tapin-departure-77");
    expect(verifyStandardWebhook({ secret, id: headers["webhook-id"]!, timestamp: headers["webhook-timestamp"]!, signature: headers["webhook-signature"]!, body: init.body as string })).toBe(true);
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it("keeps arrivals exactly as the portal takes them today, signed only when there's a secret", async () => {
    const f = reply(200, { ok: true, result: "present", message: null });
    await postPortalTap("https://school.ng/api/kiosk/tap", "k", { cardId: "1", tapId: "tapin-5", tappedAt: "x" }, f);
    expect(Object.keys(calls(f)[0]![1].headers as object).sort()).toEqual(["Authorization", "Content-Type"]);
    await postPortalTap("https://school.ng/api/kiosk/tap", "k", { cardId: "1", tapId: "tapin-5", tappedAt: "x" }, f, newSigningSecret());
    const h = calls(f)[1]![1].headers as Record<string, string>;
    expect(calls(f)[1]![0]).toBe("https://school.ng/api/kiosk/tap");
    expect(h["webhook-id"]).toBe("tapin-5");
  });

  it("treats an unknown student like an unknown card: answered, not retried", async () => {
    const f = reply(200, { ok: false, result: "unknown_student", message: "No student with that ID." });
    const o = await postPortalEvent("https://school.ng/api/kiosk/tap", "k", { event: "absent", eventId: "e", at: "x", studentId: "NWE-9" }, f);
    expect(o).toEqual({ kind: "rejected", result: "unknown_student", message: "No student with that ID." });
  });
});
