import { NextResponse, type NextRequest } from "next/server";
import { churchDesk } from "@/lib/church-desk-auth";
import { deskStatus } from "@/lib/church-desk-server";
import type { DeskStatus } from "@/lib/church-desk";

/** GET /api/church/status: the tablet's heartbeat. Open services and who is in, so two desks agree. ?logo=1 adds the logo's link. */
export async function GET(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  const { db, device } = desk;
  const church = device.school;
  try {
    const [status, logo] = await Promise.all([
      deskStatus(db, church),
      church.logo_url && req.nextUrl.searchParams.has("logo")
        ? db.storage.from("photos").createSignedUrl(church.logo_url, 3600).then(({ data }) => data?.signedUrl ?? null)
        : Promise.resolve(null),
    ]);
    const body: DeskStatus = { name: church.name, logo_url: logo, device: device.name, timezone: church.timezone, ...status };
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("church status", (e as Error).message);
    return NextResponse.json({ error: "Could not load today's services." }, { status: 503 });
  }
}
