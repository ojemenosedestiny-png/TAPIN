import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { BANKS, bankName, bankStorageReady, decryptAccount, encryptAccount, last4, parseAccountNumber } from "@/lib/bank";
import {
  isAll, isYes, payoutProblem, reconcileText, refundProblem, refundText, settlementDue, statementCsv, vendorPaidText, walletNoticeText,
  weekdayOf, withdrawConfirmText, withdrawalPaidText,
} from "@/lib/payouts";
import { menuText, parseCommand } from "@/lib/whatsapp-assistant";

const env = { BANK_DATA_KEY: randomBytes(32).toString("base64") };

describe("bank accounts", () => {
  it("accepts 10-digit account numbers only", () => {
    expect(parseAccountNumber("0123 456-789")).toBe("0123456789");
    expect(parseAccountNumber("012345678")).toBeNull();
    expect(parseAccountNumber("01234567890")).toBeNull();
    expect(parseAccountNumber("01234x6789")).toBeNull();
    expect(last4("0123456789")).toBe("6789");
  });
  it("encrypts so the number can't be read without the key, and the database check accepts the format", () => {
    const enc = encryptAccount("0123456789", env);
    expect(enc).toMatch(/^v1:[A-Za-z0-9+/=]{40,200}$/);
    expect(enc).not.toContain("0123456789");
    expect(encryptAccount("0123456789", env)).not.toBe(enc); // a fresh IV each time
    expect(decryptAccount(enc, env)).toBe("0123456789");
    expect(() => decryptAccount(enc, { BANK_DATA_KEY: randomBytes(32).toString("base64") })).toThrow();
    const tampered = `v1:${Buffer.from(Buffer.from(enc.slice(3), "base64").map((b, i) => (i === 30 ? b ^ 1 : b))).toString("base64")}`;
    expect(() => decryptAccount(tampered, env)).toThrow();
  });
  it("needs a proper 32-byte key", () => {
    expect(bankStorageReady({})).toBe(false);
    expect(bankStorageReady({ BANK_DATA_KEY: "short" })).toBe(false);
    expect(bankStorageReady(env)).toBe(true);
    expect(() => encryptAccount("0123456789", {})).toThrow(/BANK_DATA_KEY/);
  });
  it("knows the banks", () => {
    expect(bankName("058")).toBe("GTBank");
    expect(new Set(BANKS.map((b) => b.code)).size).toBe(BANKS.length);
  });
});

describe("payout messages", () => {
  it("tell people what happened, with only the last 4 digits", () => {
    expect(withdrawalPaidText({ child: "Ada Obi", amountKobo: 500_000, last4: "6789" })).toBe("₦5,000 from Ada Obi's TapIn wallet has been paid to your bank account ****6789.");
    expect(vendorPaidText({ vendor: "Tuck shop", amountKobo: 1_234_550, last4: "1234" })).toBe("TapIn has paid ₦12,345.50 to your bank account ****1234 for sales at Tuck shop.");
    expect(refundText({ child: "Ada Obi", amountKobo: 30_000, vendor: "Tuck shop", balanceKobo: 90_000 })).toBe("Ada Obi's ₦300 purchase at Tuck shop was refunded to their wallet. Wallet balance: ₦900.");
    expect(walletNoticeText({ child: "Ada Obi", balanceKobo: 250_000, school: "Bright Stars" })).toMatch(/has ₦2,500\. It carries over to next term, or reply WITHDRAW/);
  });
  it("shows the fee before the parent confirms", () => {
    const o = { first: "Ada", availableKobo: 800_000, bank: "Zenith Bank", last4: "9876", accountName: "Ngozi Obi" };
    expect(withdrawConfirmText({ ...o, amountKobo: null, feeKobo: 0 })).toBe("Withdraw ₦8,000 from Ada's wallet to Zenith Bank ****9876 (Ngozi Obi)? Reply YES to confirm.");
    expect(withdrawConfirmText({ ...o, amountKobo: 500_000, feeKobo: 10_000 })).toMatch(/Withdraw ₦5,000 .* A fee of ₦100 applies, so ₦4,900 will arrive\. Reply YES/);
  });
  it("explains refusals", () => {
    expect(payoutProblem("no_bank_account")).toBe("Add a bank account first.");
    expect(payoutProblem("insufficient_funds", "Ada")).toBe("That's more than Ada has available.");
    expect(payoutProblem("wallet_frozen", "Ada")).toMatch(/Ada's card is frozen/);
    expect(refundProblem("window_passed", 30)).toMatch(/within 30 minutes/);
    expect(reconcileText({ status: "mismatch", ledgerPoolKobo: 100_000, opayBalanceKobo: 90_000, differenceKobo: -10_000 })).toMatch(/MISMATCH.*₦1,000.*₦900.*-₦100/);
  });
  it("reads ALL and YES", () => {
    expect(isAll("all")).toBe(true);
    expect(isAll("Everything!")).toBe(true);
    expect(isAll("all of 2000")).toBe(false);
    expect(isYes("Yes")).toBe(true);
    expect(isYes("ok.")).toBe(true);
    expect(isYes("no")).toBe(false);
    expect(isYes("yes please send 5000")).toBe(false);
  });
});

describe("settlements", () => {
  it("daily = every weekday, weekly = the school's day", () => {
    expect(weekdayOf("2026-12-18")).toBe(5); // a Friday
    expect(settlementDue("daily", 5, 1)).toBe(true);
    expect(settlementDue("daily", 5, 6)).toBe(false);
    expect(settlementDue("weekly", 5, 5)).toBe(true);
    expect(settlementDue("weekly", 5, 4)).toBe(false);
  });
  it("statement adds up and is safe to open in a spreadsheet", () => {
    const csv = statementCsv("Tuck shop", "2026-12-14", "2026-12-18", [
      { at: "15/12/2026, 10:00", kind: "sale", detail: "Meat pie", amountKobo: 30_000 },
      { at: "15/12/2026, 10:05", kind: "refund", detail: "=HYPERLINK(\"x\")", amountKobo: -30_000 },
      { at: "15/12/2026, 11:00", kind: "sale", detail: "2 x Coke, Chin chin", amountKobo: 50_000 },
      { at: "18/12/2026, 08:00", kind: "payout", detail: "Paid", amountKobo: -50_000 },
    ]);
    expect(csv).toContain(`'=HYPERLINK(""x"")`);
    expect(csv).toContain(`"2 x Coke, Chin chin"`);
    expect(csv).toMatch(/payout,Paid,-500\.00,0\.00/);
    expect(csv).toMatch(/Sales,800\.00\nRefunds,-300\.00\nPaid out,-500\.00/);
  });
});

describe("WITHDRAW on WhatsApp", () => {
  it.each(["WITHDRAW", "withdraw", "I want to withdraw Ada's money", "cash out", "11", "refund my wallet"])("%s", (t) => {
    expect(parseCommand(t)).toBe("withdraw");
  });
  it("leaves fees and other wallet questions alone", () => {
    expect(parseCommand("withdraw from school fees")).not.toBe("withdraw");
    expect(parseCommand("Ada's balance")).toBe("balance");
    expect(parseCommand("top up 2000")).toBe("topup");
  });
  it("is on the menu only where the wallet is on", () => {
    expect(menuText("Ngozi", false, true)).toContain("11 Withdraw to my bank");
    expect(menuText("Ngozi", false, false)).not.toContain("Withdraw");
  });
});
