import { requireSchoolArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { featureOff } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { buildSheet } from "@/lib/excel";
import { monthEnd, monthStart } from "@/lib/payroll";
import { expenses, payAccess } from "@/lib/payroll-server";

/** GET ?month=YYYY-MM: the month's approved and paid expenses, as Excel. Those who see the school's pay only. */
export async function GET(req: Request) {
  const user = await requireSchoolArea("expenses");
  const db = createAdminClient();
  const off = await featureOff(db, user.schoolId, "expenses");
  if (off) return off;
  if (!(await payAccess(db, user)).sees) return new Response("Only the Director and the Accountant can download expenses.", { status: 403 });
  const month = monthStart(new URL(req.url).searchParams.get("month") ?? "");
  if (!month) return new Response("Choose a month.", { status: 400 });
  const rows = await expenses(db, user.schoolId, { from: month, to: monthEnd(month), status: ["approved", "paid"] });
  const buf = await buildSheet("Expenses", ["Date", "Category", "Description", "Amount (NGN)", "Asked by", "Status", "Paid by"],
    rows.map((e) => [e.spent_on, e.category, e.description, e.amount_kobo / 100, e.who ?? "", e.status === "paid" ? "Paid" : "Approved", e.paid_method ?? ""]));
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "expense.export", entity: "expenses", entityId: null, details: { month, rows: rows.length } });
  return new Response(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="expenses-${month.slice(0, 7)}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
