import { describe, expect, it } from "vitest";
import {
  declineText, isCategory, isClientId, itemsText, lowBalanceText, matchTillCard, offlineDecision, offlineDeclineText, offlineSpent, parseBasket, purchaseText,
  type QueuedSale, type TillCard,
} from "@/lib/pos";
import { parseCommand } from "@/lib/whatsapp-assistant";

const P1 = "0b5e3c1a-6f0e-4c62-9d4b-2a7e5f1c9a01";
const P2 = "0b5e3c1a-6f0e-4c62-9d4b-2a7e5f1c9a02";

describe("parseBasket", () => {
  it("accepts 1-30 lines of product and quantity", () => {
    expect(parseBasket([{ product_id: P1, qty: 2 }, { product_id: P2, qty: 1 }])).toEqual([{ product_id: P1, qty: 2 }, { product_id: P2, qty: 1 }]);
  });
  it.each([
    ["empty", []],
    ["not a list", { product_id: P1, qty: 1 }],
    ["zero quantity", [{ product_id: P1, qty: 0 }]],
    ["too many of one", [{ product_id: P1, qty: 21 }]],
    ["half an item", [{ product_id: P1, qty: 1.5 }]],
    ["the same product twice", [{ product_id: P1, qty: 1 }, { product_id: P1, qty: 1 }]],
    ["a price sent by the till", [{ product_id: "not-a-uuid", qty: 1, price: 1 }]],
    ["more than 30 lines", Array.from({ length: 31 }, (_, i) => ({ product_id: `0b5e3c1a-6f0e-4c62-9d4b-2a7e5f1c9${String(i).padStart(3, "0")}`, qty: 1 }))],
  ])("refuses %s", (_, v) => expect(parseBasket(v)).toBeNull());
});

describe("till wording", () => {
  it("tells the vendor what to do, never the balance", () => {
    expect(declineText({ reason: "item_blocked", blocked_item: "Coke" }, "Ada")).toBe("Ada's parent has blocked Coke. Remove it and try again.");
    expect(declineText({ reason: "daily_limit", blocked_item: null, daily_left_kobo: 30_000 }, "Ada")).toBe("Over Ada's daily limit. ₦300 left today.");
    expect(declineText({ reason: "daily_limit", blocked_item: null, daily_left_kobo: 0 }, "Ada")).toBe("Ada has reached today's spending limit.");
    expect(declineText({ reason: "insufficient_funds", blocked_item: null }, "Ada")).toBe("Not enough money in Ada's wallet.");
    expect(declineText({ reason: "card_frozen", blocked_item: null }, "Ada")).toBe("Ada's card is frozen by a parent. No sale.");
    expect(declineText({ reason: "unknown_card", blocked_item: null })).toMatch(/^Card not recognised/);
  });
  it("writes the parent's messages", () => {
    expect(itemsText([{ name: "Meat pie", qty: 2 }, { name: "Coke", qty: 1 }])).toBe("2 × Meat pie, Coke");
    expect(purchaseText({ child: "Ada Obi", items: "2 × Meat pie", totalKobo: 100_000, balanceKobo: 250_000, vendor: "Tuck shop" }))
      .toBe("Ada Obi bought 2 × Meat pie at Tuck shop (₦1,000). Wallet balance: ₦2,500.");
    expect(lowBalanceText({ child: "Ada Obi", balanceKobo: 70_000 })).toBe("Ada Obi's TapIn wallet is down to ₦700. Reply 9 to top up.");
  });
  it("checks ids and categories", () => {
    expect(isClientId("till-1a2b3c4d")).toBe(true);
    expect(isClientId("short")).toBe(false);
    expect(isClientId("has space 12345")).toBe(false);
    expect(isCategory("fizzy_drinks")).toBe(true);
    expect(isCategory("beer")).toBe(false);
  });
});

