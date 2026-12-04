/** The mock's preview of an order in a knock-out market (V103): the order as the engine holds it, priced and checked as any order is, with a buy's level checked and the premium and margin it would hold back. */

import type { OrderPreviewRequest, OrderPreviewWire } from "../engine/portfolio-types";
import type { Reject } from "../engine/types";
import { fixedToWire, parseFixed } from "../fixed";
import { NO_LEVELS } from "../levels";
import { addRefusal, heldSide, knockOutSpec, levelRefusal, openingTerms, orderRefusal } from "./knock-out";
import { recordedRate, rateFor } from "./guaranteed";
import { checkFill } from "./execute";
import { closingPrice, distanceRefusal } from "./levels";
import { previewOrder } from "./preview";
import type { MockState } from "./state";

export async function previewKnockOut(state: MockState, request: OrderPreviewRequest): Promise<OrderPreviewWire> {
  const address = request.account.toLowerCase();
  const knock = knockOutSpec(state, request.market);
  const base = await previewOrder(state, { ...request, side: heldSide(state, request.market, request.side), reduceOnly: request.side === "sell" });
  const shown = { ...base, side: request.side, reduce_only: request.side === "sell" };
  const account = state.account(address);
  const held = account.positions.get(request.market);
  const level = request.level === undefined ? null : parseFixed(request.level);
  const named = { market: request.market, side: request.side, kind: { kind: "market", quoted: "0" } as const, reduce_only: false, ...(level === null ? {} : { stop_loss: fixedToWire(level), guaranteed_stop: true }) };
  const refuse = (refused: Reject): OrderPreviewWire => ({ ...shown, refused });
  const refusal = knock === undefined ? null : orderRefusal(state, named, held?.qty ?? 0n);
  if (refusal !== null) return refuse(refusal);
  if (request.side === "sell" || knock === undefined || level === null || base.fill === null) return shown;
  const bull = knock.direction === "bull";
  const heldLevel = account.levels.get(request.market)?.stopLoss ?? null;
  if (held !== undefined && level !== heldLevel) return refuse({ kind: "knock_out_unavailable", reason: "an add names the level the position holds" });
  const price = parseFixed(base.fill.price) ?? 0n;
  const reference = closingPrice(state, address, request.market, (held?.qty ?? 0n) + (parseFixed(request.qty) ?? 0n) * (bull ? 1n : -1n));
  const tier = held === undefined ? levelRefusal(state, account, request.market, level, price) : addRefusal(state, account, request.market, level, price, reference ?? price);
  if (tier !== null) return refuse(tier);
  const distance = reference === null ? null : distanceRefusal(state, request.market, { ...NO_LEVELS, stopLoss: level, guaranteed: true }, bull, reference);
  if (distance !== null) return refuse(distance);
  // An add at the held level keeps the rate recorded with it; a new level takes the rate its distance sets.
  const rate = held !== undefined ? recordedRate(account, request.market) : reference === null ? undefined : (rateFor(state, request.market, bull, level, reference) ?? undefined);
  // The order as the engine checks it: the named level reserved, the house's caps and the account's margin.
  const checked = checkFill(state, { address, market: request.market, side: heldSide(state, request.market, request.side), qty: parseFixed(request.qty) ?? 0n, reduceOnly: false, orderId: 0, closeChecked: true, namedStop: { guaranteed: level } });
  if (!checked.ok) return refuse(checked.reject);
  const terms = openingTerms(state, request.market, held === undefined ? undefined : { qty: held.qty, entry: held.entry }, parseFixed(request.qty) ?? 0n, level, price, rate);
  // The account's initial margin after the order holds the position's loss and premium back beside its 1 bp band, as the engine's does.
  return { ...shown, initial_margin: fixedToWire((parseFixed(shown.initial_margin) ?? 0n) + terms.premium + terms.margin), knock_out: { level: fixedToWire(level), premium: fixedToWire(terms.premium), margin: fixedToWire(terms.margin) } };
}
