import type { Metadata } from "next";
import Link from "next/link";
import { Reveal } from "@/components/home/reveal";
import { SiteFooter, SiteHeader } from "@/components/site/chrome";
import { BookDemo } from "@/components/site/book-demo";
import { CountUp } from "@/components/site/count-up";
import { ChartArt, DeviceArt, HeroArt, PassArt, RingsArt } from "@/components/site/figma-art";
import { naira } from "@/lib/pricing";
import { loadPricing } from "@/lib/pricing-data";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL, SOCIAL } from "@/lib/site";
import "./site.css";

// Signed-in staff and parents never see this page: proxy.ts sends them to their own home first.
export const metadata: Metadata = {
  title: { absolute: "TapIn · NFC school attendance and child safety in Nigeria" },
  description: SITE_DESCRIPTION,
  keywords: [
    "school attendance system Nigeria", "NFC attendance", "student ID card attendance", "school gate kiosk",
    "parent WhatsApp alerts", "child pickup safety", "school management Nigeria", "staff attendance", "TapIn",
  ],
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 } },
  alternates: { canonical: "/" },
  openGraph: { url: "/", title: "TapIn · Every child accounted for, from the school gate to the parent's phone", description: SITE_DESCRIPTION },
};

/** The questions on the page, also given to Google as structured data. */
function faqs(live: number | null) {
  return [
    { q: "What happens if the internet goes down?", a: "The kiosk keeps working. It greets each child, saves every tap, and sends the records and parent messages as soon as the connection returns." },
    { q: "Do parents need to download an app?", a: "No. Alerts arrive on WhatsApp, which parents already use. Parents can also chat with TapIn on WhatsApp to check attendance or get a one-day pickup code." },
    { q: "What if a student loses their card?", a: "The admin blocks the old card from the dashboard in seconds and links a new one to the same student." },
    { q: "Is our students' data safe?", a: "Each school's data is kept separate and only staff you approve can see it. We follow the Nigeria Data Protection Act and record parental consent before any photo is added." },
    { q: "How long does setup take?", a: `We install the kiosk, print the cards and register your students${live ? `. Most schools are live within ${live} days.` : ", usually within a few days."}` },
  ];
}

/** Structured data: who TapIn is, what it does, and the FAQ. */
function jsonLd(contact: { phone: string | null; email: string | null; city: string }, live: number | null) {
  const org = {
    "@type": "Organization", "@id": `${SITE_URL}/#org`, name: SITE_NAME, url: SITE_URL, logo: `${SITE_URL}/logo.svg`,
    description: SITE_DESCRIPTION, areaServed: "NG",
    address: { "@type": "PostalAddress", addressLocality: contact.city.split(",")[0], addressCountry: "NG" },
    ...(contact.email ? { email: contact.email } : {}),
    ...(Object.values(SOCIAL).some(Boolean) ? { sameAs: Object.values(SOCIAL).filter(Boolean) } : {}),
    ...(contact.phone ? { contactPoint: { "@type": "ContactPoint", telephone: contact.phone, contactType: "sales", areaServed: "NG", availableLanguage: "en" } } : {}),
  };
  const app = {
    "@type": "SoftwareApplication", name: SITE_NAME, url: SITE_URL, applicationCategory: "EducationalApplication", operatingSystem: "Web, Android",
    description: SITE_DESCRIPTION, publisher: { "@id": `${SITE_URL}/#org` },
    offers: { "@type": "Offer", url: `${SITE_URL}/pricing`, priceCurrency: "NGN", availability: "https://schema.org/InStock" },
  };
  const faq = {
    "@type": "FAQPage",
    mainEntity: faqs(live).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
  const site = { "@type": "WebSite", "@id": `${SITE_URL}/#site`, name: SITE_NAME, url: SITE_URL, publisher: { "@id": `${SITE_URL}/#org` } };
  // "<" escaped so no text can close the script tag.
  return JSON.stringify({ "@context": "https://schema.org", "@graph": [org, site, app, faq] }).replace(/</g, "\\u003c");
}

const d = (i: number) => ({ "--i": i }) as React.CSSProperties;
const Icon = ({ children, color = "#0F766E" }: { children: React.ReactNode; color?: string }) => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);