describe("assistant: lost and found cards", () => {
  it.each([
    ["LOST", "lost"], ["lost", "lost"], ["Ada lost her card", "lost"], ["block his card", "lost"], ["freeze card", "lost"],
    ["card is missing", "lost"], ["FOUND", "found"], ["we found it", "found"], ["unfreeze", "found"], ["unblock Ada", "found"],
  ])("%s → %s", (text, cmd) => expect(parseCommand(text)).toBe(cmd));
  it("doesn't mistake other messages for a lost card", () => {
    expect(parseCommand("Ada is sick today")).toBe("absent");
    expect(parseCommand("I need a pickup code")).toBe("code");
  });
});

describe("the till offline", () => {
  const pie = { id: P1, name: "Meat pie", price_kobo: 30000, category: "snacks" };
  const coke = { id: P2, name: "Coke", price_kobo: 25000, category: "fizzy_drinks" };
  const ada: TillCard = { uid: "04A1B2C3D4E5F6", first: "Ada", frozen: false, blockedCategories: [], blockedProducts: [] };
  const q = (uid: string, total: number): QueuedSale => ({ client_id: "abcdefgh12", uid, items: [{ product_id: P1, qty: 1 }], total_kobo: total, sold_at: "2026-12-12T09:00:00Z", attempts: 0 });

  it("sells within the offline limit", () => {
    expect(offlineDecision(ada, [{ product: pie, qty: 1 }], 0, 50000)).toEqual({ ok: true, totalKobo: 30000 });
  });
  it("counts what the card already spent while offline", () => {
    expect(offlineDecision(ada, [{ product: pie, qty: 1 }], 30000, 50000)).toEqual({ ok: false, reason: "offline_limit", leftKobo: 20000 });
  });
  it("refuses unknown and frozen cards, and the parent's blocks", () => {
    expect(offlineDecision(undefined, [{ product: pie, qty: 1 }], 0, 50000)).toMatchObject({ ok: false, reason: "unknown_card" });
    expect(offlineDecision({ ...ada, frozen: true }, [{ product: pie, qty: 1 }], 0, 50000)).toMatchObject({ ok: false, reason: "card_frozen" });
    expect(offlineDecision({ ...ada, blockedCategories: ["fizzy_drinks"] }, [{ product: pie, qty: 1 }, { product: coke, qty: 1 }], 0, 50000))
      .toEqual({ ok: false, reason: "item_blocked", blockedItem: "Coke" });
    expect(offlineDecision({ ...ada, blockedProducts: [P1] }, [{ product: pie, qty: 1 }], 0, 50000)).toMatchObject({ reason: "item_blocked", blockedItem: "Meat pie" });
  });
  it("an offline limit of zero means no offline sales", () => {
    expect(offlineDecision(ada, [{ product: pie, qty: 1 }], 0, 0)).toMatchObject({ ok: false, reason: "offline_limit", leftKobo: 0 });
  });
  it("says what's left, and never a balance", () => {
    expect(offlineDeclineText({ reason: "offline_limit", leftKobo: 20000 }, "Ada")).toBe("The till is offline: Ada can spend ₦200 more until it's back online.");
    expect(offlineDeclineText({ reason: "offline_limit", leftKobo: 0 }, "Ada")).toMatch(/reached the offline limit/);
    expect(offlineDeclineText({ reason: "item_blocked", blockedItem: "Coke" }, "Ada")).toBe("Ada's parent has blocked Coke. Remove it and try again.");
  });
  it("matches a misread card only when exactly one card fits", () => {
    const other: TillCard = { ...ada, uid: "04FFEEDDD4E5F6", first: "Bola" };
    expect(matchTillCard([ada], "04A1B2C3D4E5F6")).toBe(ada);
    expect(matchTillCard([ada], "04B8B2C3D4E5F6")).toBe(ada);
    expect(matchTillCard([ada, other], "04B8B2C3D4E5F6")).toBeUndefined();
    expect(matchTillCard([ada], "53C315C5740001")).toBeUndefined();
  });
  it("adds up the waiting sales of the same card, misreads included", () => {
    const queue = [q("04A1B2C3D4E5F6", 30000), q("04B8B2C3D4E5F6", 10000), q("04000000AAAAAA", 99999)];
    expect(offlineSpent(queue, "04A1B2C3D4E5F6")).toBe(40000);
    expect(offlineSpent([], "04A1B2C3D4E5F6")).toBe(0);
  });
});
