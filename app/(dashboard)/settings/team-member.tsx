"use client";

import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback } from "@/components/forms/field";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { jobOf, mayManageRole, roleLabel, type OrgKind, type Role, type Title } from "@/lib/auth/roles";
import { TeamRoles } from "./team-form";
import { removeTeamMember, updateTeamMember } from "./actions";

type Member = { id: string; name: string; email: string; role: Role; title: Title | null; staff_id: string | null };

/** Edit name/role and remove a dashboard login (one entry per role). You can edit your own name but not remove yourself. */
export function TeamMemberActions({ member, isSelf, staff, kind, actor }: { actor: Role; member: Member; isSelf: boolean; staff: { id: string; name: string }[]; kind: OrgKind }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(updateTeamMember, {});
  useActionFeedback(state, () => setOpen(false));
  const e = state.errors ?? {};
  if (!mayManageRole(actor, member.role)) return null; // only a Director changes a Director
  return (
    <div className="flex items-center gap-1">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Edit ${member.name}`}><Pencil className="size-4" aria-hidden /></Button>
        </DialogTrigger>
        <DialogContent>
          <form action={action} className="space-y-4" noValidate>
            <DialogHeader>
              <DialogTitle>Edit {member.name}</DialogTitle>
              <DialogDescription>{member.email} · the email can&apos;t be changed here.</DialogDescription>
            </DialogHeader>
            <input type="hidden" name="id" value={member.id} />
            <input type="hidden" name="current_role" value={member.role} />
            <FormError state={state} />
            <Field name="name" label="Full name" defaultValue={member.name} error={e.name} required />
            <SelectField name="role" label="Role" defaultValue={jobOf(member.role, member.title)} error={e.role} disabled={isSelf}>
              {isSelf ? <option value={jobOf(member.role, member.title)}>{roleLabel(member.role, kind, member.title)}</option> : <TeamRoles kind={kind} actor={actor} />}
            </SelectField>
            {isSelf && <input type="hidden" name="role" value={jobOf(member.role, member.title)} />}
            <SelectField name="staff_id" id={`staff-${member.id}-${member.role}`} label="Staff profile" defaultValue={member.staff_id ?? ""} error={e.staff_id}>
              <option value="">Not linked</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
            {kind === "school" && <p className="-mt-2 text-xs text-muted-foreground">Linked teachers see their own monthly report under My report.</p>}
            <DialogFooter><Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {!isSelf && (
        <ConfirmDelete action={removeTeamMember} id={`${member.id}:${member.role}`} label={`Remove ${member.name}`} variant="ghost" title={`Remove ${member.name} as ${roleLabel(member.role, kind, member.title)}?`}
          body={<p>{member.name} loses this role. If it is their only one, they won&apos;t be able to sign in any more. Attendance records aren&apos;t affected, and you can add them again later.</p>} />
      )}
    </div>
  );
}
