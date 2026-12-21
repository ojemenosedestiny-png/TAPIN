import type { Metadata } from "next";
import { ParentLoginView } from "./parent-login-view";

export const instant = true;
export const metadata: Metadata = { title: "Parents" };

export default function ParentLoginPage() {
  return <ParentLoginView />;
}
