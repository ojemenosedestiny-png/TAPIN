import { isAdminRole } from "@/lib/auth/roles";
import type { Metadata } from "next";
import Link from "next/link";
import { Camera } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { localDate } from "@/lib/time";
import { signPhotos } from "@/lib/photos";
import { requireFeature } from "@/lib/feature-guard";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";

export const metadata: Metadata = { title: "Gate photos" };

const RESULT_LABEL: Record<string, string> = {
  signed_in: "Arrived", signed_out: "Left", pickup: "Tapped for pickup", held: "Waiting for pickup", handover: "Drop-off", dropped_off: "Dropped off",
};

type Tap = { id: number; holder_type: string | null; holder_id: string | null; result: string; tapped_at: string; photo_path: string; device_id: string | null };

/**
 * The day at the gate, with the photo from each tap: every child's arrivals and departures, and every pickup
 * with the adult who collected and the children they took. Settles a pickup question in seconds.
 * School admins only (tap records and photos are private to the school).
 */
export default async function GatePhotosPage({ searchParams }: { searchParams: Promise<{ date?: string; q?: string }> }) {
  const user = await requireSchoolArea("today");
  await requireFeature(user.schoolId, "photo_snap");
  const supabase = await createClient(); // RLS: school admins read their school's taps; photos are signed per user
  const { data: school } = await supabase.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = school?.timezone ?? "Africa/Lagos";
  const sp = await searchParams;
  const today = localDate(new Date(), tz);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : today;
  const q = (sp.q ?? "").trim().toLowerCase().slice(0, 60);

  if (!isAdminRole(user.role)) {
    return (
      <>
        <PageHeader title="Gate photos" description="The photo from every tap at the gate." />
        <p className="surface rounded-xl px-4 py-6 text-sm text-muted-foreground">Gate photos are for school admins. Ask an admin if you need to check a pickup.</p>
      </>
    );
  }

  // The school's day in UTC: from local midnight to the next.
  const startUtc = new Date(new Date(`${date}T00:00:00Z`).getTime() - offsetMs(tz, new Date(`${date}T12:00:00Z`))).toISOString();
  const endUtc = new Date(new Date(startUtc).getTime() + 86_400_000).toISOString();
  const { data: taps } = await supabase.from("tap_events")
    .select("id, holder_type, holder_id, result, tapped_at, photo_path, device_id")
    .eq("school_id", user.schoolId).gte("tapped_at", startUtc).lt("tapped_at", endUtc).not("photo_path", "is", null)
    .or("holder_type.is.null,holder_type.eq.student") // staff check-in photos have their own page
    .order("tapped_at").limit(5000);
  const list = ((taps ?? []) as Tap[]).filter((t) => t.holder_type !== "staff");

  const studentIds = [...new Set(list.filter((t) => t.holder_type === "student").map((t) => t.holder_id!))];
  const adultTapIds = list.filter((t) => t.holder_type === null).map((t) => t.id);
  const [{ data: students }, { data: devices }, { data: windows }] = await Promise.all([
    studentIds.length ? supabase.from("students").select("id, first_name, last_name, classes(name)").in("id", studentIds) : Promise.resolve({ data: [] }),
    supabase.from("devices").select("id, name").eq("school_id", user.schoolId),
    adultTapIds.length ? supabase.from("handovers").select("id, kind, person_tap_id, person_id, code_id, status, pickup_people(name, relationship)").in("person_tap_id", adultTapIds).is("window_id", null) : Promise.resolve({ data: [] }),
  ]);
  const studentOf = new Map(((students ?? []) as { id: string; first_name: string; last_name: string; classes: unknown }[]).map((s) => [s.id, s]));
  const deviceOf = new Map(((devices ?? []) as { id: string; name: string }[]).map((d) => [d.id, d.name]));
  type Win = { id: string; kind: string; person_tap_id: number; status: string; pickup_people: { name: string; relationship: string | null } | null };
  const windowOf = new Map(((windows ?? []) as unknown as Win[]).map((w) => [w.person_tap_id, w]));
  // The children each pickup window released (or each drop-off matched).
  const winIds = [...windowOf.values()].filter((w) => w.kind === "pick_up").map((w) => w.id);
  const { data: released } = winIds.length
    ? await supabase.from("handovers").select("window_id, student_id, status").in("window_id", winIds).eq("status", "confirmed")
    : { data: [] };
  const { data: releasedKids } = (released ?? []).length
    ? await supabase.from("students").select("id, first_name, last_name").in("id", (released ?? []).map((r) => r.student_id as string))
    : { data: [] };
  const kidName = new Map(((releasedKids ?? []) as { id: string; first_name: string; last_name: string }[]).map((k) => [k.id, `${k.first_name} ${k.last_name}`]));

  const signed = await signPhotos(supabase, list.map((t) => t.photo_path));
  const time = (iso: string) => new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(iso));

  // Children: one card each, their taps in order.
  const byChild = new Map<string, Tap[]>();
  for (const t of list) if (t.holder_type === "student") byChild.set(t.holder_id!, [...(byChild.get(t.holder_id!) ?? []), t]);
  const children = [...byChild.entries()]
    .map(([id, ts]) => ({ id, s: studentOf.get(id), taps: ts }))
    .filter((c) => c.s && (!q || `${c.s.first_name} ${c.s.last_name}`.toLowerCase().includes(q)))
    .sort((a, b) => `${a.s!.first_name} ${a.s!.last_name}`.localeCompare(`${b.s!.first_name} ${b.s!.last_name}`));
  const adults = list.filter((t) => t.holder_type === null).map((t) => {
    const w = windowOf.get(t.id);
    const kids = w ? (released ?? []).filter((r) => r.window_id === w.id).map((r) => kidName.get(r.student_id as string)).filter(Boolean) as string[] : [];
    return { t, name: w?.pickup_people?.name ?? "Pickup card", relationship: w?.pickup_people?.relationship ?? null, kids, done: w?.status === "confirmed" };
  }).filter((a) => !q || a.name.toLowerCase().includes(q) || a.kids.some((k) => k.toLowerCase().includes(q)));

  return (
    <>
      <PageHeader title="Gate photos" description="The photo from every tap at the gate, with the time and who collected each child." />
      <form className="mb-6 flex flex-wrap items-end gap-3" role="search">
        <label className="space-y-1.5 text-sm">
          <span className="block font-medium text-ink">Day</span>
          <input type="date" name="date" defaultValue={date} max={today} className="h-10 rounded-md border border-input bg-card px-3 text-sm" />
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="block font-medium text-ink">Child or adult</span>
          <input type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Name" className="h-10 w-56 rounded-md border border-input bg-card px-3 text-sm" />
        </label>
        <button type="submit" className="h-10 rounded-md bg-brand px-4 text-sm font-semibold text-white">Show</button>
        {(sp.date || sp.q) && <Link href="/today/gate" className="h-10 px-2 text-sm leading-10 text-brand hover:underline">Today</Link>}
      </form>

      {children.length === 0 && adults.length === 0 ? (
        <EmptyState icon={<Camera className="size-7" aria-hidden />} title="No gate photos for this day"
          body="Photos appear here as children with photo consent tap at the kiosk. They are kept for the number of days set in Settings." />
      ) : (
        <div className="space-y-8">
          {adults.length > 0 && (
            <section aria-labelledby="pickups-h">
              <h2 id="pickups-h" className="mb-3 text-base font-semibold text-ink">Pickups and drop-offs</h2>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {adults.map((a) => (
                  <li key={a.t.id} className="surface flex gap-3 rounded-xl p-3">
                    <Photo url={signed.get(a.t.photo_path)} alt={`${a.name} at the gate`} />
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold text-ink">{a.name}{a.relationship && <span className="font-normal text-muted-foreground"> · {a.relationship}</span>}</p>
                      <p className="tabular-nums text-muted-foreground">{time(a.t.tapped_at)} · {deviceOf.get(a.t.device_id ?? "") ?? "Kiosk"}</p>
                      <p className="mt-1 text-ink">{a.kids.length ? `Collected ${a.kids.join(", ")}` : a.done ? "Confirmed" : RESULT_LABEL[a.t.result] ?? "Tapped"}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {children.length > 0 && (
            <section aria-labelledby="children-h">
              <h2 id="children-h" className="mb-3 text-base font-semibold text-ink">Children</h2>
              <ul className="space-y-3">
                {children.map((c) => (
                  <li key={c.id} className="surface rounded-xl p-4">
                    <p className="font-semibold text-ink">{c.s!.first_name} {c.s!.last_name}
                      {(c.s!.classes as { name: string } | null)?.name && <span className="ml-2 text-sm font-normal text-muted-foreground">{(c.s!.classes as { name: string }).name}</span>}</p>
                    <ul className="mt-3 flex flex-wrap gap-4">
                      {c.taps.map((t) => (
                        <li key={t.id} className="w-36 text-sm">
                          <Photo url={signed.get(t.photo_path)} alt={`${c.s!.first_name}, ${RESULT_LABEL[t.result] ?? "tap"} at ${time(t.tapped_at)}`} wide />
                          <p className="mt-1.5 font-medium text-ink">{RESULT_LABEL[t.result] ?? "Tap"} <span className="tabular-nums text-muted-foreground">{time(t.tapped_at)}</span></p>
                          <p className="text-xs text-muted-foreground">{deviceOf.get(t.device_id ?? "") ?? "Kiosk"}</p>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Photo({ url, alt, wide }: { url: string | undefined; alt: string; wide?: boolean }) {
  const size = wide ? "aspect-[4/3] w-36" : "size-20";
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt={alt} className={`${size} shrink-0 rounded-lg bg-muted object-cover`} />
    : <span className={`${size} flex shrink-0 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground`}>Photo expired</span>;
}

/** The time zone's offset from UTC at a moment (ms), e.g. +1h for Africa/Lagos. */
function offsetMs(timeZone: string, at: Date): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - at.getTime();
}
