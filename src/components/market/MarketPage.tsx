"use client";

/**
 * A market's page: the figures that come from the trading server's own record of every trade, shown in
 * one place with nothing from outside it. It needs no wallet. Its reads run only while the page is open
 * and the node is trusted, as the House page's do.
 */

import Link from "next/link";
import { useCallback } from "react";

import type { AssetClass } from "@/lib/engine/types";
import { formatMark } from "@/lib/price-format";
import type { ConsoleState } from "@/lib/store/state";
import { marketStatus, STATUS_LABELS } from "@/lib/unpriced";

import { useSession } from "../ConsoleProvider";
import { CloseoutMap } from "../house/CloseoutMap";
import { ExposureChart, VolumeChart } from "../house/Charts";
import { useSelected } from "../house/use-feed";
import { useHouseReads } from "../house/use-house-reads";
import { FinancingPanel } from "./FinancingPanel";
import { MarketFigures } from "./MarketFigures";
import { MarketTerms } from "./MarketTerms";
import { PriceStatistics } from "./PriceStatistics";

const LINK = "text-caption text-glow hover:text-glow-hover focus-visible:outline-2 focus-visible:outline-glow";

interface Identity {
  id: number;
  symbol: string;
  name: string;
  assetClass: AssetClass;
}

/** The price and status line, which changes with every price. */
function PriceLine({ market }: { market: number }) {
  const select = useCallback((s: ConsoleState) => {
    const m = s.markets.find((x) => x.id === market);
    return m === undefined ? null : { price: m.mark === null ? "—" : formatMark(m.mark, m.places), status: STATUS_LABELS[marketStatus(m)] };
  }, [market]);
  const line = useSelected(select);
  if (line === null) return null;
  return <p className="text-data text-fg-2"><span className="text-fg">{line.price}</span> · {line.status}</p>;
}

/** The page for the market named by `symbol`, as the route spells it. */
export function MarketPage({ symbol }: { symbol: string }) {
  const { store } = useSession();
  const { blocked, ready, fresh, simulated } = useHouseReads();
  const select = useCallback((s: ConsoleState): Identity | null => {
    const m = s.markets.find((x) => x.symbol.toUpperCase() === symbol.toUpperCase());
    return m === undefined ? null : { id: m.id, symbol: m.symbol, name: m.name, assetClass: m.view.asset_class };
  }, [symbol]);
  const market = useSelected(select);
  return (
    <div role="region" aria-label="Market details" tabIndex={0} className="relative min-h-0 flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow lg:overflow-y-auto">
      <div className="mx-auto w-full max-w-[120rem] px-4 py-5 max-lg:min-h-dvh sm:px-6">
        <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="text-lead tracking-caps text-glow uppercase">{market === null ? symbol : market.symbol.replace("-", " / ")}</h2>
          {market !== null && <p className="text-caption text-fg-3">{market.name}</p>}
          {market !== null && <PriceLine market={market.id} />}
          {market !== null && <Link href="/" onClick={() => store.select(market.id)} className={LINK}>Trade this market</Link>}
        </header>
        <p className="mt-1 text-caption text-fg-3">
          {simulated
            ? "These figures describe all traders in this market, not only you. This is a demo running in your browser, so every figure on this page is simulated."
            : "These figures describe all traders in this market, not only you. Every figure on this page is verified as coming from the trading server, and a figure that fails verification is never displayed."}
        </p>
        {blocked && <p className="mt-3 text-data text-fg-2">Figures will appear once the trading server has been verified and connected.</p>}
        {!blocked && ready && !fresh && <p className="mt-3 text-data text-fg-2">The figures have stopped updating, so they may be out of date.</p>}
        {!blocked && !ready && <p className="mt-3 text-data text-fg-2">{simulated ? "Loading the demo figures…" : "Loading figures…"}</p>}
        {ready && market === null && (
          <p className="mt-3 text-data text-fg-2">This trading server does not list a market called {symbol}. <Link href="/" className={LINK}>Return to trading</Link> to choose from the markets it lists.</p>
        )}
        {ready && market !== null && (
          // The panels stay mounted while the node is not trusted, hidden, so each keeps its choices.
          <div hidden={blocked} className="mt-4 flex flex-col gap-2">
            <div className="flex flex-col gap-2 xl:grid xl:grid-cols-12">
              <MarketFigures market={market.id} className="xl:col-span-4" />
              <CloseoutMap only={market.id} className="min-h-[34rem] xl:col-span-8" />
            </div>
            <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
              <ExposureChart only={market.id} className="min-h-72" />
              <VolumeChart market={market.id} className="min-h-72" />
            </div>
            <div className="grid grid-cols-1 gap-2 xl:grid-cols-12">
              <FinancingPanel market={market.id} className="xl:col-span-4" />
              <PriceStatistics market={market.id} assetClass={market.assetClass} className="xl:col-span-5" />
              <MarketTerms market={market.id} className="xl:col-span-3" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
