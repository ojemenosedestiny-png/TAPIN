import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteSchool } from "@/lib/brand-server";
import { applyInfo } from "@/lib/admissions-server";
import { formatKobo } from "@/lib/money";
import { formatNgPhone } from "@/lib/phone";
import { Skeleton } from "@/components/ui/skeleton";
import { ApplyNote, ApplyShell } from "@/components/admissions/apply-shell";
import { ApplyForm } from "./apply-form";

export async function generateMetadata(): Promise<Metadata> {
  const school = await siteSchool();
  return { title: school ? { absolute: `Apply for admission · ${school.name}` } : "Apply for admission", referrer: "no-referrer" };
}

async function Apply() {
  await connection();
  const school = await siteSchool();
  if (!school || school.kind !== "school") {
    return (
      <ApplyShell brand={null}>
        <ApplyNote title="Apply for admission">Open the application form from your school&apos;s own TapIn link, for example yourschool.tapinsafe.app/apply.</ApplyNote>
      </ApplyShell>
    );
  }
  const info = await applyInfo(createAdminClient(), school.id);
  const phone = school.phone ? ` on ${formatNgPhone(school.phone)}` : "";
  if (!info?.open) {
    return (
      <ApplyShell brand={school}>
        <ApplyNote title="Applications are closed">{school.name} isn&apos;t taking applications online at the moment. Please contact the school{phone}.</ApplyNote>
      </ApplyShell>
    );
  }
  const fee = info.feeKobo > 0 ? formatKobo(info.feeKobo) : null;
  return (
    <ApplyShell brand={school} wide>
      <div className="mb-6">
        <h1 className="font-heading text-3xl font-semibold text-ink sm:text-4xl">Apply for admission</h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          {info.intro ?? `Tell us about your child. It takes about five minutes${fee ? `, and the form fee is ${fee}` : ""}.`}
        </p>
        {info.intro && fee && <p className="mt-2 text-sm text-muted-foreground">Form fee: <span className="font-medium text-ink">{fee}</span></p>}
      </div>
      <ApplyForm classes={info.classes} documents={info.documents} feeText={fee} />
      <p className="mt-4 text-center text-xs text-muted-foreground">Questions? Contact the school{phone}.</p>
    </ApplyShell>
  );
}

export default function ApplyPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-2xl px-4 py-16"><Skeleton className="h-[32rem] w-full rounded-2xl" /></div>}>
      <Apply />
    </Suspense>
  );
}
