/**
 * The sub-accounts dev scenario (`TRADING_SCENARIO=subaccounts scripts/dev-trading.sh`): the console's store and actions against a real
 * dev node at the engine's V98 whose config records a sub-account factory. A funded wallet opens two sub-accounts at the addresses the
 * factory derives, reads the node's refusals of a wrong index and of bad transfers, and moves cash to the first. The terminal then acts
 * for it: one wallet signature authorizes this browser for it, its orders fill in it alone, and its withdrawal is refused with the
 * console's own sentence. The second sub-account trades another market after a signature of its own, and the main account trades with its
 * own key. A restart under a long in the first sub-account closes it out alone, the notice names it while the main account is in use, and
 * the second sub-account and the main account keep their cash and positions.
 */

import { concat, encodeAbiParameters, keccak256, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requestDomain, withdrawalTypedData, type Terms } from "../../src/lib/engine/eip712";
import { openSubAccountTypedData, transferTypedData } from "../../src/lib/engine/eip712-sub-accounts";
import type { EngineEvent } from "../../src/lib/engine/types";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { fixedFromInt, parseFixed } from "../../src/lib/fixed";
import { attestEligibility, authorizeBrowser, placeOrder, withdraw } from "../../src/lib/store/actions";
import { chooseAccount } from "../../src/lib/store/acting";
import { SUB_ACCOUNT_WITHDRAW_NOTE } from "../../src/lib/sub-accounts";
import { curl, marketOf, restartNode, sizeFor, SLIPPAGE_BPS, startRig, ticketFor, until, VAULT, type Rig } from "./trading-kit";

const BTC = 1;
const ETH = 2;
/** The factory `scripts/dev-trading.sh` records, and the init-code hash its clones deploy. */
const FACTORY = "0x00000000000000000000000000000000000000f1";
const INIT_CODE_HASH: Hex = `0x${"5a".repeat(32)}`;

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const client = () => rig.store.deps.client;
const domain = () => requestDomain(31337, VAULT);

/** `CREATE2(factory, keccak256(abi.encode(owner, index)), init-code hash)`, as the engine derives a sub-account's address. */
function derived(index: number): string {
  const salt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [ACCOUNT as Hex, BigInt(index)]));
  return `0x${keccak256(concat(["0xff", FACTORY, salt, INIT_CODE_HASH])).slice(26)}`;
}

/** The wallet signs `typed` for the account whose nonce it names, as the owner's wallet signs for each of its accounts. */
async function auth(account: string, build: (terms: Terms) => ReturnType<typeof openSubAccountTypedData>, summary: string) {
  const { next_nonce, time_ms } = await client().nonce(account);
  const terms = { nonce: next_nonce, expiresAt: (time_ms ?? Date.now()) + 120_000 };
  const wallet = rig.store.liveWallet;
  if (wallet === null) throw new Error("no wallet");
  return { nonce: terms.nonce, expires_at: terms.expiresAt, signature: await wallet.sign({ summary, typed: build(terms) }) };
}
const open = async (index: number): Promise<EngineEvent> => {
  const result = await client().subAccounts.open({ account: ACCOUNT, index, auth: await auth(ACCOUNT, (t) => openSubAccountTypedData(domain(), ACCOUNT, index, t), `open sub-account ${index + 1}`) });
  return result.events[0] as EngineEvent;
};
const transfer = async (from: string, to: string, amount: string): Promise<EngineEvent[]> =>
  (await client().subAccounts.transfer({ account: from, to, amount, auth: await auth(from, (t) => transferTypedData(domain(), from, to, amount, t), `transfer ${amount} USDC`) })).events;

/** The node's account read, asked again after a pause when the node's request rate for a fresh account says wait. */
async function accountOf(account: string) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await client().account(account);
    } catch (error) {
      if (tries >= 5 || !(error instanceof Error && error.message.includes("HTTP 429"))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
  }
}

const position = (market = BTC) => snapshot().account?.positions.find((p) => p.market === market) ?? null;
const orderFor = (qty: bigint, market = BTC) => ({ market, side: "buy" as const, qty, reduceOnly: false, kind: { kind: "market" as const, quoted: ticketFor(rig.store, market, "buy", qty).prices.price ?? 0n, slippageBps: SLIPPAGE_BPS } });

