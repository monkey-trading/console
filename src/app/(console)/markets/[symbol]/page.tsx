/** A market's page: the trading server's own figures for one market, at `/markets/<symbol>`. It needs no wallet and, like the whole console, is not indexed. */

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { MarketPage } from "@/components/market/MarketPage";
import { SITE_NAME } from "@/lib/site";

/** The spellings a market's symbol takes: letters, digits and hyphens, as `BTC-USD`. */
const SYMBOL = /^[A-Za-z0-9-]{1,32}$/;

type Props = { params: Promise<{ symbol: string }> };

/** No symbol is known at build time, so each page is rendered once when first asked for and kept. */
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { symbol } = await params;
  return { title: `${SYMBOL.test(symbol) ? symbol.toUpperCase() : "Market"} | ${SITE_NAME}` };
}

export default async function Page({ params }: Props) {
  const { symbol } = await params;
  if (!SYMBOL.test(symbol)) notFound();
  return <MarketPage symbol={symbol} />;
}
