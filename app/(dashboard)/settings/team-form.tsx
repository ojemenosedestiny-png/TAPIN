"use client";

import { useActionState, useRef } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { jobParts, jobsFor, mayManageRole, roleLabel, type Job, type OrgKind, type Role } from "@/lib/auth/roles";
import { InvitePanel } from "@/components/forms/invite-panel";
import { createTeamLogin, type TeamState } from "./actions";

const NOTE: Partial<Record<Job, string>> = {
  nurse: " (sick bay only)",
  accountant: " (fees and tuck shop money)",
  cashier: " (tuck shop only)",
  transport: " (safe pickup, view only)",
  principal: " (runs the school, as a school admin)",
  head_of_department: " (as a teacher)",
};

/** The jobs this person may give at this kind of place. Only a Director sees Director. */
export function TeamRoles({ kind, actor }: { kind: OrgKind; actor: Role }) {
  return jobsFor(kind).filter((j) => mayManageRole(actor, jobParts(j).role)).map((j) => {
    const { role, title } = jobParts(j);
    return <option key={j} value={j}>{roleLabel(role, kind, title)}{kind === "church" && j === "teacher" ? " (their own rooms only)" : NOTE[j]}</option>;
  });
}

export function TeamForm({ kind = "school", actor }: { kind?: OrgKind; actor: Role }) {
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<TeamState, FormData>(createTeamLogin, {});
  useActionFeedback(state, () => ref.current?.reset());
  const e = state.errors ?? {};
  return (
    <form ref={ref} action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="name" label="Full name" error={e.name} required />
        <Field name="email" label="Email" type="email" autoComplete="off" error={e.email} required />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field name="phone" label="WhatsApp number" type="tel" autoComplete="off" placeholder="0803 123 4567" error={e.phone}
          hint="Their personal link goes here. They choose their own password." />
        {kind === "organisation" ? (
          <div className="space-y-1.5">
            <input type="hidden" name="role" value="school_admin" />
            <p className="text-sm font-medium text-ink">Role</p>
            <p className="flex h-9 items-center text-sm text-muted-foreground">Admin: sees and manages everything</p>
          </div>
        ) : (
          <SelectField name="role" label="Role" defaultValue="teacher" error={e.role}>
            <TeamRoles kind={kind} actor={actor} />
          </SelectField>
        )}
      </div>
      <Button type="submit" disabled={pending}><UserPlus className="size-4" /> {pending ? "Adding…" : "Add and send link"}</Button>
      {state.invite && <InvitePanel invite={state.invite} />}
    </form>
  );
}
