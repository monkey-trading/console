/** The words for one-cancels-other orders (from V99): the ticket's help text, the account notice and the history line, in the broker's voice of `agents/rules/interface-copy.md`. */

/** Under a pair's fields: a stop that is reached is executed at the market price, as a single stop order is. */
export const PAIR_STOP_NOTE = "A stop order is executed at the market price once its price is reached, which may be worse than the price you set if the market gaps.";

/** Under the breakout choice. */
export const BREAKOUT_NOTE = "A breakout places a buy stop above the market price and a sell stop below it. Whichever is reached first is executed, and the other order is cancelled.";

/** Under the exit choice. */
export const EXIT_NOTE = "An exit places a take profit and a stop loss for your open position. Whichever is reached first is executed, and the other order is cancelled.";

/** Beside the exit choice while the account holds no position in the market. */
export const NO_POSITION_NOTE = "Exit orders need an open position in this market.";

/** The notice for an order of a pair that was executed: its partner went with it. Nothing the trader pressed says so. */
export const pairFilledSentence = (filled: number, cancelled: number) => `Order ${filled} was executed, so the order paired with it, order ${cancelled}, has been cancelled.`;

/** The notice for an order of a pair that could not be filled when the market reached it. */
export const pairUnfilledSentence = (unfilled: number, cancelled: number) => `Order ${unfilled} could not be filled, so it and the order paired with it, order ${cancelled}, have been cancelled.`;

/** The notice for an order of a pair that a share split cancelled. */
export const pairSplitSentence = (split: number, cancelled: number) => `Order ${split} was cancelled because of a share split, so the order paired with it, order ${cancelled}, has been cancelled too.`;

/** The notice for an order of a pair that went with its partner for a reason the log does not name beside it. */
export const pairLeftSentence = (cancelled: number) => `Order ${cancelled} has been cancelled because the order paired with it was cancelled.`;

/** The history line for an order cancelled with its pair: the log names the order, not why its partner left. */
export const describeLinkedCancel = (order: number) => `Order ${order} cancelled with the order paired with it`;
