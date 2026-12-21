import type { Metadata } from "next";
import { LoginView, type SearchParams } from "./login-view";

export const instant = true;
export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  return <LoginView searchParams={searchParams} />;
}
