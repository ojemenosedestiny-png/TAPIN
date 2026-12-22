"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, type ActionState } from "@/components/forms/field";
import { InvitePanel } from "@/components/forms/invite-panel";
import { StatusPill } from "@/components/dashboard/status-pill";
import type { FamilyLinkState as LinkState } from "@/lib/family-invites";
import { resetStudentPassword, sendClassParentLinks, sendParentLink, sendStudentLink, type FamilyLinkState } from "./link-actions";

const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Lagos" }).format(new Date(iso));

/** Has this parent or student signed in, or is their link waiting or out of date? */
export function FamilyStatus({ state, who }: { state: LinkState | undefined; who: "parent" | "student" }) {
  if (!state) return null;
  if (state.state === "active") return <StatusPill tone="green">{state.lastSignIn ? `Signed in ${day(state.lastSignIn)}` : "Account set up"}</StatusPill>;
  if (state.state === "ready") return <StatusPill tone="green">Password set</StatusPill>;
  if (state.state === "invited") return <StatusPill tone="amber">Link sent{state.expires ? `, until ${day(state.expires)}` : ""}</StatusPill>;
  if (state.state === "expired") return <StatusPill tone="red">Link expired</StatusPill>;
  return <StatusPill tone="slate">{who === "parent" ? "Not signed in yet" : "No login yet"}</StatusPill>;
}

/** "Send link" next to a parent on the student's page. */
export function ParentLinkButton({ studentId, guardianId, state }: { studentId: string; guardianId: string; state: LinkState | undefined }) {
  const [res, action, pending] = useActionState<FamilyLinkState, FormData>(sendParentLink, {});
  const label = state?.state === "invited" || state?.state === "expired" ? "New link" : "Send link";
  return (
    <div className="contents">
      <form action={action}>
        <input type="hidden" name="student_id" value={studentId} />
        <input type="hidden" name="guardian_id" value={guardianId} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Sending…" : label}</Button>
      </form>
      {(res.ok || res.errors?._form) && (
        <div className="basis-full space-y-2">
          {res.ok && !res.invite && <p role="status" className="text-sm text-ink">{res.ok}</p>}
          <FormError state={res} />
          {res.invite && <InvitePanel invite={res.invite} note="It opens their parent sign-in; a WhatsApp code to their number proves it's them." />}
        </div>
      )}
    </div>
  );
}

/** The student's own login: send the set-up link to a parent, or set a password now (teachers: own classes only). */
export function StudentLogin({ studentId, firstName, admissionNo, guardians, state }: {
  studentId: string; firstName: string; admissionNo: string; guardians: { id: string; name: string }[]; state: LinkState;
}) {
  const [mode, setMode] = useState<"none" | "password">("none");
  const [sent, send, sending] = useActionState<FamilyLinkState, FormData>(sendStudentLink, {});
  const [saved, save, saving] = useActionState<ActionState, FormData>(resetStudentPassword, {});
  return (
    <div className="space-y-4 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{firstName} signs in with admission number <span className="font-medium tabular-nums text-ink">{admissionNo}</span> and a password.</p>
        <FamilyStatus state={state} who="student" />
      </div>
      {guardians.length > 0 ? (
        <form action={send} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="student_id" value={studentId} />
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-ink">Send the set-up link to</span>
            <select name="guardian_id" className="h-9 rounded-lg border border-input bg-card px-3 text-sm" defaultValue={guardians[0]!.id}>
              {guardians.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <Button type="submit" variant="outline" size="sm" className="h-9" disabled={sending}>{sending ? "Sending…" : "Send link"}</Button>
        </form>
      ) : <p className="text-sm text-muted-foreground">Add a parent first to send them {firstName}&apos;s set-up link, or set a password below.</p>}
      {sent.ok && !sent.invite && <p role="status" className="text-sm text-ink">{sent.ok}</p>}
      <FormError state={sent} />
      {sent.invite && <InvitePanel invite={sent.invite} note={`They choose ${firstName}'s password with it, together.`} />}

      {saved.ok ? <p role="status" className="text-sm text-ink">{saved.ok}</p> : mode === "none" ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => setMode("password")}>{state.state === "active" || state.state === "ready" ? "Reset password" : "Set a password now"}</Button>
      ) : (
        <form action={save} className="space-y-3" noValidate>
          <FormError state={saved} />
          <input type="hidden" name="student_id" value={studentId} />
          <Field name="password" label={`New password for ${firstName}`} type="text" autoComplete="off" error={saved.errors?.password} hint="At least 6 characters. Tell them in person." required />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save password"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode("none")}>Cancel</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** On the students list, for one class: send every parent who isn't signed in their link. */
export function ClassParentLinks({ classId, className }: { classId: string; className: string }) {
  const [res, action, pending] = useActionState<ActionState, FormData>(sendClassParentLinks, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="class_id" value={classId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? "Sending…" : `Send parent links: ${className}`}</Button>
      {res.ok && <p role="status" className="text-sm text-ink">{res.ok}</p>}
      <FormError state={res} />
    </form>
  );
}
