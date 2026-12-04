"use client";

/** The basket screen: two to ten markets, each with a side and a size, placed as one order that fills every leg or none. */

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { checkBasket, emptyRow, offeredBasket, previewOf, type BasketRow } from "@/lib/basket";
import { describePreviewRefusal } from "@/lib/basket-words";
import { MAX_MULTI_LEGS } from "@/lib/engine/multi-types";
import { fixedFromWire, formatFixedPlaces } from "@/lib/fixed";
import { actingAddress } from "@/lib/sub-accounts";
import { placeBasket } from "@/lib/store/basket-actions";

import { AMOUNT_INPUT } from "./amount-input";
import { useConsole, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";
import { Select } from "./Select";
import { useSignGate } from "./SignGate";
import { useMultiPreview } from "./use-multi-preview";

const INPUT = "min-h-11 w-full min-w-0 rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const LINK = "inline-flex min-h-11 items-center text-caption text-glow underline focus-visible:outline-2 focus-visible:outline-glow lg:min-h-0";
const SUBMIT = "min-h-11 rounded border border-glow bg-glow/10 px-4 py-2.5 text-caption text-glow hover:bg-glow/20 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 lg:min-h-0";
const SIDES = [{ value: "buy", label: "Buy" }, { value: "sell", label: "Sell" }] as const;
const usd = (wire: string) => `$${formatFixedPlaces(fixedFromWire(wire), 2)}`;

export function BasketPage() {
  const state = useConsole();
  const { store } = useSession();
  const id = useId();
  const gate = useSignGate(`${id}-gate`);
  const { wallet, protocolVersion, markets, busy } = state;
  const [rows, setRows] = useState<BasketRow[]>([emptyRow(1), emptyRow(2, "sell")]);
  const [next, setNext] = useState(3);
  const latest = useRef("");
  useEffect(() => { latest.current = JSON.stringify(rows); }, [rows]);
  const check = checkBasket(rows);
  const account = actingAddress(state);
  const preview = useMultiPreview(store, check.ok && account !== null ? previewOf(account, check.legs) : null);
  const answer = preview === "failed" ? null : preview;
  const symbolOf = (market: number) => markets.find((m) => m.id === market)?.symbol ?? `market ${market}`;
  const options = markets.filter((m) => m.open && m.knockOut === null).map((m) => ({ value: String(m.id), label: m.symbol }));
  const change = (key: number, part: Partial<BasketRow>) => setRows((all) => all.map((row) => (row.key === key ? { ...row, ...part } : row)));
  // A leg is sent at the price the server's preview showed for it. One it has not priced (a refused leg, and those after it) is sent at the market's mark, so a refusal can still be sent and seen; with no current preview, nothing is sent.
  const quotedFor = (index: number): bigint | null => {
    const priced = answer?.legs[index];
    if (priced !== undefined) return fixedFromWire(priced.fill.price);
    const leg = check.ok ? check.legs[index] : undefined;
    return answer === null || leg === undefined ? null : (markets.find((m) => m.id === leg.market)?.mark ?? null);
  };
  const quoted = check.ok ? check.legs.map((leg, index) => ({ ...leg, quoted: quotedFor(index) })) : [];
  const ready = check.ok && quoted.every((leg) => leg.quoted !== null) && !busy && !gate.blocked;
  const refusal = answer !== null && check.ok ? describePreviewRefusal(answer, check.legs, symbolOf) : null;
  const place = () => {
    if (!ready || !check.ok) return;
    const sent = JSON.stringify(rows);
    void placeBasket(store, quoted.map((leg) => ({ market: leg.market, side: leg.side, qty: leg.qty, quoted: leg.quoted ?? 0n }))).then((filled) => {
      // Only the draft that was sent is cleared: edits made while it was out are the trader's next order.
      if (!filled || latest.current !== sent) return;
      setRows([emptyRow(next), emptyRow(next + 1, "sell")]);
      setNext(next + 2);
    });
  };
  return (
    <div role="region" aria-label="Basket order" tabIndex={0} className="relative min-h-0 flex-1 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glow">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lead tracking-caps text-glow uppercase">Basket order</h2>
          <Link href="/" className={LINK}>Back to trading</Link>
        </div>
        {wallet === null && <p className="rounded-xl border border-line-2 p-4 text-caption text-fg-2">Connect a wallet from the top bar to place a basket order.</p>}
        {wallet !== null && protocolVersion !== null && !offeredBasket(protocolVersion) && <p className="rounded-xl border border-line-2 p-4 text-caption text-fg-2">This server does not take basket orders yet.</p>}
        {wallet !== null && offeredBasket(protocolVersion) && (
          <section aria-labelledby={`${id}-title`} className="rounded-xl border border-line-2 bg-ink-1 p-4">
            <h3 id={`${id}-title`} className="text-label tracking-caps text-fg-3 uppercase">Markets</h3>
            <p className="mt-2 text-caption leading-relaxed text-fg-2">Buy or sell in two to ten markets at once. Either every part of the order fills or none of it does.</p>
            <form onSubmit={(event) => { event.preventDefault(); place(); }}>
              <ul className="mt-3 space-y-3">
                {rows.map((row, index) => {
                  const priced = answer?.legs[index];
                  return (
                    <li key={row.key} className="grid grid-cols-[1fr_6rem] gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
                      <Select label={`Market ${index + 1}`} value={row.market === null ? "" : String(row.market)} options={options} onChange={(value) => change(row.key, { market: Number(value) })} />
                      <Select label="Side" value={row.side} options={SIDES} onChange={(value) => change(row.key, { side: value })} />
                      <label className="text-caption text-fg-2">Size<input {...AMOUNT_INPUT} value={row.size} inputMode="decimal" maxLength={24} onChange={(event) => change(row.key, { size: event.target.value })} className={`${INPUT} mt-1`} /></label>
                      {rows.length > 2 && <button type="button" onClick={() => setRows((all) => all.filter((each) => each.key !== row.key))} className={`${LINK} self-end`}>Remove<span className="sr-only"> market {index + 1}</span></button>}
                      {priced !== undefined && <p className="col-span-full text-label text-fg-3">Price {formatFixedPlaces(fixedFromWire(priced.fill.price), markets.find((m) => m.id === row.market)?.places ?? 2)}</p>}
                    </li>
                  );
                })}
              </ul>
              {rows.length < MAX_MULTI_LEGS && <button type="button" onClick={() => { setRows((all) => [...all, emptyRow(next)]); setNext(next + 1); }} className={`${LINK} mt-2`}>Add a market</button>}
              <div role="status" className="mt-3 space-y-1 text-caption leading-relaxed">
                {!check.ok && <p className="text-fg-3">{check.problem}</p>}
                {refusal !== null && <p className="text-ember">{refusal}</p>}
                {preview === "failed" && <p className="text-amber">The server could not price this order just now.</p>}
                {answer !== null && refusal === null && <p className="text-fg-2">After this order your equity would be {usd(answer.equity)} and the margin it needs {usd(answer.initial_margin)}.</p>}
              </div>
              <button type="submit" aria-disabled={!ready} aria-describedby={gate.describedBy} className={`${SUBMIT} mt-3`}>Place order</button>
              {gate.note}
              <Notice surface="basket" />
            </form>
          </section>
        )}
      </div>
    </div>
  );
}
