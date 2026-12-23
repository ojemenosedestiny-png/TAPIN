import { z } from "zod";
import { ROLES } from "@/lib/auth/roles";

export const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password.").max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** Strong password rule for new staff accounts. */
export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(200)
  .regex(/[a-z]/, "Password needs a lowercase letter.")
  .regex(/[A-Z]/, "Password needs an uppercase letter.")
  .regex(/[0-9]/, "Password needs a number.");

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time, e.g. 07:45.");

export const createSchoolSchema = z
  .object({
    name: z.string().trim().min(2, "School name is too short.").max(120),
    kind: z.enum(["school", "organisation", "church"], { message: "Choose School, Organisation or Church." }).default("school"),
    timezone: z.string().trim().min(1).default("Africa/Lagos"),
    resumption_time: timeSchema,
    closing_time: timeSchema,
    absence_cutoff_time: timeSchema,
    sms_sender_name: z
      .string()
      .trim()
      .max(11, "Sender name can be at most 11 characters.")
      .optional()
      .transform((v) => (v ? v : undefined)),
  })
  .refine((s) => s.resumption_time < s.closing_time, {
    message: "Closing time must be after resumption time.",
    path: ["closing_time"],
  })
  .refine((s) => s.absence_cutoff_time >= s.resumption_time && s.absence_cutoff_time < s.closing_time, {
    message: "Absence cutoff must be between resumption and closing time.",
    path: ["absence_cutoff_time"],
  });
export type CreateSchoolInput = z.infer<typeof createSchoolSchema>;

export const createStaffUserSchema = z.object({
  school_id: z.string().uuid(),
  name: z.string().trim().min(2, "Name is too short.").max(120),
  email: emailSchema,
  password: passwordSchema,
  role: z.enum(ROLES).exclude(["super_admin"]),
});
export type CreateStaffUserInput = z.infer<typeof createStaffUserSchema>;

/** Turns a Zod error into { field: firstMessage } for forms. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_form";
    out[key] ??= issue.message;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stage 2: school records
// ---------------------------------------------------------------------------
const uuid = z.string().uuid();
const optionalUuid = z
  .string()
  .optional()
  .transform((v) => (v ? v : null))
  .pipe(z.string().uuid().nullable());
const name = (max = 60) => z.string().trim().min(1, "Required.").max(max);

export const classSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a class name, e.g. JSS2A.")
    .max(40)
    .transform((v) => v.toUpperCase().replace(/\s+/g, "")),
  class_teacher_id: optionalUuid,
});

export const studentSchema = z.object({
  admission_no: z.string().trim().min(1, "Required.").max(40).transform((v) => v.toUpperCase()),
  first_name: name(),
  last_name: name(),
  class_id: optionalUuid,
  status: z.enum(["active", "inactive", "graduated", "withdrawn"]).default("active"),
  transport: z.enum(["parent", "bus"]).default("parent"),
});

export const guardianSchema = z.object({
  name: name(120),
  phone: z.string().trim().min(1, "Required."),
  relationship: z.string().trim().max(40).optional().transform((v) => v || null),
});

export const staffSchema = z.object({
  name: name(120),
  phone: z.string().trim().max(30).optional().transform((v) => v || null),
  status: z.enum(["active", "inactive"]).default("active"),
});

export const deviceSchema = z.object({
  name: z.string().trim().min(2, "Give the kiosk a name, e.g. Main Gate.").max(60),
  /** Set to make the device a tuck-shop till for this shop instead of a gate kiosk. */
  vendor_id: z.string().uuid().nullish(),
  /** Set to make the device a class reader for this class. */
  class_id: z.string().uuid().nullish(),
  /** Set to make the device a class reader for a shared room (lab, library, hall); its name is the room. */
  shared_room: z.boolean().optional().default(false),
  /** Set to make the device a school laptop where students in "card sign-in" classes sign in by tapping their card. */
  student_login: z.boolean().optional().default(false),
  /** Set to make the device a classroom's smart board (lesson loop). Needs classroom_id. */
  board: z.boolean().optional().default(false),
  /** The classroom a smart board or a class reader is in (lesson loop). */
  classroom_id: z.string().uuid().nullish(),
  /** Set to make the device a bus reader for this bus (transport). */
  bus_id: z.string().uuid().nullish(),
}).refine((v) => [v.vendor_id, v.class_id, v.shared_room || null, v.student_login || null, v.board || null, v.bus_id].filter(Boolean).length <= 1, { message: "A device does one job: a till, a class reader, a shared-room reader, a student sign-in laptop, a classroom board or a bus reader." })
  .refine((v) => !v.board || !!v.classroom_id, { message: "Choose the classroom this board is in." })
  .refine((v) => !v.classroom_id || v.board || !!v.class_id || v.shared_room, { message: "Only boards and class readers go in a classroom." });

