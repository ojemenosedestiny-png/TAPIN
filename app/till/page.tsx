import type { Metadata, Viewport } from "next";
import { TillApp } from "@/components/till/till-app";

/** The till must appear instantly: it is fully static and loads its data on the device. */
export const instant = true;

export const metadata: Metadata = {
  title: "Till",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "TapIn Till", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#0F766E",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

/** The tuck-shop till on the vendor's Android phone. Authenticated by its device token, not a staff login. */
export default function TillPage() {
  return <TillApp />;
}
