import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CallbackSchema, applyAgentCallback, callbackSecret } from "@/lib/agent-jobs-server";

/**
 * POST /api/agent/callback — the Claude fix workflow on GitHub reports a job's progress here.
 * Header "x-agent-secret: <AGENT_CALLBACK_SECRET>" (the same secret is stored in GitHub).
 */
export async function POST(req: NextRequest) {
  const secret = callbackSecret();
  const given = Buffer.from(req.headers.get("x-agent-secret") ?? "");
  if (!secret || given.length !== Buffer.byteLength(secret) || !timingSafeEqual(given, Buffer.from(secret))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = CallbackSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad report" }, { status: 400 });
  const r = await applyAgentCallback(createAdminClient(), parsed.data);
  return NextResponse.json({ note: r.note }, { status: r.status });
}
