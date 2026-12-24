import Link from "next/link";
import {
  ArrowRight, BookOpen, Bus, CalendarDays, GraduationCap, TrendingUp, Clock, FlaskConical, Globe, Heart, Laptop, Mail, MapPin, Menu, Music, Palette, Phone,
  PlayCircle, ShieldCheck, Star, Trophy, Users, type LucideIcon,
} from "lucide-react";
import type { SchoolBrand } from "@/lib/brand";
import { SchoolLogo } from "@/components/brand/school-logo";
import { PoweredBy } from "@/components/brand/powered-by";
import { formatNgPhone } from "@/lib/phone";
import { NAV_LABEL, eventWhen, visibleSections, type IconKey, type Section } from "@/lib/website";
import type { SiteData } from "@/lib/website-server";
import { cn } from "@/lib/utils";
import { TapScene } from "@/components/site/figma-art";

const ICON: Record<IconKey, LucideIcon> = {
  book: BookOpen, shield: ShieldCheck, users: Users, trophy: Trophy, heart: Heart, star: Star, palette: Palette, globe: Globe,
  flask: FlaskConical, music: Music, bus: Bus, laptop: Laptop,
};
/** The tiles' colours: the school's own first, then blue, then two warm ones. */
const TONE = [
  ["bg-brand-light", "bg-brand"], ["bg-royal-light", "bg-royal"], ["bg-amber-50 dark:bg-amber-500/10", "bg-amber-500"], ["bg-rose-50 dark:bg-rose-500/10", "bg-rose-500"],
] as const;

type Props = {
  brand: SchoolBrand;
  data: SiteData;
  /** Admissions are open: show the Admission button. */
  applyOpen: boolean;
  /** The address of a photo on the site. */
  photo: (path: string) => string;
  /** In the dashboard preview, links don't leave the page. */
  preview?: boolean;
};

function H2({ id, kicker, title }: { id: string; kicker?: string; title: string }) {
  return (
    <div className="mb-8 max-w-2xl">
      {kicker && <p className="text-sm font-semibold text-royal">{kicker}</p>}
      <h2 id={id} className="mt-1 font-heading text-3xl font-bold tracking-tight text-ink sm:text-4xl">{title}</h2>
    </div>
  );
}

