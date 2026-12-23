/**
 * Every kind of message TapIn sends, for the platform's WhatsApp checklist. Server only (reads the environment).
 * A kind with its own template (WHATSAPP_TEMPLATE_<TYPE>) uses it; any other goes through the general
 * notice template (WHATSAPP_TEMPLATE_NOTICE) with the school's name and the message text.
 */
import { metaReady, metaTemplateFor } from "@/lib/meta-whatsapp";

export type MessageKind = { type: string; label: string; group: "Schools" | "Wallet and fees" | "Safety" | "Churches" | "Sign-in" };

export const MESSAGE_KINDS: MessageKind[] = [
  { type: "arrival", label: "Child arrived", group: "Schools" },
  { type: "late", label: "Child arrived late", group: "Schools" },
  { type: "departure", label: "Child left school", group: "Schools" },
  { type: "early", label: "Child left early", group: "Schools" },
  { type: "absence", label: "Child not in by the cutoff", group: "Schools" },
  { type: "absence_chase", label: "Asking why a child is absent", group: "Schools" },
  { type: "pattern", label: "Attendance pattern (often late or absent)", group: "Schools" },
  { type: "summary", label: "Evening summary (arrival and departure)", group: "Schools" },
  { type: "dropoff", label: "Parent handed a child over at drop-off", group: "Schools" },
  { type: "pickup", label: "Child collected", group: "Schools" },
  { type: "bus", label: "Child left on the bus", group: "Schools" },
  { type: "bus_home", label: "Child got off the bus at their stop", group: "Schools" },
  { type: "bus_board", label: "Child got on the bus in the morning", group: "Schools" },
  { type: "bus_alert", label: "Bus trip ended with a child still on board (Director)", group: "Schools" },
  { type: "admission_received", label: "Application received (to the applying parent)", group: "Schools" },
  { type: "admission_test", label: "Entrance test or interview booked", group: "Schools" },
  { type: "admission_decision", label: "Admission offer or decline", group: "Schools" },
  { type: "late_pickup", label: "Still in school after closing", group: "Schools" },
  { type: "director", label: "Lessons report for the director", group: "Schools" },
  { type: "briefing", label: "Morning briefing / pastor's summary", group: "Schools" },
  { type: "teacher_note", label: "Note from a teacher", group: "Schools" },
  { type: "results_ready", label: "Report card ready", group: "Schools" },
  { type: "payslip", label: "Payslip ready (to a staff member)", group: "Schools" },
  { type: "payroll_approval", label: "Payroll waiting for approval (Director)", group: "Schools" },
  { type: "class_update", label: "Class update", group: "Schools" },
  { type: "out_of_class", label: "Out of class too long (director)", group: "Schools" },
  { type: "sick_bay", label: "Child went to the sick bay", group: "Schools" },
  { type: "topup", label: "Wallet top-up receipt", group: "Wallet and fees" },
  { type: "purchase", label: "Something bought with the wallet", group: "Wallet and fees" },
  { type: "low_balance", label: "Wallet running low", group: "Wallet and fees" },
  { type: "withdrawal", label: "Money withdrawn from the wallet", group: "Wallet and fees" },
  { type: "refund", label: "Wallet refund", group: "Wallet and fees" },
  { type: "wallet_notice", label: "Wallet notice (closing balance)", group: "Wallet and fees" },
  { type: "vendor_paid", label: "Vendor paid out", group: "Wallet and fees" },
  { type: "fee_bill", label: "School fees bill", group: "Wallet and fees" },
  { type: "fee_reminder", label: "School fees reminder", group: "Wallet and fees" },
  { type: "fee_receipt", label: "School fees receipt", group: "Wallet and fees" },
  { type: "emergency", label: "Emergency message to parents", group: "Safety" },
  { type: "missing_parent", label: "Child not seen in class (to parents)", group: "Safety" },
  { type: "missing_clear", label: "Missing child found", group: "Safety" },
  { type: "safety_alert", label: "Help request for the safety lead", group: "Safety" },
  { type: "incident_affected", label: "Incident: your child was affected", group: "Safety" },
  { type: "incident_involved", label: "Incident: your child was involved", group: "Safety" },
  { type: "church_checkin", label: "Checked in, with the pickup code", group: "Churches" },
  { type: "church_pickup", label: "Collected from church", group: "Churches" },
  { type: "church_call", label: "Parent called to the room", group: "Churches" },
  { type: "church_uncollected", label: "Child still waiting after the service", group: "Churches" },
  { type: "church_welcome", label: "Welcome for first-timers", group: "Churches" },
  { type: "church_pass", label: "First-timer's day pass", group: "Churches" },
  { type: "account_invite", label: "Personal link to set up a staff account", group: "Sign-in" },
  { type: "parent_invite", label: "Personal link to set up a parent account", group: "Sign-in" },
  { type: "student_invite", label: "Student login link (sent to a parent)", group: "Sign-in" },
];

export type TemplateStatus = "own" | "notice" | "missing";
const NO_NOTICE = new Set(["account_invite", "parent_invite", "student_invite"]);

/** How each kind of message goes out right now: its own template, the general notice, or not at all. */
export function templateChecklist() {
  const ready = metaReady();
  const notice = ready ? metaTemplateFor("notice") : null;
  const otp = ready ? metaTemplateFor("otp") : null;
  return {
    metaReady: ready,
    notice: notice?.name ?? null,
    otp: otp?.name ?? null,
    kinds: MESSAGE_KINDS.map((k) => {
      const own = ready ? metaTemplateFor(k.type) : null;
      // A personal link needs its own template (with a button); without it the admin sends the link from their own WhatsApp.
      const status: TemplateStatus = own ? "own" : notice && !NO_NOTICE.has(k.type) ? "notice" : "missing";
      return { ...k, template: own?.name ?? null, status };
    }),
  };
}
