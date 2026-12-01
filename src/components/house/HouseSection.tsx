"use client";

/**
 * The House screen as a section (monkey-trading/console#311): its heading, the Overview, Risk and
 * Withdrawals tab bar, and the reads every tab shares. The section opens the house reads
 * (`openHousePanel`, `houseStats.setVisible`) once per visit, so the tab the route opens finds
 * them running; each card's own feeds follow it only while its tab is mounted.
 */

import { useEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { SECTIONS } from "@/lib/nav";

import { SectionTabs } from "../SectionTabs";
import { useHouseReads } from "./use-house-reads";

const SECTION = SECTIONS["/house"];

/** The House section: the heading and the sticky tab bar over the tab the route opens. */
export function HouseSection({ children }: { children: ReactNode }) {
  const { blocked, ready, fresh, simulated } = useHouseReads();
  const pathname = usePathname();
  const scrollRef = useRef<HTMLDivElement>(null);
  // A tab switch shows the new tab from its top. Below lg the document scrolls, at lg and up the region
  // does; resetting both is a no-op on whichever does not scroll at the breakpoint.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [pathname]);
  return (
    // Keyboard scrolling needs a tab stop on the scroll container, as on the other section pages.
    <div ref={scrollRef} role="region" aria-label="House details" tabIndex={0} className="relative min-h-0 flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow lg:overflow-y-auto lg:scroll-pt-12">
      <div className="mx-auto w-full max-w-[120rem] px-4 py-5 max-lg:min-h-dvh sm:px-6">
        <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="text-lead tracking-caps text-glow uppercase">House</h2>
          <p className="text-caption text-fg-3">
            {simulated
              ? "The house is the counterparty to every trade on the platform. This is a demo running in your browser, so every figure on this page is simulated."
              : "The house is the counterparty to every trade on the platform. Every figure on this page is verified as coming from the trading server, and a figure that fails verification is never displayed."}
          </p>
        </header>
        {blocked && <p className="mt-3 text-data text-fg-2">Figures will appear once the trading server has been verified and connected.</p>}
        {!blocked && ready && !fresh && <p className="mt-3 text-data text-fg-2">The figures have stopped updating, so they may be out of date.</p>}
        {!blocked && !ready && <p className="mt-3 text-data text-fg-2">{simulated ? "Loading the demo figures…" : "Loading figures…"}</p>}
        {/* The tab bar stays in view at the top of the scroll region; its background covers what scrolls under it. A level above the charts' crosshair readout, which is later in the tree at the same z. */}
        <div className="sticky top-0 z-20 -mx-4 mt-4 bg-ink-1 px-4 sm:-mx-6 sm:px-6">
          <SectionTabs section={SECTION} />
        </div>
        {children}
      </div>
    </div>
  );
}
