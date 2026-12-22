import { cn } from "@/lib/utils";

export type Bubble = { id: string; sender: "parent" | "staff"; body: string; sent_at: string; staff_name: string | null };

const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" });

/** The messages of one conversation. `mine` is the side the viewer is on (their bubbles sit on the right). */
export function Conversation({ messages, mine, parentName }: { messages: Bubble[]; mine: "parent" | "staff"; parentName: string }) {
  return (
    <ol className="space-y-4" aria-label="Messages">
      {messages.map((m) => {
        const own = m.sender === mine;
        const who = m.sender === "parent" ? parentName : m.staff_name ?? "The school";
        return (
          <li key={m.id} className={cn("flex", own ? "justify-end" : "justify-start")}>
            <div className={cn("max-w-[85%] sm:max-w-[70%]")}>
              <p className={cn("mb-1 text-xs text-muted-foreground", own && "text-right")}>{own ? "You" : who} · {when(m.sent_at)}</p>
              <p className={cn("whitespace-pre-line break-words rounded-2xl px-4 py-2.5 text-sm",
                own ? "rounded-br-md bg-brand text-primary-foreground" : "rounded-bl-md border border-border bg-card text-ink")}>{m.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
