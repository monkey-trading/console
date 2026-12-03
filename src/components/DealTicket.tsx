"use client";

/** The right pane: order type, side, size, the best bid and offer, and Trade; the rest sits under Market info. */

import Link from "next/link";
import { useId, useRef, useState } from "react";

import { signBlock } from "@/lib/engine/attestation";
import { formatFixedPlaces, parseFixed } from "@/lib/fixed";
import { EMPTY_FIELDS, type LevelFields } from "@/lib/level-check";
import { noLevels, offeredLevelDistance, offeredTrails } from "@/lib/levels";
import { ORDER_LABELS, ORDER_TYPES, type OrderType } from "@/lib/prefs";
import { formatMark } from "@/lib/price-format";
import { describeSchedule } from "@/lib/schedule";
import { setupGate } from "@/lib/setup-steps";
import { offeredBasket } from "@/lib/basket";
import { checkPair, offeredPairs, pairOrders, PAIRS_PROTOCOL } from "@/lib/pair";
import { pairTriggerNote, placeVerdict, singleOrderPreview } from "@/lib/pair-ticket";
import { placeOrder } from "@/lib/store/actions";
import { placePair } from "@/lib/store/pair-actions";
import { AMOUNT_INPUT } from "./amount-input";
import { SessionRefusalNote } from "./SessionRefusalNote";
import { openSetup } from "@/lib/store/setup";
import { formatTenthBpsFixed, formatTenthPercent } from "@/lib/spread-bands";
import { NO_FUNDS_SUB_ACCOUNT } from "@/lib/sub-accounts";
import { belowMinimum, contractUnit, MARGIN_SHORT, MARKET_CLOSED, NO_FUNDS, NO_SIZE, parseSize, REDUCE_ONLY, SLIPPAGE_CHOICES, slippageBound, sizeShown } from "@/lib/ticket";
import { currentParams, houseTermsNote, ticketFigures } from "@/lib/ticket-figures";
import { ticketLevels } from "@/lib/ticket-levels";
import { describeOrderMargin } from "@/lib/portfolio-words";
import { concernsHedge, previewKey, previewRequest, triggeredNote } from "@/lib/ticket-portfolio";
import { describeBestPrice } from "@/lib/tier-view";
import { tradingPaused } from "@/lib/trading-paused";
import { isPriced, isUnfed, unpricedWhy } from "@/lib/unpriced";
import { formatLeverage } from "@/lib/volume-tier";

import { CloseSummary } from "./CloseSummary";
import { useConsole, useNodeFollow, useSession } from "./ConsoleProvider";
import { LevelInputs } from "./LevelInputs";
import { MarketInfo } from "./MarketInfo";
import { PairChoice } from "./PairChoice";
import { PairInputs } from "./PairInputs";
import { PairShapes } from "./PairShapes";
import { Notice } from "./Notice";
import { SigningFor } from "./SigningFor";
import { useOrderPreviews } from "./use-order-previews";
import { usePairDraft } from "./use-pair-draft";
import { usePrefs } from "./use-prefs";

type Kind = OrderType;
const KINDS = ORDER_TYPES.map((value) => ({ value, label: ORDER_LABELS[value] }));
/** The longest form the ticket's hedge line takes, whose height it keeps. */
const LONGEST_HEDGE_LINE = describeOrderMargin(999_999_999_999_990_000n, 999_999_999_999_990_000n + 1n, 999_999_999_999_990_000n, true);
const INPUT = "mt-1 min-h-11 w-full rounded border border-edge bg-ink px-2 py-2 text-base text-fg lg:min-h-0 lg:text-data focus-visible:outline-2 focus-visible:outline-glow";

/** Links to the Funding page. */
function FundingLink() {
  return <Link href="/funding" className="-my-3.5 inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow lg:my-0 lg:min-h-0">Go to Funding</Link>;
}

/** Links to the Transfer form on the Accounts page. */
function TransferLink() {
  return <Link href="/accounts#transfer" className="-my-3.5 inline-flex min-h-11 items-center text-glow underline focus-visible:outline-2 focus-visible:outline-glow lg:my-0 lg:min-h-0">Go to Transfer</Link>;
}

