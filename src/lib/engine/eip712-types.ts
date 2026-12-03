/** The struct definitions of the engine's EIP-712 client requests, field for field as `crates/core/src/eip712.rs` lists them (`eip712.ts` builds the typed data from them). */

/** `OrderRequest`'s fields, which `OrderWithLevels` starts with. */
const ORDER_FIELDS = [
  { name: "account", type: "address" },
  { name: "nonce", type: "uint64" },
  { name: "expiresAt", type: "int64" },
  { name: "clientId", type: "uint64" },
  { name: "market", type: "uint32" },
  { name: "side", type: "string" },
  { name: "qty", type: "int128" },
  { name: "kind", type: "string" },
  { name: "price", type: "int128" },
  { name: "hasMaxSlippage", type: "bool" },
  { name: "maxSlippageBps", type: "int64" },
  { name: "reduceOnly", type: "bool" },
] as const;

/** One leg of `OcoRequest`, from V99: `price` is the limit or stop price. */
const OCO_LEG_FIELDS = [
  { name: "clientId", type: "uint64" },
  { name: "market", type: "uint32" },
  { name: "side", type: "string" },
  { name: "qty", type: "int128" },
  { name: "kind", type: "string" },
  { name: "price", type: "int128" },
  { name: "reduceOnly", type: "bool" },
] as const;

/** Each level with whether it is named, after the fields `OrderWithLevels` and `SetPositionLevels` start with. */
const LEVEL_FIELDS = [
  { name: "hasTakeProfit", type: "bool" },
  { name: "takeProfit", type: "int128" },
  { name: "hasStopLoss", type: "bool" },
  { name: "stopLoss", type: "int128" },
] as const;

/** A trailing stop's distance in bps, after the level fields. */
const TRAIL_FIELD = { name: "trailBps", type: "int64" } as const;

/** Whether the stop loss is guaranteed, after the level fields, from V97. */
const GUARANTEED_FIELD = { name: "guaranteedStop", type: "bool" } as const;

export const TYPES = {
  OrderRequest: ORDER_FIELDS,
  OrderWithLevels: [...ORDER_FIELDS, ...LEVEL_FIELDS],
  OrderWithTrail: [...ORDER_FIELDS, ...LEVEL_FIELDS, TRAIL_FIELD],
  OrderWithGuaranteedStop: [...ORDER_FIELDS, ...LEVEL_FIELDS, GUARANTEED_FIELD],
  SetPositionLevelsGuaranteed: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "market", type: "uint32" },
    ...LEVEL_FIELDS,
    GUARANTEED_FIELD,
  ],
  SetPositionTrail: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "market", type: "uint32" },
    ...LEVEL_FIELDS,
    TRAIL_FIELD,
  ],
  SetPositionLevels: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "market", type: "uint32" },
    ...LEVEL_FIELDS,
  ],
  OcoRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "legs", type: "OcoLeg[2]" },
  ],
  OcoLeg: OCO_LEG_FIELDS,
  // From V101: a multi-leg order signs its legs in list order, each market with its side, size and the price the client was shown.
  MultiOrderRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "legs", type: "MultiLeg[]" },
    { name: "reduceOnly", type: "bool" },
    { name: "hasMaxSlippage", type: "bool" },
    { name: "maxSlippageBps", type: "int64" },
  ],
  MultiLeg: [
    { name: "market", type: "uint32" },
    { name: "side", type: "string" },
    { name: "qty", type: "int128" },
    { name: "quoted", type: "int128" },
  ],
  CancelRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "orderId", type: "uint64" },
  ],
  CancelAllRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
  ],
  CloseAllRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "closes", type: "CloseEntry[]" },
    { name: "hasMaxSlippage", type: "bool" },
    { name: "maxSlippageBps", type: "int64" },
  ],
  CloseEntry: [
    { name: "market", type: "uint32" },
    { name: "quoted", type: "int128" },
  ],
  WithdrawalRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "amount", type: "int128" },
  ],
  // From V94: opening the owner's next sub-account, and moving cash between the owner's accounts.
  OpenSubAccount: [{ name: "account", type: "address" }, { name: "nonce", type: "uint64" }, { name: "expiresAt", type: "int64" }, { name: "index", type: "uint8" }],
  TransferFunds: [{ name: "account", type: "address" }, { name: "nonce", type: "uint64" }, { name: "expiresAt", type: "int64" }, { name: "to", type: "address" }, { name: "amount", type: "int128" }],
  SubscribeNotes: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "amount", type: "int128" },
  ],
  RedeemNotes: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "amount", type: "int128" },
    { name: "whole", type: "bool" },
  ],
  EligibilityRequest: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "statement", type: "string" },
  ],
  RegisterSessionKey: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "sessionKey", type: "address" },
    { name: "sessionExpiresAt", type: "int64" },
  ],
  RevokeSessionKey: [
    { name: "account", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "expiresAt", type: "int64" },
    { name: "sessionKey", type: "address" },
  ],
  ReissueRequest: [
    { name: "account", type: "address" },
    { name: "payoutNonce", type: "uint64" },
    { name: "replacesExpiresAt", type: "uint64" },
  ],
} as const;

/** A request's primary type; `CloseEntry`, `OcoLeg` and `MultiLeg` are only ever nested in `CloseAllRequest`, `OcoRequest` and `MultiOrderRequest`. */
export type RequestType = Exclude<keyof typeof TYPES, "CloseEntry" | "OcoLeg" | "MultiLeg">;
