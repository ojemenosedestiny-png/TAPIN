import Link from "next/link";
import { ParentLoginForm } from "./parent-login-form";
import { AuthCard, AuthFrame } from "@/components/auth/auth-ui";
import type { SchoolBrand } from "@/lib/brand";

/** TapIn's own page, or a school's on its own address. */
export function ParentLoginView({ brand = null }: { brand?: SchoolBrand | null }) {
  return (
    <AuthFrame brand={brand} title="Welcome, parents" subtitle="See your child's day: arrivals, fees, pick-up and more." footer={
      <p className="mt-6 text-center text-xs text-muted-foreground">
        School staff: <Link href="/login" className="font-medium text-royal hover:underline">sign in here</Link> · <Link href="/privacy" className="hover:underline">Privacy</Link>
      </p>
    }>
      <AuthCard><ParentLoginForm /></AuthCard>
    </AuthFrame>
  );
}
