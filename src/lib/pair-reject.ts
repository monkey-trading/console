/** A refusal of a pair of linked orders in words, for the control that placed it. */

import type { Reject } from "./engine/types";
import { describeReject } from "./messages";

/** A refusal of a pair in words: a pair short of working order places says that it needs two, and any other refusal is a single order's. */
export function describePairReject(reject: Reject): string {
  if (reject.kind === "tier_order_limit") return `Working order limit reached. A pair needs two free working order places, and volume tier ${reject.tier} allows up to ${reject.max} working orders at a time. Cancel working orders until two places are free, or trade more to reach a higher tier.`;
  if (reject.kind === "too_many_orders") return `Working order limit reached. A pair needs two free working order places, and your account can have up to ${reject.max} working orders at a time. Cancel working orders until two places are free.`;
  return describeReject(reject);
}
