/** The sub-account routes' request shapes (from V94), field for field as `engine_core::sub_accounts` serializes them. */

import type { ActionResult } from "./client";
import type { Address, RequestAuth } from "./types";

/** The refusals of the sub-account requests (from V94): an opening whose index is not the owner's next (`expected`), ten opened, an owner never credited, a sub-account that opens another, no factory, a transfer under the minimum, and a destination that is no account of the owner's. */
export type SubAccountRejectWire =
  | { kind: "sub_account_index"; expected: number } | { kind: "too_many_sub_accounts"; max?: number } | { kind: "not_credited" } | { kind: "sub_account_refused" } | { kind: "sub_accounts_unavailable" }
  | { kind: "below_minimum_transfer"; minimum?: string } | { kind: "transfer_target" };

/** `POST /v1/sub-accounts`: `account` is the owner, `index` the sub-account it opens, from 0. */
export interface OpenSubAccountRequest {
  account: Address;
  index: number;
  auth: RequestAuth;
}

/** `POST /v1/transfers`: `amount` USDC from `account` to `to`, two accounts of one owner, signed by the owner's wallet on the source's nonce. */
export interface TransferRequest {
  account: Address;
  to: Address;
  amount: string;
  auth: RequestAuth;
}

/** The sub-account routes (from V94). Each answers 501 `sub-accounts are not available` while the log records no sub-account factory. */
export interface SubAccountRoutes {
  /** The events name `sub_account_opened`, or a `sub_account_rejected` refusal. */
  open(request: OpenSubAccountRequest): Promise<ActionResult>;
  /** The events name `funds_transferred` for the source and `funds_received`, or a `transfer_rejected` refusal. */
  transfer(request: TransferRequest): Promise<ActionResult>;
}
