/**
 * The tuck-shop till and parent controls (server only).
 *
 * sell: one sale through the database function pos_sale, which decides everything under a row lock in one call.
 *   The parent's alerts (each purchase, and low balance) are queued afterwards, so the till gets its answer fast.
 * freezeWallets / unfreezeWallets: the parent's "LOST" / "FOUND" on WhatsApp (and the portal later).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureWallet } from "@/lib/wallet";
import { formatKobo } from "@/lib/money";
import { PHOTO_BUCKET, PHOTO_URL_TTL } from "@/lib/photos";
import { itemsText, lowBalanceText, purchaseText, type SaleResult } from "@/lib/pos";
import { cardKey } from "@/lib/nfc";

type Db = SupabaseClient;

export type SaleInput = { uid: string; items: { product_id: string; qty: number }[]; clientId: string; soldAt: string; offline: boolean };

/**
 * The card number to charge. Phones sometimes misread the middle bytes of a 7-byte card (see cardKey); like the
 * gate, the till accepts the read when exactly one active student card in this school has the same ending.
 */
export async function tillCardUid(db: Db, schoolId: string, uid: string): Promise<string> {
  const { data: exact } = await db.from("cards").select("uid").eq("school_id", schoolId).eq("uid", uid).maybeSingle();
  if (exact) return uid;
  const key = cardKey(uid);
  if (key === uid) return uid;
  const { data } = await db.from("cards").select("uid").eq("school_id", schoolId).eq("holder_type", "student").eq("status", "active").like("uid", `%${key}`).limit(3);
  const same = (data ?? []).filter((c) => c.uid.length === uid.length && c.uid.slice(0, 2) === uid.slice(0, 2));
  return same.length === 1 ? same[0]!.uid : uid;
}

/** Runs the sale. Throws only on bad input or a database fault; a decline is a normal answer. */
export async function sell(db: Db, deviceId: string, input: SaleInput, schoolId?: string): Promise<SaleResult & { photo: string | null }> {
  const uid = schoolId ? await tillCardUid(db, schoolId, input.uid) : input.uid;
  const { data, error } = await db.rpc("pos_sale", {
    p_device: deviceId, p_card_uid: uid, p_items: input.items, p_client_id: input.clientId,
    p_sold_at: input.soldAt, p_offline: input.offline,
  });
  if (error) throw new Error(`pos_sale failed: ${error.message}`);
  const r = data as SaleResult;
  // The child's photo on the till, so the vendor can see it's the right child (a short-lived private link).
  let photo: string | null = null;
  const path = r.student?.photo_url;
  if (path && !input.offline) {
    const { data: s } = await db.storage.from(PHOTO_BUCKET).createSignedUrl(path, PHOTO_URL_TTL);
    photo = s?.signedUrl ?? null;
  }
  return { ...r, photo };
}

/**
 * After an approved sale: the purchase alert (if the parent wants one per purchase) and the low-balance alert
 * (once, when the balance drops below the parent's amount). Queued with a dedupe key, so a retry adds nothing.
 */
export async function queueSaleAlerts(db: Db, r: SaleResult): Promise<number> {
  if (r.status !== "approved" || r.duplicate || !r.student) return 0;
  const each = (r.purchase_alerts ?? "each") === "each";
  if (!each && !r.low_balance_crossed) return 0;
  const [{ data: sale }, { data: items }, { data: links }] = await Promise.all([
    db.from("sales").select("school_id, vendors(name)").eq("id", r.sale_id).single(),
    db.from("sale_items").select("name, qty").eq("sale_id", r.sale_id),
    db.from("student_guardians").select("guardians(id, phone)").eq("student_id", r.student.id),
  ]);
  if (!sale) return 0;
  const guardians = (links ?? []).map((l) => l.guardians as unknown as { id: string; phone: string } | null).filter((g): g is { id: string; phone: string } => !!g?.phone);
  const child = `${r.student.first_name} ${r.student.last_name}`;
  const balance = r.balance_kobo ?? 0;
  const vendor = (sale.vendors as unknown as { name: string } | null)?.name ?? "the tuck shop";
  const what = itemsText((items ?? []) as { name: string; qty: number }[]);
  const rows = guardians.flatMap((g) => [
    ...(each ? [{
      school_id: sale.school_id, student_id: r.student!.id, guardian_id: g.id, phone: g.phone, type: "purchase",
      message: purchaseText({ child, items: what, totalKobo: r.total_kobo, balanceKobo: balance, vendor }),
      dedupe_key: `purchase:${r.sale_id}:${g.id}`,
      vars: { "1": child, "2": what.slice(0, 200), "3": formatKobo(r.total_kobo), "4": formatKobo(balance) },
    }] : []),
    ...(r.low_balance_crossed ? [{
      school_id: sale.school_id, student_id: r.student!.id, guardian_id: g.id, phone: g.phone, type: "low_balance",
      message: lowBalanceText({ child, balanceKobo: balance }), dedupe_key: `low:${r.sale_id}:${g.id}`,
      vars: { "1": child, "2": formatKobo(balance) },
    }] : []),
  ]);
  if (!rows.length) return 0;
  const { data, error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
  if (error) console.error("sale alerts", error);
  return data?.length ?? 0;
}

type WalletChange = { first: string; ok: boolean; already: boolean };

async function setStatus(db: Db, kids: { id: string; first: string; schoolId: string }[], to: "frozen" | "active"): Promise<WalletChange[]> {
  const out: WalletChange[] = [];
  for (const k of kids) {
    const wallet = await ensureWallet(k.schoolId, "student", { studentId: k.id }, db);
    const { data, error } = await db.rpc("wallet_set_status", { p_wallet: wallet, p_status: to });
    const r = data as { ok: boolean; previous?: string } | null;
    if (error || !r?.ok) { console.error("wallet status", error ?? r); out.push({ first: k.first, ok: false, already: false }); continue; }
    out.push({ first: k.first, ok: true, already: r.previous === to });
    await db.from("audit_logs").insert({
      school_id: k.schoolId, actor_id: null, action: to === "frozen" ? "wallet.freeze" : "wallet.unfreeze", entity: "wallets", entity_id: wallet,
      details: { student_id: k.id, by: "parent" },
    }).then(({ error: e }) => e && console.error("wallet audit", e));
  }
  return out;
}

/** "LOST": the child's card can't buy anything until a parent or the school unfreezes it. The gate still works. */
export function freezeWallets(db: Db, kids: { id: string; first: string; schoolId: string }[]) {
  return setStatus(db, kids, "frozen");
}
export function unfreezeWallets(db: Db, kids: { id: string; first: string; schoolId: string }[]) {
  return setStatus(db, kids, "active");
}
