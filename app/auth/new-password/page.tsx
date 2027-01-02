import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { SiteMark } from "@/components/brand/school-brand";
import { createClient } from "@/lib/supabase/server";
import { NewPasswordForm } from "./new-password-form";
import { PoweredBy } from "@/components/brand/powered-by";

export const metadata: Metadata = { title: "Choose a new password" };

async function Gate() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login?reason=link");
  // With an authenticator app on the account, Supabase only changes the password after its code (aal2).
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  const needsCode = aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2";
  return <NewPasswordForm email={data.user.email ?? ""} needsCode={needsCode} />;
}

export default function NewPasswordPage() {
  return (
    <main id="main" className="flex min-h-dvh items-center justify-center canvas px-4 py-12">
      <div className="motion-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Suspense fallback={<span className="size-14" />}><SiteMark /></Suspense>
          <h1 className="mt-4 text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Choose a new password</h1>
        </div>
        <div className="surface rounded-xl p-6 shadow-sm">
          <Suspense fallback={<div className="h-48" aria-busy="true" />}>
            <Gate />
          </Suspense>
        </div>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
