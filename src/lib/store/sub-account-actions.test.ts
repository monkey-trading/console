/** Tests for opening a sub-account and moving cash between accounts against a live client whose answers the test sets: one wallet signature each, never a session key's. */

import { describe, expect, it } from "vitest";

import { EngineError } from "../engine/client";
import { requestDomain } from "../engine/eip712";
import vectors from "../engine/eip712-vectors.json";
import { openSubAccountTypedData, transferTypedData } from "../engine/eip712-sub-accounts";
import type { OpenSubAccountRequest, TransferRequest } from "../engine/sub-account-types";
import type { EngineEvent, Reject } from "../engine/types";
import { fixedFromInt } from "../fixed";
import { SUB_ACCOUNTS_UNAVAILABLE } from "../sub-accounts";
import { ActionClient, connected, NODE_TIME, signerOf, VAULT } from "./live-kit";
import { loginSession } from "./session";
import { REQUEST_TTL_MS } from "./signing";
import { openSubAccount, transferCash } from "./sub-account-actions";

const ME = vectors.account;
const SUB0 = "0x0000000000000000000000000000000000000011";
const SUB1 = "0x0000000000000000000000000000000000000022";
const DOMAIN = requestDomain(vectors.chain_id, VAULT);
const TERMS = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };

const opened = (index: number): EngineEvent => ({ type: "sub_account_opened", account: ME, sub_account: index === 0 ? SUB0 : SUB1, index });
const rejectedOpen = (reason: Reject): EngineEvent => ({ type: "sub_account_rejected", account: ME, index: 0, reason });
const moved = (from: string, to: string, amount: string): EngineEvent[] => [{ type: "funds_transferred", account: from, to, amount }, { type: "funds_received", account: to, from, amount }];
const refusedTransfer = (reason: Reject): EngineEvent => ({ type: "transfer_rejected", account: ME, to: SUB0, amount: "10", reason });

/** A logged-in store whose wallet owns `owned` sub-accounts and whose node answers `events`. */
async function setup(owned: number, events: EngineEvent[]) {
  const kit = await connected();
  kit.client.credited = true;
  await loginSession(kit.store, "setup");
  await kit.store.refresh(true);
  kit.store.patch({ subAccounts: { acting: null, read: true, owned: [SUB0, SUB1].slice(0, owned).map((account, index) => ({ index, account })) } });
  kit.client.answer = () => ({ seq: 9, events });
  const prompts = () => kit.provider.calls.filter((c) => c.method === "eth_signTypedData_v4").length;
  return { ...kit, prompts, loginPrompts: prompts() };
}
const routes = (client: ActionClient) => client.posted.map((p) => p.route).filter((r) => r !== "session_key");

