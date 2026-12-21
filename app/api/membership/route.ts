import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { membershipKey } from "@/lib/team";

/** GET /api/membership — which of their roles the signed-in person is working in (components/dashboard/role-switcher.tsx). */
export async function GET() {
  const user = await getCurrentUser();
  return NextResponse.json({ current: user ? membershipKey(user.schoolId, user.role) : null }, { headers: { "Cache-Control": "no-store" } });
}
