import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, TriangleAlert } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { ageInMonths, ageText, roomForAge, type Room } from "@/lib/church";
import { passDay } from "@/lib/church-pass-server";
import { shortDay } from "@/lib/church-reports";
import { formatNgPhone } from "@/lib/phone";
import { signPhotos } from "@/lib/photos";
import { localDate } from "@/lib/time";
import { idSchema } from "@/lib/validation";
import { PageHeader } from "@/components/dashboard/page-header";
import { PersonAvatar } from "@/components/dashboard/person-avatar";
import { PhotoEditor } from "@/components/enroll/photo-editor";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { Button } from "@/components/ui/button";
import { deletePickupPerson, setPickupCardBlocked, setPickupStatus } from "@/app/(dashboard)/pickup/actions";
import { CardDialog, PersonDialog, QrPassDialog, StatusDot } from "@/app/(dashboard)/pickup/forms";
import { deleteChild, deleteFamily, removeParent } from "../actions";
import { ChildDialog, FamilyDialog, ParentFormDialog, PassDialog } from "../forms";

export const metadata: Metadata = { title: "Family" };

type Child = { id: string; first_name: string; last_name: string; date_of_birth: string | null; allergy_note: string | null; medical_note: string | null; photo_url: string | null; consent_at: string | null };
type Person = { id: string; name: string; phone: string | null; relationship: string | null; photo_url: string | null; guardian_id: string | null; status: string; card_uid: string | null; card_blocked: boolean; qr_issued_at: string | null; qr_until: string | null; pickup_people_students: { student_id: string }[] };