export const holderTypeSchema = z.enum(["student", "staff"]);

export const assignCardSchema = z.object({
  uid: z.string(),
  holder_type: holderTypeSchema,
  holder_id: uuid,
  confirm_reassign: z.boolean().optional().default(false),
});

export const verifyCardSchema = z.object({ uid: z.string(), holder_type: holderTypeSchema, holder_id: uuid });
export const blockCardSchema = z.object({ card_id: uuid, status: z.enum(["blocked", "active"]).default("blocked") });
export const undoCardSchema = z.object({ card_id: uuid, replaced_card_id: uuid.nullable().optional() });
export const idSchema = uuid;

// ---------------------------------------------------------------------------
// Stage 4: alerts, school day, calendar, excusals
// ---------------------------------------------------------------------------
const checkbox = z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean());
const template = z.string().trim().min(5, "Message is too short.").max(480, "Keep messages under 480 characters (3 SMS pages).");
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, "Use 24-hour time, e.g. 20:00.").transform((v) => v.slice(0, 5));

export const alertSettingsSchema = z.object({
  arrival_enabled: checkbox,
  departure_enabled: checkbox,
  late_enabled: checkbox,
  absence_enabled: checkbox,
  arrival_template: template,
  departure_template: template,
  late_template: template,
  absence_template: template,
  early_template: template,
  summary_mode: checkbox,
  summary_time: hm,
  quiet_start: hm,
  quiet_end: hm,
  monthly_allowance: z.coerce.number().int().min(0, "Can't be negative.").max(1_000_000),
});

/** The absence chase and wrap-up settings (only for schools whose package has them). */
export const chaseSettingsSchema = z.object({
  chase_time: hm,
  chase_flag_time: hm,
  chase_template: template,
}).refine((v) => v.chase_flag_time > v.chase_time, { path: ["chase_flag_time"], message: "Must be after the time parents are asked." });
export const wrapupSettingsSchema = z.object({ wrapup_enabled: checkbox, wrapup_time: hm });
export const missingSettingsSchema = z.object({
  first_lesson_time: hm,
  missing_after_minutes: z.coerce.number().int().min(5, "At least 5 minutes.").max(120, "At most 120 minutes."),
  missing_parent_enabled: checkbox,
  missing_parent_minutes: z.coerce.number().int().min(0, "Can't be negative.").max(120, "At most 120 minutes."),
  missing_parent_template: template,
});

const outMinutes = z.coerce.number().int().min(1, "At least 1 minute.").max(120, "At most 120 minutes.");
/** Time limits out of class (schools with class readers). */
export const outingSettingsSchema = z.object({
  out_toilet_minutes: outMinutes,
  out_library_minutes: outMinutes,
  out_office_minutes: outMinutes,
  out_other_minutes: outMinutes,
  out_office_after_minutes: z.coerce.number().int().min(0, "Can't be negative.").max(120, "At most 120 minutes."),
});
/** The sick bay message to parents (schools with class updates). */
export const sickBaySettingsSchema = z.object({ sick_bay_parent_enabled: checkbox, sick_bay_template: template });
const classTemplate = z.string().trim().min(5, "Too short.").max(300, "Keep it under 300 characters.");
/** Lesson updates to parents (schools with class updates). */
export const classUpdateSettingsSchema = z.object({
  class_update_every_minutes: z.coerce.number().int().min(30, "At least 30 minutes.").max(240, "At most 240 minutes."),
  class_first_template: classTemplate,
  class_missed_template: classTemplate,
  class_out_template: classTemplate,
  lesson_notes: z.enum(["off", "optional", "required"]),
  timeline_days: z.coerce.number().int().min(1, "At least 1 day.").max(60, "At most 60 days."),
  lunch_end_time: z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 12:45.").nullable()),
});

