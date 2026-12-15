import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/brand/logo";
import { PoweredBy } from "@/components/brand/powered-by";

export const instant = true;
export const metadata: Metadata = {
  title: "Privacy notice",
  description: "How TapIn handles children's, parents' and staff data for schools in Nigeria, under the Nigeria Data Protection Act 2023.",
  robots: { index: true, follow: true },
  alternates: { canonical: "/privacy" },
};

/** Public privacy notice for parents and staff (build plan §6, Nigeria Data Protection Act 2023). */
export default function PrivacyPage() {
  return (
    <main id="main" className="min-h-dvh bg-background px-4 py-10 sm:py-16">
      <article className="mx-auto max-w-2xl text-[15px] leading-relaxed text-ink [&_h2]:mb-2 [&_h2]:mt-10 [&_h2]:font-heading [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1.5 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
        <Link href="/login" aria-label="TapIn home"><Wordmark /></Link>
        <h1 className="mt-8 font-heading text-3xl font-semibold">Privacy notice</h1>
        <p className="text-muted-foreground">How TapIn handles children&apos;s and parents&apos; information. Last updated December 2026.</p>

        <h2>Who is responsible</h2>
        <p>Your child&apos;s <strong>school</strong> decides what attendance information is collected and why. It is the data controller. <strong>TapIn</strong> runs the attendance system for the school as its data processor, under a written agreement, and only acts on the school&apos;s instructions. For any question or request, contact your school&apos;s office first.</p>

        <h2>What we collect, and why</h2>
        <ul>
          <li><strong>The child&apos;s name, admission number and class</strong> — to know who is in school.</li>
          <li><strong>A photo</strong> — shown on the gate screen when the card is tapped, so staff can see that the right child is using the card. Only taken after a parent gives written consent.</li>
          <li><strong>The ID card&apos;s serial number</strong> — nothing is written to the card. It holds no name, photo or phone number.</li>
          <li><strong>Arrival and departure times</strong> — the school&apos;s attendance record.</li>
          <li><strong>Parents&apos; and guardians&apos; names and mobile numbers</strong> — to send arrival, departure, late and absence alerts by WhatsApp, and the one-time codes parents use to sign in.</li>
          <li><strong>Messages parents send to the TapIn WhatsApp number</strong> — for example asking about attendance, reporting an early pickup or asking for a pickup code — so the assistant can answer. These are deleted after 180 days.</li>
          <li><strong>Staff names and times</strong> for staff who sign in at the gate, and a photo only if the school chooses to take one.</li>
          <li><strong>Class taps</strong>, if the school uses class readers: when a child taps into a lesson, taps out (and why: toilet, sick bay, library, office) and comes back, and sick bay visits with the nurse&apos;s short note. This builds your child&apos;s day in the parent page.</li>
          <li><strong>Moments</strong>, if the school uses them and only with a parent&apos;s yes: a few photos a day, with every other child blurred. See below.</li>
          <li><strong>Requests for help and incident reports</strong>, if the school uses child safety. See below.</li>
        </ul>
        <p>We collect nothing else: no location tracking, no fingerprints, no face recognition, no advertising, and the information is never sold.</p>

        <h2>Your child&apos;s day and class updates</h2>
        <p>The parent page shows your child&apos;s day: arrival, lessons, time out of class, tuck-shop purchases, sick bay visits and who collected them. You choose what reaches you on WhatsApp about lessons: nothing (the default), the first lesson, every lesson (grouped, at most one message an hour), or only when something is unusual. Reply UPDATES OFF at any time.</p>

        <h2>Moments (photos)</h2>
        <ul>
          <li>Your child can appear clearly only if a parent or guardian says yes in the parent page. If anyone with parental responsibility says no, or nobody has answered, your child is blurred in every photo, including yours.</li>
          <li>A teacher takes the photo and taps each child&apos;s face to say who it is. There is no face recognition.</li>
          <li>Each family gets its own copy where only their child is clear and everyone else is blurred. Photos are never taken in toilets, changing rooms or the sick bay.</li>
          <li>You see the photo through a link that works for five minutes, marked with your first name and the date. Please don&apos;t forward it.</li>
          <li>The unblurred photo is deleted after 24 hours. Copies are deleted after the school&apos;s period (30 days unless the school chooses less or more, and never more than 90 days). If you say no, your child&apos;s copies are deleted straight away, and within 24 hours at the latest.</li>
          <li>Any parent can report a photo; it is hidden at once until the school checks it.</li>
        </ul>

        <h2>Child safety</h2>
        <ul>
          <li>A child can quietly ask for help by tapping their card and pressing &ldquo;I need to talk&rdquo;. Only the school&apos;s named safety leads and the principal see it. They talk to the child first and decide, with a written reason, whether and how parents are told, because sometimes a child&apos;s worry is about home.</li>
          <li>Teachers can report incidents (for example a fight or name-calling). The safety leads look into them. If your child was affected or involved, you get a calm message asking you to contact the school. We never tell one family another child&apos;s name.</li>
          <li>Each morning the system looks for big changes in a child&apos;s own pattern (for example buying much less food, or being out of class much more). It never labels a child; at most, the class teacher gets a quiet note to check in.</li>
          <li>Every view of this information is recorded, and the record can&apos;t be changed.</li>
        </ul>

        <h2>Churches: children&apos;s check-in</h2>
        <p>A church that uses TapIn keeps each family&apos;s name, the parents&apos; names and WhatsApp numbers, and each child&apos;s name, date of birth and any allergy or medical note a parent gives. A child&apos;s photo is kept only if a parent says yes. The church uses this to place children in the right room and return them to the right family. A child&apos;s allergy and medical notes are shown to the leader of the room they are in, and to no other leader. It records who collected each child, when, and which worker released them; that record can&apos;t be changed. If you register from the church&apos;s poster, the church checks your form first; forms nobody answers are deleted after 60 days. A church can delete a family and everything about it at any time: ask the church.</p>

        <h2>Who can see it</h2>
        <ul>
          <li>The school&apos;s administrators see their own school only. Class teachers see their own classes only, and don&apos;t see parents&apos; phone numbers.</li>
          <li>The gate screen shows only the child who just tapped: photo, name, class and time.</li>
          <li>So that the gate responds instantly, even without internet, the school&apos;s own registered gate device keeps a copy of its students&apos; names, classes, admission numbers, card numbers and small photos. Nothing else is kept on it: no phone numbers, parents&apos; details or attendance history. The copy is refreshed every few minutes, a removed child is dropped from it, and disconnecting the device erases it.</li>
          <li>Alerts and sign-in codes are sent by WhatsApp through Meta&apos;s WhatsApp Business Platform, which receives the phone number and the message. If a school also turns on text messages, those are sent through Termii, a Nigerian SMS provider, which receives the same.</li>
          <li>If the school uses a recorded voice at the gate, the greeting (for example &ldquo;Good morning, Chioma&rdquo;) is made by ElevenLabs, which receives only the child&apos;s first name. TapIn keeps the recording, so each name is sent once.</li>
          <li>Data is stored with Supabase (database and private photo storage), encrypted in transit and at rest. Photos are only ever shared through short-lived private links, or kept on the school&apos;s gate device as described above.</li>
        </ul>

        <h2>How long it is kept</h2>
        <p>While a child is at the school, except Moments (see above) and WhatsApp messages (180 days). When a child leaves, their records — attendance, card, photo, alerts, and parent details that no other child uses — are <strong>deleted automatically</strong> after the period the school sets (12 months unless the school chooses otherwise, and never more than 7 years).</p>

        <h2>Your rights</h2>
        <p>Under the Nigeria Data Protection Act 2023 you can ask the school to show you the information held about your child or you, correct it, or delete it; you can <strong>withdraw consent</strong> for the photo or for Moments at any time, and the photos are deleted straight away; and you can object or complain to the Nigeria Data Protection Commission (ndpc.gov.ng).</p>

        <h2>Security</h2>
        <p>Every school&apos;s data is kept separate by the database itself. Staff logins use strong passwords with optional two-factor codes, sessions end after 30 minutes of inactivity, every sensitive action is logged, and lost cards and gate devices can be blocked instantly.</p>

        <p className="mt-10 text-sm text-muted-foreground"><Link href="/login" className="font-medium text-brand hover:underline">Staff sign in</Link></p>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </article>
    </main>
  );
}
