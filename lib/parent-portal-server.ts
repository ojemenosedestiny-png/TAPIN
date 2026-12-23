/**
 * The parent portal, server side. Every function here is given children the database has already proven are the
 * signed-in parent's (parent_children, from their verified phone), and reads only those children's records with
 * the service role. Writes (messages, read marks) go through here too; nothing is written from the browser.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { signView } from "@/lib/moments";
import { localDate } from "@/lib/time";
import { payUrl } from "@/lib/fees";
import { CHILD_TABS, type ChildTab } from "@/lib/parent-portal";
import { announcementsForKids, type Announcement, type DayRow, type Recipient, type Term } from "@/lib/parent-portal";

type Db = SupabaseClient;

export type Kid = {
  student_id: string; first_name: string; last_name: string; class_name: string | null; class_id: string | null; school_id: string;
  school_name: string; timezone: string; photo_url: string | null; guardian_id: string;
};
export type Family = { userId: string; kids: Kid[]; guardianIds: string[] };

/** The signed-in parent and their children (one row per child), or null when there are none. */
export async function myFamily(): Promise<Family | null> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;
  const { data } = await supabase.rpc("parent_children");
  const rows = (data ?? []) as Omit<Kid, "class_id" | "school_id">[];
  if (!rows.length) return null;
  const unique = [...new Map(rows.map((r) => [r.student_id, r])).values()];
  const { data: st } = await createAdminClient().from("students").select("id, school_id, class_id").in("id", unique.map((k) => k.student_id));
  const extra = new Map((st ?? []).map((s) => [s.id as string, s]));
  const kids = unique.filter((k) => extra.has(k.student_id)).map((k) => ({ ...k, school_id: extra.get(k.student_id)!.school_id as string, class_id: (extra.get(k.student_id)!.class_id as string | null) ?? null }));
  return kids.length ? { userId: auth.user.id, kids, guardianIds: [...new Set(rows.map((r) => r.guardian_id))] } : null;
}

// ---------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------
export async function announcementsFor(db: Db, kids: Pick<Kid, "school_id" | "class_id">[], days = 60): Promise<(Announcement & { school_name: string })[]> {
  const schools = [...new Set(kids.map((k) => k.school_id))];
  if (!schools.length) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data } = await db.from("announcements").select("id, school_id, audience, class_id, title, body, posted_at, schools(name)")
    .in("school_id", schools).is("removed_at", null).gte("posted_at", since).order("posted_at", { ascending: false }).limit(100);
  const rows = (data ?? []).map((a) => ({ ...(a as unknown as Announcement), school_name: (a.schools as unknown as { name: string } | null)?.name ?? "" }));
  return announcementsForKids(rows, kids);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
export type ParentThread = {
  id: string; student_id: string; recipient: Recipient; subject: string; status: "open" | "closed"; created_at: string;
  last_message_at: string; last_sender: "parent" | "staff"; parent_read_at: string | null; staff_read_at: string | null;
};
const THREAD = "id, student_id, recipient, subject, status, created_at, last_message_at, last_sender, parent_read_at, staff_read_at";

export async function parentThreads(db: Db, guardianIds: string[]): Promise<ParentThread[]> {
  if (!guardianIds.length) return [];
  const { data } = await db.from("parent_threads").select(THREAD).in("guardian_id", guardianIds).order("last_message_at", { ascending: false }).limit(200);
  return (data ?? []) as ParentThread[];
}

export type ThreadMessage = { id: string; sender: "parent" | "staff"; body: string; sent_at: string; staff_name: string | null };

/** One of the parent's own threads with its messages, or null. */
export async function parentThread(db: Db, threadId: string, guardianIds: string[]): Promise<(ParentThread & { messages: ThreadMessage[] }) | null> {
  if (!guardianIds.length) return null;
  const { data: t } = await db.from("parent_threads").select(THREAD).eq("id", threadId).in("guardian_id", guardianIds).maybeSingle();
  if (!t) return null;
  const { data: m } = await db.from("parent_messages").select("id, sender, body, sent_at, users(name)").eq("thread_id", threadId).order("sent_at").limit(500);
  return {
    ...(t as ParentThread),
    messages: (m ?? []).map((x) => ({ id: x.id as string, sender: x.sender as "parent" | "staff", body: x.body as string, sent_at: x.sent_at as string, staff_name: (x.users as unknown as { name: string } | null)?.name ?? null })),
  };
}

