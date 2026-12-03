/** The V94 sub-account requests as typed data, as `crates/core/src/eip712.rs` defines them: the owner's wallet signs both. */

import { fixedFromWire } from "../fixed";
import { hexAddress, typed, type RequestDomain, type Terms, type TypedRequest } from "./eip712";
import type { Address } from "./types";

/** `open_sub_account_hash`'s struct: `account` is the owner, `index` the sub-account it opens, from 0. */
export function openSubAccountTypedData(domain: RequestDomain, account: Address, index: number, terms: Terms): TypedRequest {
  return typed(domain, "OpenSubAccount", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), index });
}

/** `transfer_hash`'s struct: `account` is the source, `to` the destination, `amount` a wire decimal. */
export function transferTypedData(domain: RequestDomain, account: Address, to: Address, amount: string, terms: Terms): TypedRequest {
  return typed(domain, "TransferFunds", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), to: hexAddress(to), amount: fixedFromWire(amount) });
}
