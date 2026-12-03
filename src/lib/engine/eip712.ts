/**
 * The engine's EIP-712 client requests as typed data for `eth_signTypedData_v4`, field for field as
 * `crates/core/src/eip712.rs` defines them (and `ReissueRequest` as `crates/node/src/api/reissue.rs`
 * does): amounts and prices are `int128` in `Fixed`'s raw units, `expiresAt` is Unix milliseconds,
 * and sides and order kinds are their JSON names. `CancelAllRequest` and `CloseAllRequest` (with its
 * `CloseEntry`) are the V44 batch forms; `OrderWithLevels` and `SetPositionLevels` the V79 levels, and from V96
 * `OrderWithTrail` and `SetPositionTrail` the same with a trailing stop's distance after them, and from V97 `OrderWithGuaranteedStop` and `SetPositionLevelsGuaranteed` with the flag.
 * From V99 `OcoRequest` (with its `OcoLeg`) rests two linked orders on one signature.
 */

import { fixedFromWire } from "../fixed";
import { TYPES, type RequestType } from "./eip712-types";
import type { MultiOrderRequest } from "./multi-types";
import type { Address, CancelAllRequest, CancelRequest, CloseAllRequest, EligibilityClass, OcoRequest, OrderRequest, PositionLevelsRequest } from "./types";

export const DOMAIN_NAME = "monkeytrading";
export const DOMAIN_VERSION = "1";

export type { RequestType };

/** The statement each eligibility class signs, as `EligibilityClass::statement` defines it. */
export const STATEMENTS: Record<EligibilityClass, string> = {
  professional: "I attest that I am a professional client.",
  eligible_client: "I attest that I am an eligible client.",
};

/** The deployment a signature is bound to: the custody chain and vault. */
export interface RequestDomain {
  name: typeof DOMAIN_NAME;
  version: typeof DOMAIN_VERSION;
  chainId: number;
  verifyingContract: `0x${string}`;
}

/** One request as typed data, ready for `eth_signTypedData_v4`: `types` holds the primary type's fields and any struct it nests. */
export interface TypedRequest {
  domain: RequestDomain;
  types: { readonly [name: string]: readonly { readonly name: string; readonly type: string }[] };
  primaryType: RequestType;
  message: Record<string, string | number | bigint | boolean | readonly { market: number; quoted: bigint }[] | readonly TypedOcoLeg[] | readonly TypedMultiLeg[]>;
}

/** One leg of a pair as it is signed. */
export interface TypedOcoLeg { clientId: bigint; market: number; side: string; qty: bigint; kind: string; price: bigint; reduceOnly: boolean }

/** One leg of a multi-leg order as it is signed. */
export interface TypedMultiLeg { market: number; side: string; qty: bigint; quoted: bigint }

/** A signature's nonce and expiry. */
export interface Terms {
  nonce: number;
  /** Unix milliseconds. */
  expiresAt: number;
}

/**
 * The domain every request on vault `vault` of chain `chainId` is signed under.
 * Error cases:
 * - `vault` is not a 20-byte `0x` address
 */
export function requestDomain(chainId: number, vault: string): RequestDomain {
  return { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: hexAddress(vault) };
}

export function hexAddress(value: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`not a 20-byte 0x address: ${value}`);
  // The pattern above holds, so the text is `0x` hex.
  return value.toLowerCase() as `0x${string}`;
}

export function typed(domain: RequestDomain, primaryType: RequestType, message: TypedRequest["message"]): TypedRequest {
  // A struct that nests another lists it beside the primary type, as the engine's fixtures do.
  const types: TypedRequest["types"] = primaryType === "CloseAllRequest" ? { [primaryType]: TYPES[primaryType], CloseEntry: TYPES.CloseEntry } : primaryType === "OcoRequest" ? { [primaryType]: TYPES[primaryType], OcoLeg: TYPES.OcoLeg } : primaryType === "MultiOrderRequest" ? { [primaryType]: TYPES[primaryType], MultiLeg: TYPES.MultiLeg } : { [primaryType]: TYPES[primaryType] };
  return { domain, types, primaryType, message };
}

