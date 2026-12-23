"use client";

import { useActionState, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Bus, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import type { TransportSettings, StaffOption, TransportStudent } from "@/lib/transport-server";
import { cn } from "@/lib/utils";
import {
  assignAction, moveStopAction, removeBusAction, removeRouteAction, removeStopAction, saveBusAction, saveRouteAction, saveSettingsAction, saveStopAction, unassignAction,
} from "./actions";

function useDialogAction(action: (prev: ActionState, fd: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  useActionFeedback(state, () => setOpen(false));
  return { open, setOpen, state, run, pending, e: state.errors ?? {} };
}

function Check({ name, label, hint, defaultChecked }: { name: string; label: string; hint?: string; defaultChecked?: boolean }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="mt-0.5 size-4 accent-[var(--brand)]" />
      <span><span className="font-medium text-ink">{label}</span>{hint && <span className="block text-muted-foreground">{hint}</span>}</span>
    </label>
  );
}

// ------------------------------------------------------------------ settings

export function SettingsForm({ s }: { s: TransportSettings }) {
  const [state, run, pending] = useActionState(saveSettingsAction, {});
  useActionFeedback(state);
  return (
    <form action={run} className="space-y-4">
      <FormError state={state} />
      <Check name="left_alert" label="Left school" hint="Going home: when a child taps on the bus. A child who also taps out at the gate gets one message." defaultChecked={s.left_alert} />
      <Check name="home_alert" label="Got off at their stop" hint="Going home: when a child taps off the bus." defaultChecked={s.home_alert} />
      <Check name="board_alert" label="Got on the bus in the morning" hint="To school: when a child taps on at their stop. Off unless you want it." defaultChecked={s.board_alert} />
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save messages"}</Button>
    </form>
  );
}

// ------------------------------------------------------------------ buses

type BusValues = { id: string; name: string; plate: string | null; seats: number | null; driver: StaffOption | null; escort: StaffOption | null };

export function BusDialog({ bus, staff }: { bus?: BusValues; staff: StaffOption[] }) {
  const d = useDialogAction(saveBusAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        {bus ? <Button variant="outline" size="sm"><Pencil className="size-4" aria-hidden /> Edit</Button> : <Button><Plus className="size-4" aria-hidden /> Add bus</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{bus ? `Edit ${bus.name}` : "Add a bus"}</DialogTitle>
            <DialogDescription>The driver and escort start trips on the bus reader with their staff cards.</DialogDescription>
          </DialogHeader>
          {bus && <input type="hidden" name="id" value={bus.id} />}
          <FormError state={d.state} />
          <Field name="name" label="Name" placeholder="Bus 1" defaultValue={bus?.name} error={d.e.name} required />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field name="plate" label="Plate number (optional)" placeholder="LSD 123 XY" defaultValue={bus?.plate ?? ""} error={d.e.plate} />
            <Field name="seats" label="Seats (optional)" inputMode="numeric" defaultValue={bus?.seats ?? ""} error={d.e.seats} />
          </div>
          <SelectField name="driver_staff_id" label="Driver" defaultValue={bus?.driver?.id ?? ""} error={d.e.driver_staff_id}>
            <option value="">Not set</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <SelectField name="escort_staff_id" label="Bus escort" defaultValue={bus?.escort?.id ?? ""} error={d.e.escort_staff_id}>
            <option value="">Not set</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          {staff.length === 0 && <p className="text-sm text-muted-foreground">Add the driver and escort on the Staff page first.</p>}
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : bus ? "Save" : "Add bus"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A small confirm-and-remove button. */
export function RemoveButton({ id, label, question, body, action }: { id: string; label: string; question: string; body: string; action: (prev: ActionState, fd: FormData) => Promise<ActionState> }) {
  const d = useDialogAction(action);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="sm" className="text-muted-foreground hover:text-red-700"><Trash2 className="size-4" aria-hidden /> {label}</Button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader><DialogTitle>{question}</DialogTitle><DialogDescription>{body}</DialogDescription></DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => d.setOpen(false)}>Keep it</Button>
            <Button type="submit" variant="destructive" disabled={d.pending}>{d.pending ? "Removing…" : label}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export const RemoveBus = ({ id, name }: { id: string; name: string }) => (
  <RemoveButton id={id} label="Remove" question={`Remove ${name}?`} action={removeBusAction}
    body="Its routes and children stay; give the routes another bus. Its bus reader stops working. Past trips are kept." />
);

// ------------------------------------------------------------------ routes and stops

export function RouteDialog({ route, buses }: { route?: { id: string; name: string; bus: { id: string } | null }; buses: { id: string; name: string }[] }) {
  const d = useDialogAction(saveRouteAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        {route ? <Button variant="outline" size="sm"><Pencil className="size-4" aria-hidden /> Edit</Button> : <Button variant="outline"><Plus className="size-4" aria-hidden /> Add route</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{route ? `Edit ${route.name}` : "Add a route"}</DialogTitle>
            <DialogDescription>A route is the way one bus goes, with its stops in order.</DialogDescription>
          </DialogHeader>
          {route && <input type="hidden" name="id" value={route.id} />}
          <FormError state={d.state} />
          <Field name="name" label="Name" placeholder="Lekki – Ajah" defaultValue={route?.name} error={d.e.name} required />
          <SelectField name="bus_id" label="Bus" defaultValue={route?.bus?.id ?? ""} error={d.e.bus_id}>
            <option value="">No bus yet</option>
            {buses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </SelectField>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : route ? "Save" : "Add route"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export const RemoveRoute = ({ id, name, count }: { id: string; name: string; count: number }) => (
  <RemoveButton id={id} label="Remove" question={`Remove ${name}?`} action={removeRouteAction}
    body={count ? `${count} ${count === 1 ? "child comes" : "children come"} off the bus list. Past trips are kept.` : "Past trips are kept."} />
);

type StopValues = { id: string; name: string; morning_time: string | null; afternoon_time: string | null };

export function StopDialog({ routeId, stop }: { routeId: string; stop?: StopValues }) {
  const d = useDialogAction(saveStopAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild>
        {stop
          ? <button type="button" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-ink" aria-label={`Edit ${stop.name}`}><Pencil className="size-3.5" aria-hidden /></button>
          : <Button variant="ghost" size="sm"><Plus className="size-4" aria-hidden /> Add stop</Button>}
      </DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{stop ? `Edit ${stop.name}` : "Add a stop"}</DialogTitle>
            <DialogDescription>Parents see the stop and its times on their child&apos;s page. New stops go at the end; move them with the arrows.</DialogDescription>
          </DialogHeader>
          <input type="hidden" name="route_id" value={routeId} />
          {stop && <input type="hidden" name="id" value={stop.id} />}
          <FormError state={d.state} />
          <Field name="name" label="Stop" placeholder="Admiralty Way, by the filling station" defaultValue={stop?.name} error={d.e.name} required />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field name="morning_time" label="Morning pick-up (optional)" type="time" defaultValue={stop?.morning_time ?? ""} error={d.e.morning_time} />
            <Field name="afternoon_time" label="Afternoon drop-off (optional)" type="time" defaultValue={stop?.afternoon_time ?? ""} error={d.e.afternoon_time} />
          </div>
          <DialogFooter><Button type="submit" disabled={d.pending}>{d.pending ? "Saving…" : stop ? "Save" : "Add stop"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StopTools({ stop, first, last }: { stop: StopValues & { children: number }; routeId: string; first: boolean; last: boolean }) {
  const btn = "grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-ink disabled:opacity-30";
  return (
    <span className="flex shrink-0 items-center">
      <form action={moveStopAction}><input type="hidden" name="id" value={stop.id} /><input type="hidden" name="dir" value="up" /><button type="submit" className={btn} disabled={first} aria-label={`Move ${stop.name} earlier`}><ArrowUp className="size-3.5" aria-hidden /></button></form>
      <form action={moveStopAction}><input type="hidden" name="id" value={stop.id} /><input type="hidden" name="dir" value="down" /><button type="submit" className={btn} disabled={last} aria-label={`Move ${stop.name} later`}><ArrowDown className="size-3.5" aria-hidden /></button></form>
    </span>
  );
}

export const RemoveStop = ({ id, name, count }: { id: string; name: string; count: number }) => {
  const d = useDialogAction(removeStopAction);
  return (
    <Dialog open={d.open} onOpenChange={d.setOpen}>
      <DialogTrigger asChild><button type="button" className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-red-700" aria-label={`Remove ${name}`}><Trash2 className="size-3.5" aria-hidden /></button></DialogTrigger>
      <DialogContent>
        <form action={d.run} className="space-y-4">
          <DialogHeader><DialogTitle>Remove {name}?</DialogTitle><DialogDescription>{count ? `${count} ${count === 1 ? "child uses" : "children use"} this stop. They stay on the route without a stop.` : "Nobody uses this stop."}</DialogDescription></DialogHeader>
          <input type="hidden" name="id" value={id} />
          <FormError state={d.state} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => d.setOpen(false)}>Keep it</Button>
            <Button type="submit" variant="destructive" disabled={d.pending}>{d.pending ? "Removing…" : "Remove"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

// ------------------------------------------------------------------ children per bus

type RouteOption = { id: string; name: string; bus: { name: string } | null; stops: { id: string; name: string }[] };

export function ChildrenPicker({ students, routes }: { students: TransportStudent[]; routes: RouteOption[] }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [routeId, setRouteId] = useState(routes[0]?.id ?? "");
  const [assignState, assign, assigning] = useActionState(assignAction, {});
  const [removeState, remove, removing] = useActionState(unassignAction, {});
  useActionFeedback(assignState, () => setPicked(new Set()));
  useActionFeedback(removeState, () => setPicked(new Set()));
  const route = useMemo(() => routes.find((r) => r.id === routeId), [routes, routeId]);
  const all = students.length > 0 && students.every((s) => picked.has(s.id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const hidden = [...picked].map((id) => <input key={id} type="hidden" name="student" value={id} />);

  return (
    <div className="space-y-4">
      <div className="surface overflow-hidden rounded-xl">
        <label className="flex items-center gap-3 border-b border-border bg-muted/40 px-4 py-2.5 text-sm font-medium text-ink">
          <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={all} onChange={() => setPicked(all ? new Set() : new Set(students.map((s) => s.id)))} aria-label="Choose everyone shown" />
          {students.length} {students.length === 1 ? "child" : "children"}{picked.size ? ` · ${picked.size} chosen` : ""}
        </label>
        {students.length === 0 ? <p className="px-4 py-6 text-sm text-muted-foreground">No children match.</p> : (
          <ul className="divide-y divide-border">
            {students.map((s) => (
              <li key={s.id}>
                <label className={cn("flex cursor-pointer items-center gap-3 px-4 py-3 hover:bg-muted/40", picked.has(s.id) && "bg-brand-light/60")}>
                  <input type="checkbox" className="size-4 shrink-0 accent-[var(--brand)]" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{s.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">{s.className ?? "No class"}{s.transport === "bus" && !s.route ? " · marked School bus, no route yet" : ""}</span>
                  </span>
                  {s.route ? (
                    <span className="shrink-0 text-right text-sm">
                      <span className="flex items-center justify-end gap-1.5 font-medium text-ink"><Bus className="size-3.5 text-brand" aria-hidden />{s.bus ?? "No bus"}</span>
                      <span className="flex items-center justify-end gap-1 text-muted-foreground"><MapPin className="size-3" aria-hidden />{s.stop?.name ?? s.route.name}</span>
                    </span>
                  ) : <span className="shrink-0 text-sm text-muted-foreground">Not on a bus</span>}
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="sticky bottom-3 z-10 rounded-xl border border-border bg-card/95 p-4 shadow-lg backdrop-blur">
        {routes.length === 0 ? <p className="text-sm text-muted-foreground">Add a route with its stops in Set-up first.</p> : (
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <form action={assign} className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-end">
              {hidden}
              <SelectField name="route_id" label="Route" value={routeId} onChange={(e) => setRouteId(e.target.value)} error={assignState.errors?.route_id} className="sm:w-56">
                {routes.map((r) => <option key={r.id} value={r.id}>{r.name}{r.bus ? ` (${r.bus.name})` : " (no bus)"}</option>)}
              </SelectField>
              <SelectField key={routeId} name="stop_id" label="Stop" defaultValue="" className="sm:w-56">
                <option value="">{route?.stops.length ? "Choose later" : "No stops yet"}</option>
                {route?.stops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </SelectField>
              <Button type="submit" disabled={!picked.size || assigning}>{assigning ? "Saving…" : `Place ${picked.size || ""} on the bus`.replace("  ", " ")}</Button>
            </form>
            <form action={remove}>
              {hidden}
              <Button type="submit" variant="outline" disabled={!picked.size || removing}>{removing ? "Saving…" : "Take off the bus"}</Button>
            </form>
          </div>
        )}
        <div className="mt-2 space-y-2 empty:hidden"><FormError state={assignState} /><FormError state={removeState} /></div>
      </div>
    </div>
  );
}