const FEATURES: { title: string; body: string; icon: React.ReactNode; warn?: boolean }[] = [
  { title: "Photo check at the gate", body: "Every tap shows the cardholder's photo, so a borrowed card is spotted straight away.", icon: <Icon><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="11" r="2" /><path d="M6 16c.8-1.4 1.8-2 3-2s2.2.6 3 2" /><path d="M15 10h3M15 13h3" /></Icon> },
  { title: "A warm voice greeting", body: "“Good morning, David.” “Goodbye, take care.” Children hear their name every day.", icon: <Icon><path d="M11 5L6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></Icon> },
  { title: "Arrival and departure alerts", body: "Parents get the exact time their child signed in and out, on WhatsApp, with the school's name in every message.", icon: <Icon><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></Icon> },
  { title: "Automatic absence alerts", body: "Not in by the cutoff? Parents are asked to check in. Weekends and holidays are skipped.", warn: true, icon: <Icon color="#B45309"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></Icon> },
  { title: "Keeps working offline", body: "Network down? The kiosk still greets every child and sends everything once it reconnects.", icon: <Icon><path d="M2 8.8a15 15 0 0 1 20 0" /><path d="M5 12.5a10 10 0 0 1 14 0" /><path d="M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19.5" r="1" /></Icon> },
  { title: "Live dashboard for principals", body: "Who is present, absent or late, by class, in real time. Export termly reports in one click.", icon: <Icon><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></Icon> },
  { title: "Staff attendance too", body: "Teachers tap the same kiosk. Punctuality reports for staff with no extra hardware.", icon: <Icon><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7" /><path d="M18 14.8c2 .6 3.2 2.4 3.5 5.2" /></Icon> },
  { title: "Private and secure", body: "Each school's data is locked to that school. Lost cards are blocked in seconds.", icon: <Icon><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></Icon> },
];

const TAPS = [
  { i: "DB", name: "David Bello", cls: "JSS 1B", t: "7:51", late: true },
  { i: "AI", name: "Amina Ibrahim", cls: "SS 1A", t: "7:44" },
  { i: "CO", name: "Chioma Okafor", cls: "JSS 2A", t: "7:42" },
  { i: "MA", name: "Mrs. Adeyemi", cls: "Staff", t: "7:30", staff: true },
];

const OFFICE_TAPS = [
  { i: "MB", name: "Musa Bello", dept: "Operations", t: "8:21", late: true },
  { i: "KA", name: "Kemi Adeyemi", dept: "Accounts", t: "8:02" },
  { i: "GO", name: "Grace Okon", dept: "Front desk", t: "7:55" },
];

const DEVICES = [
  { kind: "Gate kiosk", name: "TapIn Gate", tint: "#e5f0fa", art: <DeviceArt src="/site/gate.svg" />, body: "Greets every child by name, shows their photo to the gate staff, and logs arrivals and departures in seconds." },
  { kind: "Classroom reader", name: "TapIn Class", tint: "#e3f3ee", art: <DeviceArt src="/site/desk.svg" />, body: "Teachers take the register with one tap per child, and visitors sign in at reception." },
  { kind: "NFC ID card", name: "TapIn Card", tint: "#e9f5ed", art: <PassArt />, body: "One card for the gate, the classroom, the tuck shop and pick-up. A lost card is blocked in seconds." },
];

export default async function Home() {
  const pricing = await loadPricing();
  const plans = pricing.plans;
  const live = pricing.liveWithinDays;
  return (
    <main id="main" className="site">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(pricing.contact, live) }} />
      <Reveal />

      <div className="site-head"><SiteHeader active="home" /></div>

      {/* HERO: the message left, the reader and card on deep navy right */}
      <section className="f-wrap f-hero" aria-labelledby="hero-h">
        <div className="f-copy load-in">
          <p className="f-tag">NFC for Nigerian schools</p>
          <h1 id="hero-h">Every child accounted for, <span>with one tap.</span></h1>
          <p className="f-lead">Students tap their ID card. The kiosk greets them by name, records attendance, and tells their parents on WhatsApp in seconds.</p>
          <div className="hero-actions" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <BookDemo label="Book a demo  ↗" className="btn btn-teal" />
            <Link href="/#devices" className="btn btn-line">Explore devices  ↓</Link>
          </div>
          <p className="f-note">One student ID. From the school gate to the parent&apos;s phone.</p>
        </div>
        <div className="f-art" role="img" aria-label="A TapIn reader with a student ID card">
          <HeroArt />
          <p className="f-fig" aria-hidden>{"FIG. 01  /  TAPIN GATE READER"}</p>
          <div className="sms-toast" aria-hidden>
            <div className="sms-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg></div>
            <div>
              <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: "var(--slate-2)" }}>WhatsApp · now</p>
              <p style={{ margin: "2px 0 0", fontSize: 14, fontWeight: 500, lineHeight: 1.4 }}>TapIn: Chioma arrived at school at 7:42 AM.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ONE CONNECTED SCHOOL */}
      <section className="f-wrap" style={{ paddingTop: 24, paddingBottom: 24 }} aria-label="One connected school">
        <div className="f-strip" data-reveal>
          <b>ONE CONNECTED SCHOOL</b>
          <span>{"01  /  Gate arrival"}</span>
          <span>{"02  /  Class register"}</span>
          <span>{"03  /  Parent alerts"}</span>
          <span>{"04  /  Safe pick-up"}</span>
        </div>
      </section>

      {/* 01 THE HARDWARE */}
      <section id="devices" className="f-wrap f-sec" aria-labelledby="dev-h" style={{ scrollMarginTop: 24 }}>
        <div className="f-head" data-reveal>
          <div>
            <p className="f-kicker">{"01  /  The hardware"}</p>
            <h2 id="dev-h">A device for every touchpoint.</h2>
          </div>
          <p>From the school gate to the classroom. We install it, print the cards and set it up for you.</p>
        </div>
        <div className="f-grid3">
          {DEVICES.map((v, i) => (
            <article key={v.name} className="f-device" data-reveal style={d(i)}>
              <div className="f-render" style={{ background: v.tint }}>{v.art}</div>
              <div className="f-body">
                <small>{v.kind}</small>
                <h3>{v.name}</h3>
                <p>{v.body}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 02 THE PLATFORM */}
      <section id="platform" className="f-wrap" style={{ paddingTop: 36, paddingBottom: 36, scrollMarginTop: 24 }} aria-labelledby="plat-h">
        <div className="f-platform" data-reveal>
          <div>
            <p className="f-kicker">{"02  /  The platform"}</p>
            <h2 id="plat-h">Know your school before assembly.</h2>
            <p>The dashboard updates with every tap. See late arrivals, chase absences and print class registers without a single paper sheet.</p>
            <ul className="f-checks">
              <li>Live taps by class and gate</li>
              <li>Late and absent children flagged</li>
              <li>Termly reports in one click</li>
            </ul>
          </div>
          <div className="f-console" data-ui>
            <div className="f-console-top">TapIn  /  Dashboard<span>SAMPLE DATA</span></div>
            <div className="f-console-body">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div><h3>Today · Main campus</h3><p>Monday morning register</p></div>
                <span className="f-live">●  Live</span>
              </div>
              <div className="f-metrics">
                <div><p>Present</p><b><CountUp value={412} /></b></div>
                <div><p>Absent</p><b><CountUp value={18} /></b></div>
                <div><p>Late</p><b><CountUp value={9} /></b></div>
                <div><p>Staff in</p><b><CountUp value={31} /></b></div>
              </div>
              <div className="f-act">
                <div>
                  <h4>Taps this morning</h4>
                  <ChartArt />
                  <div className="f-times"><span>07:00</span><span>07:30</span><span>08:00</span></div>
                </div>
                <div>
                  <h4>Live taps</h4>
                  {TAPS.map((t) => (
                    <div key={t.name} className="f-event">
                      <i className={t.late ? "late" : undefined}>{t.late ? "!" : "✓"}</i>
                      <div><b>{t.name}</b><span>{t.cls} · {t.late ? "Late" : "In"} · {t.t}</span></div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 03 HOW IT WORKS */}
      <section id="how" className="f-wrap f-sec" aria-labelledby="how-h" style={{ scrollMarginTop: 24 }}>
        <div className="f-head" data-reveal>
          <div>
            <p className="f-kicker">{"03  /  How it works"}</p>
            <h2 id="how-h">From setup to the first tap.</h2>
          </div>
        </div>
        <div className="f-grid3">
          {[
            ["01", "Tap the ID card", "Each student and teacher gets a smart ID card. They tap it on the kiosk at the gate. No queues, no paper register."],
            ["02", "Greeted and recorded", "The screen shows their photo so the gate staff can check it, says good morning by name, and saves the exact time."],
            ["03", "Parents are told", "Parents get a message when their child arrives and leaves. If a child hasn't arrived by the cutoff time, parents are alerted."],
          ].map(([n, t, b], i) => (
            <div key={n} className="card" data-reveal style={d(i)}>
              <p className="num">{n}</p><h3>{t}</h3><p>{b}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 04 WHAT YOU GET */}
      <section id="features" className="f-wrap f-sec" style={{ paddingTop: 0 }} aria-labelledby="feat-h">
        <div className="f-head" data-reveal>
          <div>
            <p className="f-kicker">{"04  /  What you get"}</p>
            <h2 id="feat-h">Everything to know who is in, and who is not.</h2>
          </div>
          <p>Kiosk, cards, software, alerts and setup. One service, one bill.</p>
        </div>
        <div className="f-feats">
          {FEATURES.map((f, i) => (
            <div key={f.title} className="f-feat" data-reveal style={d(i % 4)}>
              <div className={`ficon${f.warn ? " warn" : ""}`}>{f.icon}</div>
              <h3>{f.title}</h3><p>{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 05 FOR PARENTS */}
      <section id="parents" className="f-wrap f-sec" style={{ scrollMarginTop: 24 }} aria-labelledby="par-h">
        <div className="f-split">
          <div data-reveal>
            <p className="f-kicker">{"05  /  For parents"}</p>
            <h2 id="par-h">Peace of mind, every school day.</h2>
            <p className="lead2">Parents know their child got to school safely, and when they left. No app to install. Just a WhatsApp message on the phone they already have.</p>
          </div>
          <div className="f-phone" data-reveal>
            <div className="bubble"><small>TapIn · 7:42 AM</small>Chioma arrived at school at 7:42 AM.</div>
            <div className="bubble"><small>TapIn · 2:10 PM</small>Chioma left school at 2:10 PM. Have a good evening.</div>
            <div className="bubble warn"><small>TapIn · 8:15 AM</small>David has not arrived at school today. Please contact the school if you were not expecting this.</div>
          </div>
        </div>
      </section>

      {/* 06 FOR OFFICES */}
      <section id="offices" className="f-wrap f-sec" style={{ paddingTop: 0 }} aria-labelledby="off-h">
        <div className="f-split">
          <div className="panel" data-reveal data-ui>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <p className="jk" style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: "-0.03em" }}>Staff check-in · Head office</p>
              <p className="chip">Sample data</p>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {OFFICE_TAPS.map((t, i) => (
                <div key={t.name} className="tap-row" style={d(i)}>
                  <span className="initials">{t.i}</span>
                  <span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>{t.name} <span style={{ fontWeight: 400, color: "var(--slate-2)" }}>· {t.dept}</span></span>
                  <span style={{ fontSize: 13, color: "var(--slate-2)" }}>{t.t}</span>
                  <span className={`badge ${t.late ? "late" : "in"}`}>{t.late ? "Late" : "PIN ✓"}</span>
                </div>
              ))}
            </div>
          </div>
          <div data-reveal>
            <p className="f-kicker">{"06  /  For offices"}</p>
            <h2 id="off-h">Know who is really at work.</h2>
            <p className="lead2">The same kiosk works for any workplace. Staff tap their card and type their own PIN, and a photo is kept with every check-in, so nobody clocks in for a colleague.</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <BookDemo label="Book a demo for your office" className="btn btn-teal" office />
              <Link href="/pricing#offices" className="btn btn-line">Office plans</Link>
            </div>
          </div>
        </div>
      </section>

      {/* PRICING */}
      <section className="f-wrap f-sec" style={{ paddingTop: 0 }} aria-labelledby="price-h">
        <div className="f-head" data-reveal>
          <div>
            <p className="f-kicker">{"07  /  Pricing"}</p>
            <h2 id="price-h">Simple monthly plans, by school size.</h2>
          </div>
          <p>The school pays. Parents get every alert free.</p>
        </div>
        {plans.length === 0 && (
          <div data-reveal><Link href="/pricing" className="btn btn-teal">Ask for a quote</Link></div>
        )}
        <div className="f-grid3" style={{ alignItems: "stretch" }}>
          {plans.map((p, i) => (
            <div key={p.id} className={`plan${p.popular ? " featured" : ""}`} data-reveal style={d(i)}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <p className="name">{p.name}</p>{p.popular && <p className="popular">Most popular</p>}
              </div>
              <p className="blurb">{p.perStudent ? (p.minMonthly > 0 ? `Any size · minimum ${naira(p.minMonthly)} a month` : "Any school size") : `For ${p.range}`}</p>
              <p className="price">
                {p.monthlyPrice === null ? "Price on request" : <>{naira(p.monthlyPrice)}<small>{p.perStudent ? " per student / month" : " / month"}</small></>}
              </p>
              <ul>{p.features.map((f) => <li key={f}>{f}</li>)}</ul>
              <Link href={`/pricing?plan=${p.id}`} className={`btn ${p.popular ? "btn-gold" : "btn-line"}`} style={{ marginTop: "auto" }}>
                {`Choose ${p.name}`}
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="f-faq" aria-labelledby="faq-h" style={{ scrollMarginTop: 24 }}>
        <div className="f-wrap">
          <div data-reveal>
            <p className="f-kicker">{"08  /  FAQ"}</p>
            <h2 id="faq-h">Good to know.</h2>
            <p>Answers for principals, proprietors and parents planning to start with TapIn.</p>
          </div>
          <ol data-reveal>
            {faqs(live).map((f) => <li key={f.q}><div><h3>{f.q}</h3><p>{f.a}</p></div></li>)}
          </ol>
        </div>
      </section>

      {/* DEMO */}
      <section id="demo" className="f-wrap" style={{ paddingTop: 59, paddingBottom: 59 }} aria-labelledby="cta-h">
        <div className="f-demo" data-reveal>
          <RingsArt />
          <div style={{ maxWidth: 560 }}>
            <p className="f-kicker">A free demo at your school</p>
            <h2 id="cta-h">See the tap in action.</h2>
            <p>We bring a kiosk and sample cards and walk you through a school day, from the first arrival to the last pick-up.</p>
          </div>
          <div className="cta-actions" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <BookDemo label="Book a demo  ↗" className="btn btn-gold" />
            {pricing.contact.whatsapp && (
              <a href={`https://wa.me/${pricing.contact.whatsapp}`} className="btn btn-ghost" target="_blank" rel="noreferrer">Chat on WhatsApp</a>
            )}
          </div>
        </div>
      </section>

      <SiteFooter contact={pricing.contact} />
    </main>
  );
}
