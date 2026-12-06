/** The account read's shape, `GET /v1/accounts/{address}`. */

import type { BinaryHoldingWire } from "./binary-types";
import type { CloseFee } from "./pricing-types";
import type { KnockOutStandingWire } from "./knock-out-types";
import type { PositionLevelsWire } from "./level-types";
import type { HoldingWire } from "./notes-types";
import type { PortfolioMarginWire } from "./portfolio-types";
import type { MarketId, Position, RestingOrder } from "./types";
import type { MarginStandingWire, ToxicityStandingWire, VolumeStandingWire } from "./volume-types";

/** Where one position's account closes out; `price` is set only for `at`, in the market's quote currency. */
export interface PositionCloseout {
  market: MarketId;
  reach: "due" | "at" | "beyond";
  price: string | null;
}

/** `GET /v1/accounts/{address}`. */
export interface AccountView extends MarginStandingWire {
  balance: string;
  unfinalised_deposits?: string;
  equity: string;
  margin: string;
  positions: Record<string, Position>;
  orders: Record<string, RestingOrder>;
  toxicity_bps: number;
  /** Each position's close-out; absent from a node that predates it. */
  closeouts?: PositionCloseout[];
  /** From V55, what closing each position pays now, keyed by market id; empty before V55 and absent from a node that predates it. */
  close_fees?: Record<string, CloseFee>;
  /** From V54, the toxicity score and the spread its tier adds; absent from a node that predates it. */
  toxicity?: ToxicityStandingWire;
  /** From V59, the volume tier, counted and pending volume, progress towards each tier and best-price bounds; from V66 the tier's order limit and request rate. */
  volume?: VolumeStandingWire;
  /** From V79, each position's take profit and stop loss, keyed by market id; absent while no position holds one. */
  levels?: Record<string, PositionLevelsWire>;
  /** From V97, the premium each guaranteed stop would charge now on its position, in USD, keyed by market id; absent while none is set. */
  guaranteed_stops?: Record<string, string>;
  /** From V103, each knock-out position's level, premium and margin, keyed by market id; absent while none is held. */
  knock_outs?: Record<string, KnockOutStandingWire>;
  /** From V81, while the parameters name an offset grid, the portfolio requirement and each offset group the account holds a member of. */
  portfolio_margin?: PortfolioMarginWire;
  /** From V95, the account's senior notes; absent while it holds none. */
  notes?: HoldingWire;
  /** From V107, each binary option held, keyed by its strike's market id; absent while none is held. */
  binaries?: Record<string, BinaryHoldingWire>;
  /** From V94, for a sub-account, its owner and its index; absent otherwise. */
  sub_account_of?: { owner: string; index: number };
  /** From V94, the sub-accounts the account owns, in index order; absent while it owns none. */
  sub_accounts?: { index: number; account: string }[];
}
