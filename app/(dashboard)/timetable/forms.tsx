"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, selectClass, useActionFeedback, type ActionState } from "@/components/forms/field";
import { DAYS } from "@/lib/lesson-loop";
import { copyLastWeek, copyMondayPeriods, saveClassroom, savePeriod, saveSlot } from "./actions";

type Opt = { id: string; name: string };

const done = (r: ActionState, router: ReturnType<typeof useRouter>) => {
  if (r.ok) { toast.success(r.ok); router.refresh(); } else toast.error(r.errors?._form ?? "Could not save. Please try again.");
};

// ------------------------------------------------------------------ periods

export function PeriodForm({ period, day = 1 }: { period?: { id: string; day: number; name: string; starts_at: string; ends_at: string; kind: string }; day?: number }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(savePeriod, {});
  useActionFeedback(state, () => { if (!period) ref.current?.reset(); router.refresh(); });
  const e = state.errors ?? {};
  const k = period?.id ?? "new";
  return (
    <form ref={ref} action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      {period && <input type="hidden" name="id" value={period.id} />}
      <div className="grid grid-cols-2 gap-3">
        <SelectField id={`day-${k}`} name="day" label="Day" defaultValue={String(period?.day ?? day)} error={e.day}>
          {DAYS.map((d) => <option key={d.day} value={d.day}>{d.name}</option>)}
        </SelectField>
        <SelectField id={`kind-${k}`} name="kind" label="Kind" defaultValue={period?.kind ?? "lesson"}>
          <option value="lesson">Lesson</option>
          <option value="break">Break</option>
        </SelectField>
      </div>
      <Field id={`name-${k}`} name="name" label="Name" placeholder="Period 1" defaultValue={period?.name} error={e.name} />
      <div className="grid grid-cols-2 gap-3">
        <Field id={`starts-${k}`} name="starts_at" label="Starts" type="time" defaultValue={period?.starts_at.slice(0, 5)} error={e.starts_at} />
        <Field id={`ends-${k}`} name="ends_at" label="Ends" type="time" defaultValue={period?.ends_at.slice(0, 5)} error={e.ends_at} />
      </div>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Saving…" : period ? "Save period" : "Add period"}</Button>
    </form>
  );
}

export function CopyMondayButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => start(async () => done(await copyMondayPeriods(), router))}>
      <Copy className="size-4" /> {pending ? "Copying…" : "Copy Monday to Tue–Fri"}
    </Button>
  );
}

// ------------------------------------------------------------------ the week

export function CopyWeekButton({ week }: { week: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => start(async () => done(await copyLastWeek(week), router))}>
      <Copy className="size-4" /> {pending ? "Copying…" : "Copy last week"}
    </Button>
  );
}

/** One period of one class: subject (or a free period), teacher and room. Saves as soon as something changes. */
export function SlotCell({ week, classId, periodId, label, slot, subjects, staff, rooms }: {
  week: string; classId: string; periodId: string; label: string;
  slot: { subject_id: string | null; staff_id: string | null; classroom_id: string | null } | null;
  subjects: Opt[]; staff: Opt[]; rooms: Opt[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [subject, setSubject] = useState(slot ? slot.subject_id ?? "free" : "");
  const [teacher, setTeacher] = useState(slot?.staff_id ?? "");
  const [room, setRoom] = useState(slot?.classroom_id ?? "");
  const save = (next: { subject?: string; teacher?: string; room?: string }) => {
    const v = { subject, teacher, room, ...next };
    if (next.subject !== undefined && next.subject !== subject) v.teacher = next.teacher ?? "";
    setSubject(v.subject); setTeacher(v.subject && v.subject !== "free" ? v.teacher : ""); setRoom(v.room);
    start(async () => {
      const r = await saveSlot({ week, class_id: classId, period_id: periodId, subject: v.subject, staff_id: v.subject && v.subject !== "free" ? v.teacher || null : null, classroom_id: v.room || null });
      if (r.ok) router.refresh(); else toast.error(r.errors?._form ?? "Could not save. Please try again.");
    });
  };
  const teaching = subject !== "" && subject !== "free";
  return (
    <div className={`space-y-1.5 ${pending ? "opacity-60" : ""}`} aria-busy={pending}>
      <select aria-label={`${label}: subject`} className={selectClass} value={subject} onChange={(e) => save({ subject: e.target.value })}>
        <option value="">Not set</option>
        <option value="free">Free period</option>
        {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {teaching && (
        <select aria-label={`${label}: teacher`} className={selectClass} value={teacher} onChange={(e) => save({ teacher: e.target.value })}>
          <option value="">Usual teacher</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
      {teaching && rooms.length > 0 && (
        <select aria-label={`${label}: room`} className={selectClass} value={room} onChange={(e) => save({ room: e.target.value })}>
          <option value="">Home room</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ classrooms

export function ClassroomForm({ room, classes }: { room?: { id: string; name: string; class_id: string | null }; classes: Opt[] }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(saveClassroom, {});
  useActionFeedback(state, () => { if (!room) ref.current?.reset(); router.refresh(); });
  const e = state.errors ?? {};
  const k = room?.id ?? "new";
  return (
    <form ref={ref} action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      {room && <input type="hidden" name="id" value={room.id} />}
      <Field id={`room-${k}`} name="name" label="Room name" placeholder="JSS 1A room" defaultValue={room?.name} error={e.name} />
      <SelectField id={`home-${k}`} name="class_id" label="Whose home room? (optional)" defaultValue={room?.class_id ?? ""} error={e.class_id}>
        <option value="">No class (lab, library, hall)</option>
        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </SelectField>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Saving…" : room ? "Save room" : "Add room"}</Button>
    </form>
  );
}
