# TapIn → school portal: the event endpoint

For a school that has its own parent portal (e.g. New World Emerald). TapIn already sends each **arrival** to
`POST /api/kiosk/tap`. This page describes the second endpoint the portal adds, `POST /api/kiosk/event`, which takes
**departures**, **absences** and **pickups**, so parents see them in the portal.

The school chooses which of these TapIn sends (TapIn → Settings → School portal → What to send). Nothing is sent to
`/api/kiosk/event` until one of them is ticked, so build and deploy this endpoint first.

## The request

```
POST https://<portal>/api/kiosk/event
Authorization: Bearer <kiosk key>            same key as /api/kiosk/tap
Content-Type: application/json
webhook-id: tapin-departure-81234            same as eventId in the body
webhook-timestamp: 1798090903                Unix seconds
webhook-signature: v1,<base64>               see "Checking the signature"
```

Body:

```json
{
  "event": "departure",
  "eventId": "tapin-departure-81234",
  "at": "2027-01-13T13:05:12.000Z",
  "cardId": "04A1B2C3D4",
  "details": {}
}
```

| Field | Type | Meaning |
|---|---|---|
| `event` | `"departure"` \| `"absent"` \| `"pickup"` | What happened. |
| `eventId` | string, ≤ 160 chars | Unique per event. **The same event is sent again on retry with the same id**: record it once. |
| `at` | ISO 8601, UTC | When it happened (for `absent`: when TapIn decided the child was absent). |
| `cardId` *or* `studentId` | string | The child, the same way `/api/kiosk/tap` names them: `cardId` (the card number) when the school matches by card, `studentId` (the admission number) when it matches by admission number. Exactly one is present. |
| `details` | object | Depends on the event (below). Ignore fields you don't know; more may be added. |

`details` per event:

| Event | When TapIn sends it | `details` |
|---|---|---|
| `departure` | The child taps out at the gate. | `{}` |
| `absent` | The school's absence cut-off has passed on a school day, the child hasn't signed in and wasn't excused. Once per child per day. | `{ "date": "2027-01-13" }` (the school's local date) |
| `pickup` | The child was handed over at safe pickup. | `{ "method": "approved_person" \| "one_day_code", "relationship": "Mother" }` (`relationship` only when the school recorded one) |

A child marked `absent` may arrive later: the arrival then comes to `/api/kiosk/tap` as usual. Treat the arrival as
the latest word. A pickup also means the child has left; no separate departure is sent for it.

No names, phone numbers or photos are sent. The portal looks the child up from `cardId` or `studentId`.

## The answer

Same shape as `/api/kiosk/tap`:

```json
{ "ok": true, "result": "recorded", "message": "Departure recorded at 14:05." }
```

| Status and body | TapIn does |
|---|---|
| `200`, `ok: true`, any `result` (e.g. `recorded`, `already`) | Done. Shown as sent in TapIn's log. |
| `200` or `400`, `ok: false`, `result` (e.g. `unknown_card`, `unknown_student`, `inactive`) | Done, shown as turned down with your `message`. Not retried by itself; the school can press "Send again" once it's fixed (within 7 days). |
| `401` (wrong key) or `403` (kiosk turned off) | Stops sending for that school until the key is fixed; keeps the events and retries for a while. |
| `404` | Treated as a wrong address. |
| `429` or `5xx`, or no answer within 10 seconds | Retries after 1, 2, 5, 15, 30, 60, 180 and 360 minutes, then gives up. Events older than about 6½ days are never sent. |

`message` (≤ 300 characters) appears in TapIn's settings log, so keep it free of children's names if you can.

**Answer `already` (with `ok: true`) when you've seen the `eventId` before.** A retry can arrive after a timeout that
you actually handled.

## Checking the signature

Every request (to `/api/kiosk/tap` too, from this version on) is signed with the school's **signing secret**, which
the school copies from TapIn → Settings → School portal → Show signing secret. It looks like `whsec_<base64>`. Keep it
in an environment variable on the portal's server, never in the browser.

The scheme is [Standard Webhooks](https://www.standardwebhooks.com/): an HMAC-SHA256 over
`<webhook-id>.<webhook-timestamp>.<raw body>`, keyed with the base64-decoded part after `whsec_`. The
`webhook-signature` header holds `v1,<base64 signature>` (possibly several, separated by spaces, after a secret
change). Check it against the **raw** body, before parsing the JSON.

With Node, no library needed:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function fromTapIn(secret: string, h: Headers, rawBody: string, toleranceSeconds = 300): boolean {
  const id = h.get("webhook-id"), ts = h.get("webhook-timestamp"), sig = h.get("webhook-signature");
  if (!id || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > toleranceSeconds) return false; // replayed or clock far off
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest();
  return sig.split(" ").some((part) => {
    const [v, s] = part.split(",");
    const given = Buffer.from(s ?? "", "base64");
    return v === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

In a Next.js route handler: `const raw = await req.text(); if (!fromTapIn(process.env.TAPIN_SIGNING_SECRET!, req.headers, raw)) return Response.json({ ok: false, error: "Bad signature" }, { status: 401 });`
then `JSON.parse(raw)`.

The `standardwebhooks` package on npm (and its Python, Go and PHP versions) does the same check, if the portal
prefers a library.

Until the secret is set on the portal, the portal can keep checking only the `Authorization` key, as `/api/kiosk/tap`
does today. Once it checks signatures, the school must update the portal whenever it makes a new secret in TapIn.

## Checklist for the portal

1. Add `POST /api/kiosk/event`: check the bearer key (as `/api/kiosk/tap` does) and the signature.
2. Look the child up from `cardId` or `studentId`; answer `unknown_card` / `unknown_student` with `ok: false` if not found.
3. Store the event once per `eventId`; answer `already` for a repeat.
4. Show it to the child's parents: "Left school at 14:05", "Absent today", "Collected at 15:20 by Mother (approved pickup person)".
5. Answer within 10 seconds (do slow work, e.g. sending emails, after answering).
6. In TapIn, tick the events to send and press **Test connection**.
