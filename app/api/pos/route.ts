import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import type { TillCard, TillProduct } from "@/lib/pos";

/**
 * GET /api/pos — what a till needs to start: its shop, the items on sale, the school's offline limit, and the
 * offline card list (first name, frozen, the parent's blocks). Never balances, surnames, classes or phone numbers.
 * Sent with an ETag, so the till's regular check costs nothing when nothing changed.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { till: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { school, vendorId } = auth.device;
  const db = createAdminClient();
  if (!(await schoolHas(db, school.id, "wallet"))) return NextResponse.json({ error: "The wallet isn't switched on for this school." }, { status: 403 });

  const [{ data: vendor }, { data: products, error }, { data: settings }, { data: cards }, { data: students }, { data: wallets }, { data: rules }] = await Promise.all([
    db.from("vendors").select("id, name, status").eq("id", vendorId!).eq("school_id", school.id).maybeSingle(),
    db.from("products").select("id, name, price_kobo, category").eq("vendor_id", vendorId!).eq("active", true).order("sort").order("name").limit(300),
    db.from("wallet_settings").select("offline_limit_kobo").eq("school_id", school.id).maybeSingle(),
    db.from("cards").select("uid, holder_id").eq("school_id", school.id).eq("holder_type", "student").eq("status", "active").limit(20_000),
    db.from("students").select("id, first_name").eq("school_id", school.id).eq("status", "active").limit(20_000),
    db.from("wallets").select("student_id, status").eq("school_id", school.id).eq("kind", "student").neq("status", "active").limit(20_000),
    db.from("spending_rules").select("student_id, blocked_categories, blocked_products").eq("school_id", school.id).limit(20_000),
  ]);
  if (error || !vendor) return NextResponse.json({ error: "Could not load the till." }, { status: 500 });

  const first = new Map((students ?? []).map((s) => [s.id as string, s.first_name as string]));
  const notActive = new Set((wallets ?? []).map((w) => w.student_id as string));
  const ruleOf = new Map((rules ?? []).map((r) => [r.student_id as string, r]));
  const out: TillCard[] = [];
  for (const c of cards ?? []) {
    const name = first.get(c.holder_id as string);
    if (!name) continue;
    const r = ruleOf.get(c.holder_id as string);
    out.push({
      uid: c.uid as string, first: name, frozen: notActive.has(c.holder_id as string),
      blockedCategories: (r?.blocked_categories as string[] | null) ?? [], blockedProducts: (r?.blocked_products as string[] | null) ?? [],
    });
  }
  out.sort((a, b) => a.uid.localeCompare(b.uid));

  const body = JSON.stringify({
    school: { name: school.name, logo_url: school.logo_url },
    device: { name: auth.device.name },
    vendor: { name: vendor.name, open: vendor.status === "active" },
    products: (products ?? []).map((p) => ({ ...p, price_kobo: Number(p.price_kobo) })) as TillProduct[],
    offline_limit_kobo: Number(settings?.offline_limit_kobo ?? 50000),
    cards: out,
  });
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(body, { headers: { ...headers, "Content-Type": "application/json" } });
}
