/** The withdrawal wire shapes: the public FIFO queue's pages and the signed payouts the stream carries. */

import type { Address } from "./types";

export interface QueuedWithdrawal {
  position: number;
  account: Address;
  amount: string;
  remaining: string;
  requested_seq: number;
}

/** `GET /v1/withdrawals`, and `GET /v1/accounts/{address}/withdrawals` filtered to one account. */
export interface WithdrawalPage {
  seq: number | null;
  queue: QueuedWithdrawal[];
  next: number | null;
}

/** One unpaid approval in `GET /v1/accounts/{address}/payouts`: its latest signed authorization, null until the enclave signs one. */
export interface PayoutEntry {
  nonce: number;
  amount: string;
  withdrawal: SignedWithdrawal | null;
  /**
   * From the vault's review period (monkey-trading/engine#1688), each in Unix seconds and null until the authorization is signed and the
   * node has read its checkpoint's times: when the vault pays it, once the checkpoint's challenge window ends, and when the checkpoint is a
   * day old, until which the payment counts against the vault's daily limit on payments against young checkpoints. Absent from a node that
   * predates them.
   */
  payable_from?: number | null;
  uncapped_from?: number | null;
  /**
   * From the engine's daily turns (monkey-trading/engine#594): what the approval's next signature waits for; absent once a check covers it or while its authorization is usable.
   * `waits` is "boundary" (the default, for nodes that do not send it) with the boundary's time, "installation" with the last drawn turn only (monkey-trading/console#521),
   * or "check" (monkey-trading/console#535) with no turn: the covering checkpoint's seq, or null while none is due.
   */
  check?: { turn: number; waits?: "boundary"; boundary_ms: number } | { turn: number; waits: "installation" } | { waits: "check"; checkpoint_seq: number | null };
}

/**
 * One page of the account's unpaid approvals, oldest first. `loaded` is false while the node is still
 * loading approvals after a restart; `next` is the nonce to pass as `after` when the page was full.
 */
export interface PayoutsPage {
  seq: number | null;
  loaded: boolean;
  payouts: PayoutEntry[];
  next: number | null;
}

/** The vault's EIP-712 authorization of an approved payout, with its proof against a checkpoint root. */
export interface WithdrawalAuthorization {
  signer: Address;
  signer_epoch: number;
  /** Unix seconds; the vault accepts it until `expires_at`, 24 hours later. */
  issued_at: number;
  expires_at: number;
  checkpoint_seq: number;
  checkpoint_root: string;
  siblings: string[];
}

/** A signed withdrawal as the stream carries it (`type: "withdrawal"`): what the account claims on the vault. */
export interface SignedWithdrawal {
  account: Address;
  amount: string;
  /** The payout nonce `withdrawal_approved` named. */
  nonce: number;
  chain_id: number;
  vault: Address;
  /** The signer's ECDSA signature over the vault's EIP-712 digest of the withdrawal. */
  signature: string;
  /** Its ML-DSA-65 signature over `engine.hybrid.v1` and the same digest, in standard base64, which the vault's `withdraw` takes beside `signature`; absent from an authorization signed before the vault took the pair. */
  pq_signature?: string;
  approved_seq?: number;
  authorization?: WithdrawalAuthorization;
}
