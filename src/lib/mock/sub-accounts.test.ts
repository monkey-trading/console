/** Tests for the mock's sub-accounts as the engine's V94 and V98 rules hold them: opening in order, transfers between the owner's accounts, no withdrawal, and standing pooled with the owner's. */

import { describe, expect, it } from "vitest";

import { EngineError } from "../engine/client";
import { fixedFromInt } from "../fixed";
import { closeEmissionPeriods, EMISSION_PERIOD_BUDGET, recordEmissionResult } from "./emissions";
import { subAccountAddress } from "./sub-accounts";
import { auth, ME, funded, types } from "./test-helpers";
import type { MockNode } from "./index";

const open = (node: MockNode, index: number) => node.client.subAccounts.open({ account: ME, index, auth: auth(node) });
const transfer = (node: MockNode, to: string, amount: string, from = ME) =>
  node.client.subAccounts.transfer({ account: from, to, amount, auth: { nonce: node.client.state.account(from).nextNonce, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });

describe("opening a sub-account", () => {
  it("opens the next index at an address the owner's account lists, in index order", async () => {
    const node = await funded(1_000);
    const first = await open(node, 0);
    const second = await open(node, 1);
    expect(types(first.events)).toEqual(["sub_account_opened"]);
    const view = await node.client.account(ME);
    expect(view.sub_accounts).toEqual([{ index: 0, account: subAccountAddress(ME, 0) }, { index: 1, account: subAccountAddress(ME, 1) }]);
    expect(second.events[0]).toMatchObject({ type: "sub_account_opened", index: 1, sub_account: subAccountAddress(ME, 1) });
  });

  it("refuses another index than the next, naming the next", async () => {
    const node = await funded(1_000);
    expect((await open(node, 3)).events[0]).toMatchObject({ type: "sub_account_rejected", reason: { kind: "sub_account_index", expected: 0 } });
  });

  it("refuses an eleventh sub-account", async () => {
    const node = await funded(1_000);
    for (let i = 0; i < 10; i += 1) await open(node, i);
    expect((await open(node, 10)).events[0]).toMatchObject({ type: "sub_account_rejected", reason: { kind: "too_many_sub_accounts" } });
  });

  it("refuses a sub-account opening another", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "100");
    const before = node.client.headSeq;
    await expect(node.client.subAccounts.open({ account: sub, index: 0, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } })).rejects.toMatchObject({ status: 403, message: "a sub-account cannot open sub-accounts" });
    expect(node.client.headSeq).toBe(before);
  });

  it("gives each owner's each index its own address", () => {
    const addresses = [0, 1, 9].flatMap((i) => [subAccountAddress(ME, i), subAccountAddress("0xdef0000000000000000000000000000000000002", i), subAccountAddress("0xabc0000000000000000000000000000000000002", i)]);
    expect(new Set(addresses).size).toBe(9);
  });

  it("holds no account until cash reaches it, as the engine does", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    await expect(node.client.account(subAccountAddress(ME, 0))).rejects.toMatchObject({ status: 404 });
  });
});

describe("transfers", () => {
  it("move cash from the main account to a sub-account and back, with a pair of events", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    const out = await transfer(node, sub, "250.5");
    expect(types(out.events)).toEqual(["funds_transferred", "funds_received"]);
    expect((await node.client.account(sub)).balance).toBe("250.5");
    expect((await node.client.account(ME)).balance).toBe("749.5");
    await transfer(node, ME, "50", sub);
    expect((await node.client.account(sub)).balance).toBe("200.5");
    expect((await node.client.account(sub)).sub_account_of).toEqual({ owner: ME, index: 0 });
  });

  it("refuse a destination that is the source or another owner's with a 400, before the log", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const before = node.client.headSeq;
    const message = "a transfer moves cash between two accounts of one owner";
    await expect(transfer(node, ME, "10")).rejects.toMatchObject({ status: 400, message });
    await expect(transfer(node, "0xdef0000000000000000000000000000000000002", "10")).rejects.toMatchObject({ status: 400, message });
    expect(node.client.headSeq).toBe(before);
  });

  it("refuse less than 1 USDC, a non-positive amount and more than the source may withdraw", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    expect((await transfer(node, sub, "0.5")).events[0]).toMatchObject({ reason: { kind: "below_minimum_transfer" } });
    expect((await transfer(node, sub, "0")).events[0]).toMatchObject({ reason: { kind: "invalid_amount" } });
    expect((await transfer(node, sub, "1000.01")).events[0]).toMatchObject({ reason: { kind: "insufficient_funds", available: "1000" } });
    expect((await node.client.account(ME)).balance).toBe("1000");
  });
});

