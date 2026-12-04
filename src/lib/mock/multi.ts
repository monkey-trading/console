/**
 * The mock's multi-leg orders, as the engine's V101 runs them (`crates/core/src/execution/multi.rs`): two to ten market orders in
 * distinct markets on one signature and one nonce that all fill or none does. Each leg is priced and checked as an order of its own,
 * except for margin, which is checked once on what every leg leaves the account: a pair that adds risk must leave equity at or above
 * the initial requirement, and one that only reduces is checked only when it raises it (`MultiExec`). A refused order changes nothing.
 */

import { EngineError, type ActionResult } from "../engine/client";
import type { MultiOrderRequest, MultiPreviewLeg, MultiPreviewRequest, MultiPreviewWire } from "../engine/multi-types";
import { MAX_MULTI_LEGS, MIN_MULTI_LEGS } from "../engine/multi-types";
import type { EngineEvent, Reject, Side } from "../engine/types";
import { fixedToWire, parseFixed, type Fixed } from "../fixed";
import { profitFee } from "../holding-fee";
import { closeoutRequirementOf, equityOf, initialMarginOf, marginFloorOf } from "./accounts";
import { applyToHolding, checkFill, fillEvents, fillOrder, type FillPlan } from "./execute";
import { checkFilled } from "./closeout";
import { knockOutSpec } from "./knock-out";
import { checkAccess, identifySigner, MAX_INPUT } from "./orders";
import { closeoutShare, requirementOf, type Book } from "./portfolio";
import { reserveAfter, reserveOf } from "./guaranteed";
import { cloneBook } from "./volume";
import type { Holding, MockState } from "./state";

interface Draft { market: number; side: Side; qty: string; quoted?: string }

type Planned = { plans: FillPlan[]; book: Book; reserve: Fixed } | { refused: { leg: number | null; reason: Reject }; plans: FillPlan[] };

const reject = (leg: number | null, reason: Reject) => ({ leg, reason });

/** The account's cash and positions after every plan, each leg seeing what the legs before it left. */
function bookAfterAll(state: MockState, address: string, plans: readonly FillPlan[]): Book {
  const account = state.account(address);
  const positions = new Map(account.positions);
  let balance = account.balance;
  for (const plan of plans) {
    const holding: Holding = { ...(positions.get(plan.req.market) ?? { qty: 0n, entry: 0n, openedAt: state.now }) };
    const pnl = applyToHolding(holding, plan.delta, plan.priced.price);
    balance += pnl - profitFee(pnl, plan.feeBps);
    if (holding.qty === 0n) positions.delete(plan.req.market);
    else positions.set(plan.req.market, holding);
  }
  return { balance, positions };
}

/**
 * Whether a reducing basket raises the initial requirement, which is when it is checked: the requirement of the positions plus the premiums
 * held back for guaranteed stops, on both sides of the comparison, so a premium the basket releases offsets margin it adds.
 */
export const raisesMargin = ({ after, before, reserveAfter, reserveBefore }: { after: Fixed; before: Fixed; reserveAfter: Fixed; reserveBefore: Fixed }): boolean => after + reserveAfter > before + reserveBefore;

/** Why the legs are not an order, or null: two to ten of them, in distinct markets. */
const shapeProblem = (legs: readonly Draft[]): string | null => (legs.length < MIN_MULTI_LEGS || legs.length > MAX_MULTI_LEGS ? "a multi-leg order has two to ten legs" : new Set(legs.map((l) => l.market)).size < legs.length ? "a market is named twice" : null);

