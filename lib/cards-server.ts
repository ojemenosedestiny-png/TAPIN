import type { SupabaseClient } from "@supabase/supabase-js";
import { cardKey } from "@/lib/nfc";

export type CardRow = { id: string; holder_type: string; holder_id: string; status: string };

/**
 * The card a misread UID belongs to: same length, same maker byte and the same last 3 bytes (cardKey), and the
 * only such card in the school. Anything less certain stays "not recognised".
 */
export async function misreadCard(db: SupabaseClient, schoolId: string, uid: string): Promise<CardRow | null> {
  const key = cardKey(uid);
  if (key === uid) return null;
  const { data, error } = await db.from("cards").select("id, uid, holder_type, holder_id, status").eq("school_id", schoolId).like("uid", `%${key}`).limit(5);
  // A failed lookup isn't "no such card": the tap route answers "busy" and the kiosk sends the tap again.
  if (error) throw new Error(`misread lookup: ${error.code ?? error.message}`);
  const same = (data ?? []).filter((c) => c.uid.length === uid.length && c.uid.slice(0, 2) === uid.slice(0, 2));
  // A student's old, replaced card has the same ending as their new one: the one active card is the match.
  const active = same.filter((c) => c.status === "active");
  const pick = active.length === 1 ? active[0] : same.length === 1 ? same[0] : null;
  if (!pick) return null;
  const { id, holder_type, holder_id, status } = pick;
  return { id, holder_type, holder_id, status };
}