describe("opening a sub-account", () => {
  it("asks the wallet once, signs OpenSubAccount for the next index with the owner's own key, and says nothing", async () => {
    const { client, store, prompts, loginPrompts } = await setup(1, [opened(1)]);
    const read = client.account.bind(client);
    client.account = async () => ({ ...(await read()), sub_accounts: [{ index: 0, account: SUB0 }, { index: 1, account: SUB1 }] }); // the next read lists what opened
    expect(await openSubAccount(store)).toBe(true);
    expect(routes(client)).toEqual(["sub_account_open"]);
    const body = client.posted.at(-1)?.body as OpenSubAccountRequest;
    expect(body).toMatchObject({ account: ME, index: 1, auth: { nonce: 4 } });
    expect(await signerOf(openSubAccountTypedData(DOMAIN, ME, 1, TERMS), body.auth.signature)).toBe(ME);
    expect(prompts()).toBe(loginPrompts + 1);
    expect(store.getSnapshot().notices.accounts).toBeUndefined();
  });

  it("is never signed by a session key, even while one is held for the main account", async () => {
    const { client, store } = await setup(0, [opened(0)]);
    expect(store.sessionKey).not.toBeNull();
    await openSubAccount(store);
    const body = client.posted.at(-1)?.body as OpenSubAccountRequest;
    expect(await signerOf(openSubAccountTypedData(DOMAIN, ME, 0, TERMS), body.auth.signature)).not.toBe(store.sessionKey?.address.toLowerCase());
  });

  it("reads the owner's nonce even while a sub-account is in use: a sub-account cannot open one", async () => {
    const { client, store } = await setup(2, [opened(2)]);
    store.patch({ subAccounts: { ...store.getSnapshot().subAccounts, acting: SUB0 } });
    await openSubAccount(store);
    expect(client.posted.at(-1)?.body).toMatchObject({ account: ME, index: 2 });
  });

  it("sends nothing and says so once the wallet has ten", async () => {
    const { client, store } = await setup(0, []);
    store.patch({ subAccounts: { acting: null, read: true, owned: Array.from({ length: 10 }, (_, index) => ({ index, account: `0x${String(index).padStart(40, "0")}` })) } });
    expect(await openSubAccount(store)).toBe(false);
    expect(routes(client)).toEqual([]);
    expect(store.getSnapshot().notices.accounts?.text).toBe("You already have 10 sub-accounts, which is the most you can open.");
  });

  it.each([
    [{ kind: "sub_account_index", expected: 1 } as Reject, "This sub-account was not opened. Sub-account 2 is the next one you can open."],
    [{ kind: "too_many_sub_accounts" } as Reject, "You already have ten sub-accounts, which is the most you can open."],
    [{ kind: "not_credited" } as Reject, "Your main account needs a deposit before you can open a sub-account."],
    [{ kind: "sub_account_refused" } as Reject, "A sub-account cannot open another sub-account. Open it from your main account."],
    [{ kind: "sub_accounts_unavailable" } as Reject, SUB_ACCOUNTS_UNAVAILABLE],
    [{ kind: "access", reason: "eligibility_required" } as Reject, "Your eligibility has not been declared. Sign the eligibility declaration to continue."],
  ])("words the refusal %j at the control and reads the accounts again", async (reason, text) => {
    const { client, store } = await setup(0, [rejectedOpen(reason)]);
    const reads = client.marketReads;
    expect(await openSubAccount(store)).toBe(false);
    expect(store.getSnapshot().notices.accounts).toMatchObject({ tone: "error", text });
    expect(client.marketReads).toBeGreaterThan(reads);
  });

  it("words the 403 of an owner never credited as the deposit it needs", async () => {
    const { client, store } = await setup(0, []);
    client.answer = () => { throw new EngineError(403, "account has never been credited"); };
    await openSubAccount(store);
    expect(store.getSnapshot().notices.accounts?.text).toBe("Your main account needs a deposit before you can open a sub-account.");
  });

  it("words the server's answer of 501 and of a sub-account asking, and reports a request that went out", async () => {
    const { client, store } = await setup(0, []);
    client.answer = () => { throw new EngineError(501, "sub-accounts are not available"); };
    expect(await openSubAccount(store)).toBe(false);
    expect(store.getSnapshot().notices.accounts?.text).toBe(SUB_ACCOUNTS_UNAVAILABLE);
    client.answer = () => { throw new EngineError(403, "a sub-account cannot open sub-accounts"); };
    await openSubAccount(store);
    expect(store.getSnapshot().notices.accounts?.text).toBe("A sub-account cannot open another sub-account. Open it from your main account.");
  });
});

