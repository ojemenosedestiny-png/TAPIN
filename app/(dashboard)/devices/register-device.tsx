"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Plus, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, SelectField } from "@/components/forms/field";

/** Registers a kiosk, till or class reader and shows its secret token exactly once. */
export function RegisterDevice({ vendors = [], classes = [], studentLaptops = false, classrooms = [], buses = [] }: {
  vendors?: { id: string; name: string }[]; classes?: { id: string; name: string }[]; studentLaptops?: boolean;
  /** The school's classrooms, when it has the lesson loop: boards go in one, and a reader may. */
  classrooms?: { id: string; name: string }[];
  /** The school's buses, when it has transport: a bus reader rides on one. */
  buses?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  // "" a gate kiosk, "v:<id>" a till for that shop, "c:<id>" a class reader for that class, "room" a shared-room reader.
  const [role, setRole] = useState("");
  const [kind, setKind] = useState<"gate" | "till" | "reader" | "laptop" | "board" | "bus">("gate");
  const [room, setRoom] = useState("");
  const [boardRoom, setBoardRoom] = useState<string | null>(null);
  const vendorId = role.startsWith("v:") ? role.slice(2) : "";
  const classId = role.startsWith("c:") ? role.slice(2) : "";
  const sharedRoom = role === "room";
  const laptop = role === "laptop";
  const boardId = role.startsWith("b:") ? role.slice(2) : "";
  const busId = role.startsWith("bus:") ? role.slice(4) : "";
  const reader = !!classId || sharedRoom;
  const classroomId = boardId || (reader ? room : "");
  const many = vendors.length > 0 || classes.length > 0 || studentLaptops || classrooms.length > 0 || buses.length > 0;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const close = (o: boolean) => {
    if (!o && token && !copied && !confirm("Close without copying? The token can't be shown again.")) return;
    setOpen(o);
    if (!o) { setName(""); setRole(""); setRoom(""); setToken(null); setError(null); setCopied(false); }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/devices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, vendor_id: vendorId || null, class_id: classId || null, shared_room: sharedRoom, student_login: laptop, board: !!boardId, classroom_id: classroomId || null, bus_id: busId || null }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.issues?.[0] ?? json.error ?? "Could not register the device.");
      setToken(json.token);
      setKind(json.till ? "till" : json.reader ? "reader" : json.studentLogin ? "laptop" : json.board ? "board" : json.bus ? "bus" : "gate");
      setBoardRoom(json.board ? json.classroomId : null);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild><Button><Plus className="size-4" /> {many ? "Register device" : "Register kiosk"}</Button></DialogTrigger>
      <DialogContent>
        {!token ? (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <DialogHeader>
              <DialogTitle>{many ? "Register a device" : "Register a kiosk"}</DialogTitle>
              <DialogDescription>Each device gets its own secret token. You&apos;ll enter it once on the device.</DialogDescription>
            </DialogHeader>
            {many && (
              <SelectField name="role" label="What is it for?" value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">Gate kiosk (attendance)</option>
                {vendors.map((v) => <option key={v.id} value={`v:${v.id}`}>Till for {v.name}</option>)}
                {classes.map((c) => <option key={c.id} value={`c:${c.id}`}>Class reader for {c.name}</option>)}
                {classes.length > 0 && <option value="room">Class reader for a shared room (lab, library, hall)</option>}
                {studentLaptops && <option value="laptop">School laptop: students sign in by tapping their card</option>}
                {classrooms.map((r) => <option key={r.id} value={`b:${r.id}`}>Smart board in {r.name}</option>)}
                {buses.map((b) => <option key={b.id} value={`bus:${b.id}`}>Bus reader for {b.name}</option>)}
              </SelectField>
            )}
            {reader && classrooms.length > 0 && (
              <SelectField name="classroom" label="Which classroom is it in? (optional)" value={room} onChange={(e) => setRoom(e.target.value)}>
                <option value="">Not set</option>
                {classrooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </SelectField>
            )}
            <Field name="name" label={sharedRoom ? "Room name" : "Device name"} placeholder={vendorId ? "Tuck shop till" : classId ? `${classes.find((c) => c.id === classId)?.name ?? "Class"} reader` : sharedRoom ? "Science lab" : laptop ? "ICT room laptop 1" : boardId ? `${classrooms.find((r) => r.id === boardId)?.name ?? "Classroom"} board` : busId ? `${buses.find((b) => b.id === busId)?.name ?? "Bus"} reader` : "Main Gate"} value={name} onChange={(e) => setName(e.target.value)} error={error ?? undefined} required autoFocus />
            <DialogFooter><Button type="submit" disabled={busy || name.trim().length < 2}>{busy ? "Registering…" : "Register"}</Button></DialogFooter>
          </form>
        ) : (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Copy the device token now</DialogTitle>
              <DialogDescription>{kind === "till"
                  ? <>Open <span className="font-mono">/till</span> on the shop&apos;s Android phone and paste it there.</>
                  : kind === "laptop"
                  ? <>On the laptop, open the school&apos;s TapIn address followed by <span className="font-mono">/student?laptop=1</span> and paste it there. Plug in the USB card reader. Only classes marked &quot;card sign-in&quot; can use it.</>
                  : kind === "board"
                  ? <>On the board&apos;s computer, open the school&apos;s TapIn address followed by <span className="font-mono break-all">/board/{boardRoom}</span> in full screen and paste it there.</>
                  : kind === "reader"
                  ? <>Open <span className="font-mono">/reader</span> on the classroom phone or tablet and paste it there.</>
                  : kind === "bus"
                  ? <>On the bus&apos;s Android phone, open the school&apos;s TapIn address followed by <span className="font-mono">/bus</span> in Chrome and paste it there.</>
                  : <>Paste it into the kiosk at <span className="font-mono">/kiosk</span> on the gate device.</>}</DialogDescription>
            </DialogHeader>
            <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> This is the only time the token is shown. TapIn stores only a scrambled copy.
            </p>
            <div className="break-all rounded-lg border border-border bg-muted px-3 py-3 font-mono text-sm text-ink" aria-label="Device token">{token}</div>
            <DialogFooter>
              <Button variant="outline" onClick={async () => {
                try { await navigator.clipboard.writeText(token); setCopied(true); toast.success("Token copied."); } catch { toast.error("Couldn't copy. Select the token and copy it manually."); }
              }}>
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy token"}
              </Button>
              <Button onClick={() => { setCopied(true); setOpen(false); setToken(null); setName(""); setRole(""); setRoom(""); }}>Done</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
