/** The engine's bug bounty awards as `GET /v1/awards` answers them (`engine_core::awards`, the node's `api/awards.rs`), from V89. */

import type { Address } from "./types";

/** A finding's severity, as the engine grades it. */
export type AwardSeverity = "critical" | "high" | "medium" | "low";

/** An approved award and what the staking periods' closes have paid of it, all amounts USDC base units as decimal text. */
export interface AwardWire {
  /** The order the votes applied the awards in. */
  id: number;
  /** The passed proposal that approved it. */
  proposal: number;
  recipient: Address;
  severity: AwardSeverity;
  /** The published advisory's identifier, such as `GHSA-xxxx-xxxx-xxxx`. */
  advisory: string;
  amount: string;
  paid: string;
  owed: string;
  /** When the vote applied it, in milliseconds of sequenced time. */
  approved_at: number;
}

/** `GET /v1/awards`: the cap on one close's payment, the queue oldest first, the awards paid in full, and what has been paid in all. */
export interface AwardsView {
  /** One close pays awards at most `excess_bps` of its distributable excess, and at most `max` USDC base units. */
  cap: { excess_bps: number; max: string };
  queue: AwardWire[];
  paid: AwardWire[];
  paid_total: string;
}
