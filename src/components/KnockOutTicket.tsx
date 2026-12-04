"use client";

/**
 * The deal ticket of a knock-out market (from V103): a buy names the level at which the position closes, a sell only reduces it. The
 * range of levels, the margin held back and the premium paid only if the level is reached come from the market and the server's preview.
 */

import { useEffect, useId, useRef, useState } from "react";

import { signBlock } from "@/lib/engine/attestation";
import { formatFixedPlaces } from "@/lib/fixed";
import { displaySymbol } from "@/lib/knock-out";
import { describeKnockOutMargin, describeKnockOutRange, KNOCK_OUT_NOTE, KNOCK_OUT_SELL_NOTE } from "@/lib/knock-out-words";
import { fieldProblem, knockOutFigures, knockOutPreviewRequest, parseLevelText, rangeOf } from "@/lib/knock-out-ticket";
import { NO_LEVELS } from "@/lib/levels";
import { describeReject } from "@/lib/messages";
import { setupGate } from "@/lib/setup-steps";
import { placeOrder } from "@/lib/store/actions";
import { openSetup } from "@/lib/store/setup";
import { actingAddress } from "@/lib/sub-accounts";
import { parseSize, slippageBound, startingSize } from "@/lib/ticket";
import { tradingPaused } from "@/lib/trading-paused";
import { isPriced, isUnfed, unpricedWhy } from "@/lib/unpriced";
import { describeSchedule } from "@/lib/schedule";

import { AMOUNT_INPUT } from "./amount-input";
import { useConsole, useNodeFollow, useSession } from "./ConsoleProvider";
import { Notice } from "./Notice";
import { useKnockOutPreview } from "./use-knock-out-preview";
import { usePrefs } from "./use-prefs";

const INPUT = "mt-1 min-h-11 w-full rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";
const SIDE = "min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow";

