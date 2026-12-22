"use client";

import { useActionState, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { HEAD_TITLES, type GradeBand, type ResultPart, type ResultSettings } from "@/lib/results";
import { saveSettingsAction } from "../actions";
import { cn } from "@/lib/utils";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

export function SettingsForm({ initial }: { initial: ResultSettings }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveSettingsAction, {});
  useActionFeedback(state);
  const [parts, setParts] = useState<(Omit<ResultPart, "max"> & { max: string })[]>(initial.parts.map((p) => ({ ...p, max: String(p.max) })));
  const [grades, setGrades] = useState<(Omit<GradeBand, "min"> & { min: string })[]>(initial.grades.map((g) => ({ ...g, min: String(g.min) })));
  const [traitsOn, setTraitsOn] = useState(initial.traitsOn);
  const e = state.errors ?? {};
  const sum = parts.reduce((s, p) => s + (Number(p.max) || 0), 0);

  return (
    <form action={action} className="space-y-6">
      <FormError state={state} />
      <input type="hidden" name="parts" value={JSON.stringify(parts.map((p) => ({ key: p.key, name: p.name, max: Number(p.max) })))} />
      <input type="hidden" name="grades" value={JSON.stringify(grades.map((g) => ({ min: Number(g.min), grade: g.grade, remark: g.remark })))} />

      <section className="surface space-y-4 rounded-xl p-5">
        <div>
          <h2 className="font-heading text-lg font-semibold text-ink">Score parts</h2>
          <p className="text-sm text-muted-foreground">How each subject&apos;s 100 marks are split, for example two tests and an exam. New score sheets use these; sheets with scores keep theirs.</p>
        </div>
        <div className="space-y-2">
          {parts.map((p, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                {i === 0 && <Label htmlFor={`pn${i}`}>Name</Label>}
                <Input id={`pn${i}`} value={p.name} maxLength={20} aria-label="Part name" onChange={(ev) => setParts(parts.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)))} />
              </div>
              <div className="w-24 space-y-1">
                {i === 0 && <Label htmlFor={`pm${i}`}>Marks</Label>}
                <Input id={`pm${i}`} value={p.max} inputMode="numeric" aria-label="Marks" onChange={(ev) => setParts(parts.map((x, j) => (j === i ? { ...x, max: ev.target.value.replace(/\D/g, "").slice(0, 3) } : x)))} />
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${p.name || "part"}`} disabled={parts.length < 2} onClick={() => setParts(parts.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="outline" size="sm" disabled={parts.length >= 6} onClick={() => setParts([...parts, { key: "", name: "", max: "" }])}>
            <Plus className="size-4" aria-hidden /> Add a part
          </Button>
          <p className={cn("text-sm font-medium tabular-nums", sum === 100 ? "text-emerald-700" : "text-red-700")}>Total: {sum} of 100</p>
        </div>
        {e.parts && <p className="text-sm text-red-700">{e.parts}</p>}
      </section>

      <section className="surface space-y-4 rounded-xl p-5">
        <div>
          <h2 className="font-heading text-lg font-semibold text-ink">Grades</h2>
          <p className="text-sm text-muted-foreground">From the highest grade down. A subject total of at least the score shown gets that grade.</p>
        </div>
        <div className="space-y-2">
          {grades.map((g, i) => (
            <div key={i} className="grid grid-cols-[5rem_4.5rem_1fr_auto] items-end gap-2">
              <div className="space-y-1">
                {i === 0 && <Label htmlFor={`gm${i}`}>From</Label>}
                <Input id={`gm${i}`} value={g.min} inputMode="numeric" aria-label="From score" onChange={(ev) => setGrades(grades.map((x, j) => (j === i ? { ...x, min: ev.target.value.replace(/\D/g, "").slice(0, 3) } : x)))} />
              </div>
              <div className="space-y-1">
                {i === 0 && <Label htmlFor={`gg${i}`}>Grade</Label>}
                <Input id={`gg${i}`} value={g.grade} maxLength={3} aria-label="Grade" onChange={(ev) => setGrades(grades.map((x, j) => (j === i ? { ...x, grade: ev.target.value } : x)))} />
              </div>
              <div className="space-y-1">
                {i === 0 && <Label htmlFor={`gr${i}`}>Remark</Label>}
                <Input id={`gr${i}`} value={g.remark} maxLength={30} aria-label="Remark" onChange={(ev) => setGrades(grades.map((x, j) => (j === i ? { ...x, remark: ev.target.value } : x)))} />
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove grade ${g.grade}`} disabled={grades.length < 3} onClick={() => setGrades(grades.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={grades.length >= 12} onClick={() => setGrades([...grades, { min: "0", grade: "", remark: "" }])}>
          <Plus className="size-4" aria-hidden /> Add a grade
        </Button>
        {e.grades && <p className="text-sm text-red-700">{e.grades}</p>}
      </section>

      <section className="surface space-y-4 rounded-xl p-5">
        <h2 className="font-heading text-lg font-semibold text-ink">Report card</h2>
        <SelectField name="head_title" label="The head's comment is signed as" defaultValue={initial.headTitle} error={e.head_title} className="max-w-xs">
          {HEAD_TITLES.map((t) => <option key={t} value={t}>{t}</option>)}
        </SelectField>
        <Check name="show_position" label="Show each student's position in class" hint="For example 3rd of 28, from their average across subjects." defaultChecked={initial.showPosition} />
        <Check name="hold_for_fees" label="Hold results back while fees are owed" hint="Parents and students with a bill not fully paid see “Please see the school office” instead of the report card." defaultChecked={initial.holdForFees} />
        <Check name="traits_on" label="Rate behaviour and skills (1 to 5)" hint="The class teacher rates each student; the ratings print on the card." checked={traitsOn} onChange={setTraitsOn} />
        <div className={cn("space-y-1.5", !traitsOn && "hidden")}>
          <Label htmlFor="traits">Ratings, one per line</Label>
          <textarea id="traits" name="traits" rows={6} className={textarea} defaultValue={initial.traits.join("\n")} />
          {e.traits && <p className="text-sm text-red-700">{e.traits}</p>}
        </div>
        {!traitsOn && <input type="hidden" name="traits" value={initial.traits.join("\n")} />}
      </section>

      <Button type="submit" disabled={pending || sum !== 100}>{pending ? "Saving…" : "Save settings"}</Button>
    </form>
  );
}

function Check({ name, label, hint, defaultChecked, checked, onChange }: { name: string; label: string; hint: string; defaultChecked?: boolean; checked?: boolean; onChange?: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" name={name} className="mt-1 size-4 accent-[var(--brand)]" defaultChecked={defaultChecked} checked={checked} onChange={onChange ? (e) => onChange(e.target.checked) : undefined} />
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="block text-sm text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}
