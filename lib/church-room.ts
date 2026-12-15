/**
 * The room leader's page. Pure helpers shared by the page and the server, unit tested: why a parent is called, how
 * the call is going, and whether a child should have been collected by now.
 */
export const CALL_REASONS = ["crying", "unwell", "toilet"] as const;
export type CallReason = (typeof CALL_REASONS)[number];
export const CALL_LABEL: Record<CallReason, string> = { crying: "Crying", unwell: "Unwell", toilet: "Toilet help" };
/** As it reads in the message: "Ada needs you (toilet help)". */
export const CALL_WORDS: Record<CallReason, string> = { crying: "crying", unwell: "unwell", toilet: "toilet help" };

export type Call = { id: string; reason: CallReason; at: string; sent_at: string | null; seen_at: string | null; failed_at: string | null };
export type CallState = "sending" | "sent" | "seen" | "unseen" | "failed";

/** After this long without an answer, someone should phone. */
export const CALL_WAIT_MS = 3 * 60_000;

export function callState(c: Call, now: Date): CallState {
  if (c.seen_at) return "seen";
  if (c.failed_at) return "failed";
  const waited = now.getTime() - Date.parse(c.sent_at ?? c.at) >= CALL_WAIT_MS;
  if (c.sent_at) return waited ? "unseen" : "sent";
  return waited ? "failed" : "sending"; // still stuck after 3 minutes: don't keep the leader waiting
}

/** "late" 15 minutes after the service ended, when the uncollected alert goes too. */
export const LATE_MS = 15 * 60_000;
export type CollectState = "in" | "over" | "late";
export function collectState(endsAt: string, now: Date): CollectState {
  const past = now.getTime() - Date.parse(endsAt);
  return past < 0 ? "in" : past < LATE_MS ? "over" : "late";
}

export type RoomChild = {
  checkin: string; first: string; photo: string | null; age: string | null; code: string;
  allergy: string | null; medical: string | null; state: CollectState; call: Call | null;
};
export type RoomCount = { id: string; name: string; capacity: number; inside: number };
export type RoomView = {
  services: { name: string; ends_at: string }[];
  rooms: RoomCount[];
  children: RoomChild[];
  /** Checked in, but no room fits their age: any leader may bring them in. First names only. */
  unplaced: { checkin: string; first: string; code: string }[];
};
