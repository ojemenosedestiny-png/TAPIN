import { describe, expect, it } from "vitest";
import { newBackupCode, normaliseBackupCode } from "@/lib/auth/backup-codes";

describe("backup codes", () => {
  it("look like K7QM-3XRA, without letters people mix up", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const c = newBackupCode();
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(c).not.toMatch(/[01ILO]/);
      seen.add(c);
    }
    expect(seen.size).toBe(500);
  });

  it("accept what people type: lower case, spaces, no dash", () => {
    expect(normaliseBackupCode("k7qm-3xra")).toBe("K7QM3XRA");
    expect(normaliseBackupCode(" K7QM 3XRA ")).toBe("K7QM3XRA");
    expect(normaliseBackupCode("K7QM3XRA")).toBe("K7QM3XRA");
  });

  it("refuse what can't be a code", () => {
    expect(normaliseBackupCode("")).toBeNull();
    expect(normaliseBackupCode("123456")).toBeNull();
    expect(normaliseBackupCode("K7QM-3XR")).toBeNull();
    expect(normaliseBackupCode("K7QM-3XRO")).toBeNull();
    expect(normaliseBackupCode("K7Q0-3XRA")).toBeNull();
  });
});
