/** Bets in words: the questions, their prices and times, why one cannot be bet on, the engine's refusals and the history's lines. */

import type { BinaryExpiryKind, BinaryEvent, BinaryUntradable } from "./engine/binary-types";
import type { HistoryEvent } from "./engine/types";
import { fixedFromWire, formatFixedPlaces, formatUsd, parseFixed, SCALE, type Fixed } from "./fixed";
import type { BetProblem, BetSide } from "./bets";
import { formatSpanWords } from "./time";

/** What a bet is and what it costs, at the top of the page. */
export const BETS_INTRO_NOTE = "A bet is a yes or no question about where BTC-USD or ETH-USD will settle at a set time. Each contract pays 1 USDC if your answer is right and nothing if it is wrong, so the price you pay is the most you can lose.";
/** When a bet is cancelled; what settling means, and when each expiry closes, is said beside the questions (`SETTLE_NOTE`, `cutoffText`). */
export const BETS_RULES_NOTE = "If the price feed was unavailable for more than five of the 30 minutes before expiry, every bet on that expiry is cancelled and the price paid is refunded in full.";
/** What settling means, once, beside the questions that ask it. */
export const SETTLE_NOTE = "A question settles at the average of the index over the 30 minutes before its expiry time, not at the price at that moment.";
/** What a bet does not have. */
export const BETS_COSTS_NOTE = "A bet needs no margin and has no financing charge, profit fee, stop loss or take profit. The difference between the buying and selling prices is its only cost.";
/** What selling a bet back does. */
export const SELL_BACK_TIP = "Selling back closes the whole holding at the current selling price, which may be less than you paid.";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The day of `ms` as a sentence names it, in UTC: `7 December`, or with `weekday` `Friday 11 December`. */
export function betDay(ms: number, weekday = false): string {
  const date = new Date(ms);
  const day = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ""}`;
  return weekday ? `${WEEKDAYS[date.getUTCDay()] ?? ""} ${day}` : day;
}

/** `08:00`, the time of day of `ms` in UTC. */
function clockOf(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

/** A strike as dollars: whole dollars where it is whole, else with cents, such as `$100,000` or `$2,612.50`. */
export function formatStrike(strike: Fixed): string {
  return `$${formatFixedPlaces(strike, strike % SCALE === 0n ? 0 : 2)}`;
}

/** A contract's price to the tenth of a cent, such as `$0.423`; `up` rounds an averaged price up, so it never shows less than was paid. */
export function formatBetPrice(price: Fixed, up = false): string {
  const tenth = SCALE / 1_000n;
  return `$${formatFixedPlaces(up && price % tenth !== 0n ? (price / tenth + 1n) * tenth : price, 3)}`;
}

/**
 * An amount of a bet to the tenth of a cent, as its prices are, such as `$4.23` or `$2.115`; `up` rounds a part of a tenth of a cent up,
 * for a figure that must not understate, and otherwise it is truncated, as the console's other amounts are.
 */
export function formatBetAmount(value: Fixed, up = false): string {
  const tenth = SCALE / 1_000n;
  const shown = up && value % tenth !== 0n ? (value / tenth + 1n) * tenth : value;
  return `$${formatFixedPlaces(shown, 3).replace(/(\.\d\d)0$/, "$1")}`;
}

/** A slippage bound of `bps` of the 1 USD a contract pays, as an amount a contract, such as `$0.0025`. */
export function formatBetBound(bps: number): string {
  return `$${formatFixedPlaces((SCALE * BigInt(bps)) / 10_000n, 4).replace(/(\.\d\d\d)0$/, "$1")}`;
}

/** Why the ticket's most-you-can-lose figure is exact: the order is filled within its bound of the price shown, or refused. */
export function describeMaxLoss(boundBps: number, maxCost: Fixed): string {
  return `Your order is filled at no more than ${formatBetBound(boundBps)} a contract above the price shown, or it is refused, so you cannot lose more than ${formatBetAmount(maxCost, true)} on this bet.`;
}

/** A count of whole contracts, such as `1,200`. */
export function formatContracts(contracts: Fixed): string {
  return formatFixedPlaces(contracts, 0);
}

/** What a question asks of `underlying`'s asset, named by the symbol's first part, such as BTC: its subject and the condition. */
function questionParts(underlying: string, strike: Fixed, expiryMs: number): { asset: string; condition: string } {
  return { asset: underlying.split("-")[0] ?? underlying, condition: `at or above ${formatStrike(strike)} at ${clockOf(expiryMs)} UTC on ${betDay(expiryMs)}` };
}

/** The question a strike asks, of the settlement, which the index's average over the window before expiry decides: `Will BTC settle at or above $100,000 at 08:00 UTC on 7 December?` */
export function betQuestion(underlying: string, strike: Fixed, expiryMs: number): string {
  const { asset, condition } = questionParts(underlying, strike, expiryMs);
  return `Will ${asset} settle ${condition}?`;
}

/** The question as a clause, such as `whether BTC will settle at or above $100,000 at 08:00 UTC on 7 December`, which `describeBetRequest` and the history's lines share. */
function questionClause(underlying: string, strike: Fixed, expiryMs: number): string {
  const { asset, condition } = questionParts(underlying, strike, expiryMs);
  return `whether ${asset} will settle ${condition}`;
}

/** What a bet's request does, as a wallet asked to confirm it reads it after "Confirm the request in your wallet to". */
export function describeBetRequest(action: "buy" | "sell", side: BetSide, contracts: Fixed, price: Fixed, underlying: string, strike: Fixed, expiryMs: number): string {
  return `${action === "buy" ? "buy" : "sell back"} ${contractsOf(contracts, side)} at ${formatBetPrice(price)} each on ${questionClause(underlying, strike, expiryMs)}`;
}

/** An expiry's name in a list: `Daily, 7 December 08:00 UTC` or `Weekly, Friday 11 December 08:00 UTC`. */
export function expiryName(kind: BinaryExpiryKind, expiryMs: number): string {
  return `${kind === "daily" ? "Daily" : "Weekly"}, ${betDay(expiryMs, kind === "weekly")} ${clockOf(expiryMs)} UTC`;
}

/** When an expiry's bets close, at `now`, from its own cut-off, which the engine's terms set and may move. */
export function cutoffText(expiryMs: number, cutoffMs: number, now: number): string {
  if (now >= cutoffMs) return "Bets on this expiry have closed and will settle at expiry.";
  return `Bets close in ${formatSpanWords(cutoffMs - now)}, ${formatSpanWords(expiryMs - cutoffMs)} before expiry. Nothing on this expiry can be bought or sold from then until it settles.`;
}

/**
 * `text`, an error of the last Buy, where its question is not on screen: a sentence naming the question, then the error's own sentences,
 * unchanged. Every error a Buy can meet is at most two sentences, so this is at most three (`bet-off-screen.test.ts`).
 */
export function lastOrderOn(question: string, text: string): string {
  return `Your last order was on the question “${question}”. ${text}`;
}

/** Why a question cannot be bet on now, as its row says it. */
export function untradableText(reason: BinaryUntradable, underlying: string): string {
  switch (reason) {
    case "past_cutoff": return "This question has closed, and nothing can be bought or sold until it settles.";
    case "no_level":
    case "stale_level": return "Prices for this question are temporarily unavailable.";
    case "no_index": return `The ${underlying} price feed is unavailable, so this question cannot be priced.`;
    case "no_quote": return "This question cannot be priced at the moment.";
    case "reduce_only": return "Only sales of bets already held are accepted at the moment.";
  }
  return unnamedReason(reason);
}

/** The text for a reason the switch above does not name; `never` makes a new member a type error there. */
function unnamedReason(reason: never): string {
  void reason;
  return "This question cannot be bet on at the moment.";
}

/** Why the ticket does not send a bet, under its Buy button. */
export function describeBetProblem(problem: BetProblem): string {
  switch (problem.kind) {
    case "contracts": return "Enter a whole number of contracts, at least one.";
    case "capacity": return problem.max === 0n ? "The house has reached its limit for this side of the question, so no more contracts can be bought." : `The house can take at most ${formatContracts(problem.max)} more contract${problem.max === SCALE ? "" : "s"} on this side of the question. Please enter a smaller number.`;
    case "cash": return `Insufficient funds. These contracts cost ${formatBetAmount(problem.cost, true)}, but you can spend at most ${formatUsd(problem.available)} at the moment, which is the cash you could withdraw.`;
  }
  return unnamedProblem(problem);
}

/** The text for a problem the switch above does not name; `never` makes a new member a type error there. */
function unnamedProblem(problem: never): string {
  void problem;
  return "This bet cannot be placed.";
}

/** The engine's `binary_unavailable` reasons, by pattern, in plain words; exported for the test that every one stays short enough to name its question. */
export const SAYINGS: readonly [RegExp, string][] = [
  [/^past the cut-off/, "This question has closed, so your order was not accepted. Nothing can be bought or sold on it until it settles."],
  [/^(the volatility level is stale|no volatility level has been set|the series' model is gone)$/, "Prices for this question are temporarily unavailable, so your order was not accepted. Please try again shortly."],
  [/^the underlying has no index$/, "The price feed for this market is unavailable, so your order was not accepted. Please try again once prices resume."],
  [/^no quote/, "This question cannot be priced at the moment, so your order was not accepted. Please try again shortly."],
  [/^the quote moved past the bound$/, "The price changed before your order reached the server, so it was not accepted. Check the new price and try again."],
  [/^a sell does not turn yes into no/, "This order would turn your Yes contracts into No contracts, or the reverse. Sell back the contracts you hold first."],
  [/^only a reduction is taken$/, "Only sales of bets you already hold are accepted at the moment, so new bets cannot be placed."],
  [/^the price is more than the account's withdrawable cash$/, "Insufficient funds. The cost of this bet is more than the cash available in your account."],
  [/^the strike's (payout ceiling|share of the house's capital) is reached$/, "The house has reached its limit on this question. Please try a smaller number of contracts."],
  [/^the expiry's share of the house's capital is reached$/, "The house has reached its limit on bets for this expiry. Please try a smaller number of contracts."],
  [/^a binary is bought in whole contracts/, "Enter a whole number of contracts, at least one."],
];

/** The engine's reason for a bet it refuses, in plain words; one not known reads as a sentence of its own. */
export function describeBetRefusal(reason: string): string {
  const found = SAYINGS.find(([pattern]) => pattern.test(reason));
  return found?.[1] ?? `This bet cannot be placed. ${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.$/, "")}.`;
}

/** `5 Yes contracts`, or `1 No contract`. */
export function contractsOf(contracts: Fixed, side: BetSide): string {
  return `${formatContracts(contracts)} ${side === "yes" ? "Yes" : "No"} contract${contracts === SCALE ? "" : "s"}`;
}

/**
 * A void's refund of `refund` for `contracts` whole contracts, never shown above what was paid. The engine averages a holding's price down
 * and refunds the contracts at it, so a refund falls short of the cash paid by less than a base unit a contract: only that shortfall is
 * rounded up to the tenth of a cent paid. A refund that lies between tenths, as after part of a holding is sold back, is truncated.
 */
function refundShown(refund: Fixed, contracts: Fixed): string {
  const tenth = SCALE / 1_000n;
  const short = (tenth - (refund % tenth)) % tenth;
  return formatBetAmount(short < contracts / SCALE ? refund + short : refund);
}

/**
 * The question a history row names, as ` on whether BTC will settle at or above $100,000 at 08:00 UTC on 7 December` to follow its contracts,
 * or an empty text when the row has none: the node holds no terms for the strike, its market is no longer listed, or the field is malformed.
 */
function questionOf(question: unknown): string {
  if (typeof question !== "object" || question === null) return "";
  const { underlying_symbol: symbol, strike, expiry_ms: expiry } = question as Record<string, unknown>;
  if (typeof symbol !== "string" || symbol === "" || typeof strike !== "string" || typeof expiry !== "number" || !Number.isSafeInteger(expiry) || expiry < 0 || expiry > 8.64e15) return "";
  const parsed = parseFixed(strike);
  return parsed === null ? "" : ` on ${questionClause(symbol, parsed, expiry)}`;
}

/**
 * A bet bought or sold back, or a holding settled, as the account history lists it. A row names its question when the node sends it
 * (`question`, from monkey-trading/engine#1638); a row with none, as for a strike listed before the node's history begins, keeps the generic line.
 */
export function describeBetEvent(event: Extract<BinaryEvent, { type: "binary_filled" | "binary_payout" }>): string {
  const abs = (value: Fixed) => (value < 0n ? -value : value);
  if (event.type === "binary_payout") {
    const held = fixedFromWire(event.qty);
    const paid = fixedFromWire(event.payout);
    const contracts = `${contractsOf(abs(held), held > 0n ? "yes" : "no")}${questionOf(event.question)}`;
    // The payout carries no void flag. A winning contract pays 1 and a losing one nothing, and a voided bet refunds what was paid,
    // a price strictly between 0 and 1 a contract, so a payout between nothing and the contracts is a refund
    // (the engine's `docs/trading-rules.md`, "Binary options": Prices, Settlement).
    if (paid === 0n) return `Bet lost: ${contracts}, nothing paid`;
    return paid === abs(held) ? `Bet won: ${contracts}, ${formatBetAmount(paid)} received` : `Bet cancelled: ${contracts}, the price paid of ${refundShown(paid, abs(held))} refunded in full`;
  }
  const qty = fixedFromWire(event.qty);
  const after = fixedFromWire(event.held);
  const before = after - (event.side === "buy" ? qty : -qty);
  const opened = abs(after) > abs(before);
  const side: BetSide = (opened ? after : before) > 0n ? "yes" : "no";
  const yesPrice = fixedFromWire(event.price);
  const each = formatBetPrice(side === "yes" ? yesPrice : SCALE - yesPrice);
  const cash = formatBetAmount(abs(fixedFromWire(event.cash)));
  const bet = `${contractsOf(qty, side)}${questionOf(event.question)}`;
  return opened ? `Bet bought: ${bet} at ${each} each, ${cash} paid` : `Bet sold back: ${bet} at ${each} each, ${cash} received`;
}

/** The account's latest bets bought, sold back and settled from its history, newest first, at most `limit` of them, each with its time and line. */
export function betHistoryLines(history: readonly HistoryEvent[], limit: number): { cursor: string; ts: number; text: string }[] {
  return history.flatMap((entry) => (entry.type === "binary_filled" || entry.type === "binary_payout" ? [{ cursor: entry.cursor, ts: entry.ts, text: describeBetEvent(entry) }] : [])).slice(0, limit);
}

/**
 * What a buy of `contracts` of `side` did, from what the account holds in its question after it (`held`, yes positive), as the fill alone
 * says it: told as bought, or as sold back when it reduced a holding of the other side.
 */
export function describeBetFill(side: BetSide, contracts: Fixed, held: Fixed): string {
  const abs = (value: Fixed) => (value < 0n ? -value : value);
  const before = held - (side === "yes" ? contracts : -contracts);
  if (abs(held) > abs(before)) return `Bought ${contractsOf(contracts, side)}.`;
  return `Your order sold back ${contractsOf(contracts, side === "yes" ? "no" : "yes")} you held on this question.`;
}
