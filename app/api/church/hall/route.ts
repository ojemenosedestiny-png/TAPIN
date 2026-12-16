import { NextResponse, type NextRequest } from "next/server";
import { JOIN_CODE } from "@/lib/church";
import type { HallView } from "@/lib/church-reports";
import { checkRateLimit } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

const answer = (body: HallView | { error: string }, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** GET /api/church/hall, with the screen's secret link in x-hall: the codes to show now. Never a name. */
export async function GET(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!checkRateLimit(`hall:${ip}`, { max: 300, windowMs: 5 * 60_000 }).ok) return answer({ error: "Too many requests." }, 429);
  const code = req.headers.get("x-hall") ?? "";
  if (!JOIN_CODE.test(code)) return answer({ error: "Not found." }, 404);
  const { data, error } = await createAdminClient().rpc("church_hall", { p_code: code });
  if (error) {
    console.error("hall screen", error.code);
    return answer({ error: "Please try again." }, 503);
  }
  return data ? answer(data as HallView) : answer({ error: "Not found." }, 404);
}
