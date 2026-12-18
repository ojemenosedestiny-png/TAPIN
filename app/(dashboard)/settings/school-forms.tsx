"use client";

import { useActionState, useRef } from "react";
import { CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { BREAK_LABEL, BREAK_REASONS, type BreakSettings } from "@/lib/staff-breaks";
import { addHolidays, saveBriefing, saveChurchAlerts, saveChurchDesk, saveHandover, savePhotoSnap, saveRetention, saveSchoolDay, saveStaffBreaks, saveStaffSecurity, saveWalletSettings, sendBriefingTest, sendSummaryTest } from "./school-actions";
import { ConfirmAction } from "@/components/forms/confirm-action";

type School = { resumption_time: string; absence_cutoff_time: string; closing_time: string; timezone: string; sms_sender_name: string | null };

export function SchoolDayForm({ school, smsOn = false }: { school: School; smsOn?: boolean }) {
  const [state, action, pending] = useActionState(saveSchoolDay, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const t = (v: string) => v.slice(0, 5);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field name="resumption_time" label="Resumption" type="time" defaultValue={t(school.resumption_time)} error={e.resumption_time} hint="Later than this is late" />
        <Field name="absence_cutoff_time" label="Absence cutoff" type="time" defaultValue={t(school.absence_cutoff_time)} error={e.absence_cutoff_time} hint="Absence message after this" />
        <Field name="closing_time" label="Closing" type="time" defaultValue={t(school.closing_time)} error={e.closing_time} hint="Taps after this sign out" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="timezone" label="Timezone" defaultValue={school.timezone} error={e.timezone} />
        {smsOn ? <Field name="sms_sender_name" label="SMS sender ID (optional)" maxLength={11} defaultValue={school.sms_sender_name ?? ""} error={e.sms_sender_name}
          hint="Must be approved on Termii. Blank uses the platform sender." />
          : <input type="hidden" name="sms_sender_name" value={school.sms_sender_name ?? ""} />}
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save school day"}</Button>
    </form>
  );
}

export function HolidayForm() {
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addHolidays, {});
  useActionFeedback(state, () => ref.current?.reset());
  const e = state.errors ?? {};
  return (
    <form ref={ref} action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-2 gap-3">
        <Field name="from" label="From" type="date" error={e.from} required />
        <Field name="to" label="To (optional)" type="date" error={e.to} />
      </div>
      <Field name="note" label="Note" placeholder="Mid-term break" error={e.note} />
      <Button type="submit" size="sm" disabled={pending}><CalendarPlus className="size-4" /> {pending ? "Adding…" : "Add holiday"}</Button>
    </form>
  );
}