describe("a sub-account", () => {
  it("cannot withdraw, whoever signs, and the request never reaches the log", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "500");
    const before = node.client.headSeq;
    await expect(node.client.withdraw({ account: sub, amount: "100", auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } })).rejects.toBeInstanceOf(EngineError);
    expect(node.client.headSeq).toBe(before);
  });

  it("trades under its owner's declaration and counts its volume in the owner's book", async () => {
    const node = await funded(100_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "50000");
    expect((await node.client.eligibility(sub)).class).toBe("professional");
    // One map of counted volume serves every account of the owner; each account's pending lots are its own.
    expect(node.client.state.account(sub).volume.days).toBe(node.client.state.account(ME).volume.days);
    expect(node.client.state.account(sub).volume.opening).not.toBe(node.client.state.account(ME).volume.opening);
    const mark = (await node.client.markets()).find((m) => m.id === 1)?.mark ?? "0";
    const filled = await node.client.placeOrder({ account: sub, client_id: 1, market: 1, side: "buy", qty: "0.1", kind: { kind: "market", quoted: mark, max_slippage_bps: 50 }, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });
    expect(types(filled.events)).toContain("fill");
    expect(Object.keys((await node.client.account(sub)).positions)).toEqual(["1"]);
    expect((await node.client.account(ME)).positions).toEqual({});
  });
});

describe("a sub-account's session key", () => {
  it("trades for the sub-account only, and a transfer it signs is answered 401 before the log", async () => {
    const node = await funded(100_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "50000");
    const key = `0x${"cd".repeat(20)}`;
    const sig = `0x${"ab".repeat(65)}`;
    const registered = await node.client.registerSessionKey({ account: sub, session_key: key, expires_at: node.client.state.now + 3_600_000, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: sig } });
    expect(types(registered.events)).toEqual(["session_key_registered"]);
    // The registration spent the sub-account's own nonce 0; the key signs on its own sequence.
    expect((await node.client.nonce(key)).next_nonce).toBe(0);
    const before = node.client.headSeq;
    await expect(node.client.subAccounts.transfer({ account: sub, to: ME, amount: "10", auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: sig } })).rejects.toMatchObject({ status: 401 });
    expect(node.client.headSeq).toBe(before);
    // Nothing was spent: the key's next nonce is where it was.
    expect(node.client.state.sessionKeyNonces.get(key)).toBe(0);
  });
});

describe("requests the node refuses before the log", () => {
  it("spend no nonce: a sub-account's opening and a transfer to the wrong account leave the account's next nonce where it was", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "100");
    const sigs = { signature: `0x${"ab".repeat(65)}`, expires_at: node.client.state.now + 60_000 };
    const nonceOf = (account: string) => node.client.state.account(account).nextNonce;
    const [main, held] = [nonceOf(ME), nonceOf(sub)];
    await expect(node.client.subAccounts.open({ account: sub, index: 0, auth: { nonce: held, ...sigs } })).rejects.toMatchObject({ status: 403 });
    await expect(node.client.subAccounts.transfer({ account: ME, to: ME, amount: "10", auth: { nonce: main, ...sigs } })).rejects.toMatchObject({ status: 400 });
    expect([nonceOf(ME), nonceOf(sub)]).toEqual([main, held]);
  });
});

