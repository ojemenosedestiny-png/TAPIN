import { requireSchoolArea } from "@/lib/auth/session";
import { buildSheet } from "@/lib/excel";

/** GET: an Excel template for test questions, with two examples. */
export async function GET() {
  await requireSchoolArea("tests");
  const buf = await buildSheet("Questions", ["Question", "Option A", "Option B", "Option C", "Option D", "Answer"], [
    ["What is 3/8 + 2/8?", "5/16", "5/8", "1/8", "6/8", "B"],
    ["The sun is a star.", "True", "False", null, null, "A"],
  ]);
  return new Response(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="tapin-test-questions.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