/** A school's public website, from what it wrote in the dashboard (app/(dashboard)/website). */
export function SchoolSite({ brand, data, applyOpen, photo, preview = false }: Props) {
  const { content: c, news } = data;
  const shown = visibleSections(c, news);
  const has = (s: Section) => shown.includes(s);
  const href = (to: string) => (preview ? "#" : to);
  const first = shown[0];

  const links = (
    <>
      {shown.map((s) => (
        <a key={s} href={`#${s}`} className="rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-ink">{NAV_LABEL[s]}</a>
      ))}
    </>
  );
  const actions = (
    <>
      {applyOpen && (
        <Link href={href("/apply")} className="btn-duo inline-flex h-10 items-center justify-center rounded-xl px-4 text-sm font-semibold">Admission</Link>
      )}
      <Link href={href("/signin?choose=1")} className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-card px-4 text-sm font-semibold text-ink transition-colors hover:bg-muted">Sign in</Link>
    </>
  );

  return (
    <div className="min-h-dvh bg-background text-ink">
      {/* Top bar */}
      <header className={cn("z-30 border-b border-border/70 bg-background/85 backdrop-blur", preview ? "relative" : "sticky top-0")}>
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <a href="#top" className="flex min-w-0 items-center gap-3">
            <SchoolLogo brand={brand} className="size-10 shrink-0 rounded-xl" />
            <span className="min-w-0">
              <span className="block truncate font-heading text-[15px] font-bold leading-tight text-ink sm:text-base">{brand.name}</span>
              {brand.motto && <span className="block truncate text-xs text-muted-foreground">{brand.motto}</span>}
            </span>
          </a>
          <nav aria-label="Website" className="ml-auto hidden items-center gap-0.5 lg:flex">{links}</nav>
          <div className="ml-auto hidden items-center gap-2 sm:flex lg:ml-3">{actions}</div>
          <Link href={href("/signin?choose=1")} className="ml-auto inline-flex h-10 shrink-0 items-center rounded-xl border border-border bg-card px-3 text-sm font-semibold text-ink sm:hidden">Sign in</Link>
          {/* Phones: the same links in a menu that works without scripts. */}
          <details className="group relative sm:ml-0 lg:hidden">
            <summary aria-label="Menu" className="flex size-10 cursor-pointer list-none items-center justify-center rounded-xl border border-border bg-card [&::-webkit-details-marker]:hidden">
              <Menu className="size-5" aria-hidden />
            </summary>
            <div className="glass absolute right-0 top-12 z-40 flex w-56 flex-col gap-1 rounded-2xl p-2">
              {links}
              {applyOpen && (
                <div className="mt-1 border-t border-border pt-2 sm:hidden">
                  <Link href={href("/apply")} className="btn-duo flex h-10 items-center justify-center rounded-xl px-4 text-sm font-semibold">Admission</Link>
                </div>
              )}
            </div>
          </details>
        </div>
      </header>

      <main id="top">
        {/* Hero: soft colour shapes behind, the words left, the photo right, the highlights overlapping its foot */}
        <section className="relative overflow-hidden" aria-labelledby="hero-h">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-linear-to-b from-royal-light/80 via-royal-light/30 to-background" />
          <span aria-hidden className="pointer-events-none absolute -left-24 top-10 size-72 rounded-full bg-royal/15 blur-3xl" />
          <span aria-hidden className="pointer-events-none absolute right-[-6rem] top-[-4rem] size-96 rounded-full bg-brand/15 blur-3xl" />
          <span aria-hidden className="pointer-events-none absolute bottom-24 left-1/2 size-40 rounded-full bg-royal/10 blur-2xl" />
          <div className={cn("relative mx-auto grid max-w-6xl items-center gap-10 px-4 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.05fr_1fr]", has("highlights") ? "pb-28 sm:pb-32" : "pb-16 sm:pb-20")}>
            <div>
              <p className="glass inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold text-royal-dark dark:text-royal">
                <GraduationCap className="size-4" aria-hidden /> Welcome to {brand.name}
              </p>
              <h1 id="hero-h" className="mt-5 font-heading text-4xl font-bold leading-[1.08] tracking-tight text-ink sm:text-5xl lg:text-[3.6rem]">
                <TwoTone text={c.heroTitle ?? brand.name} />
              </h1>
              {c.heroText && <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground">{c.heroText}</p>}
              <div className="mt-8 flex flex-wrap gap-3">
                {first && (
                  <a href={`#${first}`} className="btn-duo inline-flex h-12 items-center gap-2 rounded-full px-6 text-sm font-semibold">
                    Explore our school <ArrowRight className="size-4" aria-hidden />
                  </a>
                )}
                {c.videoUrl ? (
                  <a href={preview ? "#" : c.videoUrl} target="_blank" rel="noopener noreferrer" className="glass inline-flex h-12 items-center gap-2 rounded-full px-5 text-sm font-semibold text-ink">
                    <PlayCircle className="size-5 text-royal" aria-hidden /> Watch video
                  </a>
                ) : applyOpen && (
                  <Link href={href("/apply")} className="glass inline-flex h-12 items-center rounded-full px-5 text-sm font-semibold text-ink">Apply for admission</Link>
                )}
              </div>
            </div>
            <div className="relative">
              {c.heroPhoto ? (
                // eslint-disable-next-line @next/next/no-img-element -- served by our own route, already sized by the school's upload
                <img src={photo(c.heroPhoto)} alt={`${brand.name}`} className="aspect-[4/3] w-full rounded-[2.25rem] object-cover shadow-[0_40px_80px_-40px_rgb(29_63_184/0.55)] ring-8 ring-white/60 dark:ring-white/5" />
              ) : (
                <div className="bg-duo flex aspect-[4/3] w-full items-center justify-center rounded-[2.25rem] shadow-[0_40px_80px_-40px_rgb(29_63_184/0.55)]">
                  <SchoolLogo brand={brand} className="size-32 rounded-[2rem] ring-8 ring-white/20" />
                </div>
              )}
              {brand.motto && (
                <p className="glass absolute -bottom-5 left-6 rounded-2xl px-4 py-2.5 font-heading text-sm font-semibold text-ink">{brand.motto}</p>
              )}
            </div>
          </div>
        </section>

        {/* Highlights: frosted cards over the foot of the hero */}
        {has("highlights") && (
          <section id="highlights" aria-label="Why choose us" className="relative z-10 mx-auto -mt-20 max-w-6xl scroll-mt-24 px-4 sm:px-6">
            <ul className={cn("grid gap-4 sm:grid-cols-2", c.highlights.length >= 4 ? "lg:grid-cols-4" : c.highlights.length === 3 ? "lg:grid-cols-3" : "")}>
              {c.highlights.map((h, i) => {
                const Icon = ICON[h.icon];
                return (
                  <li key={i} className="glass flex items-start gap-4 rounded-3xl p-5 transition-transform hover:-translate-y-0.5">
                    <span aria-hidden className={cn("flex size-12 shrink-0 items-center justify-center rounded-full text-white shadow-[0_8px_20px_-8px_currentColor]", TONE[i % 4][1])}><Icon className="size-6" /></span>
                    <span className="min-w-0">
                      <h3 className="font-heading text-base font-bold text-ink">{h.title}</h3>
                      {h.text && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{h.text}</p>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* About: photo, story, and the school's own figures in a column */}
        {has("about") && (
          <section id="about" aria-labelledby="about-h" className={cn("mx-auto grid max-w-6xl scroll-mt-24 items-center gap-10 px-4 py-20 sm:px-6",
            c.aboutPhoto && c.figures.length ? "lg:grid-cols-[1fr_1.15fr_0.75fr]" : c.aboutPhoto || c.figures.length ? "lg:grid-cols-2" : "")}>
            {c.aboutPhoto && (
              <div className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element -- served by our own route */}
                <img src={photo(c.aboutPhoto)} alt={`At ${brand.name}`} className="aspect-[5/4] w-full rounded-[2rem] object-cover" />
                {c.address && (
                  <p className="glass absolute bottom-4 left-4 inline-flex max-w-[85%] items-center gap-2 rounded-full px-3.5 py-2 text-xs font-semibold text-ink">
                    <MapPin className="size-4 shrink-0 text-royal" aria-hidden /><span className="truncate">{c.address.split("\n").pop()}</span>
                  </p>
                )}
              </div>
            )}
            <div className={cn(!c.aboutPhoto && !c.figures.length && "lg:max-w-3xl")}>
              <p className="text-sm font-semibold uppercase tracking-wide text-royal">About our school</p>
              <h2 id="about-h" className="mt-2 font-heading text-3xl font-bold tracking-tight text-ink sm:text-4xl"><TwoTone text={c.aboutTitle ?? "Our school"} /></h2>
              {c.aboutText && <div className="mt-4 space-y-4 whitespace-pre-line text-[16px] leading-relaxed text-ink/80">{c.aboutText}</div>}
              {applyOpen && (
                <Link href={href("/apply")} className="btn-duo mt-6 inline-flex h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold">Join us <ArrowRight className="size-4" aria-hidden /></Link>
              )}
            </div>
            {c.figures.length > 0 && (
              <dl className="glass grid gap-1 rounded-3xl p-3">
                {c.figures.map((f, i) => {
                  const Icon = figureIcon(f.label);
                  return (
                    <div key={i} className={cn("flex items-center gap-3 rounded-2xl p-3", i > 0 && "border-t border-border/60")}>
                      <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", TONE[i % 4][0])}><Icon className={cn("size-5", ["text-brand", "text-royal", "text-amber-600", "text-rose-600"][i % 4])} /></span>
                      <span>
                        <dd className="font-heading text-2xl font-bold tabular-nums leading-tight text-ink">{f.value}</dd>
                        <dt className="text-sm text-muted-foreground">{f.label}</dt>
                      </span>
                    </div>
                  );
                })}
              </dl>
            )}
          </section>
        )}

        {/* Safe at the gate: every school on TapIn has the card tap and parent alerts, shown as the reader scene. */}
        <section aria-labelledby="safe-h" className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
          <div className="grid items-center gap-8 overflow-hidden rounded-[2rem] bg-[#112e49] p-6 text-white sm:p-10 lg:grid-cols-[1fr_1.1fr]">
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-[#b5e9da]">Safe every day</p>
              <h2 id="safe-h" className="mt-2 font-heading text-3xl font-bold tracking-tight sm:text-4xl">One tap at the gate. A message to every parent.</h2>
              <p className="mt-4 max-w-md text-[16px] leading-relaxed text-[#c7dde8]">Each pupil taps their ID card at the gate. The guard sees their photo, and parents get a WhatsApp message the moment their child arrives and leaves.</p>
              <ul className="mt-6 space-y-2.5 text-sm font-medium">
                {["Arrivals and departures, on the record", "Absences flagged to parents the same morning", "Only people you approve can collect your child"].map((t) => (
                  <li key={t} className="flex items-center gap-2.5"><span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-[#b5e9da]/15 text-[11px] font-bold text-[#b5e9da]">✓</span>{t}</li>
                ))}
              </ul>
            </div>
            <div role="img" aria-label="A pupil taps their card on the gate reader and their parent gets a WhatsApp message">
              <TapScene from={brand.name} message="Your child arrived at school at 7:42 AM." />
            </div>
          </div>
        </section>

        {/* Programmes */}
        {has("programmes") && (
          <section id="programmes" aria-labelledby="programmes-h" className="scroll-mt-20 bg-muted/50 py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <H2 id="programmes-h" kicker="Academics" title="Our programmes" />
              <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {c.programmes.map((p, i) => (
                  <li key={i} className="flex flex-col rounded-3xl border border-border bg-card p-6 shadow-[0_18px_40px_-30px_rgb(29_63_184/0.45)]">
                    <div className="flex items-center gap-4">
                      <span aria-hidden className={cn("flex size-14 shrink-0 items-center justify-center rounded-full", TONE[i % 4][0])}>
                        {(() => { const P = [GraduationCap, BookOpen, FlaskConical, Palette, Music, Laptop][i % 6]!; return <P className={cn("size-6", ["text-brand", "text-royal", "text-amber-600", "text-rose-600"][i % 4])} />; })()}
                      </span>
                      <span className="min-w-0">
                        <h3 className="font-heading text-lg font-bold text-ink">{p.name}</h3>
                        {p.ages && <span className="text-sm font-medium text-muted-foreground">{p.ages}</span>}
                      </span>
                    </div>
                    {p.text && <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{p.text}</p>}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {/* News: notices and upcoming events */}
        {has("news") && (
          <section id="news" aria-labelledby="news-h" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
            <H2 id="news-h" kicker="News" title="Notices and events" />
            <div className={cn("grid gap-8", news.notices.length && news.events.length ? "lg:grid-cols-2" : "")}>
              {news.notices.length > 0 && (
                <div>
                  <h3 className="mb-4 font-heading text-lg font-semibold text-ink">Latest notices</h3>
                  <ul className="space-y-3">
                    {news.notices.map((n) => (
                      <li key={n.id} className="rounded-2xl border border-border bg-card p-5">
                        <p className="flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground">
                          <span className="rounded-full bg-royal-light px-2.5 py-0.5 font-semibold text-royal-dark dark:text-royal">Notice</span>
                          {new Date(n.createdAt).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" })}
                        </p>
                        <h4 className="mt-1 font-semibold text-ink">{n.title}</h4>
                        {n.body && <p className="mt-1.5 whitespace-pre-line text-[15px] leading-relaxed text-muted-foreground">{n.body}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {news.events.length > 0 && (
                <div>
                  <h3 className="mb-4 font-heading text-lg font-semibold text-ink">Upcoming events</h3>
                  <ul className="space-y-3">
                    {news.events.map((e) => {
                      const w = eventWhen(e.eventOn!, e.eventTime);
                      return (
                        <li key={e.id} className="flex gap-4 rounded-2xl border border-border bg-card p-4">
                          <span className="bg-duo flex size-16 shrink-0 flex-col items-center justify-center rounded-2xl text-white">
                            <span className="font-heading text-2xl font-bold leading-none">{w.day}</span>
                            <span className="text-xs font-medium uppercase">{w.month}</span>
                          </span>
                          <span className="min-w-0">
                            <span className="block font-semibold text-ink">{e.title}</span>
                            <span className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                              <span className="inline-flex items-center gap-1"><CalendarDays className="size-3.5" aria-hidden />{w.weekday}{w.time ? `, ${w.time}` : ""}</span>
                              {e.place && <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" aria-hidden />{e.place}</span>}
                            </span>
                            {e.body && <span className="mt-1 block text-sm text-muted-foreground">{e.body}</span>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Gallery */}
        {has("gallery") && (
          <section id="gallery" aria-labelledby="gallery-h" className="scroll-mt-20 bg-muted/50 py-20">
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <H2 id="gallery-h" kicker="Gallery" title="Life at our school" />
              <ul className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
                {c.gallery.map((g, i) => (
                  <li key={g.path} className={cn("overflow-hidden rounded-2xl bg-card", i === 0 && c.gallery.length >= 5 ? "col-span-2 row-span-2" : "")}>
                    <figure className="h-full">
                      {/* eslint-disable-next-line @next/next/no-img-element -- served by our own route */}
                      <img src={photo(g.path)} alt={g.caption || `At ${brand.name}`} loading="lazy" className="aspect-square h-full w-full object-cover" />
                      {g.caption && <figcaption className="sr-only">{g.caption}</figcaption>}
                    </figure>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {/* Contact */}
        {has("contact") && (
          <section id="contact" aria-labelledby="contact-h" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
            <div className="bg-duo relative overflow-hidden rounded-[2rem] p-8 text-white sm:p-12">
              <span aria-hidden className="pointer-events-none absolute -right-20 -top-24 size-72 rounded-full bg-white/10 blur-2xl" />
              <div className="relative grid gap-8 lg:grid-cols-[1fr_1.2fr]">
                <div>
                  <h2 id="contact-h" className="font-heading text-3xl font-bold tracking-tight sm:text-4xl">Visit or get in touch</h2>
                  <p className="mt-3 max-w-md text-white/85">We&apos;d love to hear from you.{applyOpen ? " Admissions are open now." : ""}</p>
                  {applyOpen && (
                    <Link href={href("/apply")} className="mt-6 inline-flex h-12 items-center gap-2 rounded-2xl bg-white px-5 text-sm font-semibold text-royal-dark shadow-lg">
                      Apply for admission <ArrowRight className="size-4" aria-hidden />
                    </Link>
                  )}
                </div>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {c.address && <Item icon={MapPin} label="Address" value={c.address} />}
                  {c.phone && <Item icon={Phone} label="Phone" value={formatNgPhone(c.phone)} href={preview ? undefined : `tel:${c.phone}`} />}
                  {c.email && <Item icon={Mail} label="Email" value={c.email} href={preview ? undefined : `mailto:${c.email}`} />}
                  {c.hours && <Item icon={Clock} label="Opening hours" value={c.hours} />}
                  {c.mapUrl && (
                    <li className="sm:col-span-2">
                      <a href={preview ? "#" : c.mapUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center gap-2 rounded-xl bg-white/15 px-4 text-sm font-semibold ring-1 ring-white/30 hover:bg-white/25">
                        <MapPin className="size-4" aria-hidden /> Open in maps
                      </a>
                    </li>
                  )}
                </ul>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <SchoolLogo brand={brand} className="size-10 rounded-xl" />
            <div>
              <p className="font-heading font-bold text-ink">{brand.name}</p>
              {brand.motto && <p className="text-sm text-muted-foreground">{brand.motto}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <Link href={href("/signin?choose=1")} className="font-medium text-royal hover:underline">Sign in</Link>
            <Link href={href("/privacy")} className="text-muted-foreground hover:underline">Privacy</Link>
            <PoweredBy />
          </div>
        </div>
      </footer>
    </div>
  );
}

/** The last two words of a headline in the second colour, as on the reference site. */
function TwoTone({ text }: { text: string }) {
  const words = text.trim().split(/\s+/);
  if (words.length < 3) return <>{text}</>;
  return <>{words.slice(0, -2).join(" ")} <span className="bg-linear-to-r from-brand to-royal bg-clip-text text-transparent">{words.slice(-2).join(" ")}</span></>;
}

/** An icon that fits what a figure counts (a plain star when nothing fits). */
function figureIcon(label: string): LucideIcon {
  const l = label.toLowerCase();
  if (/year|since|session/.test(l)) return CalendarDays;
  if (/pupil|student|child|learner|class/.test(l)) return Users;
  if (/teacher|staff|tutor/.test(l)) return GraduationCap;
  if (/club|societ|sport|activit/.test(l)) return Trophy;
  if (/pass|result|grade|%/.test(l)) return TrendingUp;
  return Star;
}

function Item({ icon: Icon, label, value, href }: { icon: LucideIcon; label: string; value: string; href?: string }) {
  const inner = (
    <>
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/15"><Icon className="size-5" /></span>
      <span className="min-w-0">
        <span className="block text-xs font-medium text-white/70">{label}</span>
        <span className="block whitespace-pre-line break-words text-[15px] font-medium">{value}</span>
      </span>
    </>
  );
  return (
    <li className="rounded-2xl bg-white/10 p-4 ring-1 ring-white/15">
      {href ? <a href={href} className="flex items-start gap-3 hover:underline">{inner}</a> : <div className="flex items-start gap-3">{inner}</div>}
    </li>
  );
}
