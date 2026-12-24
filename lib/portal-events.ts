/** The events a school can send to its own portal. Safe to import in the browser. */
export const PORTAL_EVENTS = ["arrival", "departure", "absent", "pickup"] as const;
export type PortalEvent = (typeof PORTAL_EVENTS)[number];

export const PORTAL_EVENT_LABEL: Record<PortalEvent, string> = { arrival: "Arrivals", departure: "Departures", absent: "Absences", pickup: "Pickups" };
export const PORTAL_EVENT_HINT: Record<PortalEvent, string> = {
  arrival: "A student taps in at the gate.",
  departure: "A student taps out at the gate.",
  absent: "No sign-in by the absence cut-off, and not excused.",
  pickup: "A child is handed over at safe pickup.",
};

export function isPortalEvent(v: unknown): v is PortalEvent {
  return typeof v === "string" && (PORTAL_EVENTS as readonly string[]).includes(v);
}

/** The ticked events from a form, in a fixed order, without repeats. */
export function portalEventsFrom(values: unknown[]): PortalEvent[] {
  return PORTAL_EVENTS.filter((e) => values.includes(e));
}