/** Waits for a live quote in `market` for the account in use, as a trader selects the market to trade it. */
async function quoted(market = BTC): Promise<void> {
  rig.store.select(market);
  await wait(() => { const q = snapshot().quotes[market]; return q !== undefined && q.unavailable === undefined; }, 60_000, `a quote in market ${market}`);
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("sub-accounts against a dev node", () => {
  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: "60000" });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed("60000"));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
    expect(await client().protocolVersion()).toBeGreaterThanOrEqual(98);
    expect(snapshot().subAccounts.owned).toEqual([]);
  });

  it("refuses an index that is not the next, naming the next, then opens two at the addresses the factory derives", async () => {
    expect(await open(1)).toMatchObject({ type: "sub_account_rejected", reason: { kind: "sub_account_index", expected: 0 } });
    expect(await open(0)).toMatchObject({ type: "sub_account_opened", sub_account: derived(0), index: 0 });
    expect(await open(1)).toMatchObject({ type: "sub_account_opened", sub_account: derived(1), index: 1 });
    await wait(() => snapshot().subAccounts.owned.length === 2, 30_000, "the sub-accounts in the account read");
    expect(snapshot().subAccounts.owned).toEqual([{ index: 0, account: derived(0) }, { index: 1, account: derived(1) }]);
    expect(snapshot().subAccounts.acting).toBeNull();
  });

  it("refuses transfers to the same account or one that is not the owner's, under 1 USDC and past what may leave, then moves cash", async () => {
    // The node answers a wrong destination with a 400 before the request reaches the log.
    await expect(transfer(ACCOUNT, ACCOUNT, "10")).rejects.toMatchObject({ status: 400, message: "a transfer moves cash between two accounts of one owner" });
    await expect(transfer(ACCOUNT, `0x${"12".repeat(20)}`, "10")).rejects.toMatchObject({ status: 400, message: "a transfer moves cash between two accounts of one owner" });
    expect(await transfer(ACCOUNT, derived(0), "0.5")).toMatchObject([{ type: "transfer_rejected", reason: { kind: "below_minimum_transfer" } }]);
    expect(await transfer(ACCOUNT, derived(0), "70000")).toMatchObject([{ type: "transfer_rejected", reason: { kind: "insufficient_funds", available: "60000" } }]);
    expect((await transfer(ACCOUNT, derived(0), "20000")).map((e) => e.type)).toEqual(["funds_transferred", "funds_received"]);
    expect((await transfer(ACCOUNT, derived(1), "10000")).map((e) => e.type)).toEqual(["funds_transferred", "funds_received"]);
    expect((await accountOf(derived(0))).balance).toBe("20000");
    expect((await accountOf(derived(1))).balance).toBe("10000");
    expect((await accountOf(derived(0))).sub_account_of).toEqual({ owner: ACCOUNT, index: 0 });
  });

  it("acts for the first sub-account: its figures, the owner's declaration, and a node that refuses its withdrawal before the log", async () => {
    chooseAccount(rig.store, derived(0));
    await wait(() => snapshot().account?.balance === parseFixed("20000"), 30_000, "the sub-account's figures");
    expect(snapshot()).toMatchObject({ eligibility: "eligible_client", subAccounts: { acting: derived(0) } });
    expect(snapshot().account?.positions).toEqual([]);
    const headOf = async (account: string) => Number(((await client().history(account, { limit: 1 })).events[0]?.cursor ?? "0:0").split(":")[0]);
    const [ownerHead, subHead] = [await headOf(ACCOUNT), await headOf(derived(0))];
    expect(await withdraw(rig.store, fixedFromInt(100))).toBe(false);
    expect(snapshot().notices.withdraw?.text).toBe(SUB_ACCOUNT_WITHDRAW_NOTE);
    // The node's own refusal of a withdrawal signed for a sub-account is the console's sentence's reason: 403, before the request reaches the log.
    const signed = await auth(derived(0), (t) => withdrawalTypedData(domain(), derived(0), "100", t), "withdraw 100 USDC");
    await expect(client().withdraw({ account: derived(0), amount: "100", auth: signed })).rejects.toMatchObject({ status: 403, message: "a sub-account withdraws through its owner's account" });
    expect([await headOf(ACCOUNT), await headOf(derived(0))]).toEqual([ownerHead, subHead]);
  });

  it("asks for one wallet signature the first time it trades, then fills its orders in it alone", async () => {
    await quoted();
    const qty = sizeFor(marketOf(rig.store, BTC), 20_000);
    expect(await placeOrder(rig.store, orderFor(qty))).toBe(false);
    expect(snapshot().notices.ticket?.text).toBe("This browser is now authorized to trade on Sub-account 1. Please submit your request again.");
    await quoted();
    expect(await placeOrder(rig.store, orderFor(qty))).toBe(true);
    await wait(() => position() !== null, 30_000, "the sub-account's position");
    expect((await accountOf(derived(0))).positions[String(BTC)]).toBeDefined();
    expect((await accountOf(ACCOUNT)).positions).toEqual({});
  });

  it("acts for the second sub-account with a position of its own: one signature for it, in another market, the first's untouched", async () => {
    chooseAccount(rig.store, derived(1));
    await wait(() => snapshot().account?.balance === parseFixed("10000"), 30_000, "Sub-account 2's figures");
    expect(position(BTC)).toBeNull();
    await quoted(ETH);
    const qty = sizeFor(marketOf(rig.store, ETH), 5_000);
    expect(await placeOrder(rig.store, orderFor(qty, ETH))).toBe(false);
    expect(snapshot().notices.ticket?.text).toBe("This browser is now authorized to trade on Sub-account 2. Please submit your request again.");
    await quoted(ETH);
    expect(await placeOrder(rig.store, orderFor(qty, ETH))).toBe(true);
    await wait(() => position(ETH) !== null, 30_000, "Sub-account 2's position");
    await new Promise((resolve) => setTimeout(resolve, 2_000)); // the node's request rate for a fresh account
    expect(Object.keys((await accountOf(derived(1))).positions)).toEqual([String(ETH)]);
    expect(Object.keys((await accountOf(derived(0))).positions)).toEqual([String(BTC)]);
    expect((await accountOf(ACCOUNT)).positions).toEqual({});
  });

  it("trades the main account with its own key, with no new signature", async () => {
    chooseAccount(rig.store, null);
    await wait(() => snapshot().account?.balance === parseFixed("30000") && position() === null, 30_000, "the main account's figures");
    await quoted();
    const qty = sizeFor(marketOf(rig.store, BTC), 1_000);
    expect(await placeOrder(rig.store, orderFor(qty))).toBe(true);
    await wait(() => position() !== null, 30_000, "the main account's position");
    expect((await accountOf(derived(0))).positions[String(BTC)]).toBeDefined();
  });

  it("notices a close-out of the sub-account while the main account is in use, naming it", async () => {
    chooseAccount(rig.store, derived(0));
    await wait(() => position() !== null, 30_000, "the sub-account's position");
    await quoted();
    expect(await placeOrder(rig.store, orderFor(sizeFor(marketOf(rig.store, BTC), 300_000)))).toBe(true);
    chooseAccount(rig.store, null);
    await wait(() => snapshot().account?.balance === parseFixed("30000"), 30_000, "the main account's figures");
    const mark = marketOf(rig.store, BTC).mark ?? 0n;
    // The mock mid for BTC-USD restarts 10% lower, under which the sub-account's leveraged long is closed out.
    await restartNode({ [BTC]: mark - mark / 10n });
    await wait(() => snapshot().notices.account?.text.startsWith("In Sub-account 1: Your positions were closed out because your equity fell below the close-out level") === true, 120_000, "the close-out notice");
    // Sub-account 1 alone: the second sub-account and the main account keep their cash and positions.
    expect(Object.keys((await accountOf(derived(0))).positions)).toEqual([]);
    const second = await accountOf(derived(1));
    expect(Object.keys(second.positions)).toEqual([String(ETH)]);
    expect(Number(second.balance)).toBeGreaterThan(9_000);
    const main = await accountOf(ACCOUNT);
    expect(Object.keys(main.positions)).toEqual([String(BTC)]);
    expect(Number(main.balance)).toBeGreaterThan(29_000);
    expect(snapshot().subAccounts.acting).toBeNull();
  }, 180_000);
});