export function RetentionForm({ months }: { months: number }) {
  const [state, action, pending] = useActionState(saveRetention, {});
  useActionFeedback(state);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3" noValidate>
      <FormError state={state} />
      <Field name="retention_months" label="Keep leavers' records for (months)" type="number" min={1} max={84} inputMode="numeric"
        defaultValue={months} error={state.errors?.retention_months} className="w-64" />
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

export function ChurchDeskForm({ parentTag }: { parentTag: boolean }) {
  const [state, action, pending] = useActionState(saveChurchDesk, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
        <input type="checkbox" name="parent_tag" defaultChecked={parentTag} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>
          <span className="block font-medium text-ink">Print a tag for the parent too</span>
          <span className="text-muted-foreground">It has the same pickup code as the child&apos;s wristband, for parents who may not see the WhatsApp.</span>
        </span>
      </label>
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

export function ChurchAlertsForm({ values, reports }: { values: { headPhone: string | null; tellParents: boolean; pastorPhone: string | null; summaryEnabled: boolean }; reports: boolean }) {
  const [state, action, pending] = useActionState(saveChurchAlerts, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4" noValidate>
        <FormError state={state} />
        <Field name="head_phone" label="Children's church head, WhatsApp number" inputMode="tel" defaultValue={values.headPhone ?? ""} error={e.head_phone} placeholder="0803 123 4567"
          hint="Gets a message if a child is still waiting 15 minutes after a service." className="max-w-md" />
        <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
          <input type="checkbox" name="tell_parents" defaultChecked={values.tellParents} className="mt-0.5 size-4 accent-[var(--brand)]" />
          <span>
            <span className="block font-medium text-ink">Tell the child&apos;s parents too</span>
            <span className="text-muted-foreground">Only once your desk marks every child as collected. Otherwise a parent already at home would be told their child is waiting.</span>
          </span>
        </label>
        {reports && <>
          <Field name="pastor_phone" label="Pastor, WhatsApp number" inputMode="tel" defaultValue={values.pastorPhone ?? ""} error={e.pastor_phone} placeholder="0805 765 4321"
            hint="Gets one summary, half an hour after the day's last service." className="max-w-md" />
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" name="summary_enabled" defaultChecked={values.summaryEnabled} className="size-4 accent-[var(--brand)]" /> Send the pastor a summary after the last service
          </label>
        </>}
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </form>
      {reports && values.pastorPhone && <ConfirmAction action={sendSummaryTest} fields={{}} destructive={false} title="Send a test summary now?" confirmLabel="Send test"
        description={`The numbers of your last service day go to ${values.pastorPhone} on WhatsApp.`} trigger={<Button variant="ghost" size="sm">Send a test now</Button>} />}
    </div>
  );
}

export function HandoverForm({ enabled, minutes }: { enabled: boolean; minutes: number }) {
  const [state, action, pending] = useActionState(saveHandover, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
        <input type="checkbox" name="handover_enabled" defaultChecked={enabled} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>
          <span className="block font-medium text-ink">Parents tap their card at the gate</span>
          <span className="text-muted-foreground">
            Drop-off: the child taps, then the parent within 2 minutes. Pickup: the parent taps first, then the child, and staff confirm.
            Bus children always tap on their own. Give parents a card in Safe pickup → Add a parent.
          </span>
        </span>
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="late_pickup_minutes" label="Late pickup alert (minutes after closing)" type="number" min={0} max={240} inputMode="numeric"
          defaultValue={minutes} error={state.errors?.late_pickup_minutes} className="w-72" />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

type StaffSecurityValues = { staff_pin_required: boolean; staff_photo: boolean; staff_alerts: boolean; staff_from: string | null; staff_until: string | null };

/** Staff check-in security. Each switch works on its own. */
export function StaffSecurityForm({ values, staffWithoutPin }: { values: StaffSecurityValues; staffWithoutPin: number }) {
  const [state, action, pending] = useActionState(saveStaffSecurity, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  const box = (name: keyof StaffSecurityValues, title: string, body: React.ReactNode) => (
    <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
      <input type="checkbox" name={name} defaultChecked={!!values[name]} className="mt-0.5 size-4 accent-[var(--brand)]" />
      <span><span className="block font-medium text-ink">{title}</span><span className="text-muted-foreground">{body}</span></span>
    </label>
  );
  return (
    <form action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      {box("staff_pin_required", "Card + 4-digit PIN", <>After tapping, staff type their own PIN on the kiosk, so nobody can check in with someone else&apos;s card. 5 wrong tries lock that person for 15 minutes. Set each person&apos;s PIN on the Staff page.{staffWithoutPin > 0 && <strong className="mt-1 block font-medium text-amber-800">{staffWithoutPin} staff {staffWithoutPin === 1 ? "has" : "have"} no PIN yet: they can still check in, marked &ldquo;no PIN&rdquo;.</strong>}</>)}
      {box("staff_photo", "Photo at every check-in and check-out", "The kiosk's front camera takes a small photo, so you can see who really tapped. Photos are private to your school and deleted after 30 days.")}
      {box("staff_alerts", "Alerts", "A notice when staff check in late, leave before closing, get locked out by wrong PINs, or forget to check out.")}
      <div className="flex flex-wrap items-end gap-3">
        <Field name="staff_from" label="Staff may check in from" type="time" defaultValue={values.staff_from?.slice(0, 5) ?? ""} error={e.staff_from} className="w-48" />
        <Field name="staff_until" label="until" type="time" defaultValue={values.staff_until?.slice(0, 5) ?? ""} error={e.staff_until} className="w-48" />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">Leave the times empty for no limit. Staff can only ever check in on your school&apos;s registered kiosks.</p>
    </form>
  );
}

/** Offices: how long each reason for stepping out may take, and when the manager gets a note. */
export function StaffBreaksForm({ values }: { values: BreakSettings }) {
  const [state, action, pending] = useActionState(saveStaffBreaks, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {BREAK_REASONS.map((r) => (
          <Field key={r} name={`${r}_minutes`} label={`${BREAK_LABEL[r]} (minutes)`} type="number" min={5} max={480} inputMode="numeric" defaultValue={values[`${r}_minutes`]} error={e[`${r}_minutes`]} />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="note_after_minutes" label="Note after (minutes over)" type="number" min={0} max={240} inputMode="numeric" defaultValue={values.note_after_minutes} error={e.note_after_minutes} className="w-64" />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

/** Photo at every tap: how long the photos are kept, and whether the adult at pickup is snapped too. */
export function PhotoSnapForm({ days, adults }: { days: number; adults: boolean }) {
  const [state, action, pending] = useActionState(savePhotoSnap, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
        <input type="checkbox" name="snap_adults" defaultChecked={adults} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>
          <span className="block font-medium text-ink">Also snap the adult at pickup and drop-off</span>
          <span className="text-muted-foreground">The parent&apos;s message then shows exactly who collected their child.</span>
        </span>
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="retention_days" label="Keep tap photos for (days)" type="number" min={1} max={365} inputMode="numeric"
          defaultValue={days} error={state.errors?.retention_days} className="w-64" />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

export function WalletSettingsForm({ minNaira, maxNaira, dailyNaira, offlineNaira, refundMinutes, settlementWeekday }: { minNaira: number; maxNaira: number; dailyNaira: number; offlineNaira: number; refundMinutes: number; settlementWeekday: number }) {
  const [state, action, pending] = useActionState(saveWalletSettings, {});
  useActionFeedback(state);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <Field name="min_topup" label="Smallest top-up (₦)" type="number" min={100} inputMode="numeric"
          defaultValue={minNaira} error={state.errors?.min_topup} className="w-48" />
        <Field name="max_topup" label="Largest single top-up (₦)" type="number" min={100} inputMode="numeric"
          defaultValue={maxNaira} error={state.errors?.max_topup} className="w-48" />
        <Field name="daily_limit" label="Daily spend per child (₦)" type="number" min={0} inputMode="numeric"
          defaultValue={dailyNaira} error={state.errors?.daily_limit} className="w-48" />
        <Field name="offline_limit" label="Offline limit per child (₦)" type="number" min={0} inputMode="numeric"
          defaultValue={offlineNaira} error={state.errors?.offline_limit} className="w-48" />
        <Field name="refund_window" label="Till refunds allowed for (minutes)" type="number" min={0} inputMode="numeric"
          defaultValue={refundMinutes} error={state.errors?.refund_window} className="w-56" />
        <SelectField name="settlement_weekday" label="Weekly shop payouts on" defaultValue={String(settlementWeekday)} className="w-48">
          {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => <option key={d} value={i}>{d}</option>)}
        </SelectField>
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

/** The proprietor's morning briefing on WhatsApp. */
export function BriefingForm({ values, director }: { values: { enabled: boolean; sendTime: string; weekends: boolean; extraPhones: string[] }; director: string | null }) {
  const [state, action, pending] = useActionState(saveBriefing, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4" noValidate>
        <FormError state={state} />
        <label className="flex items-start gap-3 rounded-lg bg-muted/60 p-4 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={values.enabled} className="mt-0.5 size-4 accent-[var(--brand)]" />
          <span>
            <span className="block font-medium text-ink">Send the morning briefing</span>
            <span className="text-muted-foreground">
              Goes to the director&apos;s phone{director ? ` (${director})` : " (not set yet: add it in Lessons → Setup)"} and the numbers below.
            </span>
          </span>
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field name="send_time" label="Time" type="time" defaultValue={values.sendTime} error={e.send_time} hint="On school days, school time" />
          <Field name="phone_1" label="Also send to (optional)" inputMode="tel" defaultValue={values.extraPhones[0] ?? ""} error={e.phone_1} placeholder="0803 123 4567" />
          <Field name="phone_2" label="And to (optional)" inputMode="tel" defaultValue={values.extraPhones[1] ?? ""} error={e.phone_2} placeholder="0805 765 4321" />
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" name="weekends" defaultChecked={values.weekends} className="size-4 accent-[var(--brand)]" /> Send on Saturdays and Sundays too
        </label>
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </form>
      <ConfirmAction action={sendBriefingTest} fields={{}} destructive={false} title="Send a test briefing now?" confirmLabel="Send test"
        description="Today's numbers so far go to every number above. Tomorrow's briefing still goes at its usual time."
        trigger={<Button variant="ghost" size="sm">Send a test now</Button>} />
    </div>
  );
}
