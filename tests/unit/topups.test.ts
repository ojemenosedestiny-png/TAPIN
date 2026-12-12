import { describe, expect, it } from "vitest";
import {
  TOPUP_REF, balanceLine, newTopupReference, parseTopupAmount, receiptText, topupAmountProblem, topupLedgerReference, whichOneChildQuestion,
} from "@/lib/topups";
import { menuText, parseCommand } from "@/lib/whatsapp-assistant";

describe("top-up references", () => {
  it("are unique and in OPay's allowed shape", () => {
    const a = newTopupReference();
    expect(a).toMatch(TOPUP_REF);
    expect(newTopupReference()).not.toBe(a);
    expect(topupLedgerReference(a)).toBe(`topup:${a}`);
  });
});

describe("parseTopupAmount", () => {
  it.each([
    ["5000", 500_000], ["5,000", 500_000], ["₦2,500", 250_000], ["N3000", 300_000], ["ngn 1500", 150_000],
    ["5k", 500_000], ["top up Ada 2000", 200_000], ["2000 naira", 200_000], ["1500.50", 150_050], ["12,500", 1_250_000],
  ])("%s → %i kobo", (text, kobo) => expect(parseTopupAmount(text)).toBe(kobo));

  it("doesn't guess when there's no amount or more than one", () => {
    expect(parseTopupAmount("top up")).toBeNull();
    expect(parseTopupAmount("2000 or 3000")).toBeNull();
    expect(parseTopupAmount("0")).toBeNull();
  });
});

describe("limits and wording", () => {
  const limits = { minKobo: 50_000, maxKobo: 5_000_000 };
  it("refuses amounts outside the school's limits", () => {
    expect(topupAmountProblem(49_900, limits)).toBe("The smallest top-up is ₦500.");
    expect(topupAmountProblem(5_000_100, limits)).toBe("The largest single top-up is ₦50,000.");
    expect(topupAmountProblem(200_000, limits)).toBeNull();
  });
  it("writes the receipt and balances", () => {
    expect(receiptText({ child: "Ada Obi", amountKobo: 200_000, balanceKobo: 350_050, school: "Bright Stars" }))
      .toBe("₦2,000 has been added to Ada Obi's TapIn wallet at Bright Stars. New balance: ₦3,500.50.");
    expect(balanceLine("Ada", 0)).toBe("Ada: ₦0");
    expect(balanceLine("Kola", 120_000, true)).toBe("Kola: ₦1,200 (card frozen)");
    expect(whichOneChildQuestion([{ first: "Ada" }, { first: "Kola" }], "is the top-up for")).toBe("Which child is the top-up for? Reply with a number:\n1 Ada\n2 Kola");
  });
});

describe("assistant: wallet commands", () => {
  it.each([
    ["9", "topup"], ["10", "balance"], ["top up Ada 2000", "topup"], ["topup", "topup"], ["I want to fund her wallet", "topup"],
    ["add money for Kola", "topup"], ["recharge his card", "topup"], ["wallet", "balance"], ["what's Ada's balance", "balance"],
    ["how much is left", "balance"],
  ])("%s → %s", (text, cmd) => expect(parseCommand(text)).toBe(cmd));

  it("anything about fees stays fees", () => {
    expect(parseCommand("fees balance")).toBe("fees");
    expect(parseCommand("pay school fees")).toBe("fees");
    expect(parseCommand("4")).toBe("fees");
  });

  it("shows wallet options only where the school has the wallet", () => {
    expect(menuText("Ngozi", false)).not.toContain("Top up");
    const m = menuText("Ngozi", false, true);
    expect(m).toContain("9 Top up wallet");
    expect(m).toContain("10 Wallet balance");
  });
});
