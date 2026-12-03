/**
 * Sub-accounts as the engine's V94 and V98 rules hold them (monkey-trading/console#561): the owner's wallet opens
 * up to ten, each at the next index, and moves cash between its accounts, never with a session key. A sub-account
 * trades under its owner's declaration and counted volume (its pending volume its own), and cannot withdraw. Like the engine's, a sub-account holds no
 * account until cash reaches it. The mock checks no signature, so a request's signer is the one its nonce names.
 */

import { keccak256, stringToBytes } from "viem";

import { EngineError, type ActionResult } from "../engine/client";
import type { OpenSubAccountRequest, SubAccountRoutes, TransferRequest } from "../engine/sub-account-types";
import type { AccountView, EngineEvent, Reject } from "../engine/types";
import { fixedToWire, parseFixed } from "../fixed";
import { MAX_SUB_ACCOUNTS } from "../sub-accounts";
import { withdrawable } from "./funds";
import { checkAccess, identifySigner, MAX_INPUT } from "./orders";
import type { MockState } from "./state";

/** One USDC, the least a transfer moves. */
const MIN_TRANSFER = 1_000_000_000n;

/** The address of `owner`'s sub-account `index`: a stand-in for the factory's CREATE2 address. */
export const subAccountAddress = (owner: string, index: number): string => `0x${keccak256(stringToBytes(`sub-account:${owner.toLowerCase()}:${index}`)).slice(26)}`;

/** The fields the account read gives an owner and a sub-account: the links, and nothing for an account with none. */
export function subAccountFields(state: MockState, address: string): Pick<AccountView, "sub_account_of" | "sub_accounts"> {
  const link = state.subAccounts.links.get(address.toLowerCase());
  if (link !== undefined) return { sub_account_of: link };
  const owned = state.subAccounts.of(address);
  return owned.length === 0 ? {} : { sub_accounts: owned.map((a) => ({ index: a.index, account: a.account })) };
}

/**
 * Refuses a request a session key signed before anything is spent, as the node's admission does: these routes take the owner's own key
 * alone. The mock tells the signer by the nonce, so a nonce that is not the account's next and is a registered key's next is a key's.
 */
function refuseSessionSigner(state: MockState, req: { account: string; auth?: { nonce: number } | undefined }): void {
  const keys = state.sessionKeys.get(req.account.toLowerCase());
  const own = state.account(req.account).nextNonce;
  if (req.auth !== undefined && req.auth.nonce !== own && keys !== undefined && [...keys.keys()].some((key) => state.sessionKeyNonces.get(key) === req.auth?.nonce)) throw new EngineError(401, "invalid signature", { kind: "invalid_signature" });
}

/** Sequences one command with the event that records its outcome, whether it was taken or refused in the log. */
function logged(state: MockState, cmd: "access_open_sub_account" | "access_transfer_funds", event: EngineEvent): ActionResult {
  return { seq: state.emit({ type: cmd }, [event]).seq, events: [event] };
}

/**
 * Opens the owner's sub-account at the next index.
 * Error cases (as HTTP errors): the region is refused (403), the signature fields are wrong (see `identifySigner`), a sub-account asks (403), or a session key signed it (401), which the node answers before the log.
 * Refusals in the log: an owner that has not declared, ten opened, another index than the next.
 */
export function openSubAccount(state: MockState, req: OpenSubAccountRequest): ActionResult {
  checkAccess(state);
  // The node answers a sub-account's opening before the log, so it spends no nonce.
  if (state.subAccounts.links.has(req.account.toLowerCase())) throw new EngineError(403, "a sub-account cannot open sub-accounts");
  refuseSessionSigner(state, req);
  const owner = state.account(req.account);
  identifySigner(state, req.account, owner, req.auth);
  const refuse = (reason: Reject) => logged(state, "access_open_sub_account", { type: "sub_account_rejected", account: req.account, index: req.index, reason });
  if (owner.eligibility === null) return refuse({ kind: "access", reason: "eligibility_required" });
  if (!state.credited.has(req.account.toLowerCase())) return refuse({ kind: "not_credited" });
  const opened = state.subAccounts.of(req.account).length;
  if (opened >= MAX_SUB_ACCOUNTS) return refuse({ kind: "too_many_sub_accounts", max: MAX_SUB_ACCOUNTS });
  if (req.index !== opened) return refuse({ kind: "sub_account_index", expected: opened });
  const address = subAccountAddress(req.account, req.index);
  const sub = state.account(address);
  // Its screening and tier are its owner's: the declaration stands, and one map of counted volume by day serves every account of the owner. Pending volume stays each account's own, as the engine's lots are.
  sub.eligibility = owner.eligibility;
  // The owner's books and each sub-account's are one family: standing counts every lot of all of them.
  const family = (owner.volume.family ??= [owner.volume]);
  sub.volume = { ...sub.volume, days: owner.volume.days, family };
  family.push(sub.volume);
  state.subAccounts.add(req.account, req.index, address);
  const event: EngineEvent = { type: "sub_account_opened", account: req.account, sub_account: address, index: req.index };
  return logged(state, "access_open_sub_account", event);
}

/**
 * Moves cash between two accounts of one owner, signed by the owner's wallet on the source's nonce.
 * Error cases (as HTTP errors): as `openSubAccount`, and a destination that is the source or another owner's account (400), which the node answers before the log.
 * Refusals in the log: an amount that is not a valid amount, under 1 USDC, or over what the source may withdraw.
 */
export function transferFunds(state: MockState, req: TransferRequest): ActionResult {
  checkAccess(state);
  // The node answers a wrong destination before the log, so it spends no nonce.
  if (req.to.toLowerCase() === req.account.toLowerCase() || state.subAccounts.standing(req.to) !== state.subAccounts.standing(req.account)) throw new EngineError(400, "a transfer moves cash between two accounts of one owner");
  refuseSessionSigner(state, req);
  const source = state.account(req.account);
  identifySigner(state, req.account, source, req.auth);
  const refuse = (reason: Reject) => logged(state, "access_transfer_funds", { type: "transfer_rejected", account: req.account, to: req.to, amount: req.amount, reason });
  const amount = parseFixed(req.amount);
  if (amount === null || amount <= 0n || amount > MAX_INPUT) return refuse({ kind: "invalid_amount" });
  if (amount < MIN_TRANSFER) return refuse({ kind: "below_minimum_transfer", minimum: "1" });
  const available = withdrawable(state, req.account);
  if (amount > available) return refuse({ kind: "insufficient_funds", available: fixedToWire(available) });
  source.balance -= amount;
  state.account(req.to).balance += amount;
  state.credited.add(req.to.toLowerCase());
  const events: EngineEvent[] = [
    { type: "funds_transferred", account: req.account, to: req.to, amount: req.amount },
    { type: "funds_received", account: req.to, from: req.account, amount: req.amount },
  ];
  return { seq: state.emit({ type: "access_transfer_funds" }, events).seq, events };
}

/** The routes as the mock client serves them. */
export const mockSubAccounts = (state: MockState): SubAccountRoutes => ({
  open: async (request) => openSubAccount(state, request),
  transfer: async (request) => transferFunds(state, request),
});