/** The deal ticket for the selected knock-out market. */
export function KnockOutTicket() {
  const state = useConsole();
  const { store } = useSession();
  const { prefs } = usePrefs();
  const id = useId();
  const follow = useNodeFollow();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [typedSize, setTypedSize] = useState<string | null>(null);
  const [levelText, setLevelText] = useState("");
  const [profitText, setProfitText] = useState("");
  // Held from the press to the end of the whole order, its account read included, so the unchanged draft cannot be sent twice.
  const [sending, setSending] = useState(false);
  const draft = useRef("");
  const market = state.markets.find((m) => m.id === state.selected);
  const account = actingAddress(state);
  const held = state.account?.positions.find((p) => p.market === state.selected);
  const size = parseSize(typedSize ?? (market === undefined ? "" : (startingSize(market) ?? "")));
  const qty = size.kind === "qty" ? size.qty : 0n;
  const level = parseLevelText(levelText);
  useEffect(() => { draft.current = `${typedSize}|${levelText}|${profitText}|${side}`; }, [typedSize, levelText, profitText, side]);
  const request = market === undefined || account === null ? null : knockOutPreviewRequest(account, market.id, side, qty, level);
  const preview = useKnockOutPreview(store, request);
  if (market === undefined || market.knockOut === null) return null;
  const bull = market.knockOut.direction === "bull";
  const range = side === "buy" ? rangeOf(state, market, state.account, state.quotes[market.id]) : null;
  const figures = knockOutFigures(preview);
  const refusal = preview !== null && preview !== "failed" && preview.refused !== null ? describeReject(preview.refused) : null;
  const profit = profitText.trim() === "" ? null : parseLevelText(profitText);
  const paused = tradingPaused({
    handover: follow?.kind === "waiting" || (follow?.kind === "confirming" && follow.scheduled), unlisted: follow?.kind === "unlisted", open: market.open,
    scheduleWords: market.open ? null : describeSchedule(market.view.schedule), priced: isPriced(market), unfed: isUnfed(market.view.pricing), unpricedWhy: unpricedWhy(market.view.pricing), reduceOnly: market.reduceOnly,
  });
  const why = signBlock(state.attestation, state.stream, state.wallet?.readOnly === true);
  const setup = setupGate(state);
  const gate = !state.wallet ? "Connect a wallet to trade." : why !== null ? `Trading is unavailable because ${why}.` : setup === "reading" ? "Loading your account…" : setup === "needed" ? "To trade, sign the eligibility declaration and authorize this browser." : paused?.text ?? null;
  const problem = fieldProblem(side, levelText, profitText);
  const missing = qty === 0n ? "Enter a size." : side === "buy" && level === null ? "Enter the level at which the position closes." : side === "sell" && held === undefined ? "You hold no position in this knock-out to sell." : null;
  const ready = gate === null && problem === null && missing === null && figures !== null && !state.busy && !sending;
  // The trader's saved slippage bound, as the deal ticket sends it, held to the market's own.
  const slippage = slippageBound(prefs.slippageBps, market);
  const submit = () => {
    if (setup === "needed") return openSetup(store);
    if (!ready || figures === null) return;
    const levels = side === "buy" && level !== null ? { ...NO_LEVELS, stopLoss: level, guaranteed: true, takeProfit: profit } : undefined;
    const sent = `${typedSize}|${levelText}|${profitText}|${side}`;
    setSending(true);
    void placeOrder(store, { market: market.id, side, qty, kind: { kind: "market", quoted: figures.price, slippageBps: slippage }, reduceOnly: side === "sell", ...(levels === undefined ? {} : { levels }) }).then((placed) => {
      setSending(false);
      // Only what was sent clears: what the trader changed while it was out is their next order.
      if (placed && draft.current === sent) { setTypedSize(null); setLevelText(""); setProfitText(""); }
    }, () => setSending(false));
  };
  const places = market.places;
  return (
    <form className="p-4 sm:p-5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <h2 className="text-label tracking-caps text-fg-3 uppercase">Knock-out ticket · {market.name}</h2>
      <p className="mt-3 text-caption leading-relaxed text-fg-3">{KNOCK_OUT_NOTE}</p>
      <fieldset className="mt-4 grid grid-cols-2 gap-2">
        <legend className="sr-only">Side</legend>
        <button type="button" aria-pressed={side === "buy"} onClick={() => setSide("buy")} className={`${SIDE} ${side === "buy" ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>Buy</button>
        <button type="button" aria-pressed={side === "sell"} onClick={() => setSide("sell")} className={`${SIDE} ${side === "sell" ? "border-ember bg-ember/10 text-ember" : "border-line-2 text-fg-2"}`}>Sell</button>
      </fieldset>
      <div className="mt-4 rounded border border-edge px-2 py-3 text-center"><p className="text-label text-fg-3">{bull ? "Rises with the price" : "Gains when the price falls"}</p><p className="mt-1 text-data text-fg-2">{market.mark === null ? "—" : formatFixedPlaces(market.mark, places)}</p></div>
      <div className="mt-4">
        <label htmlFor={`${id}-size`} className="block text-caption text-fg-2">Size (contracts)</label>
        <input {...AMOUNT_INPUT} id={`${id}-size`} value={typedSize ?? (startingSize(market) ?? "")} inputMode="decimal" maxLength={24} onChange={(event) => setTypedSize(event.target.value)} className={INPUT} />
      </div>
      {side === "buy" ? (
        <>
          <div className="mt-4">
            <label htmlFor={`${id}-level`} className="block text-caption text-fg-2">Level (the price at which the position closes)</label>
            <input {...AMOUNT_INPUT} id={`${id}-level`} value={levelText} inputMode="decimal" maxLength={24} aria-describedby={`${id}-range`} onChange={(event) => setLevelText(event.target.value)} className={INPUT} />
            <p id={`${id}-range`} className="mt-1 text-label leading-relaxed text-fg-3">{range === null ? "The range of levels shows once the market's terms have loaded." : describeKnockOutRange(range, bull, places)}</p>
          </div>
          <div className="mt-4">
            <label htmlFor={`${id}-profit`} className="block text-caption text-fg-2">Take profit (optional)</label>
            <input {...AMOUNT_INPUT} id={`${id}-profit`} value={profitText} inputMode="decimal" maxLength={24} onChange={(event) => setProfitText(event.target.value)} className={INPUT} />
          </div>
        </>
      ) : <p className="mt-3 text-label leading-relaxed text-fg-3">{KNOCK_OUT_SELL_NOTE}</p>}
      <div aria-live="polite" className="mt-3 space-y-1 text-label leading-relaxed">
        {figures !== null && figures.margin !== null && figures.premium !== null && <p className="text-fg-2">{describeKnockOutMargin(figures.margin, figures.premium)}</p>}
        {figures !== null && side === "sell" && <p className="text-fg-2">This sells at about {formatFixedPlaces(figures.price, places)}.</p>}
        {refusal !== null && <p className="text-ember">{refusal}</p>}
        {preview === "failed" && <p className="text-amber">The server could not price this order just now.</p>}
        {problem !== null && <p className="text-ember">{problem}</p>}
      </div>
      <button type="submit" aria-disabled={!ready && setup !== "needed"} className="mt-4 min-h-12 w-full rounded border border-glow bg-glow/10 py-3 text-caption text-glow hover:bg-glow/20 lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3">
        {state.busy ? "Signing…" : setup === "needed" ? "Finish setup" : `Trade: ${side === "buy" ? "Buy" : "Sell"} ${displaySymbol(market.symbol)}`}
      </button>
      <Notice surface="ticket" />
      <div aria-live="polite" className="mt-3 space-y-1 text-label leading-relaxed text-fg-2">
        {gate !== null && <p>{gate}</p>}
        {gate === null && missing !== null && <p className="text-fg-3">{missing}</p>}
      </div>
    </form>
  );
}
