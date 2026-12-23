import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { BookOpen, Briefcase, ChevronRight, GraduationCap, Landmark, Users, type LucideIcon } from "lucide-react";
import { AuthFrame } from "@/components/auth/auth-ui";
import { cn } from "@/lib/utils";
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
/** Each way in has its own colour, like the reference tiles: school colour first, then blue, then the rest. */
const TILE = ["bg-brand", "bg-royal", "bg-violet-500", "bg-amber-500", "bg-rose-500"];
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
    <AuthFrame brand={brand} title="Welcome" subtitle="Choose who you are to sign in." footer={
      <p className="mt-6 text-center text-xs text-muted-foreground">
        Accounts are created by the school{brand.phone ? ` (${formatNgPhone(brand.phone)})` : ""}. <Link href="/privacy" className="hover:underline">Privacy</Link>
      </p>
    }>
      <ul className="space-y-3">
        {pages.map((p, i) => {
          const Icon = ICON[p];
          const text = p === "parent" ? PARENT : p === "student" ? STUDENT : GROUP_TEXT[p];
          return (
            <li key={p}>
              <Link href={PAGE_PATH[p]}
                className="glass group flex items-center gap-4 rounded-2xl p-4 transition-all hover:-translate-y-0.5 hover:ring-2 hover:ring-royal/40 focus-visible:outline-2 focus-visible:outline-ring">
                <span aria-hidden className={cn("flex size-12 shrink-0 items-center justify-center rounded-2xl text-white shadow-sm", TILE[i % TILE.length])}><Icon className="size-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                    {text.button}
                    {p === remembered && <span className="rounded-full bg-royal-light px-2 py-0.5 text-[11px] font-medium text-royal-dark dark:text-royal">Last used here</span>}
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
        <Link href="/apply" className="btn-duo motion-press mt-5 flex h-12 items-center justify-center gap-1.5 rounded-2xl px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">
          New family? Apply for admission <ChevronRight aria-hidden className="size-4" />
        </Link>
      )}
    </AuthFrame>
  );
}

/** What proxy.ts shows at a school's own address before anyone signs in: a button for each way in. */
export default function Page(props: Props) {
  return <Suspense fallback={<div className="min-h-dvh bg-background" aria-busy="true" />}><Chooser {...props} /></Suspense>;
}
