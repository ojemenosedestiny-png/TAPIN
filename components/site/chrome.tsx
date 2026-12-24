import Link from "next/link";
import { Logo, TapInWord } from "@/components/brand/logo";
import type { WebPricing } from "@/lib/pricing";
import { ThemeToggle } from "@/components/theme/theme";
import { SiteIcon, SocialLinks } from "@/components/site/social";
import { BookDemo } from "@/components/site/book-demo";

/** Top bar of the public site: light, on the page colour (TapIn website design). */
export function SiteHeader({ active }: { active?: "home" | "pricing" }) {
  return (
    <header className="wrap bar">
      <Link href="/" className="brand" aria-label="TapIn home">
        <Logo className="size-9" title="" animated />
        <TapInWord className="brand-word" />
      </Link>
      <nav className="navlinks" aria-label="Main">
        <Link href="/#devices">Devices</Link>
        <Link href="/#platform">Platform</Link>
        <Link href="/#how">How it works</Link>
        <Link href="/#parents">Parents</Link>
        <Link href="/pricing" aria-current={active === "pricing" ? "page" : undefined}>Pricing</Link>
        <Link href="/#faq">FAQ</Link>
      </nav>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Link href="/login" className="login">Log in</Link>
        <BookDemo label="Book a demo  ↗" className="btn btn-teal get-started" />
      </div>
    </header>
  );
}

export function SiteFooter({ contact: c }: { contact: WebPricing["contact"] }) {
  return (
    <footer>
      <div className="wrap cols">
        <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 320 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Logo variant="inverse" className="size-[34px]" title="" animated />
            <TapInWord onDark className="text-[22px] font-bold tracking-[-0.06em]" />
          </span>
          <p style={{ margin: 0, fontSize: 14, color: "#c7dde8" }}>NFC school automation. Keeping every child safe and accounted for.</p>
          <SocialLinks />
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 56, fontSize: 15 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontWeight: 700 }}>Product</p>
            <Link href="/#devices">Devices</Link><Link href="/#platform">Platform</Link><Link href="/#how">How it works</Link><Link href="/pricing">Pricing</Link><Link href="/#faq">FAQ</Link>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontWeight: 700 }}>Contact</p>
            <ul className="contact-list">
              {c.email && <li><a href={`mailto:${c.email}`}><SiteIcon name="mail" />{c.email}</a></li>}
              {c.whatsapp && <li><a href={`https://wa.me/${c.whatsapp}`} target="_blank" rel="noopener noreferrer"><SiteIcon name="whatsapp" />Chat on WhatsApp</a></li>}
              {c.phone && <li><a href={`tel:${c.phone.replace(/\s/g, "")}`}><SiteIcon name="phone" />{c.phone}</a></li>}
              <li><span><SiteIcon name="pin" />{c.city}</span></li>
            </ul>
            <Link href="/#demo" className="demo-link">Book a free demo →</Link>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontWeight: 700 }}>Account</p>
            <Link href="/login">Staff log in</Link><Link href="/parent/login">Parents</Link><Link href="/privacy">Privacy policy</Link>
          </div>
        </div>
      </div>
      <div className="wrap foot-line" style={{ paddingBottom: 40, fontSize: 13, display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
        <span>© 2026 TapIn. Designed for the school day.</span>
        <span className="foot-toggle"><ThemeToggle /></span>
      </div>
    </footer>
  );
}
