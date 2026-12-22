import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { BoardApp } from "@/components/board/board-app";

export const metadata: Metadata = {
  title: "Classroom board",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#03201e", width: "device-width", initialScale: 1 };

type Params = Promise<{ classroom: string }>;

async function Board({ params }: { params: Params }) {
  const { classroom } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(classroom)) notFound();
  return <BoardApp classroom={classroom} />;
}

/** A classroom's smart board, full screen. Signed in by its own device token (not a staff login). */
export default function BoardPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<main className="min-h-dvh bg-[#03201e]" />}>
      <Board params={params} />
    </Suspense>
  );
}
