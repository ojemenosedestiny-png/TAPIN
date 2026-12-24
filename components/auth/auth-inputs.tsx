import { ArrowRight, type LucideIcon } from "lucide-react";

/** An input with its icon on the left (the input itself is passed in, so forms keep their own props). */
export function WithIcon({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <div className="relative [&_[data-slot=input]]:pl-11">
      <Icon aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 z-10 size-[18px] -translate-y-1/2 text-muted-foreground" />
      {children}
    </div>
  );
}

/** The main button: school colour into blue, with an arrow in a circle. */
export function AuthSubmit({ children, pending, pendingText, disabled, arrow = true }: { children: React.ReactNode; pending?: boolean; pendingText?: string; disabled?: boolean; arrow?: boolean }) {
  return (
    <button type="submit" disabled={disabled || pending}
      className="btn-duo motion-press group relative flex h-[3.25rem] w-full items-center justify-center rounded-full px-14 text-base font-semibold outline-none transition focus-visible:ring-3 focus-visible:ring-ring/60 disabled:opacity-60">
      {pending ? pendingText ?? children : children}
      {arrow && <span aria-hidden className="absolute right-1.5 flex size-10 items-center justify-center rounded-full bg-white/20 transition-transform group-hover:translate-x-0.5"><ArrowRight className="size-4" /></span>}
    </button>
  );
}