/**
 * `order_hash`'s struct: a market order signs its quoted price, a limit or stop order its trigger price.
 * An order naming a take profit or a stop loss signs `OrderWithLevels`, one naming a trailing stop `OrderWithTrail`, and one naming none `OrderRequest`.
 */
export function orderTypedData(domain: RequestDomain, order: Omit<OrderRequest, "auth">, terms: Terms): TypedRequest {
  const { kind } = order;
  const price = kind.kind === "market" ? kind.quoted : kind.price;
  const slippage = kind.kind === "market" ? kind.max_slippage_bps : undefined;
  const message = {
    account: hexAddress(order.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), clientId: BigInt(order.client_id),
    market: order.market, side: order.side, qty: fixedFromWire(order.qty), kind: kind.kind, price: fixedFromWire(price),
    hasMaxSlippage: slippage !== undefined, maxSlippageBps: BigInt(slippage ?? 0), reduceOnly: order.reduce_only ?? false,
  };
  if (order.guaranteed_stop === true) return typed(domain, "OrderWithGuaranteedStop", { ...message, ...levelFields(order), guaranteedStop: true });
  if (order.trail_bps !== undefined) return typed(domain, "OrderWithTrail", { ...message, ...levelFields(order), trailBps: BigInt(order.trail_bps) });
  if (order.take_profit === undefined && order.stop_loss === undefined) return typed(domain, "OrderRequest", message);
  return typed(domain, "OrderWithLevels", { ...message, ...levelFields(order) });
}

/** `position_levels_hash`'s struct: the position takes exactly the levels named, and one left out signs as not named; one naming a trailing stop signs `SetPositionTrail`. */
export function positionLevelsTypedData(domain: RequestDomain, request: Omit<PositionLevelsRequest, "auth">, terms: Terms): TypedRequest {
  if (request.guaranteed_stop === true) return typed(domain, "SetPositionLevelsGuaranteed", { account: hexAddress(request.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), market: request.market, ...levelFields(request), guaranteedStop: true });
  if (request.trail_bps !== undefined) return typed(domain, "SetPositionTrail", { account: hexAddress(request.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), market: request.market, ...levelFields(request), trailBps: BigInt(request.trail_bps) });
  return typed(domain, "SetPositionLevels", { account: hexAddress(request.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), market: request.market, ...levelFields(request) });
}

/** Each level as its raw `Fixed` with whether it is named; one not named signs false and 0. */
function levelFields(levels: { take_profit?: string; stop_loss?: string }) {
  return {
    hasTakeProfit: levels.take_profit !== undefined, takeProfit: levels.take_profit === undefined ? 0n : fixedFromWire(levels.take_profit),
    hasStopLoss: levels.stop_loss !== undefined, stopLoss: levels.stop_loss === undefined ? 0n : fixedFromWire(levels.stop_loss),
  };
}

/**
 * `oco_hash`'s struct: the two legs are signed in the order they rest in, each as the limit or stop order it is, its `price` the trigger price.
 * A pair names no take profit, stop loss or slippage bound, so there is no field for one.
 */
export function ocoTypedData(domain: RequestDomain, pair: Omit<OcoRequest, "auth">, terms: Terms): TypedRequest {
  const leg = ({ client_id, market, side, qty, kind, reduce_only }: OcoRequest["legs"][number]): TypedOcoLeg => ({
    clientId: BigInt(client_id), market, side, qty: fixedFromWire(qty), kind: kind.kind, price: fixedFromWire(kind.price), reduceOnly: reduce_only ?? false,
  });
  return typed(domain, "OcoRequest", { account: hexAddress(pair.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), legs: [leg(pair.legs[0]), leg(pair.legs[1])] });
}

/** `multi_order_hash`'s struct: the legs are signed in list order with each `quoted` as its raw `Fixed`; an omitted bound signs `hasMaxSlippage` false and 0. */
export function multiTypedData(domain: RequestDomain, order: Omit<MultiOrderRequest, "auth">, terms: Terms): TypedRequest {
  const bound = order.max_slippage_bps;
  return typed(domain, "MultiOrderRequest", {
    account: hexAddress(order.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt),
    legs: order.legs.map((leg): TypedMultiLeg => ({ market: leg.market, side: leg.side, qty: fixedFromWire(leg.qty), quoted: fixedFromWire(leg.quoted) })),
    reduceOnly: order.reduce_only ?? false, hasMaxSlippage: bound !== undefined, maxSlippageBps: BigInt(bound ?? 0),
  });
}

