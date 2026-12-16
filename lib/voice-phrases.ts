/** The phrases the kiosk voice can say. Plain module: used by the kiosk in the browser and by /api/voice. */
import { greetingForHour, spokenGreeting, type Greeting } from "@/lib/greeting";

/** What the kiosk can ask to hear. Free text is never accepted, so the endpoint can't be used as a general speech service. */
export type Phrase =
  | { kind: "greeting"; greeting: Greeting; name: string }
  | { kind: "goodbye"; name: string }
  | { kind: "choose"; name: string }
  | { kind: "lesson_start"; name: string }
  | { kind: "lesson_end"; name: string }
  | { kind: "step_choose"; name: string }
  | { kind: "stepped_out"; name: string }
  | { kind: "welcome_back"; name: string }
  | { kind: "pickup"; name: string; child: string }
  | { kind: "pickup_wait" }
  | { kind: "dropoff"; name: string; child: string }
  | { kind: "held"; name: string }
  | { kind: "pickup_refused" }
  | { kind: "not_authorised" }
  | { kind: "safe"; name: string }
  | { kind: "emergency" }
  | { kind: "unknown" }
  | { kind: "already_in" }
  | { kind: "already_out" };

const GREETINGS: readonly Greeting[] = ["Good morning", "Good afternoon", "Good evening"];

/** A first name as it should be spoken: letters, spaces, apostrophes and hyphens only. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name || name.length > 40 || !/^[\p{L}][\p{L}\p{M}' .-]*$/u.test(name)) return null;
  return name;
}

/** Validates a request body into a phrase, or null. */
export function parsePhrase(body: unknown): Phrase | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  switch (b.kind) {
    case "greeting": {
      const name = cleanName(b.name);
      const greeting = GREETINGS.find((g) => g === b.greeting);
      return name && greeting ? { kind: "greeting", greeting, name } : null;
    }
    case "goodbye":
    case "held":
    case "safe":
    case "choose":
    case "step_choose":
    case "stepped_out":
    case "welcome_back":
    case "lesson_start":
    case "lesson_end": {
      const name = cleanName(b.name);
      return name ? { kind: b.kind, name } : null;
    }
    case "pickup":
    case "dropoff": {
      const name = cleanName(b.name);
      const child = cleanName(b.child);
      return name && child ? { kind: b.kind, name, child } : null;
    }
    case "pickup_wait":
    case "pickup_refused":
    case "not_authorised":
    case "emergency":
    case "unknown":
    case "already_in":
    case "already_out":
      return { kind: b.kind };
    default:
      return null;
  }
}

/** The exact words for a phrase. Same wording as the device voice (build plan §4 step 7). */
export function phraseText(p: Phrase): string {
  switch (p.kind) {
    case "greeting":
      return spokenGreeting("signed_in", p.name, p.greeting === "Good morning" ? 8 : p.greeting === "Good afternoon" ? 13 : 18);
    case "goodbye":
      return spokenGreeting("signed_out", p.name, 15);
    case "choose":
      return `${p.name}, start a lesson, or sign out.`;
    case "step_choose":
      return `${p.name}, going home, or stepping out?`;
    case "stepped_out":
      return `See you soon, ${p.name}.`;
    case "welcome_back":
      return `Welcome back, ${p.name}.`;
    case "lesson_start":
      return `Lesson started. Have a good class, ${p.name}.`;
    case "lesson_end":
      return `Lesson ended. Thank you, ${p.name}.`;
    case "pickup":
      return `${p.name}, picking up ${p.child}. Thank you.`;
    case "pickup_wait":
      return "Now tap each child's card.";
    case "dropoff":
      return `Thank you, ${p.name}. ${p.child} is checked in.`;
    case "held":
      return `${p.name}, please wait for your parent to tap their card.`;
    case "pickup_refused":
      return "Stop. This child is not linked to this person. Do not release them.";
    case "not_authorised":
      return "Not authorised. Please see the admin office.";
    case "safe":
      return `${p.name}, you are marked safe.`;
    case "emergency":
      return "Emergency roll call. Go to the assembly point and tap your card.";
    case "unknown":
      return "Card not recognised. Please see the admin office.";
    case "already_in":
      return "You are already signed in.";
    case "already_out":
      return "You have already signed out.";
  }
}

/** The phrase a tap should play. */
export function phraseForTap(action: "signed_in" | "signed_out", firstName: string, hour: number): Phrase {
  return action === "signed_in" ? { kind: "greeting", greeting: greetingForHour(hour), name: firstName } : { kind: "goodbye", name: firstName };
}
