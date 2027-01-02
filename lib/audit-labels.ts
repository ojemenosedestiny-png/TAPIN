/** Plain-English names for audit log actions, grouped for the filter. */
export const AUDIT_GROUPS: Record<string, { label: string; actions: Record<string, string> }> = {
  cards: {
    label: "Cards",
    actions: {
      "card.link": "Linked a card", "card.reassign": "Reassigned a card", "card.verify": "Verified a card",
      "card.block": "Blocked a card", "card.unblock": "Unblocked a card", "card.undo": "Undid a card link",
    },
  },
  students: {
    label: "Students and guardians",
    actions: {
      "student.create": "Added a student", "student.update": "Edited a student", "student.import": "Imported students from Excel",
      "guardian.link": "Added a guardian", "guardian.unlink": "Removed a guardian", "guardian.channel": "Changed how a guardian gets alerts",
      "photo.set": "Changed a photo", "photo.bulk_set": "Uploaded photos in bulk",
      "consent.record": "Recorded parental consent", "consent.withdraw": "Withdrew parental consent",
      "excusal.add": "Excused an absence", "class_tap.wrong_room": "A card was tapped at another class's reader", "sick_bay.add": "Added a child to the sick bay", "sick_bay.close": "Ended a sick bay visit", "sick_bay.note": "Wrote a sick bay note", "safety.people": "Changed the safety leads", "moments.settings": "Changed the Moments settings", "moment.take": "Took a Moment", "moment.share": "Shared a Moment", "moment.delete": "Deleted a Moment", "moment.report_restore": "Showed a reported Moment again", "moment.report_delete": "Deleted a reported Moment", "excusal.remove": "Removed an excusal", "attendance.no_card": "Signed a student in without their card",
      "release.allow": "Allowed an early release", "release.sign_out": "Signed someone out early", "release.cancel": "Cancelled an early release",
      "retention.delete": "Deleted leavers' records (retention)",
      "guardian.invite": "Sent a parent their sign-in link", "guardian.invite_used": "A parent set up their account",
      "student.invite": "Sent a student's login link to a parent", "student.invite_used": "A parent set a student's password",
      "student.password": "Set a student's password", "student.sign_in": "A student signed in",
      "student.locked": "A student login was locked after 5 wrong passwords", "parent.sign_in": "A parent signed in", "parent.locked": "A parent login was locked after 5 wrong passwords",
      "school.parent_links_auto": "Changed automatic parent links", "class.card_sign_in": "Changed card sign-in for a class",
    },
  },
  school: {
    label: "School and settings",
    actions: {
      "class.create": "Created a class", "class.update": "Edited a class", "class.delete": "Deleted a class",
      "staff.create": "Added staff", "staff.update": "Edited staff", "school.update": "Changed school hours",
      "school.logo": "Changed the school logo", "school.create": "Created the school", "calendar.add": "Added holidays",
      "calendar.remove": "Removed a holiday", "alerts.update": "Changed alert settings", "retention.update": "Changed the retention period",
      "device.create": "Registered a kiosk", "device.revoke": "Revoked a kiosk", "device.unlock_codes": "Unlocked pickup codes on a kiosk", "pricing.item_add": "Added a setup item", "pricing.item_edit": "Changed a setup item", "pricing.plan_add": "Added a plan", "pricing.plan_edit": "Changed a plan", "pricing.annual": "Changed the yearly discount", "quote.create": "Made a quote", "subscription.create": "Put a school on a plan", "subscription.edit": "Changed a subscription", "subscription.renew": "Renewed a subscription", "subscription.suspend": "Suspended the school", "subscription.resume": "Reactivated the school", "subscription.reprice": "Moved a school to the current price", "school_order.place": "Ordered cards or kiosks", "billing.invoice_pay_started": "Started paying an invoice online", "billing.invoice_paid_online": "Invoice paid online", "school.staff_security": "Changed staff check-in security", "staff.pin_set": "Set a staff PIN", "staff.pin_remove": "Removed a staff PIN", "staff.pin_unlock": "Unlocked a staff PIN", "staff.pin_whatsapp": "Staff member got a new PIN by WhatsApp", "school_order.cancelled": "Cancelled an order", "school_order.paid": "Marked an order paid", "school_order.delivered": "Marked an order delivered", "early.approve": "Approved an early pickup", "early.decline": "Declined an early pickup", "sms.retry": "Retried an SMS", "alerts.test": "Sent a test alert", "demo.handled": "Marked a demo request", "order.status": "Updated a website order", "billing.website_prices": "Changed the website prices", "student.delete": "Deleted a student", "staff.delete": "Deleted a staff member", "user.update": "Changed a team login", "user.remove": "Removed a team login", "school.edit": "Edited a school", "school.modules": "Changed the school's modules", "school.features": "Changed the school's features", "school.delete": "Deleted a school", "school.branding": "Changed the school's address or look", "school.suspend": "Suspended the school", "school.reactivate": "Reactivated the school", "lessons.settings": "Changed lesson settings", "subject.create": "Added a subject", "subject.delete": "Removed a subject", "assignment.create": "Added to the timetable", "assignment.delete": "Removed from the timetable", "report.share": "Shared a teacher report", "pickup.add": "Added a pickup person", "pickup.edit": "Edited a pickup person", "pickup.approve": "Allowed a pickup person", "pickup.revoke": "Stopped a pickup person", "pickup.card": "Linked a pickup card", "pickup.card_block": "Blocked a pickup card", "pickup.card_unblock": "Unblocked a pickup card", "pickup.delete": "Removed a pickup person", "pickup.code": "Created a pickup code", "pickup.code_cancel": "Cancelled a pickup code", "pickup.parent_add": "Parent added a pickup person", "pickup.parent_approve": "Parent approved a pickup person", "pickup.parent_code": "Parent created a pickup code", "emergency.start": "Started an emergency roll call", "emergency.end": "Ended an emergency roll call", "emergency.broadcast": "Messaged parents about an emergency", "emergency.pin": "Changed the emergency PIN", "pickup.qr": "Made a QR pickup pass", "portal.update": "Changed the school portal link", "portal.remove": "Disconnected the school portal", "portal.resend": "Sent rejected portal taps again", "portal.secret_view": "Viewed the portal signing secret", "portal.secret_new": "Made a new portal signing secret",
      "report.export": "Exported a report",
    },
  },
  church: {
    label: "Church",
    actions: {
      "family.create": "Registered a family", "family.update": "Edited a family", "family.delete": "Deleted a family",
      "family.child_add": "Added a child to a family", "family.child_edit": "Edited a child", "family.child_delete": "Deleted a child",
      "family.parent_add": "Added a parent to a family", "family.parent_edit": "Edited a parent", "family.parent_remove": "Removed a parent",
      "family.signup_decline": "Declined a registration form", "family.form": "Changed the registration poster",
      "room.create": "Added a room", "room.update": "Edited a room", "room.delete": "Deleted a room",
      "service.create": "Added a service", "service.update": "Edited a service", "service.delete": "Deleted a service",
      "service.open": "Opened check-in by hand", "service.close": "Closed check-in", "church.desk": "Changed the check-in desk settings", "church.alerts": "Changed who is told after services", "church.summary_test": "Sent a test summary", "church.followup": "Changed the first-timer follow-up", "church.hall": "Changed the hall screen's link", "family.regular": "Took a family off the first-timer list",
      "church.worker_add": "Allowed a worker to release children", "church.worker_remove": "Stopped a worker releasing children",
    },
  },
  scheme: {
    label: "Scheme of work",
    actions: {
      "term.create": "Added a term", "term.update": "Changed a term", "term.delete": "Deleted a term",
      "scheme.create": "Started a scheme of work", "scheme.delete": "Deleted a scheme of work", "scheme.submit": "Sent a scheme for approval",
      "scheme.approve": "Approved a scheme of work", "scheme.reopen": "Sent a scheme back to draft", "scheme.import": "Imported a term's weeks", "scheme.read": "Filled a scheme from an uploaded document",
      "scheme.copy": "Copied a scheme of work", "scheme.resource_add": "Added a lesson resource", "scheme.resource_remove": "Removed a lesson resource", "document.add": "Uploaded a document", "document.remove": "Removed a document", "document.read": "Had a document read into a draft",
    },
  },
  quiz: {
    label: "Daily quiz",
    actions: {
      "quiz.generate": "Asked Claude for quiz questions", "quiz.question_add": "Added a quiz question", "quiz.question_edit": "Changed a quiz question",
      "quiz.question_delete": "Deleted a quiz question", "quiz.approve": "Approved quiz questions", "quiz.send_more": "Sent a quiz to more students",
      "quiz.settings": "Changed the quiz settings",
    },
  },
  parent_portal: {
    label: "Parent portal",
    actions: {
      "announcement.post": "Posted an announcement", "announcement.remove": "Removed an announcement",
      "message.reply": "Replied to a parent", "message.close": "Closed a parent conversation", "message.reopen": "Reopened a parent conversation",
    },
  },
  results: {
    label: "Results",
    actions: {
      "results.settings": "Changed the results settings", "results.sheet_submit": "Submitted a score sheet", "results.sheet_reopen": "Sent a score sheet back",
      "results.ready": "Marked a class's results ready", "results.publish": "Published a class's results", "results.unpublish": "Unpublished a class's results",
      "results.notify": "Told parents results are ready", "results.import": "Uploaded scores from Excel",
    },
  },
  cbt: {
    label: "Computer-based tests",
    actions: {
      "cbt.create": "Created a test", "cbt.update": "Changed a test", "cbt.publish": "Published a test", "cbt.remove": "Removed a test",
      "cbt.resit": "Allowed a re-sit", "cbt.to_scores": "Put test scores into a score sheet", "cbt.import": "Added test questions",
    },
  },
  payroll: {
    label: "Payroll",
    actions: {
      "payroll.settings": "Changed the payroll settings", "payroll.component": "Changed an allowance or deduction", "payroll.staff_pay": "Changed a staff member's pay",
      "payroll.staff_bank": "Changed a staff member's bank account", "payroll.start": "Started a payroll", "payroll.refresh": "Worked a payroll out again",
      "payroll.adjust": "Added or removed a one-off change", "payroll.submit": "Submitted a payroll for approval", "payroll.approve": "Approved a payroll",
      "payroll.return": "Sent a payroll back", "payroll.paid": "Marked a payroll paid", "payroll.cancel": "Cancelled a payroll",
      "payroll.payslips": "Sent payslips", "payroll.export": "Downloaded the bank file",
    },
  },
  transport: {
    label: "Transport",
    actions: {
      "transport.settings": "Changed the bus messages", "transport.bus_add": "Added a bus", "transport.bus_edit": "Changed a bus", "transport.bus_remove": "Removed a bus",
      "transport.route_add": "Added a route", "transport.route_edit": "Changed a route", "transport.route_remove": "Removed a route",
      "transport.stop_add": "Added a stop", "transport.stop_edit": "Changed a stop", "transport.stop_remove": "Removed a stop",
      "transport.assign": "Placed children on a bus", "transport.unassign": "Took children off a bus",
    },
  },
  website: {
    label: "School website",
    actions: {
      "website.save": "Changed the website's words", "website.photo": "Changed a website photo", "website.publish": "Published the website",
      "website.unpublish": "Took the website offline", "website.post_add": "Added a website notice or event", "website.post_edit": "Changed a website notice or event",
      "website.post_remove": "Removed a website notice or event",
    },
  },
  gallery: {
    label: "Media gallery",
    actions: {
      "gallery.settings": "Changed the media gallery settings", "gallery.album_add": "Made an album", "gallery.album_edit": "Changed an album",
      "gallery.publish": "Published an album", "gallery.unpublish": "Unpublished an album", "gallery.album_delete": "Deleted an album",
      "gallery.item_add": "Added a photo or video to an album", "gallery.item_delete": "Deleted a photo or video from an album", "gallery.tags": "Tagged children in an album photo",
      "gallery.report_restore": "Showed a reported album photo again", "gallery.report_delete": "Deleted a reported album photo",
    },
  },
  admissions: {
    label: "Admissions",
    actions: {
      "admissions.settings": "Changed the admission settings", "admissions.fee_paid": "Form fee paid online", "admissions.waive": "Waived a form fee",
      "admissions.schedule": "Booked an entrance test or interview", "admissions.accept": "Accepted an application", "admissions.decline": "Declined an application",
    },
  },
  expenses: {
    label: "Expenses",
    actions: {
      "expense.create": "Asked for an expense", "expense.approve": "Approved an expense", "expense.reject": "Rejected an expense",
      "expense.paid": "Marked an expense paid", "expense.withdraw": "Withdrew an expense request", "expense.export": "Downloaded the expenses report",
    },
  },
  teacher_portal: {
    label: "Teacher portal",
    actions: {
      "assignment.set": "Set an assignment", "assignment.mark": "Marked an assignment", "assignment.remove": "Removed an assignment",
    },
  },
  timetable: {
    label: "Timetable and boards",
    actions: {
      "period.create": "Added a period", "period.update": "Changed a period", "period.delete": "Deleted a period", "period.copy": "Copied Monday's periods",
      "timetable.update": "Changed the timetable", "timetable.copy": "Copied last week's timetable", "timetable.import": "Filled the timetable from a spreadsheet",
      "classroom.create": "Added a classroom", "classroom.update": "Changed a classroom", "classroom.delete": "Deleted a classroom",
    },
  },
  security: {
    label: "Logins and security",
    actions: {
      "user.create": "Created a login", "user.invite": "Sent a personal sign-in link", "user.invite_used": "Chose their password", "user.password_reset": "Reset a password", "user.email_change": "Changed a login email",
      "auth.mfa_enabled": "Turned on two-factor login", "auth.mfa_disabled": "Turned off two-factor login", "auth.mfa_verified": "Signed in with two-factor", "auth.sign_in": "Signed in", "auth.locked": "A login was locked after 5 wrong passwords",
      "auth.two_step_on": "Turned on two-step sign-in by WhatsApp", "auth.two_step_off": "Turned off two-step sign-in by WhatsApp", "auth.backup_codes": "Made a new set of backup sign-in codes",
    },
  },
  billing: {
    label: "Billing",
    actions: {
      "billing.pricing": "Changed pricing", "billing.generate": "Issued invoices", "billing.platform_settings": "Changed business details", "billing.payment_fee": "Changed the payment fee",
      "billing.invoice_paid": "Marked an invoice paid", "billing.invoice_void": "Voided an invoice", "billing.invoice_issued": "Reopened an invoice",
    },
  },
};

