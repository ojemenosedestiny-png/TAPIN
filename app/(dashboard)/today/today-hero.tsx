import Link from "next/link";
import { ArrowRight, Nfc } from "lucide-react";

/** The navy band at the top of Today: live, how many have tapped in, and any alerts to review. */
export function TodayHero({ arrivals, inSchool, total, alerts }: { arrivals: number; inSchool: number; total: number; alerts: number }) {
  return (
    <section aria-label="Today at a glance" className="motion-rise relative mb-6 overflow-hidden rounded-xl bg-navy px-5 py-5 text-white sm:px-6">
      {/* The pass and its rings, on the right (decoration only). */}
      <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 hidden w-[340px] md:block">
        {[150, 210, 270].map((s, i) => (
          <span key={s} className="absolute top-1/2 -translate-y-1/2 rounded-full border border-white/10" style={{ width: s, height: s, right: 40 - i * 30 }} />
        ))}
        <span className="absolute right-6 top-6 size-1.5 rounded-full bg-[#65d9a4]" />
        <span className="absolute bottom-7 right-16 size-1 rounded-full bg-white/50" />
        <div className="absolute right-24 top-1/2 h-[68px] w-[104px] -translate-y-1/2 rotate-0 rounded-lg border border-white/20 bg-[#1b3a78]" />
        <div className="absolute right-28 top-1/2 h-[68px] w-[108px] -translate-y-[56%] rounded-lg border border-white/25 bg-[#2358df] p-2.5 shadow-lg">
          <div className="flex items-start justify-between">
            <span className="text-[13px] font-semibold leading-none">TapIn</span>
            <span className="flex size-5 items-center justify-center rounded bg-white/20"><Nfc className="size-3.5" /></span>
          </div>
          <p className="mt-1 text-[7px] font-semibold uppercase tracking-[0.14em] text-white/80">School pass</p>
          <span className="mt-2 block h-0.5 w-10 rounded bg-white/50" />
        </div>
      </div>

      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-8 md:pr-[300px]">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/80">
            <span className="relative flex size-2"><span className="absolute inset-0 animate-ping rounded-full bg-[#65d9a4]/60 motion-reduce:hidden" /><span className="relative size-2 rounded-full bg-[#65d9a4]" /></span>
            School live
          </p>
          <h2 className="mt-1.5 font-heading text-xl font-bold sm:text-[22px]">Today&apos;s school activity</h2>
          <p className="mt-1 text-sm text-white/75">
            {arrivals.toLocaleString()} check-in{arrivals === 1 ? "" : "s"} so far today{total ? ` · ${inSchool.toLocaleString()} of ${total.toLocaleString()} in school` : ""}
          </p>
        </div>
        {alerts > 0 && (
          <Link href="/alerts" className="inline-flex w-fit shrink-0 items-center gap-2 rounded-md bg-[#f8dc82] px-3 py-1.5 text-sm font-semibold text-[#5c4510] transition-colors hover:bg-[#f5d063]">
            <span aria-hidden className="size-1.5 rounded-full bg-[#b07d12]" />
            Review {alerts} alert{alerts === 1 ? "" : "s"}
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </div>
    </section>
  );
}
