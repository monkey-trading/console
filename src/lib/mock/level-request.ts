/** The mock's `POST /v1/positions/levels`, as the engine's V79 sequences it (`Engine::set_position_levels`). */

import { EngineError, type ActionResult } from "../engine/client";
import type { EngineEvent, PositionLevelsRequest, Reject } from "../engine/types";
import { guaranteedMaxDistanceBps, guaranteedMultipleBps, guaranteedTooFar, movedLevels, NO_LEVELS, noLevels } from "../levels";
import { slotRefusal, writeLevels } from "./level-state";
import { equityOf, initialMarginOf } from "./accounts";
import { movedFurther } from "../guarantee-check";
import { knockOutSpec } from "./knock-out";
import { premiumOf, premiumsOf, rateFor, specOf } from "./guaranteed";
import { closingPrice, distanceRefusal, guaranteeRefusal, guaranteedCapRefusal, namedLevels } from "./levels";
import { fixedToWire } from "../fixed";
import { checkAccess, identifySigner } from "./orders";
import type { AccountState, MockState } from "./state";

/**
 * Sets, moves or removes the levels of the account's position in one market: the position takes exactly
 * the levels the request names. Screened and signed as an order is.
 * Error cases:
 * - a region the node does not serve (403), no eligibility declaration (403), or a signature, expiry or nonce the request fails (401, 400, 409)
 */
export function setPositionLevels(state: MockState, req: PositionLevelsRequest): ActionResult {
  checkAccess(state);
  const account = state.account(req.account);
  if (account.eligibility === null) throw new EngineError(403, "eligibility attestation required", { kind: "access", reason: "eligibility_required" });
  identifySigner(state, req.account, account, req.auth);
  const events = levelEvents(state, req, account);
  return { seq: state.emit({ type: "access_set_position_levels" }, events).seq, events };
}

/**
 * The request's event, or its refusal as a lone `order_rejected` with `client_id` 0: an unknown market,
 * a level out of range, no position, a level set anew or moved short of the minimum distance beyond the
 * position's closing price, or a first level with no working order slot free.
 */
function levelEvents(state: MockState, req: PositionLevelsRequest, account: AccountState): EngineEvent[] {
  const reject = (reason: Reject): EngineEvent[] => [{ type: "order_rejected", account: req.account, client_id: 0, reason }];
  if (!state.markets.has(req.market)) return reject({ kind: "unknown_market" });
  const named = namedLevels(req);
  if (named.kind === "invalid") return reject({ kind: "invalid_order", reason: named.reason });
  const asked = named.kind === "levels" ? named.levels : NO_LEVELS;
  const position = account.positions.get(req.market);
  if (position === undefined) return reject({ kind: "invalid_order", reason: "no position to set levels on" });
  // A knock-out's level is its guaranteed stop, fixed for the life of the position: a request names its take profit only.
  if (knockOutSpec(state, req.market) !== undefined && (req.stop_loss !== undefined || req.trail_bps !== undefined || req.guaranteed_stop === true)) return reject({ kind: "knock_out_unavailable", reason: "a knock-out's level is fixed for the life of the position" });
  const held = account.levels.get(req.market) ?? NO_LEVELS;
  // A knock-out keeps its level, its guaranteed stop, whatever a request names of the take profit.
  const levels = knockOutSpec(state, req.market) === undefined ? asked : { ...asked, stopLoss: held.stopLoss, guaranteed: held.guaranteed };
  const moved = movedLevels(levels, held);
  const flagged = guaranteeRefusal(state, req.market, levels);
  if (flagged !== null) return reject(flagged);
  const long = position.qty > 0n;
  const runtime = state.markets.get(req.market);
  const shut = runtime === undefined || !runtime.open || runtime.halted;
  // While its market cannot trade, a guaranteed stop may only be moved further away, made ordinary, or removed (`check_guaranteed_levels`).
  const furtherOnly = shut && moved.guaranteed && moved.stopLoss !== null && movedFurther(long, held, moved.stopLoss);
  if (shut && moved.guaranteed && !furtherOnly) return reject({ kind: "guaranteed_stop_unavailable", reason: "the market cannot trade: a guaranteed stop may only move further away" });
  // From V102 a stop moved further away while the market cannot trade is held to the maximum distance of its last mark (`check_guaranteed_max_distance`).
  if (furtherOnly && moved.stopLoss !== null && runtime !== undefined) {
    const farSpec = specOf(state, req.market);
    const max = farSpec === undefined ? null : guaranteedMaxDistanceBps(farSpec, guaranteedMultipleBps(farSpec, runtime.stress, state.params.stressLevels[runtime.stress]?.size_spread_multiplier_bps ?? 10_000) ?? 10_000);
    if (max !== null && guaranteedTooFar(long, moved.stopLoss, runtime.mid, max)) return reject({ kind: "guaranteed_stop_too_far", level: fixedToWire(moved.stopLoss), max_distance_bps: max, reference: fixedToWire(runtime.mid) });
  }
  // A guaranteed stop moved further away while the market is shut is not measured, as the engine measures the other levels the request moves.
  const measured = furtherOnly ? { ...moved, stopLoss: null, guaranteed: false } : moved;
  if (!noLevels(measured)) {
    // Measured from the whole position's closing price now, or at the last mark while the market is shut.
    const reference = closingPrice(state, req.account, req.market, position.qty);
    if (reference === null) return reject({ kind: "invalid_order", reason: "no price to measure levels from" });
    const refused = distanceRefusal(state, req.market, measured, long, reference);
    if (refused !== null) return reject(refused);
  }
  // A first level needs a working order place free, which the engine checks before a guaranteed stop's caps and margin.
  const slot = noLevels(held) && !noLevels(levels) ? slotRefusal(state, account) : null;
  if (slot !== null) return reject(slot);
  if (moved.guaranteed && levels.stopLoss !== null) {
    // A move further away leaves the house's exposure where it was, so no cap is checked (`check_guaranteed_levels`).
    const outward = movedFurther(long, held, levels.stopLoss);
    const capped = outward ? null : guaranteedCapRefusal(state, account, req.market, position.qty, levels.stopLoss);
    if (capped !== null) return reject(capped);
    // The larger premium is held back from the account's free margin: its equity must stay above the initial requirement with it.
    const closing = closingPrice(state, req.account, req.market, position.qty);
    const newRate = closing === null ? null : rateFor(state, req.market, long, levels.stopLoss, closing);
    const premium = premiumOf(state, req.market, position.qty, levels.stopLoss, newRate ?? undefined);
    const heldPremium = held.guaranteed ? (premiumsOf(state, account).get(req.market) ?? 0n) : 0n;
    const required = initialMarginOf(state, account) - heldPremium + premium;
    const equity = equityOf(state, account);
    // Only a premium that grows is checked against the margin, as the engine does.
    if (premium > heldPremium && equity < required) return reject({ kind: "insufficient_margin", required: fixedToWire(required), equity: fixedToWire(equity) });
  }
  return [writeLevels(state, account, req.account, req.market, levels, closingPrice(state, req.account, req.market, position.qty))];
}