describe("a session key's request", () => {
  it("is answered 401 with no nonce spent, on both routes", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const key = `0x${"cd".repeat(20)}`;
    const sig = `0x${"ab".repeat(65)}`;
    await node.client.registerSessionKey({ account: ME, session_key: key, expires_at: node.client.state.now + 3_600_000, auth: auth(node) });
    const nonce = node.client.state.sessionKeyNonces.get(key);
    const asKey = { nonce: nonce ?? 0, expires_at: node.client.state.now + 60_000, signature: sig };
    await expect(node.client.subAccounts.open({ account: ME, index: 1, auth: asKey })).rejects.toMatchObject({ status: 401 });
    await expect(node.client.subAccounts.transfer({ account: ME, to: subAccountAddress(ME, 0), amount: "10", auth: asKey })).rejects.toMatchObject({ status: 401 });
    expect(node.client.state.sessionKeyNonces.get(key)).toBe(nonce);
  });
});

describe("an owner never credited", () => {
  it("is refused at admission: a never-credited account is answered 403 before the log", async () => {
    const node = await funded(1_000);
    const other = "0xdef0000000000000000000000000000000000002";
    node.client.state.account(other).eligibility = "professional";
    await expect(node.client.subAccounts.open({ account: other, index: 0, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } })).rejects.toMatchObject({ status: 403 });
  });
});

describe("an owner that has not declared", () => {
  it("is refused an opening in the log, naming the declaration", async () => {
    const node = await funded(1_000);
    const other = "0xdef0000000000000000000000000000000000002";
    node.client.state.credited.add(other);
    node.client.state.account(other).eligibility = null;
    const refused = await node.client.subAccounts.open({ account: other, index: 0, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });
    expect(refused.events[0]).toMatchObject({ type: "sub_account_rejected", reason: { kind: "access", reason: "eligibility_required" } });
  });
});

describe("MONKEY emissions", () => {
  const close = (node: MockNode) => {
    node.client.state.now += 11 * 60_000;
    return closeEmissionPeriods(node.client.state).filter((e) => e.type === "emission_allocated");
  };

  it("are the owner's: a sub-account's losses join its owner's weight and only the owner is allocated the period's share", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    recordEmissionResult(node.client.state, sub, -fixedFromInt(30), 0n);
    recordEmissionResult(node.client.state, ME, -fixedFromInt(10), 0n);
    const allocated = close(node);
    expect(allocated).toMatchObject([{ type: "emission_allocated", account: ME, weight: "40", amount: EMISSION_PERIOD_BUDGET.toString() }]);
    expect(node.client.state.entitledMonkey.has(sub)).toBe(false);
  });

  it("are forfeited while any account of the owner holds negative cash", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    node.client.state.account(sub).balance = -1n;
    recordEmissionResult(node.client.state, ME, -fixedFromInt(10), 0n);
    expect(close(node)).toEqual([]);
  });
});

describe("one tier across the owner's accounts", () => {
  it("counts a lot that matured in a sub-account for the owner too, with no fill since to settle it", async () => {
    const node = await funded(100_000);
    await open(node, 0);
    const sub = subAccountAddress(ME, 0);
    await transfer(node, sub, "50000");
    const mark = (await node.client.markets()).find((m) => m.id === 1)?.mark ?? "0";
    await node.client.placeOrder({ account: sub, client_id: 1, market: 1, side: "buy", qty: "0.1", kind: { kind: "market", quoted: mark, max_slippage_bps: 50 }, auth: { nonce: 0, expires_at: node.client.state.now + 60_000, signature: `0x${"ab".repeat(65)}` } });
    expect(Number((await node.client.account(ME)).volume?.pending)).toBeGreaterThan(0);
    node.client.tick(node.client.state.now + 120_000);
    const [owner, held] = [await node.client.account(ME), await node.client.account(sub)];
    expect(Number(owner.volume?.matured)).toBeGreaterThan(0);
    expect(owner.volume?.matured).toBe(held.volume?.matured);
    expect(owner.volume?.pending).toBe("0");
  });
});


describe("a transfer past the engine's input limit", () => {
  it("is refused as an invalid amount, though the cash is there", async () => {
    const node = await funded(1_000);
    await open(node, 0);
    node.client.state.account(ME).balance = fixedFromInt(2_000_000_000);
    node.client.state.credited.add(ME);
    expect((await transfer(node, subAccountAddress(ME, 0), "1000000001")).events[0]).toMatchObject({ type: "transfer_rejected", reason: { kind: "invalid_amount" } });
  });
});
