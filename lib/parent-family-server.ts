/**
 * The parent portal's wallet and pickup data, shared by the overview and each child's page. The children come from
 * parent_children (the database proved they are this parent's), so the server reads their records directly.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas, type Feature } from "@/lib/plans";
import { spendingDefaults, walletBalances } from "@/lib/topups-server";
import { itemsText } from "@/lib/pos";
import type { PayoutStatus } from "@/lib/payouts";
import type { ParentWallet } from "@/components/parent/wallet-card";
import type { ParentPickupPerson } from "@/app/parent/pickup";

/** The children (already proven to be this parent's) whose school has a feature. */
export async function withFeature(ids: string[], feature: Feature): Promise<Set<string>> {
  const db = createAdminClient();
  const { data: rows } = await db.from("students").select("id, school_id").in("id", ids);
  const schools = [...new Set((rows ?? []).map((r) => r.school_id as string))];
  const on = new Set((await Promise.all(schools.map(async (id) => [id, await schoolHas(db, id, feature)] as const))).filter(([, yes]) => yes).map(([id]) => id));
  return new Set((rows ?? []).filter((r) => on.has(r.school_id as string)).map((r) => r.id as string));
}

/**
 * The tuck-shop wallet for each child whose school has the wallet switched on. The children come from parent_children
 * (the database proved they are this parent's), so the server reads their wallets, rules and purchases directly.
 */
export async function walletData(kids: { id: string; first: string }[], guardianIds: string[]): Promise<Map<string, ParentWallet>> {
  const out = new Map<string, ParentWallet>();
  if (!kids.length) return out;
  const db = createAdminClient();
  const { data: rows } = await db.from("students").select("id, school_id").in("id", kids.map((k) => k.id));
  const schools = [...new Set((rows ?? []).map((r) => r.school_id as string))];
  const on = new Set<string>();
  for (const sc of schools) if (await schoolHas(db, sc, "wallet")) on.add(sc);
  const schoolOf = new Map((rows ?? []).map((r) => [r.id as string, r.school_id as string]));
  const ids = kids.filter((k) => on.has(schoolOf.get(k.id) ?? "")).map((k) => k.id);
  if (!ids.length) return out;
  const tz = "Africa/Lagos";
  const [balances, { data: rules }, { data: sales }, { data: products }, defaults, { data: payouts }, { data: banks }] = await Promise.all([
    walletBalances(db, ids),
    db.from("spending_rules").select("student_id, daily_limit_kobo, low_balance_kobo, blocked_categories, blocked_products, purchase_alerts").in("student_id", ids),
    // Each child's own last five purchases (one query per child, so a busy sibling can't crowd out the other).
    Promise.all(ids.map((id) => db.from("sales").select("id, student_id, total_kobo, status, sold_at, vendors(name), sale_items(name, qty)")
      .eq("student_id", id).in("status", ["approved", "unpaid", "refunded"]).order("sold_at", { ascending: false }).limit(5)))
      .then((rs) => ({ data: rs.flatMap((r) => r.data ?? []) })),
    db.from("products").select("id, school_id, name, price_kobo, vendors(name, status)").in("school_id", [...on]).eq("active", true).order("name").limit(300),
    Promise.all([...on].map(async (sc) => [sc, await spendingDefaults(db, sc)] as const)).then((a) => new Map(a)),
    db.from("payouts").select("id, student_id, net_kobo, status, note, created_at").eq("kind", "withdrawal").in("student_id", ids).order("created_at", { ascending: false }).limit(ids.length * 3),
    guardianIds.length ? db.from("bank_accounts").select("guardian_id").in("guardian_id", guardianIds).eq("status", "active") : Promise.resolve({ data: [] as { guardian_id: string }[] }),
  ]);
  const ruleOf = new Map((rules ?? []).map((r) => [r.student_id as string, r]));
  for (const k of kids) {
    if (!ids.includes(k.id)) continue;
    const sc = schoolOf.get(k.id)!;
    const r = ruleOf.get(k.id);
    const b = balances.get(k.id);
    out.set(k.id, {
      studentId: k.id, first: k.first, balanceKobo: b?.balanceKobo ?? 0, frozen: b?.frozen ?? false,
      schoolDailyKobo: defaults.get(sc)?.dailyKobo ?? 200_000,
      rules: {
        dailyKobo: r?.daily_limit_kobo == null ? null : Number(r.daily_limit_kobo), lowKobo: r?.low_balance_kobo == null ? null : Number(r.low_balance_kobo),
        categories: (r?.blocked_categories as string[] | null) ?? [], products: (r?.blocked_products as string[] | null) ?? [],
        alerts: (r?.purchase_alerts as "each" | "daily" | "off" | undefined) ?? "each",
      },
      products: (products ?? []).filter((p) => p.school_id === sc).map((p) => ({
        id: p.id as string, name: p.name as string, price_kobo: Number(p.price_kobo), vendor: (p.vendors as unknown as { name: string } | null)?.name ?? "",
      })),
      purchases: (sales ?? []).filter((s) => s.student_id === k.id).map((s) => ({
        id: s.id as string, totalKobo: Number(s.total_kobo), status: s.status as "approved" | "unpaid" | "refunded",
        vendor: (s.vendors as unknown as { name: string } | null)?.name ?? "Tuck shop",
        items: itemsText((s.sale_items ?? []) as { name: string; qty: number }[]),
        when: new Date(s.sold_at as string).toLocaleString("en-NG", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" }),
      })),
      withdrawals: (payouts ?? []).filter((p) => p.student_id === k.id).slice(0, 3).map((p) => ({
        id: p.id as string, netKobo: Number(p.net_kobo), status: p.status as PayoutStatus, note: (p.note as string | null) ?? null,
        when: new Date(p.created_at as string).toLocaleDateString("en-NG", { timeZone: tz, day: "numeric", month: "short" }),
      })),
      hasBank: (banks ?? []).length > 0,
    });
  }
  return out;
}

/** The pickup people for these children (whose school has pickup on), each with the children they collect. */
export async function pickupFor(kids: { id: string; first: string }[]): Promise<{ pickupKids: Set<string>; pickupPeople: Map<string, ParentPickupPerson> }> {
  const kidName = new Map(kids.map((c) => [c.id, c.first]));
  const pickupKids = await withFeature(kids.map((c) => c.id), "pickup");
  const { data: pickupLinks } = pickupKids.size ? await createAdminClient().from("pickup_people_students")
    .select("student_id, pickup_people(id, name, relationship, status, card_uid)").in("student_id", [...pickupKids]) : { data: [] };
  const pickupPeople = new Map<string, ParentPickupPerson>();
  for (const l of pickupLinks ?? []) {
    const p = l.pickup_people as unknown as { id: string; name: string; relationship: string | null; status: string; card_uid: string | null } | null;
    if (!p) continue;
    const row = pickupPeople.get(p.id) ?? { id: p.id, name: p.name, relationship: p.relationship, status: p.status, card: !!p.card_uid, children: [] };
    row.children.push(kidName.get(l.student_id as string) ?? "");
    pickupPeople.set(p.id, row);
  }
  return { pickupKids, pickupPeople };
}
