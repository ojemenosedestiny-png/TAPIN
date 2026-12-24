import { cn } from "@/lib/utils";

const TONES = {
  green: "bg-[#e3f6ec] text-[#2d7961] dark:bg-green-50 dark:text-green-800",
  amber: "bg-[#fff3d2] text-[#856626] dark:bg-amber-50 dark:text-amber-900",
  red: "bg-red-50 text-red-800",
  slate: "bg-slate-100 text-slate-700",
  teal: "bg-brand-light text-brand-dark",
} as const;

export type PillTone = keyof typeof TONES;

export function StatusPill({ tone, children, dot = true }: { tone: PillTone; children: React.ReactNode; dot?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium", TONES[tone])}>
      {dot && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export type CardState = "none" | "active" | "verified" | "blocked" | "replaced";

export function cardState(card: { status: string; verified_at: string | null } | null | undefined): CardState {
  if (!card) return "none";
  if (card.status === "active") return card.verified_at ? "verified" : "active";
  return card.status as CardState;
}

const CARD_PILL: Record<CardState, [PillTone, string]> = {
  none: ["slate", "No card"],
  active: ["amber", "Not verified"],
  verified: ["green", "Card verified"],
  blocked: ["red", "Blocked"],
  replaced: ["slate", "Replaced"],
};

export function CardPill({ state }: { state: CardState }) {
  const [tone, label] = CARD_PILL[state];
  return <StatusPill tone={tone}>{label}</StatusPill>;
}

export type AttendanceStatus = "present" | "late" | "absent" | "excused" | "pending";
const ATTENDANCE_PILL: Record<AttendanceStatus, [PillTone, string]> = {
  present: ["green", "Present"],
  late: ["amber", "Late"],
  absent: ["red", "Absent"],
  excused: ["slate", "Excused"],
  pending: ["slate", "Not in yet"],
};

/** Status pills from the design system: Present (green), Late (amber), Absent (red), Excused (slate). */
export function AttendancePill({ status }: { status: AttendanceStatus }) {
  const [tone, label] = ATTENDANCE_PILL[status];
  return <StatusPill tone={tone}>{label}</StatusPill>;
}
