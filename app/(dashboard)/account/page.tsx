import type { Metadata } from "next";
import Link from "next/link";
import { requireArea } from "@/lib/auth/session";
import { roleLabel } from "@/lib/auth/roles";
import { createClient } from "@/lib/supabase/server";
import { TwoFactor } from "./two-factor";
import { WhatsAppTwoStep } from "./whatsapp-two-step";
import { BackupCodes } from "./backup-codes";
import { backupCodeStatus } from "@/lib/auth/backup-codes";
import { createAdminClient } from "@/lib/supabase/admin";
import { myMemberships } from "@/lib/team";
import { TWO_STEP_ROLES, codesReady } from "@/lib/auth/whatsapp-code";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ setup?: string }> }) {
  const [user, sp] = await Promise.all([requireArea("account"), searchParams]);
  const supabase = await createClient();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const enabled = (factors?.totp ?? []).some((f) => f.status === "verified");
  // Two-step by WhatsApp: offered to the Director and the accountant (null: not offered, or before the update).
  const db = createAdminClient();
  const offered = codesReady() && (await myMemberships(db, user.id)).some((m) => (TWO_STEP_ROLES as readonly string[]).includes(m.role));
  const waRow = offered ? await db.from("users").select("whatsapp_two_step").eq("id", user.id).maybeSingle() : null;
  const waOn = waRow && !waRow.error ? !!waRow.data?.whatsapp_two_step : null;
  // Backup codes: only with WhatsApp two-step on (null before the update).
  const backup = waOn ? await backupCodeStatus(db, user.id) : null;

  return (
    <>
      <div className="motion-rise mb-6">
        <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Account</h1>
        <p className="mt-1 text-sm text-muted-foreground">{user.name} · {user.email} · {roleLabel(user.role, user.schoolKind)}{user.schoolName ? ` · ${user.schoolName}` : ""}</p>
      </div>
      <div className="max-w-3xl space-y-6">
        {user.needsMfaSetup && (
          <p role="alert" className="motion-rise rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <strong>Turn on two-factor login to continue.</strong> {sp.setup === "2fa" ? "The super admin account can see every school, so it needs a code from an authenticator app as well as a password." : ""}
          </p>
        )}
        <section className="motion-rise surface rounded-xl p-6" style={{ "--d": "80ms" } as React.CSSProperties} aria-labelledby="mfa">
          <h2 id="mfa" className="mb-3 text-lg font-semibold text-ink">Two-factor login</h2>
          <TwoFactor enabled={enabled} />
        </section>
        {waOn !== null && (
          <section className="motion-rise surface rounded-xl p-6" style={{ "--d": "110ms" } as React.CSSProperties} aria-labelledby="wa2">
            <h2 id="wa2" className="mb-3 text-lg font-semibold text-ink">Two-step sign-in by WhatsApp</h2>
            <WhatsAppTwoStep on={waOn} />
          </section>
        )}
        {backup && (
          <section className="motion-rise surface rounded-xl p-6" style={{ "--d": "125ms" } as React.CSSProperties} aria-labelledby="backup">
            <h2 id="backup" className="mb-3 text-lg font-semibold text-ink">Backup codes</h2>
            <BackupCodes left={backup.left} total={backup.total} />
          </section>
        )}
        <section className="motion-rise surface rounded-xl p-6" style={{ "--d": "140ms" } as React.CSSProperties} aria-labelledby="pw">
          <h2 id="pw" className="text-lg font-semibold text-ink">Password</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            To change your password, sign out and use <Link href="/forgot" className="font-medium text-brand hover:underline">Forgot password?</Link> — we&apos;ll email you a link.
          </p>
        </section>
      </div>
    </>
  );
}
