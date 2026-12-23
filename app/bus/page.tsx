import type { Metadata, Viewport } from "next";
import { BusApp } from "@/components/bus/bus-app";

/** The bus reader must appear instantly: it is fully static and loads its bus on the device. */
export const instant = true;

export const metadata: Metadata = {
  title: "Bus reader",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "TapIn Bus", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#0b2533",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

/** The bus reader on a phone in the bus. Authenticated by its device token, not a staff login. */
export default function BusPage() {
  return <BusApp />;
}
