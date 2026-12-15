import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { churchDesk } from "@/lib/church-desk-auth";
import { deskData } from "@/lib/church-desk-server";

/** GET /api/church/desk: the tablet's own copy of cards, children, rooms and services. An ETag makes "no change" free. */
export async function GET(req: NextRequest) {
  const desk = await churchDesk(req);
  if (!desk.ok) return desk.res;
  let body: string;
  try {
    body = JSON.stringify(await deskData(desk.db, desk.device.school, desk.device.id, desk.features.wristband_print));
  } catch (e) {
    console.error("church desk", (e as Error).message);
    return NextResponse.json({ error: "Could not load the families." }, { status: 503 });
  }
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
  return new NextResponse(body, { headers: { ...headers, "Content-Type": "application/json" } });
}
