import Link from "next/link";

/** The Help page for a church: the children's desk, rooms, services and safe pickup. No school pages are linked. */
export const CHURCH_SECTIONS = [
  { id: "desk", title: "Set up the desk tablet" },
  { id: "first", title: "Before the first service" },
  { id: "service", title: "Every service" },
  { id: "pickup", title: "Safe pickup" },
  { id: "after", title: "After the service" },
  { id: "problems", title: "When something goes wrong" },
] as const;

const A = "text-brand hover:underline";

export function ChurchHelp({ Section }: { Section: (p: { id: string; title: string; i: number; children: React.ReactNode }) => React.ReactNode }) {
  return (
    <>
      <Section id="desk" title="Set up the desk tablet" i={0}>
        <p>You need an Android tablet that can read smart cards (it has an NFC setting) and Google Chrome at the children&apos;s desk, plugged in. A label printer is optional, for wristbands.</p>
        <ol>
          <li>On the tablet, turn on <strong>NFC</strong>, the setting that lets it read cards (Settings → Connected devices), and update Chrome.</li>
          <li>In TapIn, go to <Link href="/devices" className={A}>Devices → Register kiosk</Link>, name it (for example “Children&apos;s desk”) and copy the token. It is shown once.</li>
          <li>On the tablet, open <strong>tapinsafe.app/kiosk</strong> in Chrome and paste the token. It opens as the children&apos;s check-in desk.</li>
          <li>Chrome menu → <strong>Add to Home screen</strong>, then open TapIn from the new icon so it runs full screen.</li>
          <li>Pin the app so nobody can leave it: Settings → Security → <em>App pinning</em> → On, then pin TapIn from Recent apps.</li>
        </ol>
        <p>Wristbands show only the child&apos;s first name, room, pickup code, an allergy mark, the service and the date. Never a surname or a phone number. Under <Link href="/settings" className={A}>Settings → Children&apos;s check-in desk</Link> you can also print a tag for the parent with the same code.</p>
        <p>If a tablet is lost, <strong>revoke</strong> it on the Devices page: it stops working at once.</p>
      </Section>

      <Section id="first" title="Before the first service" i={1}>
        <ol>
          <li><strong><Link href="/rooms" className={A}>Rooms</Link>:</strong> add each room with the ages it takes and how many children it holds, for example Crèche for ages 0 to 2. Every child goes to the room for their age. TapIn warns you if an age has no room.</li>
          <li><strong><Link href="/services" className={A}>Services</Link>:</strong> add each service with its day and times. Check-in opens by itself before each one and closes two hours after it ends. Midweek and one-off services work the same way.</li>
          <li><strong>Room leaders:</strong> add a login for each leader under <Link href="/settings" className={A}>Settings → Team</Link>, then choose their rooms on the Rooms page. A leader sees only the children in their own rooms.</li>
          <li><strong>Workers who release children:</strong> add them under <Link href="/staff" className={A}>Staff</Link> and give each one a staff card. Only a signed-in worker can release a child.</li>
          <li><strong><Link href="/families" className={A}>Families</Link>:</strong> register them at the welcome desk, or print the <Link href="/families/poster" className={A}>registration poster</Link> so parents fill in their own details on their phones. Nobody is registered until you approve them.</li>
          <li><strong>Family cards:</strong> on each family&apos;s page, give each parent their own card. Add any relative or driver the parents approve under <em>Others who may collect</em>, only for the children you tick.</li>
          <li><strong>Messages:</strong> under Settings, add the children&apos;s church head (told if a child is still waiting 15 minutes after a service) and the pastor (one summary after the day&apos;s last service). Use <strong>Send a test now</strong> to check.</li>
        </ol>
      </Section>

      <Section id="service" title="Every service" i={2}>
        <ul>
          <li><strong>Check-in:</strong> the parent holds their family card flat on the tablet and chooses the children with them today. Each child gets a wristband with the family&apos;s pickup code, and the parent gets the code on WhatsApp.</li>
          <li><strong>First-timers</strong> get a day pass on their phone when you register them. They show its QR code at the desk instead of a card.</li>
          <li><strong>No internet?</strong> Check-in keeps working: the tablet makes the codes itself and sends everything when the connection is back.</li>
          <li><strong>In the room:</strong> the leader opens <Link href="/room" className={A}>Room lists</Link> on their phone. Children appear as soon as they are checked in, with any allergy or care note. From there a leader can call a parent to the room (they get a WhatsApp), see when they have opened it, and move a child to another room for the day.</li>
          <li><strong>Emergency:</strong> the leader opens the list and ticks each child safe.</li>
        </ul>
      </Section>

      <Section id="pickup" title="Safe pickup" i={3}>
        <ol>
          <li>On the desk tablet, press <strong>Tap to collect</strong>. A worker taps their staff card to sign in. Signing in needs the internet.</li>
          <li>The parent taps their family card, or shows their QR pass, or gives the 6-digit code TapIn sent to their WhatsApp.</li>
          <li>The worker checks that the code on the screen matches the child&apos;s wristband, then releases the children.</li>
          <li>The parents get a WhatsApp saying who collected them and when.</li>
        </ol>
        <p><strong>A red “Do not release” screen means stop.</strong> The person isn&apos;t linked to this child, the card was reported lost, or the wristband doesn&apos;t match. Keep the child with you and call a leader.</p>
        <p>Someone the parents didn&apos;t add? The parent replies <strong>6</strong> to TapIn on WhatsApp and gets a one-day pickup code to pass on. That code works once.</p>
        <p>Every check-in, release and parent call is kept in a record that nobody can edit or delete.</p>
      </Section>

      <Section id="after" title="After the service" i={4}>
        <ul>
          <li>If a child is still waiting 15 minutes after the service, the children&apos;s church head gets a WhatsApp. You can choose to tell the parents too.</li>
          <li>The pastor gets one summary half an hour after the day&apos;s last service: how many children and families came, first-timers, parents called, and whether every child was collected.</li>
          <li><Link href="/families/first-timers" className={A}>First-timers</Link> lists new families after their first visit. If follow-up is on in Settings, they get your welcome message on WhatsApp.</li>
          <li><Link href="/reports" className={A}>Reports</Link> show attendance by service and room, and a care list of regular families not seen for 4 weeks. Use <strong>Excel</strong> to download.</li>
          <li><strong>Hall screen:</strong> under Settings, open the hall screen link on a TV in the main hall. It shows only the code of a parent being called, never a name, and clears after 5 minutes or when the child is collected.</li>
        </ul>
      </Section>

      <Section id="problems" title="When something goes wrong" i={5}>
        <ul>
          <li><strong>Card not recognised:</strong> the card isn&apos;t linked to a family yet. Register it at the welcome desk.</li>
          <li><strong>Lost family card:</strong> on the family&apos;s page, press <strong>Block card</strong>. Anyone who uses it gets the red Do not release screen. Then give the parent a new card.</li>
          <li><strong>“Check-in is closed”:</strong> no service is open right now. Check the times on the Services page, or open check-in for today from there.</li>
          <li><strong>A parent forgot their card:</strong> the worker types their phone number and TapIn sends a code to their WhatsApp. No phone either? Keep the child with you and call the other parent.</li>
          <li><strong>The tablet says it can&apos;t be reached and the card isn&apos;t saved:</strong> keep the child with you and call a leader. Never release a child you can&apos;t check.</li>
        </ul>
      </Section>
    </>
  );
}
