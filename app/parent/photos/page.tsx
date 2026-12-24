import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Images } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { myFamily } from "@/lib/parent-portal-server";
import { familyAlbums } from "@/lib/gallery-server";
import { PortalFrame } from "@/components/parent/portal-frame";

export const metadata: Metadata = { title: "School photos" };

const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" });

async function Albums() {
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const albums = await familyAlbums(createAdminClient(), fam);
  const schools = new Set(albums.map((a) => a.schoolName));
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">School photos</h1>
        <p className="mt-1 text-sm text-muted-foreground">Albums from school events. Only the school&apos;s parents can see them.</p>
      </div>
      {albums.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-border bg-card px-6 py-14 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-brand-light text-brand"><Images className="size-7" aria-hidden /></span>
          <h2 className="mt-4 font-heading text-lg font-semibold text-ink">No albums yet</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">When the school shares photos from an event, they appear here.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:gap-4">
          {albums.map((a) => (
            <li key={a.id}>
              <Link href={`/parent/photos/${a.id}`} className="motion-rise group block overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-shadow hover:shadow-md">
                <span className="relative block aspect-[4/3] bg-muted">
                  {a.cover ? <img src={a.cover} alt="" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" /> : <Images aria-hidden className="absolute inset-0 m-auto size-8 text-muted-foreground" />}
                  <span className="absolute bottom-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white">{a.count}</span>
                </span>
                <span className="block p-3">
                  <span className="line-clamp-2 block font-semibold leading-snug text-ink">{a.title}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{date(a.event_date)}{a.audience === "class" && a.className ? ` · ${a.className}` : ""}{schools.size > 1 ? ` · ${a.schoolName}` : ""}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ParentPhotosPage() {
  return <PortalFrame><Albums /></PortalFrame>;
}
