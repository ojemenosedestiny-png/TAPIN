"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { CalendarDays, Eye, EyeOff, ImagePlus, Megaphone, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { documentPhoto } from "@/lib/image";
import { ICONS, ICON_LABEL, MAX_GALLERY, SECTIONS, SECTION_LABEL, eventWhen, type WebsiteContent, type WebsitePost } from "@/lib/website";
import { cn } from "@/lib/utils";
import { publishAction, removePhotoAction, removePostAction, saveContentAction, savePostAction, showPostAction, uploadPhotoAction } from "./actions";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

function Area({ name, label, hint, rows = 3, max, defaultValue, error }: { name: string; label: string; hint?: string; rows?: number; max: number; defaultValue?: string | null; error?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <textarea id={name} name={name} rows={rows} maxLength={max} defaultValue={defaultValue ?? ""} className={textarea} aria-invalid={!!error} aria-describedby={hint ? `${name}-hint` : undefined} />
      {hint && !error && <p id={`${name}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

function Card({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="surface rounded-xl p-5 sm:p-6" aria-label={title}>
      <h2 className="font-semibold text-ink">{title}</h2>
      {note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

/** The first error for a group of fields (highlights.0.title → highlights). */
const groupError = (e: Record<string, string>, group: string) => Object.entries(e).find(([k]) => k === group || k.startsWith(`${group}.`))?.[1];

// ------------------------------------------------------------------ publish

export function PublishCard({ published, missing, address }: { published: boolean; missing: string[]; address: string }) {
  const [state, run, pending] = useActionState(publishAction, {});
  useActionFeedback(state);
  return (
    <section className={cn("rounded-xl border p-5 sm:p-6", published ? "border-brand/30 bg-brand-light/50" : "border-border bg-card")} aria-label="Publishing">
      <FormError state={state} />
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="flex items-center gap-2 font-semibold text-ink">
            <span aria-hidden className={cn("size-2.5 rounded-full", published ? "bg-brand" : "bg-slate-400")} />
            {published ? "Your website is live" : "Not published yet"}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {published ? <>Anyone visiting <strong className="font-medium text-ink">{address}</strong> sees it. Sign-in is one click away.</>
              : <>Until you publish, <strong className="font-medium text-ink">{address}</strong> keeps showing the sign-in page.</>}
          </p>
          {!published && missing.length > 0 && <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">To publish, add {missing.join(" and ")}.</p>}
        </div>
        <form action={run}>
          <input type="hidden" name="on" value={published ? "0" : "1"} />
          {published
            ? <Button type="submit" variant="outline" disabled={pending}>{pending ? "Taking it offline…" : "Take offline"}</Button>
            : <Button type="submit" className="btn-duo border-0" disabled={pending || missing.length > 0}>{pending ? "Publishing…" : "Publish website"}</Button>}
        </form>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ the words

export function ContentForm({ c }: { c: WebsiteContent }) {
  const [state, run, pending] = useActionState(saveContentAction, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const pad = <T,>(a: T[], n: number, empty: T) => [...a, ...Array.from({ length: Math.max(0, n - a.length) }, () => empty)].slice(0, n);

  return (
    <form action={run} className="space-y-6">
      <FormError state={state} />
      <Card title="Front of the site" note="The first thing visitors see, next to your main photo.">
        <Field name="hero_title" label="Headline" defaultValue={c.heroTitle ?? ""} maxLength={80} error={e.hero_title} hint="Short and clear, for example: Where every child is known and grows." />
        <Area name="hero_text" label="A sentence or two under it" max={300} defaultValue={c.heroText} error={e.hero_text} />
        <Field name="video_url" label="Video link (optional)" type="url" placeholder="https://youtube.com/…" defaultValue={c.videoUrl ?? ""} error={e.video_url} hint="Only shown if you add one." />
      </Card>

      <Card title="Highlights" note="Up to four short reasons families choose you. Leave a row empty to skip it.">
        {groupError(e, "highlights") && <p className="text-sm text-red-700">{groupError(e, "highlights")}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {pad(c.highlights, 4, { title: "", text: "", icon: "star" as const }).map((h, i) => (
            <fieldset key={i} className="space-y-3 rounded-lg border border-border p-4">
              <legend className="px-1 text-xs font-medium text-muted-foreground">Highlight {i + 1}</legend>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <Field name={`highlight_${i}_title`} label="Title" defaultValue={h.title} maxLength={40} />
                <SelectField name={`highlight_${i}_icon`} label="Icon" defaultValue={h.icon}>
                  {ICONS.map((k) => <option key={k} value={k}>{ICON_LABEL[k]}</option>)}
                </SelectField>
              </div>
              <Area name={`highlight_${i}_text`} label="Text" rows={2} max={160} defaultValue={h.text} />
            </fieldset>
          ))}
        </div>
      </Card>

      <Card title="About the school" note="Your story. Add the About photo further down.">
        <Field name="about_title" label="Title" defaultValue={c.aboutTitle ?? ""} maxLength={80} error={e.about_title} placeholder="Nurturing young minds since 2005" />
        <Area name="about_text" label="Story" rows={6} max={2000} defaultValue={c.aboutText} error={e.about_text} />
        <div>
          <p className="text-sm font-medium text-ink">Figures (optional)</p>
          <p className="text-xs text-muted-foreground">Only true numbers you can stand behind, for example 25 · Years of teaching.</p>
          {groupError(e, "figures") && <p className="mt-1 text-sm text-red-700">{groupError(e, "figures")}</p>}
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {pad(c.figures, 4, { value: "", label: "" }).map((f, i) => (
              <div key={i} className="grid grid-cols-[6rem_1fr] gap-2">
                <Field name={`figure_${i}_value`} label="Number" defaultValue={f.value} maxLength={12} placeholder="25" />
                <Field name={`figure_${i}_label`} label="What it counts" defaultValue={f.label} maxLength={40} placeholder="Years of teaching" />
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card title="Programmes" note="Up to six, each with its age range.">
        {groupError(e, "programmes") && <p className="text-sm text-red-700">{groupError(e, "programmes")}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {pad(c.programmes, 6, { name: "", ages: "", text: "" }).map((p, i) => (
            <fieldset key={i} className="space-y-3 rounded-lg border border-border p-4">
              <legend className="px-1 text-xs font-medium text-muted-foreground">Programme {i + 1}</legend>
              <div className="grid grid-cols-[1fr_8rem] gap-2">
                <Field name={`programme_${i}_name`} label="Name" defaultValue={p.name} maxLength={60} placeholder="Nursery" />
                <Field name={`programme_${i}_ages`} label="Ages" defaultValue={p.ages} maxLength={40} placeholder="Ages 2–5" />
              </div>
              <Area name={`programme_${i}_text`} label="Text" rows={2} max={300} defaultValue={p.text} />
            </fieldset>
          ))}
        </div>
      </Card>

      <Card title="Contact">
        <Area name="address" label="Address" rows={2} max={300} defaultValue={c.address} error={e.address} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="phone" label="Phone" type="tel" defaultValue={c.phone ?? ""} error={e.phone} placeholder="0803 123 4567" />
          <Field name="email" label="Email" type="email" defaultValue={c.email ?? ""} error={e.email} placeholder="info@school.com" />
          <Field name="hours" label="Opening hours" defaultValue={c.hours ?? ""} maxLength={120} error={e.hours} placeholder="Mon–Fri, 7:30 AM – 4:00 PM" />
          <Field name="map_url" label="Map link (optional)" type="url" defaultValue={c.mapUrl ?? ""} error={e.map_url} placeholder="https://maps.app.goo.gl/…" />
        </div>
      </Card>

      <Card title="Sections to show" note="A section with nothing in it stays hidden anyway.">
        <div className="grid gap-2 sm:grid-cols-3">
          {SECTIONS.map((s) => (
            <label key={s} className="flex items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 text-sm has-checked:border-royal/40 has-checked:bg-royal-light/40">
              <input type="checkbox" name={`show_${s}`} defaultChecked={c.sections.includes(s)} className="size-4 accent-royal" />
              {SECTION_LABEL[s]}
            </label>
          ))}
        </div>
      </Card>

      <div className="sticky bottom-4 z-10 flex justify-end">
        <Button type="submit" disabled={pending} className="btn-duo h-11 border-0 px-6 shadow-lg">{pending ? "Saving…" : "Save the words"}</Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ photos

function PhotoUpload({ slot, label, caption = false }: { slot: "hero" | "about" | "gallery"; label: string; caption?: boolean }) {
  const [state, action, pending] = useActionState(uploadPhotoAction, {});
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useActionFeedback(state, () => { form.current?.reset(); setFile(null); });
  const id = `file-${slot}`;
  return (
    <form ref={form} noValidate className="space-y-3" onSubmit={async (ev) => {
      ev.preventDefault();
      const d = new FormData(ev.currentTarget);
      const f = d.get("file");
      if (f instanceof File && f.size > 0) {
        setBusy(true);
        try { d.set("file", await documentPhoto(f)); } catch { /* sent as it is; the server explains if it's too big */ } finally { setBusy(false); }
      }
      startTransition(() => action(d));
    }}>
      <FormError state={state} />
      <input type="hidden" name="slot" value={slot} />
      <label htmlFor={id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-input px-4 py-3 text-sm transition-colors hover:border-royal focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-royal-light text-royal"><ImagePlus className="size-5" /></span>
        <span className="min-w-0">
          <span className="block truncate font-medium text-ink">{file ?? label}</span>
          <span className="block text-xs text-muted-foreground">JPG, PNG or WebP. Large photos are made smaller first.</span>
        </span>
        <input id={id} name="file" type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(ev) => setFile(ev.currentTarget.files?.[0]?.name ?? null)} />
      </label>
      {caption && file && <Field name="caption" label="Caption (optional)" maxLength={120} placeholder="Inter-house sports, 2026" />}
      {file && (
        <Button type="submit" variant="outline" disabled={pending || busy}><Upload className="size-4" aria-hidden />{busy ? "Preparing the photo…" : pending ? "Uploading…" : "Upload"}</Button>
      )}
    </form>
  );
}

function RemovePhoto({ slot, file }: { slot: string; file: string }) {
  const [state, action, pending] = useActionState(removePhotoAction, {});
  useActionFeedback(state);
  return (
    <form action={action}>
      <input type="hidden" name="slot" value={slot} />
      <input type="hidden" name="file" value={file} />
      <Button type="submit" variant="outline" size="sm" disabled={pending} aria-label="Remove this photo"><Trash2 className="size-4" aria-hidden /> Remove</Button>
    </form>
  );
}

export function SinglePhoto({ slot, title, note, url, file }: { slot: "hero" | "about"; title: string; note: string; url: string | null; file: string | null }) {
  return (
    <Card title={title} note={note}>
      {url && file && (
        <div className="flex items-end gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- our own route */}
          <img src={url} alt="" className="aspect-[4/3] w-48 rounded-lg object-cover" />
          <RemovePhoto slot={slot} file={file} />
        </div>
      )}
      <PhotoUpload slot={slot} label={url ? "Choose a different photo" : "Choose a photo"} />
    </Card>
  );
}

export function Gallery({ photos }: { photos: { file: string; url: string; caption: string }[] }) {
  return (
    <Card title="Gallery" note={`Up to ${MAX_GALLERY} photos you choose for the public site. Choose photos where no child can be recognised, or that families have agreed to.`}>
      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {photos.map((p) => (
            <li key={p.file} className="space-y-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- our own route */}
              <img src={p.url} alt={p.caption} className="aspect-square w-full rounded-lg object-cover" />
              {p.caption && <p className="truncate text-xs text-muted-foreground">{p.caption}</p>}
              <RemovePhoto slot="gallery" file={p.file} />
            </li>
          ))}
        </ul>
      )}
      {photos.length < MAX_GALLERY ? <PhotoUpload slot="gallery" label="Add a photo" caption /> : <p className="text-sm text-muted-foreground">The gallery is full. Remove a photo to add another.</p>}
    </Card>
  );
}

// ------------------------------------------------------------------ notices and events

function NewPost() {
  const [state, run, pending] = useActionState(savePostAction, {});
  const [kind, setKind] = useState<"notice" | "event">("notice");
  const form = useRef<HTMLFormElement>(null);
  useActionFeedback(state, () => form.current?.reset());
  const e = state.errors ?? {};
  return (
    <form ref={form} action={run} className="space-y-4 rounded-lg border border-border p-4">
      <FormError state={state} />
      <div className="flex gap-2" role="radiogroup" aria-label="Notice or event">
        {(["notice", "event"] as const).map((k) => (
          <label key={k} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm has-checked:border-royal/40 has-checked:bg-royal-light/40">
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="accent-royal" />
            {k === "notice" ? "Notice" : "Event"}
          </label>
        ))}
      </div>
      <Field name="title" label="Title" maxLength={120} error={e.title} placeholder={kind === "event" ? "Inter-house sports" : "Mid-term break"} />
      {kind === "event" && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field name="event_on" label="Date" type="date" error={e.event_on} />
          <Field name="event_time" label="Time (optional)" type="time" error={e.event_time} />
          <Field name="place" label="Place (optional)" maxLength={120} error={e.place} />
        </div>
      )}
      <Area name="body" label="Text (optional)" rows={3} max={1500} error={e.body} />
      <label className="flex items-center gap-2.5 text-sm">
        <input type="checkbox" name="on_website" defaultChecked className="size-4 accent-royal" /> Show on the website
      </label>
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : kind === "event" ? "Add event" : "Add notice"}</Button>
    </form>
  );
}

function PostRow({ p }: { p: WebsitePost }) {
  const [shown, toggle, togglePending] = useActionState(showPostAction, {});
  const [removed, remove, removePending] = useActionState(removePostAction, {});
  useActionFeedback(shown);
  useActionFeedback(removed);
  const w = p.eventOn ? eventWhen(p.eventOn, p.eventTime) : null;
  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
      <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", p.kind === "event" ? "bg-royal-light text-royal" : "bg-brand-light text-brand")}>
        {p.kind === "event" ? <CalendarDays className="size-4" /> : <Megaphone className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{p.title}</span>
        <span className="block text-xs text-muted-foreground">
          {w ? `${w.weekday} ${w.day} ${w.month}${w.time ? `, ${w.time}` : ""}${p.place ? ` · ${p.place}` : ""}` : `Notice · ${new Date(p.createdAt).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" })}`}
          {!p.onWebsite && " · Not on the website"}
        </span>
      </span>
      <span className="flex gap-2">
        <form action={toggle}>
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="on" value={p.onWebsite ? "0" : "1"} />
          <Button type="submit" variant="outline" size="sm" disabled={togglePending}>
            {p.onWebsite ? <><EyeOff className="size-4" aria-hidden /> Hide</> : <><Eye className="size-4" aria-hidden /> Show</>}
          </Button>
        </form>
        <form action={remove}>
          <input type="hidden" name="id" value={p.id} />
          <Button type="submit" variant="outline" size="sm" disabled={removePending} aria-label={`Remove ${p.title}`}><Trash2 className="size-4" aria-hidden /></Button>
        </form>
      </span>
    </li>
  );
}

export function Posts({ posts }: { posts: WebsitePost[] }) {
  return (
    <Card title="Notices and events" note="The website shows the four newest notices and the next four events marked “Show on the website”.">
      <NewPost />
      {posts.length > 0 && <ul className="divide-y divide-border">{posts.map((p) => <PostRow key={p.id} p={p} />)}</ul>}
    </Card>
  );
}