/** Starts a thread about one of the parent's children. The caller has checked the child is theirs and the module is on. */
export async function startThread(db: Db, o: { kid: Pick<Kid, "student_id" | "school_id" | "class_id" | "guardian_id">; recipient: Recipient; subject: string; body: string }): Promise<string | null> {
  const now = new Date().toISOString();
  const { data: t, error } = await db.from("parent_threads").insert({
    school_id: o.kid.school_id, student_id: o.kid.student_id, guardian_id: o.kid.guardian_id, recipient: o.recipient, class_id: o.kid.class_id,
    subject: o.subject, last_message_at: now, last_sender: "parent", parent_read_at: now,
  }).select("id").single();
  if (error || !t) { console.error("parent thread", error?.code); return null; }
  const { error: e2 } = await db.from("parent_messages").insert({ thread_id: t.id, school_id: o.kid.school_id, sender: "parent", body: o.body, sent_at: now });
  if (e2) { console.error("parent message", e2.code); await db.from("parent_threads").delete().eq("id", t.id); return null; }
  return t.id as string;
}

/** A parent's reply in their own thread (reopens it if the school had closed it). */
export async function parentReply(db: Db, o: { threadId: string; guardianIds: string[]; body: string }): Promise<boolean> {
  const { data: t } = await db.from("parent_threads").select("id, school_id, student_id").eq("id", o.threadId).in("guardian_id", o.guardianIds).maybeSingle();
  if (!t || !(await schoolHas(db, t.school_id as string, "parent_portal"))) return false;
  const now = new Date().toISOString();
  const { error } = await db.from("parent_messages").insert({ thread_id: t.id, school_id: t.school_id, sender: "parent", body: o.body, sent_at: now });
  if (error) { console.error("parent reply", error.code); return false; }
  await db.from("parent_threads").update({ last_message_at: now, last_sender: "parent", parent_read_at: now, status: "open" }).eq("id", t.id);
  return true;
}

export async function markParentRead(db: Db, threadId: string, guardianIds: string[]): Promise<void> {
  await db.from("parent_threads").update({ parent_read_at: new Date().toISOString() }).eq("id", threadId).in("guardian_id", guardianIds);
}

// ---------------------------------------------------------------------------
// Fees and receipts
// ---------------------------------------------------------------------------
export type ChildBill = {
  id: string; term: string; dueOn: string; status: "open" | "paid" | "cancelled"; totalKobo: number; paidKobo: number; owingKobo: number; payLink: string | null;
  lines: { label: string; amountKobo: number }[];
  payments: { id: string; amountKobo: number; method: string; paidAt: string; reference: string }[];
};

export async function childFees(db: Db, studentId: string, schoolId: string): Promise<ChildBill[] | null> {
  if (!(await schoolHas(db, schoolId, "fees"))) return null;
  const { data: bills } = await db.from("fee_bills").select("id, code, status, total_kobo, paid_kobo, fee_terms(name, due_on)")
    .eq("school_id", schoolId).eq("student_id", studentId).neq("status", "cancelled").order("created_at", { ascending: false }).limit(12);
  const ids = (bills ?? []).map((b) => b.id as string);
  if (!ids.length) return [];
  const [{ data: lines }, { data: pays }] = await Promise.all([
    db.from("fee_bill_lines").select("bill_id, label, amount_kobo").in("bill_id", ids).order("id"),
    db.from("fee_payments").select("id, bill_id, amount_kobo, method, paid_at, reference").in("bill_id", ids).eq("status", "paid").order("paid_at", { ascending: false }),
  ]);
  return (bills ?? []).map((b) => {
    const term = b.fee_terms as unknown as { name: string; due_on: string } | null;
    const total = Number(b.total_kobo), paid = Number(b.paid_kobo);
    return {
      id: b.id as string, term: term?.name ?? "", dueOn: term?.due_on ?? "", status: b.status as ChildBill["status"],
      totalKobo: total, paidKobo: paid, owingKobo: Math.max(0, total - paid),
      payLink: b.status === "open" && total > paid ? payUrl(b.code as string, "") : null,
      lines: (lines ?? []).filter((l) => l.bill_id === b.id).map((l) => ({ label: l.label as string, amountKobo: Number(l.amount_kobo) })),
      payments: (pays ?? []).filter((p) => p.bill_id === b.id).map((p) => ({ id: p.id as string, amountKobo: Number(p.amount_kobo), method: p.method as string, paidAt: p.paid_at as string, reference: p.reference as string })),
    };
  });
}

