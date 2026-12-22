/**
 * The school's side of the parent portal: the Messages inbox and announcements. The same rule as the database:
 * a school's admins see every thread; a class teacher sees the threads sent to the class teacher of their own class.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { unreadForStaff, type Recipient } from "@/lib/parent-portal";

type Db = SupabaseClient;
export type Staffer = { id: string; role: string; schoolId: string };
export type InboxFilter = "office" | "class_teacher" | "all";

const isAdmin = (u: Staffer) => u.role === "school_admin" || u.role === "director";

/** The classes a teacher is class teacher of (none for anyone else). */
async function myClasses(db: Db, u: Staffer): Promise<string[]> {
  if (u.role !== "teacher") return [];
  const { data } = await db.from("classes").select("id").eq("school_id", u.schoolId).eq("class_teacher_id", u.id);
  return (data ?? []).map((c) => c.id as string);
}

export type InboxThread = {
  id: string; subject: string; recipient: Recipient; status: "open" | "closed"; last_message_at: string; last_sender: "parent" | "staff";
  staff_read_at: string | null; parent_read_at: string | null; child: string; class_name: string | null; parent: string; unread: boolean;
};
const THREAD = "id, subject, recipient, status, class_id, last_message_at, last_sender, staff_read_at, parent_read_at, students(first_name, last_name), guardians(name), classes(name)";

type Row = Record<string, unknown>;
const toInbox = (t: Row): InboxThread => {
  const s = t.students as { first_name: string; last_name: string } | null;
  const base = {
    id: t.id as string, subject: t.subject as string, recipient: t.recipient as Recipient, status: t.status as "open" | "closed",
    last_message_at: t.last_message_at as string, last_sender: t.last_sender as "parent" | "staff",
    staff_read_at: (t.staff_read_at as string | null) ?? null, parent_read_at: (t.parent_read_at as string | null) ?? null,
    child: s ? `${s.first_name} ${s.last_name}` : "A child", class_name: (t.classes as { name: string } | null)?.name ?? null,
    parent: (t.guardians as { name: string } | null)?.name ?? "Parent",
  };
  return { ...base, unread: unreadForStaff(base) };
};

/** The threads this staff member may read, newest first. Empty when the module is off. */
export async function inbox(db: Db, u: Staffer, filter: InboxFilter = "all", status: "open" | "closed" | "any" = "any"): Promise<InboxThread[]> {
  if (!(await schoolHas(db, u.schoolId, "parent_portal"))) return [];
  let q = db.from("parent_threads").select(THREAD).eq("school_id", u.schoolId);
  if (isAdmin(u)) {
    if (filter !== "all") q = q.eq("recipient", filter);
  } else {
    const classes = await myClasses(db, u);
    if (!classes.length) return [];
    q = q.eq("recipient", "class_teacher").in("class_id", classes);
  }
  if (status !== "any") q = q.eq("status", status);
  const { data } = await q.order("last_message_at", { ascending: false }).limit(300);
  return (data ?? []).map((t) => toInbox(t as Row));
}

export async function unreadCount(db: Db, u: Staffer): Promise<number> {
  if (!isAdmin(u) && u.role !== "teacher") return 0;
  return (await inbox(db, u, isAdmin(u) ? "office" : "all", "open")).filter((t) => t.unread).length;
}

export type StaffThread = InboxThread & { messages: { id: string; sender: "parent" | "staff"; body: string; sent_at: string; staff_name: string | null }[] };

