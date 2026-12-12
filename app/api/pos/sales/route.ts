import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { localDate } from "@/lib/time";
import { itemsText } from "@/lib/pos";

/**
 * GET /api/pos/sales — the vendor's view on their till: today's sales (first names only), what the shop is owed,
 * the refund window, and recent payouts. Only this shop's own figures.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { till: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { school, vendorId } = auth.device;
  const db = createAdminClient();
  if (!(await schoolHas(db, school.id, "wallet"))) return NextResponse.json({ error: "The wallet isn't switched on for this school." }, { status: 403 });
  const today = localDate(new Date(), school.timezone);
  const [{ data: sales }, { data: wallet }, { data: settings }, { data: payouts }] = await Promise.all([
    db.from("sales").select("id, device_id, total_kobo, status, sold_at, offline, students(first_name), sale_items(name, qty)")
      .eq("vendor_id", vendorId!).eq("sale_date", today).in("status", ["approved", "refunded", "unpaid"]).order("sold_at", { ascending: false }).limit(300),
    db.from("wallets").select("balance_kobo, held_kobo").eq("kind", "vendor").eq("vendor_id", vendorId!).maybeSingle(),
    db.from("wallet_settings").select("refund_window_minutes").eq("school_id", school.id).maybeSingle(),
    db.from("payouts").select("id, net_kobo, status, created_at, paid_at").eq("vendor_id", vendorId!).order("created_at", { ascending: false }).limit(5),
  ]);
  const list = sales ?? [];
  const approved = list.filter((s) => s.status === "approved");
  return NextResponse.json({
    today: { count: approved.length, total_kobo: approved.reduce((n, s) => n + Number(s.total_kobo), 0), refunds: list.filter((s) => s.status === "refunded").length },
    owed_kobo: wallet ? Number(wallet.balance_kobo) - Number(wallet.held_kobo) : 0,
    being_paid_kobo: wallet ? Number(wallet.held_kobo) : 0,
    refund_window_minutes: Number(settings?.refund_window_minutes ?? 60),
    now: new Date().toISOString(),
    sales: list.slice(0, 50).map((s) => ({
      id: s.id, total_kobo: Number(s.total_kobo), status: s.status, sold_at: s.sold_at, offline: s.offline,
      this_till: s.device_id === auth.device.id,
      first: (s.students as unknown as { first_name: string } | null)?.first_name ?? null,
      items: itemsText((s.sale_items ?? []) as { name: string; qty: number }[]),
    })),
    payouts: (payouts ?? []).map((p) => ({ id: p.id, net_kobo: Number(p.net_kobo), status: p.status, created_at: p.created_at, paid_at: p.paid_at })),
  }, { headers: { "Cache-Control": "no-store" } });
}
