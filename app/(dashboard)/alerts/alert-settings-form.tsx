"use client";

import { useActionState, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { renderTemplate, SAMPLE_VARS, smsPages, unknownFields, TEMPLATE_FIELDS, type AlertSettings } from "@/lib/alert-rules";
import { cn } from "@/lib/utils";
import { effectiveTermStart, PATTERN_FIELDS, patternPreview } from "@/lib/pattern-alerts";
import { saveAlertSettings } from "./actions";
import { CLASS_SAMPLE, renderClassTemplate } from "@/lib/class-updates";

const TYPES = [
  { key: "arrival", title: "Arrival", when: "First valid tap of the day", to: "All linked guardians" },
  { key: "late", title: "Late arrival", when: "Sign-in after resumption time (replaces the arrival message)", to: "Guardians + class teacher dashboard" },
  { key: "departure", title: "Departure", when: "Sign-out tap after closing time", to: "All linked guardians" },
  { key: "absence", title: "Absence", when: "No sign-in by the absence cutoff time", to: "All linked guardians" },
  { key: "early", title: "Early release", when: "Signed out before closing, released by the school", to: "All linked guardians · always sent" },
] as const;


function Switch({ name, defaultChecked, label, onChange }: { name: string; defaultChecked: boolean; label: string; onChange?: (v: boolean) => void }) {
  const [on, setOn] = useState(defaultChecked);
  return (
    <label className="inline-flex cursor-pointer items-center gap-2">
      <input type="checkbox" name={name} checked={on} onChange={(e) => { setOn(e.target.checked); onChange?.(e.target.checked); }} className="peer sr-only" role="switch" aria-label={label} />
      <span aria-hidden className={cn("relative h-6 w-11 rounded-full transition-colors peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50", on ? "bg-brand" : "bg-slate-300")}>
        <span className={cn("absolute top-0.5 size-5 rounded-full bg-white shadow transition-transform", on ? "translate-x-5.5" : "translate-x-0.5")} />
      </span>
      <span className="text-sm text-muted-foreground">{on ? "On" : "Off"}</span>
    </label>
  );
}

const CHASE = {
  key: "absence", title: "Absence check", when: "No gate tap by the check time: parents are asked if the child is coming (reply 1 Sick, 2 Running late, 3 Travelling, 4 Other)",
  to: "All linked guardians · no reply by the call time goes to the office",
} as const;

export function AlertSettingsForm({ settings, schoolName, features, today, smsOn = false }: { smsOn?: boolean; settings: AlertSettings; schoolName: string; features: { chase: boolean; wrapup: boolean; missing: boolean; pattern: boolean; outings: boolean; updates: boolean }; today: string }) {
  const [state, action, pending] = useActionState(saveAlertSettings, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const [templates, setTemplates] = useState({
    arrival: settings.arrival_template, late: settings.late_template, departure: settings.departure_template, absence: settings.absence_template,
    early: settings.early_template, chase: settings.chase_template,
  });
  const [enabled, setEnabled] = useState({
    arrival: settings.arrival_enabled, late: settings.late_enabled, departure: settings.departure_enabled, absence: settings.absence_enabled,
    early: true,
  });
  const [summary, setSummary] = useState(settings.summary_mode);
  const [parentTemplate, setParentTemplate] = useState(settings.missing_parent_template);
  const [tellParents, setTellParents] = useState(settings.missing_parent_enabled);
  const [sickTemplate, setSickTemplate] = useState(settings.sick_bay_template ?? "");
  const [tellSick, setTellSick] = useState(settings.sick_bay_parent_enabled ?? true);
  const [classTpl, setClassTpl] = useState({
    class_first_template: settings.class_first_template ?? "{first_name} is in {lesson}, {time}.",
    class_missed_template: settings.class_missed_template ?? "{first_name} was in school but didn't tap in for {lesson} at {time}.",
    class_out_template: settings.class_out_template ?? "{first_name} left class at {time} ({reason}) and was out longer than usual. {school} has been told and is checking.",
  });
  const [patternTemplate, setPatternTemplate] = useState(settings.pattern_template);
  const termFrom = effectiveTermStart(settings.term_start, today);

  return (
    <form action={action} className="space-y-6" noValidate>
      <FormError state={state} />

      <div className="space-y-4">
        {TYPES.map((base) => {
          const chase = features.chase && base.key === "absence";
          const t = chase ? CHASE : base;
          const tKey = chase ? "chase" : t.key;
          const preview = renderTemplate(templates[tKey], { ...SAMPLE_VARS, school: schoolName });
          const unknown = unknownFields(templates[tKey]);
          const pages = smsPages(preview);
          const heldBySummary = summary && !features.wrapup && (t.key === "arrival" || t.key === "departure");
          return (
            <fieldset key={t.key} className="surface rounded-xl p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <legend className="font-semibold text-ink">{t.title}</legend>
                  <p className="text-sm text-muted-foreground">{t.when} · {t.to}</p>
                </div>
                {t.key === "early" ? (
                  <span className="text-sm text-muted-foreground">Always on</span>
                ) : (
                  <Switch name={`${t.key}_enabled`} defaultChecked={enabled[t.key]} label={`${t.title} SMS`} onChange={(v) => setEnabled((s) => ({ ...s, [t.key]: v }))} />
                )}
              </div>
              {heldBySummary && enabled[t.key] && (
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">Daily summary is on, so this is included in the evening summary instead of sent straight away.</p>
              )}
              {chase && (
                <div className={cn("mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-md", !enabled[t.key] && "opacity-60")}>
                  <input type="hidden" name="absence_template" value={settings.absence_template} />
                  <Field name="chase_time" label="Ask parents at" type="time" defaultValue={settings.chase_time.slice(0, 5)} error={e.chase_time} />
                  <Field name="chase_flag_time" label="No reply: office calls from" type="time" defaultValue={settings.chase_flag_time.slice(0, 5)} error={e.chase_flag_time} />
                </div>
              )}
              <div className={cn("mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2", !enabled[t.key] && "opacity-60")}>
                <div className="space-y-1.5">
                  <Label htmlFor={`${tKey}_template`}>Message</Label>
                  <textarea
                    id={`${tKey}_template`} name={`${tKey}_template`} rows={3} value={templates[tKey]} maxLength={480}
                    onChange={(ev) => setTemplates((s) => ({ ...s, [tKey]: ev.target.value }))}
                    aria-invalid={!!e[`${tKey}_template`]}
                    className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  />
                  {e[`${tKey}_template`] && <p className="text-sm text-red-700">{e[`${tKey}_template`]}</p>}
                  {unknown.length > 0 && <p className="text-xs text-amber-800">Unknown field{unknown.length > 1 ? "s" : ""}: {unknown.map((u) => `{${u}}`).join(", ")} — sent as typed.</p>}
                </div>
                <div>
                  <p className="mb-1.5 text-sm font-medium text-ink">Preview</p>
                  <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{preview}</div>
                  <p className={cn("mt-1.5 text-xs tabular-nums", smsOn && pages > 1 ? "text-amber-800" : "text-muted-foreground")}>
                    {preview.length} characters{smsOn && <> · {pages} SMS page{pages > 1 ? "s" : ""} per guardian{pages > 1 ? " (costs more)" : ""}</>}
                  </p>
                </div>
              </div>
            </fieldset>
          );
        })}
        <p className="text-xs text-muted-foreground">Fields you can use: {TEMPLATE_FIELDS.map((f) => `{${f}}`).join(" ")}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {features.wrapup ? (
          <fieldset className="surface rounded-xl p-5 shadow-sm">
            <legend className="font-semibold text-ink">Daily wrap-up</legend>
            <p className="mb-3 text-sm text-muted-foreground">One message per child at the end of the day: arrival, who picked them up, tuck-shop spend and balance. Parents can reply WEEKLY or STOP.</p>
            <input type="hidden" name="summary_mode" value={settings.summary_mode ? "true" : ""} />
            <input type="hidden" name="summary_time" value={settings.summary_time.slice(0, 5)} />
            <Switch name="wrapup_enabled" defaultChecked={settings.wrapup_enabled} label="Daily wrap-up" />
            <Field name="wrapup_time" label="Send at" type="time" defaultValue={settings.wrapup_time.slice(0, 5)} error={e.wrapup_time} className="mt-3" />
          </fieldset>
        ) : (
          <fieldset className="surface rounded-xl p-5 shadow-sm">
            <legend className="font-semibold text-ink">Daily summary</legend>
            <p className="mb-3 text-sm text-muted-foreground">Save cost: one evening message with arrival and departure times instead of two.</p>
            <Switch name="summary_mode" defaultChecked={settings.summary_mode} label="Daily summary" onChange={setSummary} />
            <Field name="summary_time" label="Send at" type="time" defaultValue={settings.summary_time.slice(0, 5)} error={e.summary_time} className="mt-3" />
          </fieldset>
        )}
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Quiet hours</legend>
          <p className="mb-3 text-sm text-muted-foreground">Messages created during quiet hours wait until they end.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field name="quiet_start" label="From" type="time" defaultValue={settings.quiet_start.slice(0, 5)} error={e.quiet_start} />
            <Field name="quiet_end" label="Until" type="time" defaultValue={settings.quiet_end.slice(0, 5)} error={e.quiet_end} />
          </div>
        </fieldset>
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Monthly allowance</legend>
          <p className="mb-3 text-sm text-muted-foreground">Sending stops when this many messages have gone out this month.</p>
          <Field name="monthly_allowance" label="Messages per month" type="number" min={0} inputMode="numeric" defaultValue={settings.monthly_allowance} error={e.monthly_allowance} />
        </fieldset>
      </div>

      {features.missing && (
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Missing from class</legend>
          <p className="text-sm text-muted-foreground">
            A child who tapped in at the gate but hasn&apos;t tapped on their class reader: the admins and class teacher see it on Today, and the director gets a WhatsApp (the number on the Lessons page). Only classes whose reader has been used that day are checked.
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field name="first_lesson_time" label="First lesson starts" type="time" defaultValue={settings.first_lesson_time.slice(0, 5)} error={e.first_lesson_time} />
            <Field name="missing_after_minutes" label="Alert after (minutes)" type="number" min={5} max={120} inputMode="numeric" defaultValue={settings.missing_after_minutes} error={e.missing_after_minutes}
              hint="After the first lesson, or after a late gate tap" />
            <Field name="missing_parent_minutes" label="Tell parents if not cleared in (minutes)" type="number" min={0} max={120} inputMode="numeric" defaultValue={settings.missing_parent_minutes} error={e.missing_parent_minutes} />
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Switch name="missing_parent_enabled" defaultChecked={settings.missing_parent_enabled} label="Tell parents" onChange={setTellParents} />
            <span className="text-sm text-ink">Tell parents if nobody marks &quot;With me&quot; or &quot;Sick bay&quot; in time (they get an all-clear when the child is found)</span>
          </div>
          <div className={cn("mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2", !tellParents && "opacity-60")}>
            <div className="space-y-1.5">
              <Label htmlFor="missing_parent_template">Message to parents</Label>
              <textarea id="missing_parent_template" name="missing_parent_template" rows={3} value={parentTemplate} maxLength={480} onChange={(ev) => setParentTemplate(ev.target.value)}
                aria-invalid={!!e.missing_parent_template}
                className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
              {e.missing_parent_template && <p className="text-sm text-red-700">{e.missing_parent_template}</p>}
            </div>
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink">Preview</p>
              <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{renderTemplate(parentTemplate, { ...SAMPLE_VARS, school: schoolName })}</div>
            </div>
          </div>
        </fieldset>
      )}

      {features.outings && (
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Out of class</legend>
          <p className="text-sm text-muted-foreground">
            When a child taps out of a lesson, the class reader times them. Past the limit for their reason, the teacher&apos;s screen shows it in red. Still not back after the extra minutes, the admins get an alert here and the director gets a WhatsApp. Sick bay has no timer: the child goes on the Sick bay list.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Field name="out_toilet_minutes" label="Toilet (min)" type="number" min={1} max={120} inputMode="numeric" defaultValue={settings.out_toilet_minutes ?? 10} error={e.out_toilet_minutes} />
            <Field name="out_library_minutes" label="Library (min)" type="number" min={1} max={120} inputMode="numeric" defaultValue={settings.out_library_minutes ?? 20} error={e.out_library_minutes} />
            <Field name="out_office_minutes" label="Office (min)" type="number" min={1} max={120} inputMode="numeric" defaultValue={settings.out_office_minutes ?? 20} error={e.out_office_minutes} />
            <Field name="out_other_minutes" label="Other (min)" type="number" min={1} max={120} inputMode="numeric" defaultValue={settings.out_other_minutes ?? 15} error={e.out_other_minutes} />
            <Field name="out_office_after_minutes" label="Then tell the office after (min)" type="number" min={0} max={120} inputMode="numeric" defaultValue={settings.out_office_after_minutes ?? 10} error={e.out_office_after_minutes} />
          </div>
          {features.updates && (
            <>
              <div className="mt-5 flex items-center gap-3 border-t border-border pt-4">
                <Switch name="sick_bay_parent_enabled" defaultChecked={settings.sick_bay_parent_enabled ?? true} label="Tell parents about sick bay visits" onChange={setTellSick} />
                <span className="text-sm text-ink">Tell parents when their child goes to the sick bay (one message per visit)</span>
              </div>
              <div className={cn("mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2", !tellSick && "opacity-60")}>
                <div className="space-y-1.5">
                  <Label htmlFor="sick_bay_template">Message to parents</Label>
                  <textarea id="sick_bay_template" name="sick_bay_template" rows={3} value={sickTemplate} maxLength={480} onChange={(ev) => setSickTemplate(ev.target.value)}
                    aria-invalid={!!e.sick_bay_template}
                    className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
                  {e.sick_bay_template && <p className="text-sm text-red-700">{e.sick_bay_template}</p>}
                </div>
                <div>
                  <p className="mb-1.5 text-sm font-medium text-ink">Preview</p>
                  <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{renderTemplate(sickTemplate, { ...SAMPLE_VARS, time: "10:40 AM", school: schoolName })}</div>
                </div>
              </div>
            </>
          )}
        </fieldset>
      )}

      {features.updates && (
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Lesson updates to parents</legend>
          <p className="text-sm text-muted-foreground">
            Parents choose in their portal or by WhatsApp reply: off (the default), first lesson only, every lesson, or only if something is unusual. &quot;Every lesson&quot; is grouped so each parent gets at most one message per child in the time below. You can use {"{first_name}"}, {"{lesson}"}, {"{time}"}, {"{reason}"} and {"{school}"}.
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="lesson_notes">Teacher&apos;s lesson note</Label>
              <select id="lesson_notes" name="lesson_notes" defaultValue={settings.lesson_notes ?? "optional"} className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm">
                <option value="optional">Optional</option>
                <option value="required">Required</option>
                <option value="off">Off</option>
              </select>
              <p className="text-xs text-muted-foreground">Asked on the class reader when a lesson ends</p>
            </div>
            <Field name="timeline_days" label="Days of timeline parents see" type="number" min={1} max={60} inputMode="numeric" defaultValue={settings.timeline_days ?? 14} error={e.timeline_days} />
            <Field name="lunch_end_time" label="Lunch ends at (optional)" type="time" defaultValue={settings.lunch_end_time?.slice(0, 5) ?? ""} error={e.lunch_end_time}
              hint={'Shows "No purchase at lunch" with the wallet on'} />
            <Field name="class_update_every_minutes" label="Every lesson: at most one message every (minutes)" type="number" min={30} max={240} inputMode="numeric" defaultValue={settings.class_update_every_minutes ?? 60} error={e.class_update_every_minutes} />
          </div>
          <div className="mt-4 space-y-4">
            {([
              ["class_first_template", "First lesson", { ...CLASS_SAMPLE, time: "8:02 AM" }],
              ["class_missed_template", "Missed a lesson while in school", { ...CLASS_SAMPLE, time: "10:00 AM" }],
              ["class_out_template", "Out of class too long", CLASS_SAMPLE],
            ] as const).map(([key, label, sample]) => (
              <div key={key} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={key}>{label}</Label>
                  <textarea id={key} name={key} rows={2} value={classTpl[key]} maxLength={300} onChange={(ev) => setClassTpl((t) => ({ ...t, [key]: ev.target.value }))}
                    aria-invalid={!!e[key]}
                    className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
                  {e[key] && <p className="text-sm text-red-700">{e[key]}</p>}
                </div>
                <div>
                  <p className="mb-1.5 text-sm font-medium text-ink">Preview</p>
                  <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{renderClassTemplate(classTpl[key], { ...sample, school: schoolName })}</div>
                </div>
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {features.pattern && (
        <fieldset className="surface rounded-xl p-5 shadow-sm">
          <legend className="font-semibold text-ink">Pattern alerts</legend>
          <p className="text-sm text-muted-foreground">
            Every morning at 6:00 we look back over the school days so far. When a child matches a pattern, their parents get one calm message and the class teacher sees a note on Alerts. Each pattern is sent at most once a week per child (low attendance once a term).
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-xl">
            <Field name="term_start" label="This term started on" type="date" defaultValue={termFrom} max={today} error={e.term_start}
              hint={`Counting attendance from ${new Date(`${termFrom}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`} />
          </div>
          <div className="mt-4 divide-y divide-border rounded-lg border border-border">
            <PatternRow name="pattern_late" on={settings.pattern_late_enabled} title="Late on the same weekday"
              field={<Field name="pattern_late_count" label="Times in a row" type="number" min={2} max={6} inputMode="numeric" defaultValue={settings.pattern_late_count} error={e.pattern_late_count} />} />
            <PatternRow name="pattern_subject" on={settings.pattern_subject_enabled} title="Missed the same subject in a week" note="In school but didn't tap the class reader for that lesson. Classes with a reader only."
              field={<Field name="pattern_subject_count" label="Lessons missed" type="number" min={2} max={5} inputMode="numeric" defaultValue={settings.pattern_subject_count} error={e.pattern_subject_count} />} />
            <PatternRow name="pattern_attendance" on={settings.pattern_attendance_enabled} title="Attendance this term below" note="Excused absences don't count against the child. Starts after 10 school days."
              field={<Field name="pattern_attendance_percent" label="Percent" type="number" min={50} max={99} inputMode="numeric" defaultValue={settings.pattern_attendance_percent} error={e.pattern_attendance_percent} />} />
            <PatternRow name="pattern_spend" on={settings.pattern_spend_enabled} title="Tuck-shop spending dropped" note="Last 5 school days against the 4 weeks before, or stopped buying meals. Wallet schools only."
              field={<Field name="pattern_spend_drop" label="Drop of at least (%)" type="number" min={30} max={100} inputMode="numeric" defaultValue={settings.pattern_spend_drop} error={e.pattern_spend_drop} />} />
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pattern_template">Message to parents</Label>
              <textarea id="pattern_template" name="pattern_template" rows={3} value={patternTemplate} maxLength={480} onChange={(ev) => setPatternTemplate(ev.target.value)}
                aria-invalid={!!e.pattern_template}
                className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
              {e.pattern_template && <p className="text-sm text-red-700">{e.pattern_template}</p>}
              <p className="text-xs text-muted-foreground">Fields: {PATTERN_FIELDS.map((f) => `{${f}}`).join(" ")}. {"{detail}"} is what we noticed.</p>
            </div>
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink">Preview</p>
              <div className="rounded-2xl rounded-tl-sm bg-muted px-4 py-3 text-sm text-ink">{patternPreview(patternTemplate, schoolName)}</div>
            </div>
          </div>
        </fieldset>
      )}

      <div className="flex justify-end">
        <Button type="submit" disabled={pending} className="h-11 px-6">{pending ? "Saving…" : "Save alert settings"}</Button>
      </div>
    </form>
  );
}

function PatternRow({ name, on, title, note, field }: { name: string; on: boolean; title: string; note?: string; field: ReactNode }) {
  const [enabled, setEnabled] = useState(on);
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 p-4">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex items-center gap-3">
          <Switch name={`${name}_enabled`} defaultChecked={on} label={title} onChange={setEnabled} />
          <span className="font-medium text-ink">{title}</span>
        </div>
        {note && <p className="mt-1 text-sm text-muted-foreground">{note}</p>}
      </div>
      <div className={cn("w-44", !enabled && "opacity-60")}>{field}</div>
    </div>
  );
}
