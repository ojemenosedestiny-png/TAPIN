import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { expenseIn, payAccess, receiptLink } from "@/lib/payroll-server";

/** GET: opens a receipt for 5 minutes. The person who asked, and those who see the school's pay. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("expenses");
  const db = createAdminClient();
  const off = await featureOff(db, user.schoolId, "expenses");
  if (off) return off;
  const eid = z.uuid().safeParse(id);
  const e = eid.success ? await expenseIn(db, user.schoolId, eid.data) : null;
  if (!e) return new Response("Not found.", { status: 404 });
  if (e.requested_by !== user.id && !(await payAccess(db, user)).sees) return new Response("Not found.", { status: 404 });
  const url = await receiptLink(db, user.schoolId, e.receipt_path);
  if (!url) return new Response("No receipt.", { status: 404 });
  return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