/** The deal ticket for the selected market; `OrderTicket` remounts it per market so no typed value carries over. */
export function DealTicket() {
  const state = useConsole();
  const { store, prefs: prefStore } = useSession();
  const { prefs, sizes } = usePrefs();
  const id = useId();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  // Null until the trader picks one, so the ticket follows the Settings default; a pick is theirs and no default replaces it.
  const [chosenKind, setKind] = useState<Kind | null>(null);
  const kind = chosenKind ?? prefs.orderType;
  // Null until the trader edits the field, so the size follows the market's minimum as its mark moves; "" is a field they cleared.
  const [typedSize, setTypedSize] = useState<string | null>(null);
  const [price, setPrice] = useState("");
  const [chosenSlippage, setSlippage] = useState<number | null>(null);
  const [levelFields, setLevelFields] = useState<LevelFields>(EMPTY_FIELDS);
  const follow = useNodeFollow();
  const market = state.markets.find((m) => m.id === state.selected);
  // From V99 the ticket may place two linked orders in place of one; its draft is kept apart from the single order's.
  const held = state.account?.positions.find((p) => p.market === state.selected)?.qty ?? 0n;
  const pairDraft = usePairDraft(market, held);
  // A market order that concerns a hedge is previewed by the server at its exact size (#916); asked here, before any return, as a hook must be.
  const marketSize = market === undefined || kind !== "market" ? null : parseSize(sizeShown(typedSize, market, null, prefs.size === "last" ? (sizes[market.id] ?? null) : null));
  const hedgeRequest = market === undefined || marketSize?.kind !== "qty" ? null : singleOrderPreview(pairDraft.on, () => previewRequest(state, market, { side, qty: marketSize.qty, resting: false }));
  // The ticket is not asked about while it is off screen, as in a phone layout's other panes.
  const form = useRef<HTMLFormElement>(null);
  const previews = useOrderPreviews(store, hedgeRequest === null ? [] : [hedgeRequest], state.account, state.now, form);
  if (!market) return null;
  // One plain-words state for a paused market: a handover in progress, an operator on a node this build does not list, a
  // closed market, no usable price, or reduce-only. A node the console does not trust is the gate below, which comes first.
  const paused = tradingPaused({
    handover: follow?.kind === "waiting" || (follow?.kind === "confirming" && follow.scheduled),
    unlisted: follow?.kind === "unlisted",
    open: market.open,
    scheduleWords: market.open ? null : describeSchedule(market.view.schedule),
    priced: isPriced(market),
    unfed: isUnfed(market.view.pricing),
    unpricedWhy: unpricedWhy(market.view.pricing),
    reduceOnly: market.reduceOnly,
  });
  const triggerPrice = parseFixed(price);
  const size = sizeShown(typedSize, market, kind === "market" ? null : triggerPrice, prefs.size === "last" ? (sizes[market.id] ?? null) : null);
  const slippage = slippageBound(chosenSlippage ?? prefs.slippageBps, market);
  const parsedSize = parseSize(size);
  const qty = parsedSize.kind === "qty" ? parsedSize.qty : 0n;
  const live = state.signatures === "checked";
  // The stress levels' terms and the listing notices show only while the house state is current.
  const terms = currentParams(state);
  const order = { side, qty, slippageBps: slippage, resting: kind !== "market", triggerPrice };
  const { preview, prices, limits, spreadTiers, ownBands, orderProblem, close, closing, closeWithheld, offset } = ticketFigures(state, market, order, hedgeRequest === null ? null : { answer: previews.get(previewKey(hedgeRequest)) });
  // From V79 the order may name a take profit and a stop loss; a market that takes none shows no fields.
  const levels = ticketLevels(state, market, order, levelFields, { prices, limits });
  // The version arrives after the ticket first paints: until it does, the sections that wait on it are held as the newest version would show them.
  const awaitingVersion = state.protocolVersion === null && state.houseStateStatus === "pending";
  const heldLevels = awaitingVersion && levels === null ? ticketLevels({ ...state, protocolVersion: PAIRS_PROTOCOL }, market, order, levelFields, { prices, limits }) : null;
  const named = levels === null || noLevels(levels.named) ? undefined : levels.named;
  const pairing = pairDraft.on && offeredPairs(state.protocolVersion);
  const pairCheck = pairing ? checkPair(market, pairDraft.draft, held, limits) : null;
  // Either leg that only reduces a hedged position is executed when it triggers, whatever that does to the margin, as a single limit or stop is.
  const pairingNote = pairCheck === null ? null : pairTriggerNote(state.account, market.id, pairCheck);
  const triggered = triggeredNote(state.account, market.id, order, named !== undefined, concernsHedge(state, market.id, order));
  // A live node's quote already says whether it would decline for margin; the console's own estimate does not know its toxicity spread.
  // A size the field refuses says why, so the generic prompt would only repeat it.
  const listed = preview.problems.filter((p) => (!live || p !== MARGIN_SHORT) && (parsedSize.kind !== "refused" || p !== NO_SIZE));
  const sizeProblems = listed.filter((p) => p === belowMinimum(market.view.min_order_notional));
  const problems = listed.filter((p) => p !== NO_SIZE && !sizeProblems.includes(p));
  // A resting order past the tier's limit is stopped here, before anything is signed.
  if (orderProblem !== null) problems.push(orderProblem);
  if (kind === "market" && prices.problem !== null) (prices.problemIsSize ? sizeProblems : problems).push(prices.problem);
  if (parsedSize.kind === "refused") sizeProblems.push(parsedSize.message);
  if (kind !== "market" && triggerPrice === null) problems.push(price.trim() === "" ? "Enter a trigger price." : "Enter the trigger price in digits, such as 61250.50.");
  const sizeMissing = parsedSize.kind === "empty" || (parsedSize.kind === "qty" && qty === 0n);
  const blockSentence = (why: string | null) => (why === null ? null : `Trading is unavailable because ${why}.`);
  const readOnlyWhy = signBlock(state.attestation, state.stream, state.wallet?.readOnly === true);
  // Trading never registers a key: until the declaration is signed, this button reopens setup. A declared wallet is asked for its key when an order needs it.
  const setup = setupGate(state);
  const setupNote = setup === null ? null : setup === "reading" ? "Loading your account…" : "To trade, sign the eligibility declaration and authorize this browser.";
  // Why the console cannot sign comes first: a node it does not trust may never answer the read that setup waits on.
  // The paused state then names the one market-level reason, folding the ticket's own line for it.
  // A market no feed prices cannot be traded whatever the wallet or its setup, so that comes first.
  const unfed = paused?.cause === "unfed" ? paused.text : null;
  const gate = unfed ?? (!state.wallet ? "Connect a wallet to trade." : null) ?? blockSentence(readOnlyWhy) ?? setupNote ?? paused?.text ?? null;
  const folded = paused?.cause === "closed" ? MARKET_CLOSED : paused?.cause === "reduce_only" ? REDUCE_ONLY : null;
  const shownProblems = folded === null ? problems : problems.filter((p) => p !== folded);
  // An order that concerns a hedge waits for the server's preview of its size, which alone says whether it is admitted.
  const { canPlace, listed: listedProblems } = placeVerdict({ check: pairCheck, pairing, gate, busy: state.busy, single: { ready: shownProblems.length === 0 && sizeProblems.length === 0 && !sizeMissing && levels?.blocked !== true && offset?.awaited !== true, problems: shownProblems } });
  // A pair shows only what stops it as a whole here; each field's own refusal is under its field.
  const places = market.places;
  const show = (value: bigint | null) => (value === null ? "—" : formatMark(value, places));
  const submitPair = () => {
    const orders = pairCheck === null ? null : pairOrders(pairCheck);
    if (pairCheck === null || orders === null) return;
    // Only what was sent clears: a value the trader changed while the wallet was asking stays.
    const [sent, epoch] = [pairDraft.draft, pairDraft.epoch];
    void placePair(store, { market: market.id, qty: pairCheck.qty, orders }).then((placed) => { if (placed) pairDraft.clearSent(sent, epoch); });
  };
  const submit = () => {
    if (pairing) return submitPair();
    const base = { market: market.id, side, qty: preview.qty, reduceOnly: false, ...(named === undefined ? {} : { levels: named }) };
    // Only what was sent clears: a value the trader changed while the wallet was asking stays.
    const clearSent = (placed: boolean) => {
      if (!placed) return;
      prefStore.rememberSize(market.id, size);
      setTypedSize((now) => (now === typedSize ? null : now));
      setPrice((now) => (now === price ? "" : now));
      setLevelFields((now) => (now === levelFields ? EMPTY_FIELDS : now));
    };
    // A market order is sent at exactly the price the ticket shows for its side.
    if (kind === "market" && prices.price !== null) void placeOrder(store, { ...base, kind: { kind: "market", quoted: prices.price, slippageBps: slippage } }).then(clearSent);
    else if (kind !== "market" && triggerPrice !== null) void placeOrder(store, { ...base, kind: { kind, price: triggerPrice } }).then(clearSent);
  };
  return (
    <>
      <form ref={form} className="p-4 sm:p-5" onSubmit={(event) => { event.preventDefault(); if (setup === "needed") openSetup(store); else if (canPlace) submit(); }}>
        <h2 className="text-label tracking-caps text-fg-3 uppercase">Deal ticket · {market.symbol}</h2>
        {offeredPairs(state.protocolVersion) ? <PairChoice pair={pairing} onChange={pairDraft.setOn} basket={offeredBasket(state.protocolVersion)} /> : awaitingVersion && (
          // The version arrives after the ticket first paints; its row is held, unseen and inert, so the controls below stay where they are when it lands.
          <div aria-hidden="true" inert className="invisible"><PairChoice pair={false} onChange={() => undefined} /></div>
        )}
        {pairing ? (
          <PairShapes shape={pairDraft.draft.shape} onShape={pairDraft.chooseShape} held={held} symbol={market.symbol} />
        ) : (
          <>
            <fieldset className="mt-5 grid grid-cols-3 gap-2">
              <legend className="sr-only">Order type</legend>
              {KINDS.map(({ value, label }) => (
                <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)} className={`min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow ${kind === value ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>{label}</button>
              ))}
            </fieldset>
            {kind !== "market" && (
              <label className="mt-4 block text-caption text-fg-2">Trigger price
                <input {...AMOUNT_INPUT} value={price} inputMode="decimal" maxLength={24} onChange={(event) => setPrice(event.target.value)} className={INPUT} />
              </label>
            )}
            <fieldset className="mt-4 grid grid-cols-2 gap-2">
              <legend className="sr-only">Side</legend>
              <button type="button" aria-pressed={side === "buy"} onClick={() => setSide("buy")} className={`min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow ${side === "buy" ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>Buy / Long</button>
              <button type="button" aria-pressed={side === "sell"} onClick={() => setSide("sell")} className={`min-h-11 rounded border py-2.5 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-ember ${side === "sell" ? "border-ember bg-ember/10 text-ember" : "border-line-2 text-fg-2"}`}>Sell / Short</button>
            </fieldset>
          </>
        )}
        {pairing ? (
          // A pair's stops trigger on the market price, not on the quote of the size a single order would be, so that is the price shown.
          <div className="mt-4 rounded border border-edge px-2 py-3 text-center"><p className="text-label text-fg-3">Market price</p><p className="mt-1 text-data text-fg-2">{show(market.mark)}</p></div>
        ) : (
          <div className="mt-4 grid grid-cols-2 divide-x divide-line rounded border border-edge text-center">
            <div className="px-2 py-3"><p className="text-label text-fg-3">Bid (you sell)</p><p className={`mt-1 text-data ${side === "sell" ? "text-ember" : "text-fg-2"}`}>{show(prices.bid)}</p></div>
            <div className="px-2 py-3"><p className="text-label text-fg-3">Offer (you buy)</p><p className={`mt-1 text-data ${side === "buy" ? "text-glow" : "text-fg-2"}`}>{show(prices.offer)}</p></div>
            {/* The add-on comes and goes with the account's toxicity tier, so an unseen copy that carries it holds the line's wrapped height. */}
            <p className="col-span-2 grid border-t border-line px-2 py-2 text-label text-fg-3">
              <span className="col-start-1 row-start-1">{spreadLine(prices.spreadTenths, live, prices.toxicityBps)}</span>
              <span aria-hidden="true" className="invisible col-start-1 row-start-1">{spreadLine(prices.spreadTenths ?? 0, live, Math.max(prices.toxicityBps, 99))}</span>
            </p>
          </div>
        )}
        {(limits !== null || (!state.accountRead && (state.wallet !== null || !state.walletDecided))) && (
          // Held with dashes while the account is read, so the size field below does not move when the figures arrive.
          <div className="mt-2">
            <p id={`${id}-limits`} className="text-label text-fg-3">{limits === null ? "Your volume tier limits" : `Your volume tier ${limits.tier} limits`} in {market.symbol}</p>
            <dl aria-labelledby={`${id}-limits`} className="mt-1 grid grid-cols-3 gap-2 text-label text-fg-3">
              <div><dt>Best-price size</dt><dd className="mt-0.5 text-fg-2">{limits === null ? "—" : describeBestPrice(limits.bestPriceBound)}</dd></div>
              <div><dt>Max leverage</dt><dd className="mt-0.5 text-fg-2">{limits === null || limits.leverage === null ? "—" : `${formatLeverage(limits.leverage)}${limits.weekendSets ? " (weekend margin)" : ""}`}</dd></div>
              <div><dt>Working orders</dt><dd className="mt-0.5 text-fg-2">{limits === null ? "—" : `${limits.resting}${limits.orderLimit === null ? "" : ` of ${limits.orderLimit}`}`}</dd></div>
            </dl>
          </div>
        )}
        {pairing ? (
          pairCheck !== null && (
            <>
              <PairInputs market={market} draft={pairDraft.draft} check={pairCheck} onSize={pairDraft.setSize} onPrice={pairDraft.setPrice} />
              {pairingNote !== null && <p className="mt-2 text-label leading-relaxed text-fg-3">{pairingNote}</p>}
            </>
          )
        ) : (
          <>
            <div className="mt-4">
              <label htmlFor={`${id}-size`} className="block text-caption text-fg-2">Size (contracts)</label>
              <input {...AMOUNT_INPUT} id={`${id}-size`} value={size} inputMode="decimal" maxLength={24} aria-describedby={`${id}-size-note${offset === null ? "" : ` ${id}-hedge`} ${id}-size-problems`} onChange={(event) => setTypedSize(event.target.value)} className={INPUT} />
              <p id={`${id}-size-note`} className="mt-1 text-label text-fg-3">
                1 contract = 1 {contractUnit(market)} · {preview.notional === null || qty === 0n ? "Notional value —" : `Notional value ≈ $${formatFixedPlaces(preview.notional, 2)}`}{preview.notional !== null && qty > 0n && kind !== "market" && triggerPrice !== null && triggerPrice > 0n ? " at the trigger price" : ""}
              </p>
              {/* The line keeps its height while the next answer is awaited, held by an unseen copy of its longest form. */}
              {offset !== null && <p id={`${id}-hedge`} className="mt-1 grid text-label leading-relaxed text-fg-2"><span className="col-start-1 row-start-1">{offset.line}</span><span aria-hidden="true" className="invisible col-start-1 row-start-1">{LONGEST_HEDGE_LINE}</span></p>}
              <div id={`${id}-size-problems`} aria-live="polite" className="space-y-1 text-label leading-relaxed text-ember">
                {sizeMissing && <p className="mt-1 text-fg-3">{NO_SIZE}</p>}
                {sizeProblems.map((p) => <p key={p} className="mt-1">{p}</p>)}
              </div>
            </div>
            {closing !== null && <CloseSummary shape={closing} close={close} why={closeWithheld} side={side} places={market.places} converts={market.view.quote_currency !== undefined} />}
            {heldLevels !== null && <div aria-hidden="true" inert className="invisible"><LevelInputs title="Take profit and stop loss (optional)" check={heldLevels} fields={levelFields} onChange={() => undefined} trails /></div>}
            {levels !== null && <LevelInputs title="Take profit and stop loss (optional)" check={levels} fields={levelFields} onChange={setLevelFields} trails={offeredTrails(market.view, state.protocolVersion)} />}
            {triggered !== null && <p className="mt-2 text-label leading-relaxed text-fg-3">{triggered}</p>}
            <details className="mt-4 rounded border border-line-2">
              <summary className="px-3 py-3.5 text-caption lg:py-2 text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-glow">Advanced</summary>
              <fieldset className="px-3 pb-3">
                <legend className="sr-only">Max slippage</legend>
                <p className="text-caption text-fg-2">Max slippage</p>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {SLIPPAGE_CHOICES.filter((bps) => bps <= market.view.max_slippage_bps).map((bps) => (
                    <button key={bps} type="button" aria-pressed={slippage === bps} onClick={() => setSlippage(bps)} className={`min-h-11 rounded border py-2 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow ${slippage === bps ? "border-glow bg-glow/10 text-glow" : "border-line-2 text-fg-2"}`}>{bps} bps</button>
                  ))}
                </div>
                <p className="mt-2 text-label leading-relaxed text-fg-3">{kind === "market" ? "In a fast-moving market, the execution price of a market order may be worse than the price quoted on screen. Restricting the maximum slippage means orders that would fill at an adverse price are rejected." : "The maximum slippage applies only to market orders. A limit order is filled only at its limit price or better, and a stop order is executed at the prevailing market price once its trigger price is reached."}</p>
              </fieldset>
            </details>
          </>
        )}
        <button type="submit" aria-disabled={!canPlace && setup !== "needed"} className={`mt-4 min-h-12 w-full rounded border py-3 text-caption lg:min-h-0 focus-visible:outline-2 focus-visible:outline-glow aria-disabled:cursor-not-allowed aria-disabled:border-line-2 aria-disabled:bg-transparent aria-disabled:text-fg-3 ${pairing || side === "buy" ? "border-glow bg-glow/10 text-glow hover:bg-glow/20" : "border-ember bg-ember/10 text-ember hover:bg-ember/20"}`}>
          {state.busy ? "Signing…" : setup === "needed" ? "Finish setup" : pairing ? `Place ${pairDraft.draft.shape} orders` : `Trade: ${side === "buy" ? "Buy" : "Sell"} ${market.symbol}`}
        </button>
        <Notice surface="ticket" />
        {live && <div className="mt-3"><SigningFor /></div>}
        <div aria-live="polite" className="mt-3 space-y-1 text-label leading-relaxed text-ember">
          {gate && <p className="text-fg-2">{gate}</p>}
          {!gate && <SessionRefusalNote />}
          {!gate && listedProblems.map((p) => (p === NO_FUNDS && state.subAccounts.acting !== null ? <p key={p}>{NO_FUNDS_SUB_ACCOUNT} <TransferLink /></p> : <p key={p}>{p}{p === NO_FUNDS && <> <FundingLink /></>}</p>))}
        </div>
      </form>
      <MarketInfo market={market} spreadTiers={spreadTiers} ownBands={ownBands} preview={preview} side={side} price={kind === "market" ? prices.price : null} slippageBps={slippage} stress={terms?.stressLevels[market.stress] ?? null} closeoutBps={terms?.closeoutLevelBps ?? null} notice={terms === null ? null : (state.listingNotices[market.id] ?? null)} paramsNote={houseTermsNote(state)} levelDistance={pairing ? null : offeredLevelDistance(market.view, state.protocolVersion)} forOrder={!pairing} />
    </>
  );
}

/** The spread line under the prices: the executable spread for the size, and the account's toxicity add-on, named extra spread, when there is one. */
function spreadLine(spreadTenths: number | null, live: boolean, toxicityBps: number) {
  if (spreadTenths === null) return "No price is available for this order size yet.";
  return <>{live ? "Your spread" : "The spread"} for this order size is <span className="text-fg-2">{formatTenthPercent(spreadTenths)}</span> <span className="text-fg-3">({formatTenthBpsFixed(spreadTenths)})</span>{toxicityBps > 0 && <>, including an extra spread of <span className="text-fg-2">{toxicityBps} {toxicityBps === 1 ? "bp" : "bps"}</span> that applies to your account</>}.</>;
}