/** Pattern alerts (only for schools whose package has them). An empty term start means "use the guess". */
export const patternSettingsSchema = z.object({
  term_start: z.preprocess((v) => (v === "" || v == null ? null : v),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.").refine((d) => !Number.isNaN(Date.parse(d)), "Pick a date.").nullable()),
  pattern_late_enabled: checkbox,
  pattern_late_count: z.coerce.number().int().min(2, "At least 2.").max(6, "At most 6."),
  pattern_subject_enabled: checkbox,
  pattern_subject_count: z.coerce.number().int().min(2, "At least 2.").max(5, "At most 5."),
  pattern_attendance_enabled: checkbox,
  pattern_attendance_percent: z.coerce.number().int().min(50, "At least 50%.").max(99, "At most 99%."),
  pattern_spend_enabled: checkbox,
  pattern_spend_drop: z.coerce.number().int().min(30, "At least 30%.").max(100, "At most 100%."),
  pattern_template: template,
});

export const schoolDaySchema = z
  .object({
    resumption_time: hm,
    absence_cutoff_time: hm,
    closing_time: hm,
    timezone: z.string().trim().min(3).max(60).refine((tz) => {
      try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
    }, "Unknown timezone."),
    sms_sender_name: z.string().trim().max(11, "Sender name can be at most 11 characters.").optional().transform((v) => v || null),
  })
  .refine((s) => s.resumption_time < s.closing_time, { message: "Closing time must be after resumption time.", path: ["closing_time"] })
  .refine((s) => s.absence_cutoff_time >= s.resumption_time && s.absence_cutoff_time < s.closing_time, {
    message: "Absence cutoff must be between resumption and closing time.", path: ["absence_cutoff_time"],
  });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
export const holidaySchema = z
  .object({ from: isoDate, to: isoDate.optional().or(z.literal("")), note: z.string().trim().max(80).optional().transform((v) => v || null) })
  .transform((v) => ({ ...v, to: v.to || v.from }))
  .refine((v) => v.to >= v.from, { message: "End date must be on or after the start date.", path: ["to"] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 120, { message: "Add at most 120 days at once.", path: ["to"] });

export const excusalSchema = z.object({
  student_id: uuid,
  date: isoDate,
  reason: z.string().trim().min(2, "Give a short reason, e.g. Sick note.").max(200),
});

// ---------------------------------------------------------------------------
// Privacy: consent and retention
// ---------------------------------------------------------------------------
export const consentSchema = z.object({
  student_id: uuid,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date the form was signed."),
  note: z.string().trim().min(2, "Say how consent was given, e.g. Signed form from mother.").max(200),
});

export const retentionSchema = z.object({
  retention_months: z.coerce.number().int().min(1, "At least 1 month.").max(84, "At most 84 months (7 years)."),
});

// ---------------------------------------------------------------------------------------------------- fees
/** "₦150,000", "150000" or "150,000.50" → kobo; anything else is refused. */
const naira = (label = "Amount") => z.string().trim().transform((v, ctx) => {
  const s = v.replace(/[₦,\s]/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  const kobo = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : NaN;
  if (!Number.isSafeInteger(kobo) || kobo <= 0) { ctx.addIssue({ code: "custom", message: `${label}: enter an amount in naira, e.g. 150,000.` }); return z.NEVER; }
  return kobo;
});
const feeLabel = z.string().trim().min(2, "At least 2 characters.").max(80, "At most 80 characters.");
const optionalId = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().uuid().nullable());

export const feeTermSchema = z.object({ name: feeLabel, due_on: isoDate, reminders: checkbox });
export const feeItemSchema = z.object({
  term_id: z.string().uuid(), class_id: optionalId, kind: z.enum(["tuition", "extra"]), label: feeLabel, amount: naira(),
});
export const feePaymentSchema = z.object({
  bill_id: z.string().uuid(), method: z.enum(["cash", "bank", "pos"], { message: "Choose how they paid." }), amount: naira(),
  note: z.string().trim().max(200, "At most 200 characters.").optional(),
});
/** An extra charge (+) or a reduction (-) on one bill. */
export const feeAdjustSchema = z.object({
  bill_id: z.string().uuid(), label: feeLabel, direction: z.enum(["charge", "reduce"]), amount: naira(),
});
export const feeDiscountSchema = z.object({
  student_id: z.string().uuid(), type: z.enum(["percent", "amount"]), value: z.string().trim(), reason: feeLabel,
}).transform((v, ctx) => {
  if (v.type === "percent") {
    const p = Number(v.value);
    if (!Number.isInteger(p) || p < 1 || p > 100) { ctx.addIssue({ code: "custom", path: ["value"], message: "A whole percentage from 1 to 100." }); return z.NEVER; }
    return { student_id: v.student_id, percent: p, amount_kobo: null, reason: v.reason };
  }
  const r = naira().safeParse(v.value);
  if (!r.success) { ctx.addIssue({ code: "custom", path: ["value"], message: "Enter an amount in naira." }); return z.NEVER; }
  return { student_id: v.student_id, percent: null, amount_kobo: r.data, reason: v.reason };
});
