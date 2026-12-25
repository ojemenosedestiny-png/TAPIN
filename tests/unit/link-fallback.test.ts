import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonRefused, sendLinkMessage } from "@/lib/invite-send";
import type { MetaResult, MetaTemplate } from "@/lib/meta-whatsapp";

// The exact refusal Meta gave for the staff link template (its button has a fixed web address).
const FIXED_BUTTON = "Meta 400: (#132018) There’s an issue with the parameters in your template (#132018). buttons: Button at index 0 of type Url does not require parameters";
const own: MetaTemplate = { name: "school_account_invite", params: 3 };
const data = { 1: "Mrs Ade", 2: "Teacher", 3: "Emerald", button: "tok123" };
const text = "Hello Mrs Ade, your account is ready. Choose your password here: https://www.tapinsafe.app/welcome/tok123\nThe link works once.";

describe("buttonRefused", () => {
  it("spots a template whose button takes no blank", () => {
    expect(buttonRefused(FIXED_BUTTON)).toBe(true);
    expect(buttonRefused("Meta 400: (#132018) body: parameter 2 is too long")).toBe(false);
    expect(buttonRefused(null)).toBe(false);
  });
});

describe("sendLinkMessage", () => {
  beforeEach(() => { vi.stubEnv("WHATSAPP_TEMPLATE_NOTICE", "tapin_notice:2"); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("uses the link's own template when Meta accepts it", async () => {
    const send = vi.fn(async (): Promise<MetaResult> => ({ ok: true, messageId: "m1" }));
    expect(await sendLinkMessage(send, "+2348000000000", own, data, "Emerald", text)).toEqual({ ok: true, viaNotice: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("resends in the general notice, with the link written out, when the button is refused", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: FIXED_BUTTON, retryable: false })
      .mockResolvedValueOnce({ ok: true, messageId: "m2" });
    expect(await sendLinkMessage(send, "+2348000000000", own, data, "Emerald", text)).toEqual({ ok: true, viaNotice: true });
    const [, tpl, vals] = send.mock.calls[1];
    expect(tpl.name).toBe("tapin_notice");
    expect(vals["1"]).toBe("Emerald");
    expect(vals["2"]).toContain("https://www.tapinsafe.app/welcome/tok123");
    expect(vals["2"]).not.toContain("\n");
    // The link is never written to the logs.
    for (const call of (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls) expect(String(call.join(" "))).not.toContain("tok123");
  });

  it("does not resend for problems another template wouldn't fix", async () => {
    const send = vi.fn(async (): Promise<MetaResult> => ({ ok: false, error: "Meta 400: Recipient phone number not in allowed list (#131030)", retryable: false }));
    expect(await sendLinkMessage(send, "+2348000000000", own, data, "Emerald", text)).toEqual({ ok: false, viaNotice: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("gives up when there is no notice template", async () => {
    vi.stubEnv("WHATSAPP_TEMPLATE_NOTICE", "");
    const send = vi.fn(async (): Promise<MetaResult> => ({ ok: false, error: FIXED_BUTTON, retryable: false }));
    expect(await sendLinkMessage(send, "+2348000000000", own, data, "Emerald", text)).toEqual({ ok: false, viaNotice: false });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
