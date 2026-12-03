/**
 * An account's overnight financing charges at a rollover, as `GET /v1/accounts/{address}/financing/{seq}` serves them, and
 * their check against the root the rollover's `financing_applied` event logs, made in the browser
 * (`engine_core::financing::commitment`). The tree is a binary keccak Merkle tree whose leaves are the charged accounts in
 * ascending order: a leaf is `keccak("engine.financing.v1" ‖ account ‖ n ‖ (market ‖ amount) × n)`, with `n` and each market
 * as 4 big-endian bytes and each amount as `Fixed`'s 16 big-endian bytes; a node is
 * `keccak("engine.financing.node.v1" ‖ left ‖ right)`; a level's odd last node carries up unchanged.
 */

import { concatHex, keccak256, numberToHex, stringToHex, type Hex } from "viem";

import { parseFixed, type Fixed } from "../fixed";

/** One position's charge on the wire: positive when the account pays. */
export interface FinancingChargeWire {
  market: number;
  amount: string;
}

/** An account's charges at one rollover with the path from its leaf to the rollover's root. */
export interface FinancingProofWire {
  account: string;
  charges: FinancingChargeWire[];
  index: number;
  count: number;
  siblings: string[];
}

/** One rollover the command ran: where its event sits (`<seq>:<index>`), the time it charged for, its root, and the account's proof, or null when it charged the account nothing. */
export interface RolloverWire {
  event: string;
  at: number;
  root: string;
  proof: FinancingProofWire | null;
}

/** `GET /v1/accounts/{address}/financing/{seq}`. */
export interface FinancingView {
  seq: number;
  rollovers: RolloverWire[];
}

/** One position's charge, positive when the account pays. */
export interface FinancingCharge {
  market: number;
  amount: Fixed;
}

/** A proof read and checked for shape: every field is what the commitment hashes. */
export interface FinancingProof {
  account: Hex;
  charges: FinancingCharge[];
  index: number;
  count: number;
  siblings: Hex[];
}

const LEAF_TAG = stringToHex("engine.financing.v1");
const NODE_TAG = stringToHex("engine.financing.node.v1");
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const U32 = 0xffff_ffff;

/** `value` as `bytes` big-endian bytes, a negative one in two's complement. */
const bigEndian = (value: bigint, bytes: number): Hex => numberToHex(BigInt.asUintN(bytes * 8, value), { size: bytes });

/** The account's leaf over its `charges`, in market order. */
export function leafHash(account: Hex, charges: readonly FinancingCharge[]): Hex {
  const parts: Hex[] = [LEAF_TAG, account.toLowerCase() as Hex, bigEndian(BigInt(charges.length), 4)];
  for (const charge of charges) parts.push(bigEndian(BigInt(charge.market), 4), bigEndian(charge.amount, 16));
  return keccak256(concatHex(parts));
}

/** The node over two children. */
export function nodeHash(left: Hex, right: Hex): Hex {
  return keccak256(concatHex([NODE_TAG, left, right]));
}

/** `wire` checked for shape, or null when a field is not what the commitment hashes: an address, whole markets, decimal amounts, hashes, and an index within the count. */
export function readProof(wire: FinancingProofWire): FinancingProof | null {
  if (!ADDRESS.test(wire.account) || !Array.isArray(wire.charges) || !Array.isArray(wire.siblings)) return null;
  if (!Number.isSafeInteger(wire.index) || !Number.isSafeInteger(wire.count) || wire.index < 0 || wire.count < 0) return null;
  const charges: FinancingCharge[] = [];
  for (const charge of wire.charges) {
    const amount = typeof charge.amount === "string" ? parseFixed(charge.amount) : null;
    if (amount === null || !Number.isInteger(charge.market) || charge.market < 0 || charge.market > U32) return null;
    charges.push({ market: charge.market, amount });
  }
  if (!wire.siblings.every((sibling) => HASH.test(sibling))) return null;
  return { account: wire.account as Hex, charges, index: wire.index, count: wire.count, siblings: wire.siblings as Hex[] };
}

/** Whether the account's charges lead to `root` along the proof's path, as `FinancingProof::verify` checks it. */
export function verifyProof(proof: FinancingProof, root: string): boolean {
  if (proof.index >= proof.count || proof.charges.length === 0 || !HASH.test(root)) return false;
  let hash = leafHash(proof.account, proof.charges);
  let [index, size, next] = [proof.index, proof.count, 0];
  while (size > 1) {
    if (index % 2 === 1) {
      const left = proof.siblings[next++];
      if (left === undefined) return false;
      hash = nodeHash(left, hash);
    } else if (index + 1 < size) {
      const right = proof.siblings[next++];
      if (right === undefined) return false;
      hash = nodeHash(hash, right);
    }
    [index, size] = [Math.floor(index / 2), Math.ceil(size / 2)];
  }
  return next === proof.siblings.length && hash.toLowerCase() === root.toLowerCase();
}