const ALL: Record<string, string> = Object.assign({}, ...Object.values(AUDIT_GROUPS).map((g) => g.actions));

export function auditLabel(action: string): string {
  return ALL[action] ?? action.replace(/[._]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** What TapIn's own team does to a school, for its history on the platform page. Nothing about pupils or families. */
export const PLATFORM_ACTIONS = [
  "school.create", "school.edit", "school.modules", "school.features", "school.branding", "school.logo", "school.suspend", "school.reactivate",
  "subscription.create", "subscription.edit", "subscription.renew", "subscription.suspend", "subscription.resume", "subscription.reprice",
  "user.create", "user.invite", "user.invite_used", "user.update", "user.remove", "billing.pricing", "billing.invoice_paid", "billing.invoice_void",
];

export function actionsInGroup(group: string | undefined): string[] | null {
  return group && AUDIT_GROUPS[group] ? Object.keys(AUDIT_GROUPS[group].actions) : null;
}

/** A short, safe summary of the details object (no long blobs, no phone numbers). */
export function auditDetail(details: Record<string, unknown> | null, max = 4): string {
  if (!details) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(details)) {
    if (v === null || v === undefined || typeof v === "object") continue;
    if (/phone/i.test(k)) continue;
    parts.push(`${k.replace(/_/g, " ")}: ${String(v).slice(0, 60)}`);
    if (parts.length === max) break;
  }
  return parts.join(" · ");
}