/** `cancel_hash`'s struct. */
export function cancelTypedData(domain: RequestDomain, cancel: Omit<CancelRequest, "auth">, terms: Terms): TypedRequest {
  return typed(domain, "CancelRequest", { account: hexAddress(cancel.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), orderId: BigInt(cancel.order_id) });
}

/** `cancel_all_hash`'s struct. */
export function cancelAllTypedData(domain: RequestDomain, cancel: Omit<CancelAllRequest, "auth">, terms: Terms): TypedRequest {
  return typed(domain, "CancelAllRequest", { account: hexAddress(cancel.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt) });
}

/**
 * `close_all_hash`'s struct: the entries are signed in the order given, each `quoted` as its raw
 * `Fixed` (the wire decimal times 10^9, so `"3000"` signs as 3000000000000); an omitted bound signs
 * `hasMaxSlippage` false and 0.
 */
export function closeAllTypedData(domain: RequestDomain, close: Omit<CloseAllRequest, "auth">, terms: Terms): TypedRequest {
  const bound = close.max_slippage_bps;
  return typed(domain, "CloseAllRequest", {
    account: hexAddress(close.account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt),
    closes: close.closes.map((entry) => ({ market: entry.market, quoted: fixedFromWire(entry.quoted) })),
    hasMaxSlippage: bound !== undefined, maxSlippageBps: BigInt(bound ?? 0),
  });
}

/** `withdrawal_hash`'s struct; `amount` is a wire decimal. */
export function withdrawalTypedData(domain: RequestDomain, account: Address, amount: string, terms: Terms): TypedRequest {
  return typed(domain, "WithdrawalRequest", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), amount: fixedFromWire(amount) });
}

/** `notes_subscription_hash`'s struct; `amount` is a wire decimal. */
export function subscribeNotesTypedData(domain: RequestDomain, account: Address, amount: string, terms: Terms): TypedRequest {
  return typed(domain, "SubscribeNotes", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), amount: fixedFromWire(amount) });
}

/** `notes_redemption_hash`'s struct: `whole` is signed as the request carries it, so a redemption of the whole claim cannot be replayed as a part. */
export function redeemNotesTypedData(domain: RequestDomain, account: Address, amount: string, whole: boolean, terms: Terms): TypedRequest {
  return typed(domain, "RedeemNotes", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), amount: fixedFromWire(amount), whole });
}

/** `eligibility_hash`'s struct: the declaration signs the class's exact statement. */
export function eligibilityTypedData(domain: RequestDomain, account: Address, cls: EligibilityClass, terms: Terms): TypedRequest {
  return typed(domain, "EligibilityRequest", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), statement: STATEMENTS[cls] });
}

/** `session_key_registration_hash`'s struct: the account authorizes `sessionKey` to trade until `sessionExpiresAt`. */
export function registerSessionKeyTypedData(domain: RequestDomain, account: Address, sessionKey: Address, sessionExpiresAt: number, terms: Terms): TypedRequest {
  return typed(domain, "RegisterSessionKey", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), sessionKey: hexAddress(sessionKey), sessionExpiresAt: BigInt(sessionExpiresAt) });
}

/** `session_key_revocation_hash`'s struct. */
export function revokeSessionKeyTypedData(domain: RequestDomain, account: Address, sessionKey: Address, terms: Terms): TypedRequest {
  return typed(domain, "RevokeSessionKey", { account: hexAddress(account), nonce: BigInt(terms.nonce), expiresAt: BigInt(terms.expiresAt), sessionKey: hexAddress(sessionKey) });
}

/**
 * `reissue_hash`'s struct: a fresh authorization for payout `payoutNonce`, replacing the one that
 * expires at `replacesExpiresAt` (Unix seconds; 0 when none was signed).
 */
export function reissueTypedData(domain: RequestDomain, account: Address, payoutNonce: number, replacesExpiresAt: number): TypedRequest {
  return typed(domain, "ReissueRequest", { account: hexAddress(account), payoutNonce: BigInt(payoutNonce), replacesExpiresAt: BigInt(replacesExpiresAt) });
}
