import type { Metadata } from "next";
import { Suspense } from "react";
import { HallScreen } from "@/components/church/hall-screen";

export const metadata: Metadata = { title: "Hall screen", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Params = Promise<{ code: string }>;

async function Screen({ params }: { params: Params }) {
  return <HallScreen link={(await params).code} />;
}

/** For the church's projector: opened once in a browser, with no login. The link is the key, and it shows codes only. */
export default function HallPage({ params }: { params: Params }) {
  return <main id="main" className="min-h-dvh bg-black"><Suspense><Screen params={params} /></Suspense></main>;
}
