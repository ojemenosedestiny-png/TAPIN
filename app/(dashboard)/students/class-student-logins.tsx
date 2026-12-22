"use client";

import { useActionState, useState } from "react";
import { KeyRound, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FormError } from "@/components/forms/field";
import { sendClassStudentLinks, type ClassStudentLinksState } from "./link-actions";

/**
 * "Student logins" for one class: asks first (it messages real parents), then sends each set-password link to the
 * child's first parent on WhatsApp, or lists the links to send by hand when the template isn't approved yet.
 */
export function ClassStudentLogins({ classId }: { classId: string }) {
  const [open, setOpen] = useState(false);
  const [res, action, pending] = useActionState<ClassStudentLinksState, FormData>(sendClassStudentLinks, {});
  const invites = res.invites ?? [];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm"><KeyRound className="size-4" aria-hidden /> Student logins</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send student login links?</DialogTitle>
          <DialogDescription>
            Each student without a login gets a set-password link, sent to their first parent on WhatsApp. Students who already have a login or a link waiting are skipped. Links work once and last 7 days.
          </DialogDescription>
        </DialogHeader>
        {res.ok && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{res.ok}</p>}
        <FormError state={res} />
        {invites.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">WhatsApp can&apos;t send these automatically yet. Send each one from your WhatsApp now: they aren&apos;t shown again.</p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {invites.map((i) => (
                <li key={i.link} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 text-sm"><span className="font-medium text-ink">{i.child}</span><span className="text-muted-foreground"> · to {i.name}</span></span>
                  <Button asChild size="sm" variant="outline">
                    <a href={`https://wa.me/${i.phone.replace(/\D/g, "")}?text=${encodeURIComponent(i.message)}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" aria-hidden /> Send</a>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter>
          {res.ok || invites.length ? (
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Done</Button>
          ) : (
            <form action={action}>
              <input type="hidden" name="class_id" value={classId} />
              <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send links"}</Button>
            </form>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
