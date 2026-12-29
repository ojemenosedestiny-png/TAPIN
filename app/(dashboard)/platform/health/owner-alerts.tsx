"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { saveOwnerAlerts, sendOwnerTest } from "./actions";

export type OwnerAlertSettings = { phone: string | null; enabled: boolean; daily_report: boolean };

/** Where kiosk alerts go: the owner's own WhatsApp, never the public TapIn number. */
export function OwnerAlertsForm({ settings }: { settings: OwnerAlertSettings }) {
  const [state, action, pending] = useActionState(saveOwnerAlerts, {});
  const [test, testAction, testing] = useActionState(sendOwnerTest, {});
  useActionFeedback(state);
  useActionFeedback(test);
  const local = settings.phone ? `0${settings.phone.slice(4)}` : "";
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-4" noValidate>
        <FormError state={state} />
        <Field name="phone" label="Your personal WhatsApp number" type="tel" defaultValue={local} placeholder="0803 123 4567" className="sm:max-w-sm"
          hint="Only you see this. It isn't the TapIn number on the website, and school admins can't read it." error={state.errors?.phone} />
        <div className="flex flex-col gap-2 text-sm text-ink sm:flex-row sm:gap-6">
          <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={settings.enabled} className="size-4 accent-[var(--brand)]" /> Send alerts as problems happen</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="daily_report" defaultChecked={settings.daily_report} className="size-4 accent-[var(--brand)]" /> Morning report at 7:45</label>
        </div>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
      </form>
      <form action={testAction}>
        <FormError state={test} />
        <Button type="submit" variant="outline" disabled={testing || !settings.phone}>{testing ? "Sending…" : "Send a test message"}</Button>
      </form>
    </div>
  );
}
