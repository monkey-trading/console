/**
 * The Accounts page dev scenario (`TRADING_SCENARIO=accounts scripts/dev-trading.sh`): the console's store and actions against a real
 * dev node at the engine's V98 whose config records a sub-account factory. A funded wallet opens Sub-account 1 and 2 through the page's
 * own action, moves cash to the first, and is stopped before signing for a transfer under 1 USDC and one past the cash that may leave.
 * The node's wording of each refusal, of a transfer to another owner's account and of an eleventh sub-account is read, the transfer
 * shows in both accounts' reads and History, and choosing Sub-account 1 on the page makes the terminal act for it.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withdrawableOf } from "../../src/lib/account-figures";
import { accountRows, nextIndex, transferProblem } from "../../src/lib/accounts-view";
import { requestDomain } from "../../src/lib/engine/eip712";
import { openSubAccountTypedData, transferTypedData } from "../../src/lib/engine/eip712-sub-accounts";
import { EngineError } from "../../src/lib/engine/client";
import { ACCOUNT } from "../../src/lib/engine/wallet-kit";
import { fixedFromInt, formatFixedPlaces, parseFixed } from "../../src/lib/fixed";
import { describeSubAccountError } from "../../src/lib/sub-account-words";
import { accountsFeed } from "../../src/lib/store/accounts-feed";
import { attestEligibility, authorizeBrowser } from "../../src/lib/store/actions";
import { chooseAccount } from "../../src/lib/store/acting";
import { openSubAccount, transferCash } from "../../src/lib/store/sub-account-actions";
import { accountNameOf, actingAddress } from "../../src/lib/sub-accounts";
import { curl, startRig, until, VAULT, type Rig } from "./trading-kit";
import { concat, encodeAbiParameters, keccak256, type Hex } from "viem";

const FACTORY = "0x00000000000000000000000000000000000000f1";
const INIT_CODE_HASH: Hex = `0x${"5a".repeat(32)}`;

let rig: Rig;
const snapshot = () => rig.store.getSnapshot();
const wait = (done: () => boolean, ms?: number, what?: string) => until(rig.store, done, ms, what);
const client = () => rig.store.deps.client;
const read = () => accountsFeed(rig.store, snapshot()).read(null, () => true);

/** `CREATE2(factory, keccak256(abi.encode(owner, index)), init-code hash)`, as the engine derives a sub-account's address. */
function derived(index: number): string {
  const salt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [ACCOUNT as Hex, BigInt(index)]));
  return `0x${keccak256(concat(["0xff", FACTORY, salt, INIT_CODE_HASH])).slice(26)}`;
}

beforeAll(async () => { rig = await startRig(); }, 90_000);

afterAll(async () => {
  rig.stop();
  await rig.proxy.close();
});