export type Receipt = {
  id: string; reference: string; amountKobo: number; method: string; paidAt: string; schoolId: string; timezone: string;
  child: string; className: string | null; school: string; term: string; billTotalKobo: number; billPaidKobo: number;
};

/** A paid fee payment of one of these children, or null. */
export async function receiptFor(db: Db, paymentId: string, kids: Pick<Kid, "student_id" | "first_name" | "last_name" | "class_name" | "timezone">[]): Promise<Receipt | null> {
  const ids = kids.map((k) => k.student_id);
  if (!ids.length) return null;
  const { data: p } = await db.from("fee_payments").select("id, school_id, student_id, reference, amount_kobo, method, paid_at, status, schools(name), fee_bills(total_kobo, paid_kobo, fee_terms(name))")
    .eq("id", paymentId).in("student_id", ids).eq("status", "paid").maybeSingle();
  if (!p || !(await schoolHas(db, p.school_id as string, "fees"))) return null;
  const kid = kids.find((k) => k.student_id === p.student_id)!;
  const bill = p.fee_bills as unknown as { total_kobo: number; paid_kobo: number; fee_terms: { name: string } | null } | null;
  return {
    id: p.id as string, reference: p.reference as string, amountKobo: Number(p.amount_kobo), method: p.method as string, paidAt: p.paid_at as string,
    schoolId: p.school_id as string, timezone: kid.timezone, child: `${kid.first_name} ${kid.last_name}`, className: kid.class_name,
    school: (p.schools as unknown as { name: string } | null)?.name ?? "", term: bill?.fee_terms?.name ?? "",
    billTotalKobo: Number(bill?.total_kobo ?? 0), billPaidKobo: Number(bill?.paid_kobo ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Attendance history and photos
// ---------------------------------------------------------------------------
/** The child's school days over the last ~6 months (parent_attendance runs as the parent), with the school's terms. */
export async function attendanceHistory(kid: Pick<Kid, "student_id" | "school_id" | "timezone">, days = 182): Promise<{ days: DayRow[]; terms: Term[] }> {
  const supabase = await createClient();
  const today = localDate(new Date(), kid.timezone);
  const from = new Date(`${today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - days);
  const [{ data }, { data: terms }] = await Promise.all([
    supabase.rpc("parent_attendance", { p_student: kid.student_id, p_from: from.toISOString().slice(0, 10), p_to: today }),
    createAdminClient().from("academic_terms").select("name, starts_on, ends_on").eq("school_id", kid.school_id).order("starts_on", { ascending: false }).limit(6),
  ]);
  return { days: (data ?? []) as DayRow[], terms: (terms ?? []) as Term[] };
}

export type ChildPhoto = { momentId: string; image: string; caption: string | null; date: string };
/** Every Moment shared of this child, newest first (their own copy, through short-lived links). Null when Moments is off. */
export async function childPhotos(db: Db, kid: Pick<Kid, "student_id" | "school_id" | "guardian_id">, limit = 60): Promise<ChildPhoto[] | null> {
  if (!(await schoolHas(db, kid.school_id, "moments"))) return null;
  const { data } = await db.from("moment_tags").select("moment_id, copy_path, moments(date, status, shared_at, caption)").eq("student_id", kid.student_id).not("copy_path", "is", null).limit(500);
  const now = Date.now();
  return (data ?? []).flatMap((t) => {
    const m = t.moments as unknown as { date: string; status: string; shared_at: string | null; caption: string | null } | null;
    return m && m.status === "shared" && m.shared_at ? [{ momentId: t.moment_id as string, caption: m.caption, date: m.date, image: signView(t.moment_id as string, kid.student_id, kid.guardian_id, now) }] : [];
  }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

/** Which of a child's pages their school has switched on (the child page's tabs, and the tiles on the parent home). */
export async function childTabs(db: SupabaseClient, schoolId: string): Promise<ChildTab[]> {
  const [fees, wallet, pickup, moments, quiz, teach, results] = await Promise.all(
    (["fees", "wallet", "pickup", "moments", "daily_quiz", "teacher_portal", "results"] as const).map((f) => schoolHas(db, schoolId, f)));
  const on: Record<ChildTab, boolean> = { today: true, attendance: true, learning: quiz || teach, results, fees, wallet, pickup, photos: moments };
  return CHILD_TABS.filter((t) => on[t]);
}
