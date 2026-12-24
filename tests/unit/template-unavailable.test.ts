import { describe, expect, it } from "vitest";
import { templateUnavailable } from "@/lib/meta-whatsapp";

describe("templateUnavailable", () => {
  it("is true when Meta refuses the template itself", () => {
    // The exact refusal seen for templates still in review.
    expect(templateUnavailable("Meta 404: (#132001) Template name does not exist in the translation (#132001). template name (tapin_early) does not exist in en")).toBe(true);
    expect(templateUnavailable("Meta 400: Number of parameters does not match the expected number of params (#132000)")).toBe(true);
    expect(templateUnavailable("Meta 400: Parameter format does not match format in the created template (#132012)")).toBe(true);
    expect(templateUnavailable("Meta 400: Template is Paused (#132015)")).toBe(true);
    expect(templateUnavailable("Meta 400: Template is Disabled (#132016/2494010)")).toBe(true);
  });

  it("is false for problems another template wouldn't fix", () => {
    expect(templateUnavailable("Meta 400: Recipient phone number not in allowed list (#131030)")).toBe(false);
    expect(templateUnavailable("Meta 401: Authentication Error (#190)")).toBe(false);
    expect(templateUnavailable("Network error: fetch failed")).toBe(false);
    expect(templateUnavailable("Meta 400: something (#1320011)")).toBe(false);
    expect(templateUnavailable(null)).toBe(false);
    expect(templateUnavailable(undefined)).toBe(false);
  });
});
