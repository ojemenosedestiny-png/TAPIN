import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSchoolAccess } from "@/lib/plans";

/** A stand-in client whose school_access answer we control, counting the calls. */
function fakeDb(plan: string) {
  const state = { calls: 0, plan };
  const db = {
    rpc: async () => {
      state.calls++;
      await new Promise((r) => setTimeout(r, 5));
      return { data: { plan: state.plan, features: {} }, error: null };
    },
  } as unknown as SupabaseClient;
  return { db, state };
}

describe("school access lookups", () => {
  it("shares one database call between checks made at the same time", async () => {
    const { db, state } = fakeDb("premium");
    const [a, b, c] = await Promise.all([getSchoolAccess(db, "s1"), getSchoolAccess(db, "s1"), getSchoolAccess(db, "s1")]);
    expect(state.calls).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it("under the test runner, a plan changed after the answer arrived is seen at once", async () => {
    const { db, state } = fakeDb("premium");
    const before = await getSchoolAccess(db, "s1");
    state.plan = "basic";
    const after = await getSchoolAccess(db, "s1");
    expect(state.calls).toBe(2);
    expect(after.plan).toBe("basic");
    expect(before.plan).toBe("premium");
  });

  it("keeps schools and clients apart", async () => {
    const one = fakeDb("premium"), two = fakeDb("basic");
    await Promise.all([getSchoolAccess(one.db, "s1"), getSchoolAccess(one.db, "s2"), getSchoolAccess(two.db, "s1")]);
    expect(one.state.calls).toBe(2);
    expect(two.state.calls).toBe(1);
  });
});
