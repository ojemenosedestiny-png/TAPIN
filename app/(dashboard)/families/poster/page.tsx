import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, QrCode as QrIcon } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { signPhotos } from "@/lib/photos";
import { SITE_URL } from "@/lib/site";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { QrCode } from "@/components/pickup/qr-code";
import { Button } from "@/components/ui/button";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";
import { changeJoinForm } from "../actions";
import { JoinFormButton } from "../forms";

export const metadata: Metadata = { title: "Registration poster" };

/** The QR poster for the welcome desk: families scan it and fill in their own details. */
export default async function PosterPage() {
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  const db = await createClient();
  const [{ data: church }, { data: form }] = await Promise.all([
    db.from("schools").select("name, logo_url").eq("id", user.schoolId).single(),
    db.from("church_settings").select("join_code, join_open").eq("school_id", user.schoolId).maybeSingle(),
  ]);
  const logo = church?.logo_url ? (await signPhotos(db, [church.logo_url])).get(church.logo_url) ?? null : null;
  const link = form ? `${SITE_URL}/join/${form.join_code}` : null;
  return (
    <>
      <div className="print:hidden">
        <Link href="/families" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeft className="size-4" aria-hidden /> Families</Link>
        <PageHeader title="Registration poster" description="Families scan it at the welcome desk and fill in their own details. Nobody is registered until you approve them.">
          {form && (
            <div className="flex flex-wrap gap-2">
              <JoinFormButton what={form.join_open ? "close" : "open"} label={form.join_open ? "Close the form" : "Open the form"} />
              <ConfirmAction action={changeJoinForm} fields={{ what: "new_link" }} title="Make a new link?" description="Use this if the link has been shared where it shouldn't be. Posters already printed stop working."
                confirmLabel="Make a new link" trigger={<Button variant="outline">New link</Button>} />
              <PrintButton />
            </div>
          )}
        </PageHeader>
        {form && !form.join_open && <p role="status" className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">The form is closed. Anyone who scans the poster is asked to speak to the welcome desk.</p>}
      </div>
      {link && church ? (
        <div className="surface mx-auto flex max-w-lg flex-col items-center rounded-2xl px-8 py-12 text-center print:max-w-none print:border-0 print:shadow-none">
          {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link, printed at once */}
          {logo && <img src={logo} alt="" className="mb-5 h-20 w-auto object-contain" />}
          <p className="text-lg text-muted-foreground">{church.name}</p>
          <p className="mt-2 font-heading text-4xl font-semibold leading-tight text-ink">Register your children</p>
          <div className="my-8"><QrCode value={link} size={300} label="Registration form" /></div>
          <p className="text-xl font-medium text-ink">Scan this with your phone&apos;s camera</p>
          <p className="mt-2 text-muted-foreground">Fill in the form once, then collect your family card from the welcome desk.</p>
        </div>
      ) : (
        <EmptyState icon={<QrIcon className="size-7" aria-hidden />} title="No poster yet" body="Make the poster, print it and put it at the welcome desk." action={<JoinFormButton what="create" label="Make the poster" primary />} />
      )}
    </>
  );
}