/** One thread this staff member may read, with its messages, or null. */
export async function staffThread(db: Db, u: Staffer, threadId: string): Promise<StaffThread | null> {
  if (!(await schoolHas(db, u.schoolId, "parent_portal"))) return null;
  const { data: t } = await db.from("parent_threads").select(THREAD).eq("id", threadId).eq("school_id", u.schoolId).maybeSingle();
  if (!t) return null;
  if (!isAdmin(u)) {
    const classes = await myClasses(db, u);
    if (t.recipient !== "class_teacher" || !t.class_id || !classes.includes(t.class_id as string)) return null;
  }
  const { data: m } = await db.from("parent_messages").select("id, sender, body, sent_at, users(name)").eq("thread_id", threadId).order("sent_at").limit(500);
  return {
    ...toInbox(t as Row),
    messages: (m ?? []).map((x) => ({ id: x.id as string, sender: x.sender as "parent" | "staff", body: x.body as string, sent_at: x.sent_at as string, staff_name: (x.users as unknown as { name: string } | null)?.name ?? null })),
  };
}

export async function staffReply(db: Db, u: Staffer, threadId: string, body: string): Promise<boolean> {
  const t = await staffThread(db, u, threadId);
  if (!t) return false;
  const now = new Date().toISOString();
  const { error } = await db.from("parent_messages").insert({ thread_id: threadId, school_id: u.schoolId, sender: "staff", staff_user_id: u.id, body, sent_at: now });
  if (error) { console.error("staff reply", error.code); return false; }
  await db.from("parent_threads").update({ last_message_at: now, last_sender: "staff", staff_read_at: now, status: "open" }).eq("id", threadId).eq("school_id", u.schoolId);
  return true;
}

export async function setThreadStatus(db: Db, u: Staffer, threadId: string, status: "open" | "closed"): Promise<boolean> {
  if (!(await staffThread(db, u, threadId))) return false;
  const { error } = await db.from("parent_threads").update({ status }).eq("id", threadId).eq("school_id", u.schoolId);
  return !error;
}

export async function markStaffRead(db: Db, u: Staffer, threadId: string): Promise<void> {
  if (!(await staffThread(db, u, threadId))) return;
  await db.from("parent_threads").update({ staff_read_at: new Date().toISOString() }).eq("id", threadId).eq("school_id", u.schoolId);
}

// ---------------------------------------------------------------------------
// Announcements (admins post; the school's teachers can read them)
// ---------------------------------------------------------------------------
export type SchoolAnnouncement = { id: string; audience: "school" | "class"; class_id: string | null; class_name: string | null; title: string; body: string; posted_at: string; posted_by: string | null };

export async function schoolAnnouncements(db: Db, schoolId: string, limit = 100): Promise<SchoolAnnouncement[]> {
  const { data } = await db.from("announcements").select("id, audience, class_id, title, body, posted_at, classes(name), users(name)")
    .eq("school_id", schoolId).is("removed_at", null).order("posted_at", { ascending: false }).limit(limit);
  return (data ?? []).map((a) => ({
    id: a.id as string, audience: a.audience as "school" | "class", class_id: (a.class_id as string | null) ?? null,
    class_name: (a.classes as unknown as { name: string } | null)?.name ?? null, title: a.title as string, body: a.body as string,
    posted_at: a.posted_at as string, posted_by: (a.users as unknown as { name: string } | null)?.name ?? null,
  }));
}

export async function postAnnouncement(db: Db, u: Staffer, a: { title: string; body: string; audience: "school" | "class"; classId: string | null }): Promise<string | null> {
  if (!isAdmin(u)) return null;
  if (a.classId) {
    const { data: c } = await db.from("classes").select("id").eq("id", a.classId).eq("school_id", u.schoolId).maybeSingle();
    if (!c) return null;
  }
  const { data, error } = await db.from("announcements").insert({ school_id: u.schoolId, audience: a.audience, class_id: a.audience === "class" ? a.classId : null, title: a.title, body: a.body, posted_by: u.id }).select("id").single();
  if (error) { console.error("announcement", error.code); return null; }
  return data.id as string;
}

export async function removeAnnouncement(db: Db, u: Staffer, id: string): Promise<boolean> {
  if (!isAdmin(u)) return false;
  const { data } = await db.from("announcements").update({ removed_at: new Date().toISOString() }).eq("id", id).eq("school_id", u.schoolId).is("removed_at", null).select("id");
  return !!data?.length;
}
