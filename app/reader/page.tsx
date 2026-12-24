import type { Metadata, Viewport } from "next";
import { ReaderApp } from "@/components/reader/reader-app";

/** The reader must appear instantly: it is fully static and loads its class on the device. */
export const instant = true;

export const metadata: Metadata = {
  title: "Class reader",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "TapIn Class", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#0B1B3F",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

/** The class reader on a classroom phone or tablet. Authenticated by its device token, not a staff login. */
export default function ReaderPage() {
  return <ReaderApp />;
}
