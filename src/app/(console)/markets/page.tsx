/** A market's page: the trading server's own figures for one market, at `/markets?symbol=<symbol>`. It needs no wallet and, like the whole console, is not indexed. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { MarketRoute } from "@/components/market/MarketRoute";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: `Market | ${SITE_NAME}` };

/** One static page for every market: the symbol is read in the browser, so no market renders on demand. */
export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-0 flex-1" />}>
      <MarketRoute />
    </Suspense>
  );
}
