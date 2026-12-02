/** Tests for guaranteed stops in words: the engine's refusals, the log's line for a fill, the notice and the estimate. */

import { describe, expect, it } from "vitest";

import type { LevelEvent } from "./engine/types";
import { fixedFromInt, formatUsd } from "./fixed";
import { NO_LEVELS } from "./levels";
import { describeGuaranteedFilled, describeGuaranteedReject, guaranteedClosedSentence } from "./guaranteed-words";
import { describeEstimate, describeLevelEvent, describeNamedLevels, levelsSavedWords } from "./level-words";
import { describeEvent, describeReject } from "./messages";

const symbolOf = () => "BTC-USD";
const ME = "0xabc";

describe("the engine's refusals of a guaranteed stop", () => {
  it("says the market offers none, the server does not yet, and a trailing or missing stop cannot be guaranteed, in plain words", () => {
    const words = (reason: string) => describeReject({ kind: "guaranteed_stop_unavailable", reason });
    expect(words("the market offers no guaranteed stops")).toBe("This market does not offer guaranteed stops.");
    expect(words("guaranteed stops need a later protocol version")).toBe("This server does not support guaranteed stops yet.");
    expect(words("a guaranteed stop needs a stop loss and no trail")).toBe("A guaranteed stop needs a stop loss price, and a trailing stop cannot be guaranteed.");
    expect(words("only a market order carries a guaranteed stop")).toBe("Only a market order can carry a guaranteed stop. Set the guarantee on the position once the order has been executed.");
    expect(words("the market cannot trade: a guaranteed stop may only move further away")).toContain("While this market is closed or has no price");
    expect(words("something new")).toBe("A guaranteed stop cannot be set. Something new.");
  });

  it("names the distance a stop that lay too close was measured against, and that it widens under stress", () => {
    expect(describeReject({ kind: "guaranteed_stop_too_close", level: "98990", min_distance_bps: 150, reference: "99980.5" })).toBe(
      "The guaranteed stop at 98,990 was not accepted. In this market, a guaranteed stop must be at least 1.5% beyond the closing price, which was 99,980.5 when your request was processed, and that distance widens while the market is under stress. Set the stop loss further from that price.",
    );
  });

  it("says which cap the house has reached, and suggests an ordinary stop loss", () => {
    expect(describeReject({ kind: "guaranteed_stop_cap", scope: "market" })).toContain("limit it sets on guaranteed stops in this market");
    expect(describeGuaranteedReject({ kind: "guaranteed_stop_cap", scope: "total" })).toContain("across all markets");
    expect(describeReject({ kind: "guaranteed_stop_cap", scope: "total" })).toContain("Set an ordinary stop loss instead");
  });
});

describe("a guaranteed stop's events", () => {
  it("names the guarantee when it is set and when it is removed", () => {
    const set = (levels: object): LevelEvent => ({ type: "position_levels_set", account: ME, market: 1, ...levels });
    expect(describeLevelEvent(set({ stop_loss: "98000", guaranteed_stop: true }), symbolOf)).toBe("The guaranteed stop loss on the BTC-USD position was set at 98,000, with no take profit");
    expect(describeLevelEvent(set({ take_profit: "105000", stop_loss: "98000", guaranteed_stop: true }), symbolOf)).toBe("The take profit on the BTC-USD position was set at 105,000 and the guaranteed stop loss at 98,000");
    const removed: LevelEvent = { type: "position_levels_removed", account: ME, market: 1, stop_loss: "98000", guaranteed_stop: true, reason: "closed" };
    expect(describeLevelEvent(removed, symbolOf)).toBe("The guaranteed stop loss at 98,000 on BTC-USD was removed because the position was closed");
  });

  it("says a fill closed the position at its level, where an ordinary stop loss would have, and the premium charged", () => {
    const filled = { type: "guaranteed_stop_filled", account: ME, market: 1, level: "98000", closing_price: "89982.123456", shortfall: "8017.88", premium: "49", order_id: 9 } as const;
    expect(describeEvent(filled, symbolOf)).toBe("Your guaranteed stop loss on BTC-USD closed the position at its level of 98,000, where an ordinary stop loss would have closed it at 89,982.12345, and a premium of $49.00 was charged");
    expect(describeGuaranteedFilled(filled, "BTC-USD")).toBe(describeLevelEvent(filled, symbolOf));
    expect(guaranteedClosedSentence("BTC-USD", "98000", "89982.123456", "49")).toBe("Your guaranteed stop loss at 98,000 on BTC-USD was reached, so the entire position was closed at that level, where an ordinary stop loss would have closed it at 89,982.12345, and a premium of $49.00 was charged.");
  });

  it("is named in the wallet's prompt, to a screen reader, and in the estimate", () => {
    const stop = { takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true };
    expect(describeNamedLevels(stop, 2)).toBe("a guaranteed stop loss at 98,000.00");
    expect(levelsSavedWords("BTC-USD", stop, 2)).toBe("The guaranteed stop loss on your BTC-USD position is now 98,000.00, and it has no take profit.");
    expect(levelsSavedWords("BTC-USD", { ...stop, takeProfit: fixedFromInt(105_000) }, 2)).toBe("The take profit on your BTC-USD position is now 105,000.00, and the guaranteed stop loss is 98,000.00.");
    expect(describeEstimate("stop_loss", fixedFromInt(-1_020), formatUsd, "order", true)).toBe("Estimated loss $1,020.00 for the size this order opens, before the profit fee and the premium");
    expect(describeEstimate("stop_loss", fixedFromInt(-1_020), formatUsd, "order")).toContain("not guaranteed");
    // A guarantee dropped, or removed with the stop, is said to release its premium.
    const ordinary = { ...stop, guaranteed: false };
    expect(levelsSavedWords("BTC-USD", ordinary, 2, stop)).toBe("The stop loss on your BTC-USD position is now 98,000.00, and it has no take profit. It is no longer guaranteed, so no premium is held back for it.");
    expect(levelsSavedWords("BTC-USD", NO_LEVELS, 2, stop)).toBe("The take profit and guaranteed stop loss on your BTC-USD position have been removed.");
    expect(levelsSavedWords("BTC-USD", ordinary, 2, ordinary)).not.toContain("no longer guaranteed");
  });
});
