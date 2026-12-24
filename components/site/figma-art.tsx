/* eslint-disable @next/next/no-img-element -- small static SVG drawings from the TapIn website design */
/** Drawings from the TapIn website design (Figma), built from its own SVG parts so they stay sharp at any size. */

/** The hero picture: a contactless reader with a student card, on the deep navy-to-teal card.
 *  Animated in a 6-second loop (site.css, "Hero motion"): the card taps the reader, the screen lights up,
 *  rings ripple out and the parent's WhatsApp message arrives. Still under reduced motion. */
export function HeroArt() {
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden">
      <div className="f-field absolute flex inset-[21.82%_2.43%_6.23%_2.43%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="-rotate-18 flex-none h-[hypot(11.1369cqw,54.2775cqh)] w-[hypot(88.8631cqw,-45.7225cqh)]">
          <div className="relative size-full"><div className="absolute inset-[-0.23%_0]"><img alt="" className="block max-w-none size-full" src="/site/signal-field.svg" /></div></div>
        </div>
      </div>
      <div className="f-float absolute flex inset-[8.9%_8.54%_19.13%_45.87%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="flex-none h-[hypot(19.8064cqw,80.1352cqh)] rotate-[-18.08deg] skew-x-[-7.46deg] w-[hypot(80.1936cqw,-19.8648cqh)]">
          <div className="relative size-full"><div className="absolute inset-[-0.24%_-0.17%_-0.13%_-0.31%]"><img alt="" className="block max-w-none size-full" src="/site/housing.svg" /></div></div>
        </div>
      </div>
      <div className="f-float f-screen absolute flex inset-[14.31%_16.59%_36.78%_49.03%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="flex-none h-[hypot(17.2022cqw,77.2388cqh)] rotate-[-18.08deg] skew-x-[-7.46deg] w-[hypot(82.7978cqw,-22.7612cqh)]">
          <div className="relative size-full"><img alt="" className="absolute block inset-0 max-w-none size-full" src="/site/reader-display.svg" /></div>
        </div>
      </div>
      <span className="f-ripple" /><span className="f-ripple" /><span className="f-ripple" />
      <span className="f-led" />
      <div className="f-tapcard absolute flex inset-[54.05%_35.93%_8.91%_21.11%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="flex-none h-[hypot(15.4153cqw,67.2962cqh)] rotate-[-15.55deg] skew-x-[2.1deg] w-[hypot(84.5847cqw,-32.7038cqh)]">
          <div className="relative size-full"><div className="absolute inset-[-0.51%_-0.16%_-0.28%_-0.29%]"><img alt="" className="block max-w-none size-full" src="/site/student-pass.svg" /></div></div>
        </div>
      </div>
    </div>
  );
}

/** The ID card drawing for the device row (360 × 180). */
export function PassArt() {
  return (
    <div aria-hidden className="relative h-[180px] w-[360px] max-w-full overflow-hidden">
      <div className="absolute inset-[78.21%_21.79%_11.54%_21.79%]"><img alt="" className="absolute block inset-0 max-w-none size-full" src="/site/pass-base1.svg" /></div>
      <div className="absolute inset-[73.59%_13.08%_10%_13.08%]"><div className="absolute inset-[-1.56%_-0.17%]"><img alt="" className="block max-w-none size-full" src="/site/pass-base2.svg" /></div></div>
      <div className="absolute inset-[71.03%_7.18%_7.44%_7.18%]"><div className="absolute inset-[-1.19%_-0.15%]"><img alt="" className="block max-w-none size-full" src="/site/pass-base3.svg" /></div></div>
      <div className="absolute flex inset-[20.73%_23.2%_16.64%_31.84%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="flex-none h-[hypot(-8.74354cqw,79.2507cqh)] rotate-9 w-[hypot(91.2565cqw,20.7493cqh)]">
          <div className="relative size-full"><img alt="" className="absolute block inset-0 max-w-none size-full" src="/site/pass-back.svg" /></div>
        </div>
      </div>
      <div className="absolute flex inset-[19.85%_27.01%_11.21%_26.87%] items-center justify-center" style={{ containerType: "size" }}>
        <div className="-rotate-12 flex-none h-[hypot(11.9054cqw,74.945cqh)] w-[hypot(88.0946cqw,-25.055cqh)]">
          <div className="relative size-full"><div className="absolute inset-[-0.49%_-0.31%_0_-0.31%]"><img alt="" className="block max-w-none size-full" src="/site/pass-front.svg" /></div></div>
        </div>
      </div>
    </div>
  );
}

/** One of the single-file device drawings (gate kiosk, class reader), 360 × 180. */
export function DeviceArt({ src }: { src: string }) {
  return <img alt="" aria-hidden src={src} width={360} height={180} className="block h-[180px] w-[360px] max-w-full" />;
}

/** The morning check-in chart in the dashboard preview. */
export function ChartArt() {
  return (
    <div aria-hidden className="relative h-[83px] w-full overflow-hidden">
      <div className="absolute inset-[18.07%_0_16.87%_0]"><div className="absolute inset-[-0.93%_0]"><img alt="" className="block max-w-none size-full" src="/site/chart-grid.svg" /></div></div>
      <div className="absolute inset-[8.43%_0_16.87%_0]"><img alt="" className="absolute block inset-0 max-w-none size-full" src="/site/chart-fill.svg" /></div>
      <div className="absolute inset-[8.43%_0_24.1%_0]"><div className="absolute inset-[-1.82%_0_-1.96%_0]"><img alt="" className="block max-w-none size-full" src="/site/chart-line.svg" /></div></div>
    </div>
  );
}

/** The contactless rings behind the demo banner. */
export function RingsArt() {
  return (
    <div aria-hidden className="pointer-events-none absolute -top-[18px] right-[-30px] h-[255px] w-[455px] max-sm:opacity-40">
      <div className="absolute inset-[-43.83%_-26.65%_-45.79%_25.44%]"><img alt="" className="absolute block inset-0 max-w-none size-full" src="/site/rings.svg" /></div>
    </div>
  );
}

/** The reader scene on its navy-to-teal card, with the parent's WhatsApp message arriving after each tap.
 *  Used on the TapIn website, the sign-in panel and every school website. Motion lives in globals.css. */
export function TapScene({ label, message = "Chioma arrived at school at 7:42 AM.", from = "TapIn", className = "" }: { label?: string; message?: string; from?: string; className?: string }) {
  return (
    <div className={`tap-scene relative aspect-[630/526] w-full overflow-hidden rounded-[22px] bg-[linear-gradient(124.6deg,#102843_9.8%,#1e6b70_91%)] ${className}`}>
      <HeroArt />
      {label && <p aria-hidden className="absolute left-[4%] top-[4.5%] m-0 whitespace-pre rounded-md bg-[#183f53] px-3 py-2 text-[10px] font-semibold leading-3 tracking-[0.09em] text-[#f8dc82]">{label}</p>}
      <div aria-hidden className={`tap-toast absolute left-[4%] flex w-[min(280px,64%)] gap-3 rounded-[18px] bg-white p-3 text-[#10263e] shadow-[0_24px_48px_rgb(0_0_0/0.28)] sm:p-4 ${label ? "top-[12.5%]" : "top-[6%]"}`}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[#087455] sm:size-9">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
        </span>
        <span className="min-w-0">
          <span className="block text-[11px] font-bold text-[#5d7385] sm:text-xs">WhatsApp · now</span>
          <span className="mt-0.5 block text-[12px] font-medium leading-snug sm:text-sm">{from}: {message}</span>
        </span>
      </div>
    </div>
  );
}
