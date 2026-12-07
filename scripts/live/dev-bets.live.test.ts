/**
 * The bets dev scenario: the console's store and actions against a real dev node on `config/dev.toml`'s binary terms
 * (`TRADING_SCENARIO=bets scripts/dev-trading.sh`). The node lists no question until the operator sets each underlying's
 * volatility level (`engine admin set-binary-vol`); then the signed `GET /v1/binaries` lists BTC-USD's and ETH-USD's daily and
 * weekly questions. A funded wallet buys Yes at the price the read shows, holds it in the account read, is refused by the server,
 * with each refusal worded at the ticket, for a price that has moved past the house's limit, for a No that would turn its Yes
 * into No and for a bet past its cash, sells the holding back in full, and finds both trades in its history, each naming its question.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { betOrder, decodeBoard, sellBackOrder, type BetBoard, type BetExpiry, type BetStrike } from "../../src/lib/bets";
import { betHistoryLines, describeBetRequest } from "../../src/lib/bet-words";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { fixedFromInt, parseFixed, SCALE } from "../../src/lib/fixed";
import { attestEligibility, authorizeBrowser } from "../../src/lib/store/actions";
import { placeBet } from "../../src/lib/store/bet-actions";
import { admin, curl, startRig, until, type Rig } from "./trading-kit";

const FUND = "1000";
const BTC = 1;
const ETH = 2;

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const board = async (): Promise<BetBoard> => decodeBoard(await rig.store.deps.client.binaries());

/** BTC-USD's soonest expiry with a question that takes bets, and its tradable question whose Yes price is nearest a half. */
async function nearestHalf(): Promise<{ expiry: BetExpiry; strike: BetStrike }> {
  const expiry = (await board()).underlyings.find((u) => u.market === BTC)?.expiries.find((e) => e.strikes.some((s) => s.tradable));
  const strikes = expiry?.strikes.filter((s) => s.tradable && s.yes !== null) ?? [];
  const distance = (s: BetStrike) => { const ask = s.yes?.ask ?? 0n; return ask > SCALE / 2n ? ask - SCALE / 2n : SCALE / 2n - ask; };
  const strike = [...strikes].sort((a, b) => (distance(a) < distance(b) ? -1 : 1))[0];
  if (expiry === undefined || strike === undefined) throw new Error("no BTC-USD question takes bets");
  return { expiry, strike };
}

/** BTC-USD's slippage limit, which bounds a bet's order as the page sends it. */
function boundBps(): number {
  const bound = snapshot().markets.find((m) => m.id === BTC)?.view.max_slippage_bps;
  if (bound === undefined) throw new Error("BTC-USD's terms are not read");
  return bound;
}

/** Buys `contracts` of `side` on `market` at the price a fresh read shows, again if the price moved before the order reached the node. */
async function buy(market: number, side: "yes" | "no", contracts: number): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { expiry, strike } = await questionOf(market);
    const yes = strike.yes;
    if (yes === null) throw new Error(`question ${market} has no price`);
    const order = betOrder(side, yes, boundBps());
    const summary = describeBetRequest("buy", side, fixedFromInt(contracts), side === "yes" ? yes.ask : SCALE - yes.bid, "BTC-USD", strike.strike, expiry.expiryMs);
    if ((await placeBet(rig.store, { market, contracts: fixedFromInt(contracts), order, sellBack: false, summary }, "bet")) !== null) return true;
    if (snapshot().notices.bet?.text.startsWith("The price changed before your order reached the server") !== true) return false;
  }
  return false;
}

