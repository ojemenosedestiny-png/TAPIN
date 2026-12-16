import { describe, expect, it } from "vitest";
import { CARD_OR_PASS } from "@/lib/church-desk";
import { passDay } from "@/lib/church-pass-server";
import { QR_PASS_PREFIX, hashQrToken, newQrToken, parsePickupQr } from "@/lib/pickup";
import { passHash } from "@/lib/pickup-qr";

describe("a first-timer's pass", () => {
  const token = newQrToken();

  it("the tablet works out the same hash as the server", async () => {
    expect(await passHash(token)).toBe(hashQrToken(token));
  });
  it("is read from the code on their phone and from the pass page's address", () => {
    const pass = { kind: "pass", token };
    expect(parsePickupQr(`${QR_PASS_PREFIX}${token}`)).toEqual(pass);
    expect(parsePickupQr(`https://www.tapinsafe.app/pass/${token}`)).toEqual(pass);
    for (const bad of [token, `https://www.tapinsafe.app/join/${token}`, `https://x.app/pass/${token}/more`, "https://x.app/pass/short"]) expect(parsePickupQr(bad)).toBeNull();
  });
  it("can't be mistaken for a card number", () => {
    expect(CARD_OR_PASS.test("04A1B2C3D4E501")).toBe(true);
    expect(CARD_OR_PASS.test(hashQrToken(token))).toBe(true);
    for (const bad of ["", "abcdef12", hashQrToken(token).slice(1), hashQrToken(token).toUpperCase()]) expect(CARD_OR_PASS.test(bad)).toBe(false);
  });
  it("is for the day before it ends, in the church's time", () => {
    expect(passDay("2027-04-12T11:00:00Z", "Africa/Lagos")).toBe("2027-04-11");
  });
});
