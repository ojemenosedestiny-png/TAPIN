import { describe, expect, it } from "vitest";
import {
  chaseExcusalReason, chaseNeedsNote, chaseReason, chaseReplyText, chaseStatusText, wrapupPreference, wrapupPreferenceReply,
} from "@/lib/absence-chase";

describe("chaseReason", () => {
  it.each([
    ["1", "sick"], ["2", "late"], ["3", "travelling"], ["4", "other"], ["1.", "sick"], ["2 running late", "late"], ["4 other", "other"],
    ["He is sick", "sick"], ["Ada has malaria", "sick"], ["she no dey well", "sick"],
    ["running late, traffic", "late"], ["on our way", "late"], ["coming soon", "late"], ["we are coming", "late"],
    ["we travelled to Abuja", "travelling"], ["travelling", "travelling"],
    ["he is not coming today", "other"], ["staying home", "other"], ["other", "other"], ["family funeral", "other"],
  ])("%s → %s", (text, want) => expect(chaseReason(text)).toBe(want));

  it.each(["5", "10", "11", "0", "balance", "top up 2000", "pickup code", "hello"])("%s → not a chase reply", (text) => {
    expect(chaseReason(text)).toBeNull();
  });

  it("asks why only after a bare 4 or OTHER", () => {
    expect(chaseNeedsNote("4")).toBe(true);
    expect(chaseNeedsNote("Other")).toBe(true);
    expect(chaseNeedsNote("4 she has a family event")).toBe(false);
    expect(chaseNeedsNote("1")).toBe(true);
  });
});

describe("chase wording", () => {
  it("thanks the parent, with siblings", () => {
    expect(chaseReplyText(["Ada", "Tobi"], "sick", false)).toBe("Thank you. I've told the school Ada and Tobi are sick today. We hope they feel better soon.");
    expect(chaseReplyText(["Ada"], "late", false)).toContain("expect Ada a little later");
    expect(chaseReplyText(["Ada"], "other", true)).toContain("reply with a few words");
    expect(chaseReplyText(["Ada"], "other", false)).not.toContain("reply with");
  });

  it("excuses the day unless running late", () => {
    expect(chaseExcusalReason("late", null)).toBeNull();
    expect(chaseExcusalReason("sick", null)).toBe("Sick (parent replied to the absence check)");
    expect(chaseExcusalReason("other", "family event")).toBe("Other (parent replied to the absence check): family event");
    expect(chaseExcusalReason("other", "x".repeat(400))!.length).toBe(200);
  });

  it("tells staff where it stands", () => {
    expect(chaseStatusText({ status: "answered", reason: "late", note: null })).toBe("Parent replied: running late");
    expect(chaseStatusText({ status: "answered", reason: "other", note: "wedding" })).toBe('Parent replied: other ("wedding")');
    expect(chaseStatusText({ status: "no_reply", reason: null, note: null })).toContain("office to call");
    expect(chaseStatusText({ status: "called", reason: null, note: "On the way" })).toBe("Office called: On the way");
  });
});

describe("wrapupPreference", () => {
  it.each([
    ["STOP", "off"], ["stop wrap-up", "off"], ["Stop wrap up please", "off"], ["wrapup off", "off"], ["no wrap-ups", "off"],
    ["WEEKLY", "weekly"], ["weekly please", "weekly"], ["send it weekly", "weekly"], ["wrap-up weekly", "weekly"],
    ["DAILY", "daily"], ["wrap-up on", "daily"], ["start wrap up", "daily"],
  ])("%s → %s", (text, want) => expect(wrapupPreference(text)).toBe(want));

  it.each(["stop sending pickup codes", "weekly attendance?", "how was Ada's day", "1"])("%s → not about the wrap-up", (text) => {
    expect(wrapupPreference(text)).toBeNull();
  });

  it("says how to change it back", () => {
    expect(wrapupPreferenceReply("off")).toContain("DAILY");
    expect(wrapupPreferenceReply("weekly")).toContain("Friday");
  });
});
