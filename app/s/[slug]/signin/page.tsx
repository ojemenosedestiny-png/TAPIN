import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { BookOpen, Briefcase, ChevronRight, GraduationCap, Landmark, Users, type LucideIcon } from "lucide-react";
import { ThemeToggle } from "@/components/theme/theme";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { brandBySlug } from "@/lib/brand-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolSignInGroups } from "@/lib/team";
import { GROUP_TEXT, LAST_SIGN_IN_COOKIE, PAGE_PATH, SIGN_IN_GROUPS, isRememberedPage, type RememberedPage } from "@/lib/auth/sign-in-pages";
import { formatNgPhone } from "@/lib/phone";
import { schoolHasStudentSignIn } from "@/lib/student-signin";
import { applyInfo } from "@/lib/admissions-server";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ choose?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const brand = await brandBySlug((await params).slug);
  return { title: brand ? { absolute: `Sign in · ${brand.name}` } : "Sign in" };
}

const ICON: Record<RememberedPage, LucideIcon> = { director: Landmark, staff: Briefcase, teacher: BookOpen, parent: Users, student: GraduationCap };
const PARENT = { button: "Parents", hint: "Sign in with your phone number" };
const STUDENT = { button: "Students", hint: "Sign in with your admission number" };

async function Chooser({ params, searchParams }: Props) {
  const brand = await brandBySlug((await params).slug);
  if (brand?.kind !== "school") redirect("/login"); // offices and churches have one sign-in page
  const db = createAdminClient();
  const [groups, students, admissions] = await Promise.all([schoolSignInGroups(db, brand.id), schoolHasStudentSignIn(db, brand.id), applyInfo(db, brand.id)]);
  const pages: RememberedPage[] = [...SIGN_IN_GROUPS.filter((g) => groups.has(g)), "parent", ...(students ? ["student" as const] : [])];

  // This device signed in here before: open on that page (the page links back here to choose another).
  const last = (await cookies()).get(LAST_SIGN_IN_COOKIE)?.value;
  const remembered = isRememberedPage(last) && pages.includes(last) ? last : null;
  if (remembered && (await searchParams).choose !== "1") redirect(PAGE_PATH[remembered]);

  return (
    <main id="main" className="canvas relative flex min-h-dvh items-center justify-center px-4 py-12">
      <BrandStyle brand={brand} />
      <div className="absolute right-4 top-4"><ThemeToggle /></div>
      <div className="motion-rise w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <SchoolLogo brand={brand} className="size-16" />
          <p className="mt-4 font-heading text-lg font-semibold leading-tight text-ink">{brand.name}</p>
          {brand.motto && <p className="mt-1 text-sm text-muted-foreground">{brand.motto}</p>}
          <h1 className="mt-6 text-3xl font-semibold text-ink">Sign in</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Choose who you are.</p>
        </div>
        <ul className="space-y-3">
          {pages.map((p) => {
            const Icon = ICON[p];
            const text = p === "parent" ? PARENT : p === "student" ? STUDENT : GROUP_TEXT[p];
            return (
              <li key={p}>
                <Link href={PAGE_PATH[p]}
                  className="surface group flex items-center gap-4 rounded-2xl p-4 transition-shadow hover:ring-2 hover:ring-brand focus-visible:outline-2 focus-visible:outline-ring">
                  <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand"><Icon className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 font-semibold text-ink">
                      {text.button}
                      {p === remembered && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Last used here</span>}
                    </span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{text.hint}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </Link>
              </li>
            );
          })}
        </ul>
        {admissions?.open && (
          <Link href="/apply" className="mt-4 flex items-center justify-center gap-1.5 rounded-2xl border border-dashed border-brand/40 px-4 py-3 text-sm font-medium text-brand hover:bg-brand/5 focus-visible:outline-2 focus-visible:outline-ring">
            New family? Apply for admission <ChevronRight aria-hidden className="size-4" />
          </Link>
        )}
        <p className="mt-6 text-center text-xs text-muted-foreground">
          Accounts are created by the school{brand.phone ? ` (${formatNgPhone(brand.phone)})` : ""}. <Link href="/privacy" className="hover:underline">Privacy</Link>
        </p>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}

/** What proxy.ts shows at a school's own address before anyone signs in: a button for each way in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Chooser {...props} /></Suspense>;
}
