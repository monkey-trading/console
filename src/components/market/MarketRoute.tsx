"use client";

/** Reads the market's symbol from the page address, so the one static page serves every market. */

import { useSearchParams } from "next/navigation";

import { symbolOf } from "@/lib/market-link";

import { MarketPage } from "./MarketPage";

/** The page for the market the address names. */
export function MarketRoute() {
  return <MarketPage symbol={symbolOf(useSearchParams().get("symbol"))} />;
}