describe("the Accounts page against a dev node", () => {
  it("funds the account, records its declaration and authorizes the browser", async () => {
    curl("/v1/dev/deposit", { account: ACCOUNT, amount: "60000" });
    await attestEligibility(rig.store, "eligible_client");
    await wait(() => snapshot().account?.balance === parseFixed("60000"));
    expect(await authorizeBrowser(rig.store, "setup")).toBe(true);
    expect(nextIndex(snapshot().subAccounts.owned)).toBe(0);
  });

  it("opens Sub-account 1 and 2 with one wallet signature each, the page offering the next index only", async () => {
    expect(await openSubAccount(rig.store)).toBe(true);
    await wait(() => snapshot().subAccounts.owned.length === 1, 30_000, "Sub-account 1 in the account read");
    expect(nextIndex(snapshot().subAccounts.owned)).toBe(1);
    expect(await openSubAccount(rig.store)).toBe(true);
    await wait(() => snapshot().subAccounts.owned.length === 2, 30_000, "Sub-account 2 in the account read");
    expect(snapshot().subAccounts.owned).toEqual([{ index: 0, account: derived(0) }, { index: 1, account: derived(1) }]);
    expect(snapshot().notices.accounts).toBeUndefined();
    const read1 = await read();
    expect(Object.keys(read1)).toEqual([ACCOUNT, derived(0), derived(1)]);
    // The node holds no account for a sub-account until cash reaches it.
    expect(read1[derived(0)]).toBeNull();
  });

  it("stops a transfer under 1 USDC and one past the cash that may leave before signing, then moves cash to Sub-account 1", async () => {
    const rows = accountRows(ACCOUNT, snapshot().subAccounts.owned, await read());
    const [main, first] = rows;
    const mainAccount = (await read())[ACCOUNT];
    if (mainAccount === null || mainAccount === undefined) throw new Error("the main account was not read");
    const available = withdrawableOf(mainAccount);
    expect(available).toBe(fixedFromInt(60_000));
    expect(transferProblem(main, first, parseFixed("0.5"), available)).toBe("The minimum transfer is 1 USDC.");
    expect(transferProblem(main, first, fixedFromInt(60_001), available)).toBe("You can transfer at most $60,000.00 from Main account at the moment.");
    expect(transferProblem(main, main, fixedFromInt(5), available)).toBe("Choose two different accounts.");
    expect(await transferCash(rig.store, ACCOUNT, derived(0), fixedFromInt(20_000))).toBe(true);
    expect(snapshot().notices.transfer).toBeUndefined();
    const after = await read();
    expect(after[derived(0)]?.balance).toBe(fixedFromInt(20_000));
    expect(after[ACCOUNT]?.balance).toBe(fixedFromInt(40_000));
  });

  it("shows the transfer in both accounts' History", async () => {
    const wait30 = async (account: string, kind: string) => {
      const end = Date.now() + 30_000;
      for (;;) {
        const found = (await client().history(account, { kind, limit: 5 })).events[0];
        if (found !== undefined) return found;
        if (Date.now() > end) throw new Error(`no ${kind} in the history of ${account}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };
    expect(await wait30(ACCOUNT, "funds_transferred")).toMatchObject({ account: ACCOUNT, to: derived(0), amount: "20000" });
    expect(await wait30(derived(0), "funds_received")).toMatchObject({ account: derived(0), from: ACCOUNT, amount: "20000" });
  });

  it("words the node's refusal of a transfer under 1 USDC and one past the cash, when they are sent past the page's own checks", async () => {
    expect(await transferCash(rig.store, ACCOUNT, derived(0), parseFixed("0.5") ?? 0n)).toBe(false);
    expect(snapshot().notices.transfer?.text).toBe("This transfer was not made. The minimum transfer is 1 USDC.");
    expect(await transferCash(rig.store, ACCOUNT, derived(0), fixedFromInt(70_000))).toBe(false);
    expect(snapshot().notices.transfer?.text).toBe(`Insufficient funds. You can transfer at most $${formatFixedPlaces(fixedFromInt(40_000), 2)} from Main account at the moment.`);
  });

  it("words the node's refusal of a transfer to another owner's account, a 400 before the log, and of the same account twice", async () => {
    for (const to of [`0x${"12".repeat(20)}`, ACCOUNT]) {
      const terms = { nonce: (await client().nonce(ACCOUNT)).next_nonce, expiresAt: Date.now() + 120_000 };
      const wallet = rig.store.liveWallet;
      if (wallet === null) throw new Error("no wallet");
      const signature = await wallet.sign({ summary: "transfer 10 USDC", typed: transferTypedData(requestDomain(31337, VAULT), ACCOUNT, to, "10", terms) });
      const refused = await client().subAccounts.transfer({ account: ACCOUNT, to, amount: "10", auth: { nonce: terms.nonce, expires_at: terms.expiresAt, signature } }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(EngineError);
      expect(describeSubAccountError(refused)).toBe("This transfer was not made. Cash can be moved only between your own accounts, and not from an account to itself.");
    }
  });

  it("opens up to ten and words the eleventh: the page stops it, and the node refuses it", async () => {
    // The node's reads apply durable batches, so each opening is read before the next is asked for, as a trader's presses are.
    for (let i = 2; i < 10; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_500)); // a trader's presses are further apart than the node's request rate for a new account
      const opened = await openSubAccount(rig.store);
      expect([opened, snapshot().notices.accounts?.text]).toEqual([true, undefined]);
      await wait(() => snapshot().subAccounts.owned.length === i + 1, 30_000, `Sub-account ${i + 1} in the account read`);
    }
    await wait(() => snapshot().subAccounts.owned.length === 10, 60_000, "ten sub-accounts in the account read");
    expect(nextIndex(snapshot().subAccounts.owned)).toBeNull();
    expect(await openSubAccount(rig.store)).toBe(false);
    expect(snapshot().notices.accounts?.text).toBe("You already have 10 sub-accounts, which is the most you can open.");
    // Past the page's own check, the node refuses an eleventh in the log.
    const terms = { nonce: (await client().nonce(ACCOUNT)).next_nonce, expiresAt: Date.now() + 120_000 };
    const wallet = rig.store.liveWallet;
    if (wallet === null) throw new Error("no wallet");
    const signature = await wallet.sign({ summary: "open Sub-account 11", typed: openSubAccountTypedData(requestDomain(31337, VAULT), ACCOUNT, 10, terms) });
    const answer = await client().subAccounts.open({ account: ACCOUNT, index: 10, auth: { nonce: terms.nonce, expires_at: terms.expiresAt, signature } });
    expect(answer.events[0]).toMatchObject({ type: "sub_account_rejected", reason: { kind: "too_many_sub_accounts" } });
  }, 180_000);

  it("makes the terminal act for the account chosen on the page", async () => {
    chooseAccount(rig.store, derived(0));
    await wait(() => snapshot().account?.balance === fixedFromInt(20_000), 30_000, "Sub-account 1's figures");
    expect(accountNameOf(snapshot(), actingAddress(snapshot()) ?? "")).toBe("Sub-account 1");
    chooseAccount(rig.store, null);
    await wait(() => snapshot().account?.balance === fixedFromInt(40_000), 30_000, "the main account's figures");
    expect(accountNameOf(snapshot(), actingAddress(snapshot()) ?? "")).toBe("Main account");
  });
});
