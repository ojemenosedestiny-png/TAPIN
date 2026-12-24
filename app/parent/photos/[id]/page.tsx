import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { myFamily } from "@/lib/parent-portal-server";
import { familyAlbum } from "@/lib/gallery-server";
import { PortalFrame } from "@/components/parent/portal-frame";
import { AlbumViewer } from "./viewer";

export const metadata: Metadata = { title: "Album" };

const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

async function Album({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const view = await familyAlbum(createAdminClient(), fam, id);
  if (!view) notFound();
  const { album, items } = view;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading text-[26px] font-semibold leading-tight text-ink sm:text-[32px]">{album.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{date(album.event_date)} · {items.length} {items.length === 1 ? "item" : "items"}{album.audience === "tagged" ? " with your child in them" : ""}</p>
        {album.note && <p className="mt-3 max-w-prose text-[15px] leading-relaxed text-ink">{album.note}</p>}
      </div>
      <AlbumViewer items={items} title={album.title} downloads={album.allow_download} />
    </div>
  );
}

export default function ParentAlbumPage(props: { params: Promise<{ id: string }> }) {
  return <PortalFrame back={{ href: "/parent/photos", label: "School photos" }} wide><Album {...props} /></PortalFrame>;
}
