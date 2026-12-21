import type { Metadata } from "next";
import { ForgotView } from "./forgot-view";

export const instant = true;
export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPage() {
  return <ForgotView />;
}
