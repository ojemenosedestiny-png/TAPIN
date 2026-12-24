import { describe, expect, it } from "vitest";
import { withRetries } from "@/lib/alerts";

describe("withRetries (a parent's message survives a busy database)", () => {
  const noSleep = async () => {};

  it("returns the first success, after failures", async () => {
    let n = 0;
    const waited: number[] = [];
    const r = await withRetries(async () => { if (++n < 3) throw new Error("busy"); return n; }, [1_000, 4_000], async (ms) => { waited.push(ms); });
    expect(r).toBe(3);
    expect(waited).toEqual([1_000, 4_000]);
  });

  it("throws the last failure when every try fails", async () => {
    let n = 0;
    await expect(withRetries(async () => { throw new Error(`busy ${++n}`); }, [1, 1], noSleep)).rejects.toThrow("busy 3");
  });

  it("doesn't try again after a success", async () => {
    let n = 0;
    expect(await withRetries(async () => ++n, [1, 1], noSleep)).toBe(1);
    expect(n).toBe(1);
  });
});