/** Prices every leg and checks the order as a whole, changing nothing. This is the preview's pass: each leg is priced against the state as it stands, which a leg before it may then change. */
function plan(state: MockState, address: string, legs: readonly Draft[], reduceOnly: boolean, maxBps?: number): Planned {
  const shape = shapeProblem(legs);
  if (shape !== null) return { plans: [], refused: reject(null, { kind: "invalid_order", reason: shape }) };
  if (legs.some((leg) => knockOutSpec(state, leg.market) !== undefined)) return { plans: [], refused: reject(null, { kind: "knock_out_unavailable", reason: "a knock-out market takes single market orders only" }) };
  const plans: FillPlan[] = [];
  for (const [index, leg] of legs.entries()) {
    const qty = parseFixed(leg.qty);
    if (qty === null || qty <= 0n || qty > MAX_INPUT) return { plans, refused: reject(index, { kind: "invalid_amount" }) };
    const runtime = state.markets.get(leg.market);
    const quoted = leg.quoted === undefined ? null : parseFixed(leg.quoted);
    const slippage = quoted === null || runtime === undefined ? {} : { slippage: { quoted, maxBps: maxBps ?? runtime.listed.spec.max_slippage_bps } };
    const checked = checkFill(state, { address, market: leg.market, side: leg.side, qty, reduceOnly, orderId: 0, closeChecked: true, marginDeferred: true, ...slippage });
    if (!checked.ok) return { plans, refused: reject(index, checked.reject) };
    plans.push(checked.plan);
  }
  const account = state.account(address);
  const book = bookAfterAll(state, address, plans);
  const floorBps = marginFloorOf(state, account);
  // From V97 each guaranteed stop's premium is held back, on the positions as the legs leave them: each leg changes its own market's only.
  const reserveBefore = reserveOf(state, account);
  const reserve = plans.reduce((sum, p) => {
    const heldAfter = p.held + p.delta;
    const kept = p.held !== 0n && heldAfter !== 0n && (heldAfter > 0n) === (p.held > 0n);
    return sum + reserveAfter(state, account, p.req.market, heldAfter, kept, undefined) - reserveBefore;
  }, reserveBefore);
  const initial = (b: Book) => requirementOf(state, b, { kind: "initial", floorBps, shutCredited: false }).requirement + reserve;
  const { equity } = requirementOf(state, book, { kind: "market" });
  const adds = plans.some((p) => p.priced.increases);
  const required = initial(book);
  // A pair that only reduces is checked only when it raises the requirement, judged with every group's credit kept.
  const credited = (b: Book | typeof account) => requirementOf(state, b, { kind: "initial", floorBps, shutCredited: true }).requirement;
  const raises = adds || raisesMargin({ after: credited(book), before: credited(account), reserveAfter: reserve, reserveBefore });
  if (raises && equity < required) return { plans, refused: reject(null, { kind: "insufficient_margin", equity: fixedToWire(equity), required: fixedToWire(required) }) };
  return { plans, book, reserve };
}

/** What a refused order must restore: the account's cash, positions, levels and volume, the house's cash, and the emission result its losses feed. */
function snapshot(state: MockState, address: string) {
  const account = state.account(address);
  const key = state.subAccounts.standing(address);
  return { balance: account.balance, positions: structuredClone(account.positions), levels: structuredClone(account.levels), trailBest: new Map(account.trailBest), volume: cloneBook(account.volume), houseCash: state.houseCash, nextOrderId: state.nextOrderId, emission: structuredClone(state.emission.results.get(key)), key };
}

function restore(state: MockState, address: string, saved: ReturnType<typeof snapshot>): void {
  const account = state.account(address);
  account.balance = saved.balance;
  account.positions = saved.positions;
  account.levels = saved.levels;
  account.trailBest = saved.trailBest;
  // In place, so the sibling accounts that pool this book keep their references to it.
  account.volume.days.clear();
  for (const [day, notional] of saved.volume.days) account.volume.days.set(day, notional);
  account.volume.opening = saved.volume.opening;
  account.volume.closing = saved.volume.closing;
  state.houseCash = saved.houseCash;
  state.nextOrderId = saved.nextOrderId;
  if (saved.emission === undefined) state.emission.results.delete(saved.key);
  else state.emission.results.set(saved.key, saved.emission);
}