describe("a transfer", () => {
  it("asks the wallet once, signs TransferFunds on the source's own nonce and account with the owner's key, and says nothing", async () => {
    const { client, store, prompts, loginPrompts } = await setup(1, moved(ME, SUB0, "250.5"));
    const reads = client.nonceReads;
    expect(await transferCash(store, ME, SUB0, fixedFromInt(250) + 500_000_000n)).toBe(true);
    expect(routes(client)).toEqual(["transfer"]);
    const body = client.posted.at(-1)?.body as TransferRequest;
    expect(body).toMatchObject({ account: ME, to: SUB0, amount: "250.5" });
    expect(await signerOf(transferTypedData(DOMAIN, ME, SUB0, "250.5", TERMS), body.auth.signature)).toBe(ME);
    expect(prompts()).toBe(loginPrompts + 1);
    expect(client.nonceReads).toBeGreaterThan(reads);
    expect(store.getSnapshot().notices.transfer).toBeUndefined();
  });

  it("signs a transfer out of a sub-account with that sub-account's address as the signed account", async () => {
    const { client, store } = await setup(1, moved(SUB0, ME, "10"));
    await transferCash(store, SUB0, ME, fixedFromInt(10));
    const body = client.posted.at(-1)?.body as TransferRequest;
    expect(body).toMatchObject({ account: SUB0, to: ME });
    // The owner's wallet signed it: the signature recovers to the owner, not to the sub-account.
    expect(await signerOf(transferTypedData(DOMAIN, SUB0, ME, "10", TERMS), body.auth.signature)).toBe(ME);
  });

  it.each([
    [{ kind: "insufficient_funds", available: "120.25" } as Reject, "Insufficient funds. You can transfer at most $120.25 from Main account at the moment."],
    [{ kind: "below_minimum_transfer" } as Reject, "This transfer was not made. The minimum transfer is 1 USDC."],
    [{ kind: "invalid_amount" } as Reject, "Enter an amount above zero."],
    [{ kind: "transfer_target" } as Reject, "This transfer was not made. Cash can be moved only between your own accounts, and not from an account to itself."],
    [{ kind: "session_key_scope" } as Reject, "This browser's session key can only place and cancel orders and cannot move funds. Sign this request with your wallet instead."],
    [{ kind: "access", reason: "eligibility_required" } as Reject, "Your eligibility has not been declared. Sign the eligibility declaration to continue."],
  ])("words the refusal %j at the control", async (reason, text) => {
    const { store } = await setup(1, [refusedTransfer(reason)]);
    expect(await transferCash(store, ME, SUB0, fixedFromInt(10))).toBe(false);
    expect(store.getSnapshot().notices.transfer).toMatchObject({ tone: "error", text });
  });

  it("words the server's 400 for a destination that is no account of the owner's, and the 501 of a server with no factory", async () => {
    const { client, store } = await setup(1, []);
    client.answer = () => { throw new EngineError(400, "a transfer moves cash between two accounts of one owner"); };
    expect(await transferCash(store, ME, SUB0, fixedFromInt(10))).toBe(false);
    expect(store.getSnapshot().notices.transfer?.text).toBe("This transfer was not made. Cash can be moved only between your own accounts, and not from an account to itself.");
    client.answer = () => { throw new EngineError(501, "sub-accounts are not available"); };
    await transferCash(store, ME, SUB0, fixedFromInt(10));
    expect(store.getSnapshot().notices.transfer?.text).toBe(SUB_ACCOUNTS_UNAVAILABLE);
  });

  it("keeps the 501 of another route's own meaning: only the sub-account route's answer is told as unavailable", async () => {
    const { client, store } = await setup(1, []);
    client.answer = () => { throw new EngineError(501, "withdrawals are not available"); };
    await transferCash(store, ME, SUB0, fixedFromInt(10));
    expect(store.getSnapshot().notices.transfer?.text).toBe("withdrawals are not available");
  });

  it("is reported, not signed again, when its nonce was taken: a copy may have run", async () => {
    const { client, store } = await setup(1, []);
    client.answer = () => { throw new EngineError(409, "invalid nonce", { kind: "invalid_nonce", expected: 9 }); };
    expect(await transferCash(store, ME, SUB0, fixedFromInt(10))).toBe(false);
    expect(routes(client)).toEqual(["transfer"]);
    expect(store.getSnapshot().notices.transfer?.text).toMatch(/^Another request from your account was processed first/);
  });
});
