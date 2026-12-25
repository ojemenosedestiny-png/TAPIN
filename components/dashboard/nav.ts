import {
  Banknote, Bell, BookOpen, History, ListChecks, LifeBuoy, Nfc, Wallet, CalendarCheck, CreditCard, FileBarChart, GraduationCap, Settings, Smartphone, Users, Building2, Presentation, UserRound, ShieldCheck, Siren, Tag, FileText, Repeat, ShoppingCart, Activity, Store, MessageSquareQuote, Receipt, HeartPulse, ShieldAlert as SafetyIcon, FileWarning, Camera, NotebookPen, MonitorPlay, CalendarDays, ClipboardCheck, ChartNoAxesColumn, Inbox, Megaphone, School, HousePlus, DoorOpen, Church, Baby, Award, Timer, Landmark, ReceiptText, WalletCards, Bus, FilePlus2, Globe, Images,
  type LucideIcon,
} from "lucide-react";
import { canAccessAs, type Area, type OrgKind, type Role } from "@/lib/auth/roles";
import type { Feature } from "@/lib/plans";

export type NavItem = { area: Area; label: string; href: string; icon: LucideIcon; feature?: Feature; /** Only for the school's safety leads and principal. */ safetyOnly?: boolean; /** Only for those who may see pay. */ payOnly?: boolean; /** Only for directors, admins and the media team. */ galleryOnly?: boolean };

const ITEMS: NavItem[] = [
  { area: "platform", label: "Schools", href: "/platform", icon: Building2 },
  { area: "platform", label: "Subscriptions", href: "/platform/subscriptions", icon: Repeat },
  { area: "platform", label: "Pricing", href: "/platform/pricing", icon: Tag },
  { area: "platform", label: "Quotes", href: "/platform/quotes", icon: FileText },
  { area: "platform", label: "Billing", href: "/platform/billing", icon: Wallet },
  { area: "platform", label: "Payouts", href: "/platform/payouts", icon: Banknote },
  { area: "platform", label: "System health", href: "/platform/health", icon: Activity },
  { area: "today", label: "Today", href: "/today", icon: CalendarCheck },
  { area: "setup", label: "Getting started", href: "/setup", icon: ListChecks },
  { area: "students", label: "Students", href: "/students", icon: GraduationCap },
  { area: "families", label: "Families", href: "/families", icon: HousePlus, feature: "church_checkin" },
  { area: "room", label: "Room lists", href: "/room", icon: Baby, feature: "church_checkin" },
  { area: "rooms", label: "Rooms", href: "/rooms", icon: DoorOpen, feature: "church_checkin" },
  { area: "services", label: "Services", href: "/services", icon: Church, feature: "church_checkin" },
  { area: "staff", label: "Staff", href: "/staff", icon: Users },
  { area: "lessons", label: "Lessons", href: "/lessons", icon: Presentation, feature: "lessons" },
  { area: "teach", label: "My teaching", href: "/teach", icon: School, feature: "teacher_portal" },
  { area: "scheme", label: "Scheme of work", href: "/scheme", icon: NotebookPen, feature: "scheme_of_work" },
  { area: "lesson", label: "Lesson mode", href: "/lesson", icon: MonitorPlay, feature: "lesson_loop" },
  { area: "quiz", label: "Quizzes", href: "/quiz", icon: ClipboardCheck, feature: "daily_quiz" },
  { area: "results", label: "Results", href: "/results", icon: Award, feature: "results" },
  { area: "tests", label: "Tests", href: "/tests", icon: Timer, feature: "cbt" },
  { area: "director-report", label: "Director's report", href: "/director-report", icon: ChartNoAxesColumn, feature: "briefing" },
  { area: "messages", label: "Messages", href: "/messages", icon: Inbox, feature: "parent_portal" },
  { area: "announcements", label: "Announcements", href: "/announcements", icon: Megaphone, feature: "parent_portal" },
  { area: "timetable", label: "Timetable", href: "/timetable", icon: CalendarDays, feature: "lesson_loop" },
  { area: "documents", label: "Documents", href: "/documents", icon: FileText, feature: "teacher_portal" },
  { area: "admissions", label: "Admissions", href: "/admissions", icon: FilePlus2, feature: "admissions" },
  { area: "website", label: "Website", href: "/website", icon: Globe, feature: "website" },
  { area: "transport", label: "Transport", href: "/transport", icon: Bus, feature: "transport" },
  { area: "pickup", label: "Safe pickup", href: "/pickup", icon: ShieldCheck, feature: "pickup" },
  { area: "emergency", label: "Emergency", href: "/emergency", icon: Siren, feature: "emergency" },
  { area: "wallet", label: "Tuck shop", href: "/wallet", icon: Store, feature: "wallet" },
  { area: "fees", label: "Fees", href: "/fees", icon: Receipt, feature: "fees" },
  { area: "payroll", label: "Payroll", href: "/payroll", icon: Landmark, feature: "payroll", payOnly: true },
  { area: "expenses", label: "Expenses", href: "/expenses", icon: ReceiptText, feature: "expenses" },
  { area: "my-pay", label: "My payslips", href: "/my-pay", icon: WalletCards, feature: "payroll" },
  { area: "moments", label: "Moments", href: "/moments", icon: Camera, feature: "moments" },
  { area: "gallery", label: "Albums", href: "/gallery", icon: Images, feature: "gallery", galleryOnly: true },
  { area: "incident-report", label: "Report an incident", href: "/incident-report", icon: FileWarning, feature: "child_safety" },
  { area: "safety", label: "Safety", href: "/safety", icon: SafetyIcon, feature: "child_safety", safetyOnly: true },
  { area: "sick-bay", label: "Sick bay", href: "/sick-bay", icon: HeartPulse, feature: "class_mode" },
  { area: "classes", label: "Classes", href: "/classes", icon: BookOpen },
  { area: "cards", label: "Cards", href: "/cards", icon: CreditCard },
  { area: "enroll", label: "Enrol cards", href: "/enroll", icon: Nfc },
  { area: "devices", label: "Devices", href: "/devices", icon: Smartphone },
  { area: "orders", label: "Order cards and kiosks", href: "/orders", icon: ShoppingCart },
  { area: "alerts", label: "Alerts", href: "/alerts", icon: Bell },
  { area: "notes", label: "Teacher notes", href: "/notes", icon: MessageSquareQuote, feature: "teacher_notes" },
  { area: "reports", label: "Reports", href: "/reports", icon: FileBarChart },
  { area: "my-report", label: "My report", href: "/my-report", icon: UserRound },
  { area: "settings", label: "Settings", href: "/settings", icon: Settings },
  { area: "activity", label: "Activity log", href: "/activity", icon: History },
  { area: "help", label: "Help", href: "/help", icon: LifeBuoy },
];

export function navFor(role: Role, kind: OrgKind | null = "school"): NavItem[] {
  // A church's reports are a feature of their own.
  return ITEMS.filter((i) => canAccessAs(role, i.area, kind)).map((i) => (kind === "church" && i.area === "reports" ? { ...i, feature: "church_reports" as const } : i));
}