/** Places the order: every leg fills or none does. Errors are those of a single order. */
export function placeMulti(state: MockState, req: MultiOrderRequest): ActionResult {
  if (req.legs.length > MAX_MULTI_LEGS) throw new EngineError(400, "more legs than a multi-leg order has");
  checkAccess(state);
  const account = state.account(req.account);
  if (account.eligibility === null) throw new EngineError(403, "eligibility attestation required", { kind: "access", reason: "eligibility_required" });
  identifySigner(state, req.account, account, req.auth);
  const events: EngineEvent[] = [];
  const refuse = (leg: number | null, reason: Reject) => events.push({ type: "multi_order_rejected", account: req.account, ...reject(leg, reason) });
  const shape = shapeProblem(req.legs);
  if (shape !== null) refuse(null, { kind: "invalid_order", reason: shape });
  else if (req.legs.some((leg) => knockOutSpec(state, leg.market) !== undefined)) refuse(null, { kind: "knock_out_unavailable", reason: "a knock-out market takes single market orders only" });
  else {
    // The legs run in list order, each priced and checked against the state the legs before it have left (a shared cap one frees or fills), and the whole order is undone if any is refused.
    const saved = snapshot(state, req.account);
    const floorBps = marginFloorOf(state, account);
    const credited = () => requirementOf(state, account, { kind: "initial", floorBps, shutCredited: true }).requirement + reserveOf(state, account);
    const before = credited();
    const ids: [number, number][] = [];
    const fills: EngineEvent[] = [];
    let adds = false;
    for (const [index, leg] of req.legs.entries()) {
      const qty = parseFixed(leg.qty);
      if (qty === null || qty <= 0n || qty > MAX_INPUT) { refuse(index, { kind: "invalid_amount" }); break; }
      const runtime = state.markets.get(leg.market);
      const quoted = parseFixed(leg.quoted);
      const slippage = quoted === null || runtime === undefined ? {} : { slippage: { quoted, maxBps: req.max_slippage_bps ?? runtime.listed.spec.max_slippage_bps } };
      const checked = checkFill(state, { address: req.account, market: leg.market, side: leg.side, qty, reduceOnly: req.reduce_only ?? false, orderId: 0, closeChecked: true, marginDeferred: true, ...slippage });
      if (!checked.ok) { refuse(index, checked.reject); break; }
      adds ||= checked.plan.priced.increases;
      const orderId = state.nextOrderId++;
      ids.push([index, orderId]);
      const outcome = fillOrder(state, { ...checked.plan.req, orderId, marginDeferred: true });
      if (!outcome.ok) { refuse(index, outcome.reject); break; }
      fills.push(...fillEvents(outcome));
    }
    // Margin once, on what every leg left: an order that adds risk must leave equity at the initial requirement, one that only reduces is checked only if it raised it.
    if (events.length === 0) {
      const equity = requirementOf(state, account, { kind: "market" }).equity;
      const required = initialMarginOf(state, account);
      if ((adds || credited() > before) && equity < required) refuse(null, { kind: "insufficient_margin", equity: fixedToWire(equity), required: fixedToWire(required) });
    }
    if (events.length > 0) restore(state, req.account, saved);
    else {
      events.push({ type: "multi_order_accepted", account: req.account, group: state.seq + 1, legs: ids }, ...fills);
      events.push(...checkFilled(state, req.account, events));
    }
  }
  return { seq: state.emit({ type: "access_place_multi" }, events).seq, events };
}

/** `GET /v1/accounts/{address}/preview/multi`: the same pricing and checks, with nothing moved. */
export async function previewMulti(state: MockState, request: MultiPreviewRequest): Promise<MultiPreviewWire> {
  const address = request.account.toLowerCase();
  if (!state.credited.has(address)) throw new EngineError(404, "not found");
  if (request.legs.length > MAX_MULTI_LEGS) throw new EngineError(400, "more legs than a multi-leg order has");
  const planned = plan(state, address, request.legs, request.reduceOnly);
  const legs: MultiPreviewLeg[] = planned.plans.map((p) => ({ market: p.req.market, side: p.req.side, fill: { qty: fixedToWire(p.req.qty), price: fixedToWire(p.priced.price), mid: fixedToWire(p.mid), spread_bps: Number((p.priced.spread * 10_000n) / p.mid), increases: p.priced.increases } }));
  const account = state.account(address);
  const base = { seq: state.seq, account: request.account, reduce_only: request.reduceOnly, legs };
  const figures = (equity: Fixed, initial: Fixed, maintenance: Fixed) => ({ equity: fixedToWire(equity), initial_margin: fixedToWire(initial), maintenance_margin: fixedToWire(maintenance) });
  if ("refused" in planned) return { ...base, ...figures(equityOf(state, account), initialMarginOf(state, account), closeoutShare(state, closeoutRequirementOf(state, account))), refused: planned.refused };
  const floorBps = marginFloorOf(state, account);
  const market = requirementOf(state, planned.book, { kind: "market" });
  const equity = planned.book.positions.size === 0 && market.equity < 0n ? 0n : market.equity;
  return { ...base, ...figures(equity, requirementOf(state, planned.book, { kind: "initial", floorBps, shutCredited: false }).requirement + planned.reserve, closeoutShare(state, market.requirement)), refused: null };
}

export type { MultiOrderRequest, MultiPreviewRequest, MultiPreviewWire };