export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  if (!idSchema.safeParse(id).success) notFound();
  const db = await createClient();
  const [{ data: church }, { data: family }, { data: kids }, { data: guardians }, { data: rooms }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("families").select("id, family_name, first_timer, created_at").eq("id", id).maybeSingle(),
    db.from("students").select("id, first_name, last_name, date_of_birth, allergy_note, medical_note, photo_url, consent_at").eq("family_id", id).order("date_of_birth"),
    db.from("guardians").select("id, name, phone, relationship").eq("family_id", id).order("created_at"),
    db.from("rooms").select("id, name, min_age_months, max_age_months, capacity"),
  ]);
  if (!family) notFound();
  const children = (kids ?? []) as Child[];
  const { data: links } = children.length ? await db.from("pickup_people_students").select("person_id").in("student_id", children.map((c) => c.id)) : { data: [] };
  const personIds = [...new Set((links ?? []).map((l) => l.person_id as string))];
  const { data: people } = personIds.length
    ? await db.from("pickup_people").select("id, name, phone, relationship, photo_url, guardian_id, status, card_uid, card_blocked, qr_issued_at, qr_until, pickup_people_students(student_id)").in("id", personIds).order("name")
    : { data: [] };
  const persons = (people ?? []) as unknown as Person[];
  const cardOf = new Map(persons.filter((p) => p.guardian_id).map((p) => [p.guardian_id!, p]));
  const collectors = persons.filter((p) => !p.guardian_id);
  const photos = await signPhotos(db, [...children.map((c) => c.photo_url), ...persons.map((p) => p.photo_url)]);
  const photo = (path: string | null) => (path ? photos.get(path) ?? null : null);
  const today = localDate(new Date(), church?.timezone ?? "Africa/Lagos");
  const tz = church?.timezone ?? "Africa/Lagos";
  const passFor = (p: Person | undefined) => (p?.qr_until && new Date(p.qr_until) > new Date() ? shortDay(passDay(p.qr_until, tz)) : null);
  const nameOf = new Map(children.map((c) => [c.id, c.first_name]));
  const opts = children.map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`, class: null }));

  const cardButtons = (p: Person, parent: boolean) => (
    <>
      <CardDialog id={p.id} name={p.name} hasCard={!!p.card_uid} family={parent} />
      {p.card_uid && (
        <ConfirmAction action={setPickupCardBlocked} fields={{ id: p.id, blocked: p.card_blocked ? "0" : "1" }} destructive={!p.card_blocked}
          title={p.card_blocked ? `Unblock ${p.name}'s card?` : `Block ${p.name}'s card?`}
          description={p.card_blocked ? "The card works at the check-in desk again." : "For a lost card. It shows the red Do not release screen if anyone uses it."}
          confirmLabel={p.card_blocked ? "Unblock" : "Block card"} trigger={<Button variant="ghost" size="sm">{p.card_blocked ? "Unblock card" : "Block card"}</Button>} />
      )}
    </>
  );

  return (
    <>
      <Link href="/families" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeft className="size-4" aria-hidden /> Families</Link>
      <PageHeader title={`${family.family_name} family`} description={`Registered ${new Date(family.created_at).toLocaleDateString("en-NG", { dateStyle: "long", timeZone: church?.timezone ?? "Africa/Lagos" })}${family.first_timer ? " · First-timer" : ""}`}>
        <div className="flex flex-wrap gap-2">
          <FamilyDialog family={family} />
          <ConfirmDelete action={deleteFamily} id={family.id} label="Delete family" size="default" title={`Delete the ${family.family_name} family?`} confirmText={family.family_name} afterHref="/families"
            body={<p>The children, parents, photos and family cards are deleted for good. This can&apos;t be undone.</p>} />
        </div>
      </PageHeader>

      <div className="space-y-10">
        <section aria-labelledby="kids-h">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id="kids-h" className="text-lg font-semibold text-ink">Children</h2>
            <ChildDialog familyId={family.id} surname={children[0]?.last_name ?? family.family_name} />
          </div>
          <ul className="grid gap-3 lg:grid-cols-2">
            {children.map((c) => {
              const months = c.date_of_birth ? ageInMonths(c.date_of_birth, today) : null;
              const room = months === null ? null : roomForAge((rooms ?? []) as Room[], months);
              return (
                <li key={c.id} className="surface flex flex-col gap-4 rounded-2xl p-4 sm:flex-row">
                  {c.consent_at
                    ? <PhotoEditor schoolId={user.schoolId} holderType="student" holderId={c.id} name={`${c.first_name} ${c.last_name}`} photoUrl={photo(c.photo_url)} />
                    : <PersonAvatar name={`${c.first_name} ${c.last_name}`} src={null} size="xl" />}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium text-ink">{c.first_name} {c.last_name}</p>
                    <p className="text-muted-foreground">{months === null ? "No date of birth" : ageText(months)} · {room ? room.name : "No room for this age"}</p>
                    {c.allergy_note && <p className="mt-2 flex items-start gap-1.5 font-medium text-red-800"><TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> Allergy: {c.allergy_note}</p>}
                    {c.medical_note && <p className="mt-2 text-ink">{c.medical_note}</p>}
                    {!c.consent_at && <p className="mt-2 text-xs text-muted-foreground">No photo: a parent hasn&apos;t said yes.</p>}
                    <div className="mt-3 flex flex-wrap gap-1">
                      <ChildDialog familyId={family.id} child={{ id: c.id, first_name: c.first_name, last_name: c.last_name, date_of_birth: c.date_of_birth ?? "", allergy_note: c.allergy_note ?? "", medical_note: c.medical_note ?? "", photo_ok: !!c.consent_at }} />
                      {children.length > 1 && <ConfirmAction action={deleteChild} fields={{ id: c.id }} title={`Delete ${c.first_name}?`} description="Their details and photo are deleted for good." confirmLabel="Delete"
                        trigger={<Button variant="ghost" size="sm" className="text-red-700">Delete</Button>} />}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="parents-h">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 id="parents-h" className="text-lg font-semibold text-ink">Parents and family cards</h2>
              <p className="text-sm text-muted-foreground">Each parent keeps their own card. First-timers use a day pass on their phone. Any of them can check the children in and collect them.</p>
            </div>
            {(guardians ?? []).length < 4 && <ParentFormDialog familyId={family.id} />}
          </div>
          <ul className="surface divide-y divide-border rounded-xl">
            {(guardians ?? []).map((g) => {
              const card = cardOf.get(g.id);
              return (
                <li key={g.id} className="flex flex-col gap-3 px-4 py-4 text-sm md:flex-row md:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{g.name}</p>
                    <p className="text-muted-foreground">{[g.relationship, formatNgPhone(g.phone)].filter(Boolean).join(" · ")}</p>
                    <p className={card?.card_blocked ? "font-medium text-red-800" : "text-muted-foreground"}>{card?.card_blocked ? "Card blocked" : card?.card_uid ? `Card …${card.card_uid.slice(-4)}` : "No card yet"}{passFor(card) && ` · Pass for ${passFor(card)}`}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {card && cardButtons(card, true)}
                    {card && (!card.card_uid || card.card_blocked) && <PassDialog id={g.id} name={g.name} hasPass={!!passFor(card)} />}
                    <ParentFormDialog familyId={family.id} parent={{ id: g.id, name: g.name, phone: formatNgPhone(g.phone), relationship: g.relationship ?? "" }} />
                    {(guardians ?? []).length > 1 && <ConfirmAction action={removeParent} fields={{ id: g.id }} title={`Remove ${g.name}?`} description="Their family card stops working and they can't collect these children any more." confirmLabel="Remove"
                      trigger={<Button variant="ghost" size="sm" className="text-red-700">Remove</Button>} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="others-h">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 id="others-h" className="text-lg font-semibold text-ink">Others who may collect</h2>
              <p className="text-sm text-muted-foreground">A relative or driver the parents have approved, with their own card or QR pass, only for the children you tick.</p>
            </div>
            <PersonDialog students={opts} church />
          </div>
          {collectors.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Nobody else yet. Only the parents above can collect.</p>
          ) : (
            <ul className="surface divide-y divide-border rounded-xl">
              {collectors.map((p) => (
                <li key={p.id} className="flex flex-col gap-3 px-4 py-4 text-sm md:flex-row md:items-center">
                  <PersonAvatar name={p.name} src={photo(p.photo_url)} size="md" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium text-ink">{p.name} <StatusDot status={p.status} blocked={p.card_blocked} /></p>
                    <p className="text-muted-foreground">{[p.relationship, p.phone ? formatNgPhone(p.phone) : null, p.card_uid ? `Card …${p.card_uid.slice(-4)}` : "No card", p.qr_issued_at ? "QR pass" : null].filter(Boolean).join(" · ")}</p>
                    <p className="text-muted-foreground">Collects {p.pickup_people_students.map((l) => nameOf.get(l.student_id)).filter(Boolean).join(", ")}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {cardButtons(p, false)}
                    <QrPassDialog id={p.id} name={p.name} hasPass={!!p.qr_issued_at} />
                    {p.status === "active"
                      ? <ConfirmAction action={setPickupStatus} fields={{ id: p.id, status: "revoked" }} title={`Stop ${p.name} collecting?`} description="Their card and QR pass show the red Do not release screen." confirmLabel="Stop" trigger={<Button variant="ghost" size="sm" className="text-red-700">Stop</Button>} />
                      : <ConfirmAction action={setPickupStatus} fields={{ id: p.id, status: "active" }} destructive={false} title={`Allow ${p.name}?`} description="Only after a parent has said this person may collect." confirmLabel="Allow" trigger={<Button variant="ghost" size="sm">Allow</Button>} />}
                    <ConfirmDelete action={deletePickupPerson} id={p.id} label={`Remove ${p.name}`} variant="ghost" title={`Remove ${p.name}?`} body={<p>Their card and QR pass stop working.</p>} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
