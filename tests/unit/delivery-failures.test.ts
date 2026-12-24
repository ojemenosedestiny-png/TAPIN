import { describe, expect, it } from "vitest";
import { parseDeliveryFailures, parseReceipts } from "@/lib/whatsapp-assistant";

const webhook = (statuses: unknown[]) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { statuses } }] }] });

describe("parseDeliveryFailures", () => {
  it("reads Meta's reason for a message it couldn't deliver", () => {
    const body = webhook([
      { id: "wamid.A", status: "failed", recipient_id: "2348000000000", errors: [{ code: 131049, title: "This message was not delivered to maintain healthy ecosystem engagement.", error_data: { details: "In order to maintain a healthy ecosystem engagement, the message failed to be delivered." } }] },
      { id: "wamid.B", status: "delivered" },
      { id: "wamid.C", status: "read" },
    ]);
    expect(parseDeliveryFailures(body)).toEqual([{
      id: "wamid.A",
      reason: "This message was not delivered to maintain healthy ecosystem engagement. (#131049). In order to maintain a healthy ecosystem engagement, the message failed to be delivered.",
    }]);
    // The existing receipts (church calls) are unchanged.
    expect(parseReceipts(body)).toEqual({ read: ["wamid.C"], failed: ["wamid.A"] });
  });

  it("copes with a failure that has no reason, or a reason without details", () => {
    expect(parseDeliveryFailures(webhook([{ id: "x", status: "failed" }]))).toEqual([{ id: "x", reason: "Meta gave no reason" }]);
    expect(parseDeliveryFailures(webhook([{ id: "y", status: "failed", errors: [{ code: 131026, title: "Message undeliverable" }] }])))
      .toEqual([{ id: "y", reason: "Message undeliverable (#131026)" }]);
  });

  it("keeps the reason short", () => {
    const long = "x".repeat(400);
    expect(parseDeliveryFailures(webhook([{ id: "z", status: "failed", errors: [{ code: 1, title: long }] }]))[0].reason.length).toBe(250);
  });

  it("ignores anything that isn't a webhook with failed statuses", () => {
    for (const b of [null, "x", {}, { entry: "x" }, { entry: [null, {}] }, { entry: [{ changes: [{}] }] }, webhook([{ status: "failed" }, null])]) {
      expect(parseDeliveryFailures(b)).toEqual([]);
    }
  });
});