/** The question `market` as a fresh read lists it, with its expiry. */
async function questionOf(market: number): Promise<{ expiry: BetExpiry; strike: BetStrike }> {
  for (const underlying of (await board()).underlyings) {
    for (const expiry of underlying.expiries) {
      const strike = expiry.strikes.find((s) => s.market === market);
      if (strike !== undefined) return { expiry, strike };
    }
  }
  throw new Error(`question ${market} is not listed`);
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("bets on a dev node", () => {
  let market = 0;

  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: FUND });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed(FUND));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
  });

  it("lists no question until the operator sets a volatility level, then BTC-USD's and ETH-USD's daily and weekly questions", async () => {
    expect((await board()).underlyings.flatMap((u) => u.expiries)).toEqual([]);
    admin(["set-binary-vol", String(BTC), "--level-bps", "4500"]);
    admin(["set-binary-vol", String(ETH), "--level-bps", "6000"]);
    const end = Date.now() + 60_000;
    let listed = await board();
    while (listed.underlyings.some((u) => u.expiries.length < 2) && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      listed = await board();
    }
    expect(listed.underlyings.map((u) => [u.symbol, u.expiries.map((e) => e.kind)])).toEqual([["BTC-USD", ["daily", "weekly"]], ["ETH-USD", ["daily", "weekly"]]]);
    for (const expiry of listed.underlyings.flatMap((u) => u.expiries)) {
      expect(expiry.cutoffMs).toBe(expiry.expiryMs - 45 * 60_000);
      expect(new Date(expiry.expiryMs).getUTCHours()).toBe(8);
      // A No price is one less the Yes price on the other side of the spread, and a buy pays more than a sale back receives.
      for (const strike of expiry.strikes.filter((s) => s.yes !== null)) {
        expect([strike.no?.ask, strike.no?.bid]).toEqual([SCALE - (strike.yes?.bid ?? 0n), SCALE - (strike.yes?.ask ?? 0n)]);
        expect(strike.yes?.ask ?? 0n).toBeGreaterThan(strike.yes?.bid ?? 0n);
      }
    }
  });

  it("buys Yes at the price shown, and holds it in the account read at that price", async () => {
    ({ strike: { market } } = await nearestHalf());
    expect(await buy(market, "yes", 5)).toBe(true);
    expect(snapshot().notices.bet).toBeUndefined();
    await wait(() => snapshot().account?.binaries?.some((h) => h.market === market) === true, 30_000, "the bet in the account read");
    const held = snapshot().account?.binaries?.find((h) => h.market === market);
    expect(held).toMatchObject({ underlying: "BTC-USD", side: "yes", contracts: fixedFromInt(5), payoutIfWins: fixedFromInt(5) });
    expect(held?.paidPerContract).toBe(rig.answers.at(-1)?.flatMap((e) => (e.type === "binary_filled" ? [parseFixed(e.price)] : []))[0]);
    expect(rig.posted.at(-1)?.body).toMatchObject({ market, side: "buy", qty: "5", reduce_only: false });
    expect(rig.posted.at(-1)?.body.kind).toHaveProperty("max_slippage_bps", boundBps());
  });

  it("shows the server's refusals at the ticket in plain words: a moved price, a No against a held Yes, and a bet past the cash", async () => {
    const { expiry, strike } = await questionOf(market);
    const yes = strike.yes;
    if (yes === null) throw new Error("the question lost its price");
    const send = (side: "buy" | "sell", quoted: bigint, contracts: number) =>
      placeBet(rig.store, { market, contracts: fixedFromInt(contracts), order: { side, quoted, maxSlippageBps: boundBps() }, sellBack: false, summary: describeBetRequest("buy", side === "buy" ? "yes" : "no", fixedFromInt(contracts), quoted, "BTC-USD", strike.strike, expiry.expiryMs) }, "bet");
    // Two cents under the ask is far past the house's limit of a quarter of a cent.
    expect(await send("buy", yes.ask - SCALE / 50n, 1)).toBeNull();
    expect(snapshot().notices.bet?.text).toBe("The price changed before your order reached the server, so it was not accepted. Check the new price and try again.");
    expect(await send("sell", yes.bid, 6)).toBeNull();
    expect(snapshot().notices.bet?.text).toBe("This order would turn your Yes contracts into No contracts, or the reverse. Sell back the contracts you hold first.");
    expect(await buy(market, "yes", 10_000)).toBe(false);
    expect(snapshot().notices.bet?.text).toBe("Insufficient funds. The cost of this bet is more than the cash available in your account.");
    expect(snapshot().notices.betHoldings).toBeUndefined();
  });

  it("sells the holding back in full at the price its row shows, and lists both trades in the history", async () => {
    // A sale the price moved past is refused and tried again; one that fills ends the loop, before the read it starts has landed.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await rig.store.refresh(true); // so the sale back quotes the price the read shows now
      const held = snapshot().account?.binaries?.find((h) => h.market === market);
      const order = held === undefined ? null : sellBackOrder(held, boundBps());
      if (held === undefined || order === null) throw new Error("no holding to sell back");
      if ((await placeBet(rig.store, { market, contracts: held.contracts, order, sellBack: true, summary: "sell back the bet" }, "betHoldings")) !== null) break;
    }
    await wait(() => snapshot().account !== null && snapshot().account?.binaries === undefined, 30_000, "the holding sold back");
    expect(snapshot().notices.betHoldings).toBeUndefined();
    await wait(() => betHistoryLines(snapshot().history, 10).length === 2, 30_000, "both trades in the history");
    // Each row names its question, as the bets page words it: the node holds the strike's terms from its listing.
    const { expiry, strike } = await questionOf(market);
    const asks = describeBetRequest("buy", "yes", fixedFromInt(1), SCALE / 2n, "BTC-USD", strike.strike, expiry.expiryMs).split(" each on ")[1] ?? "";
    const masked = (text: string) => text.replace(/\$[\d.,]+/g, "$");
    expect(betHistoryLines(snapshot().history, 10).map((line) => masked(line.text))).toEqual([
      masked(`Bet sold back: 5 Yes contracts on ${asks} at $ each, $ received`),
      masked(`Bet bought: 5 Yes contracts on ${asks} at $ each, $ paid`),
    ]);
  });
});
