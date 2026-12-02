/** The words for one-cancels-other orders (from V99): the ticket's help text, the account notice and the history line, in the broker's voice of `agents/rules/interface-copy.md`. */

/** Under the choice of a pair. */
export const PAIR_NOTE = "Two working orders are placed together. When one is executed, the other is cancelled.";

/** Under the breakout choice. */
export const BREAKOUT_NOTE = "A buy stop above the market price and a sell stop below it. Whichever is reached first opens a position, and the other order is cancelled.";

/** Under the exit choice. */
export const EXIT_NOTE = "A take profit and a stop loss for your open position. Whichever is reached first closes the position, in whole or in part, and the other order is cancelled.";

/** Beside the exit choice while the account holds no position in the market. */
export const NO_POSITION_NOTE = "Exit orders need an open position in this market.";

/** The notice for an order of a pair that was executed: its partner went with it. Nothing the trader pressed says so. */
export const pairFilledSentence = (filled: number, cancelled: number) => `Order ${filled} was executed, so the order paired with it, order ${cancelled}, has been cancelled.`;

/** The notice for an order of a pair that could not be filled when the market reached it. */
export const pairUnfilledSentence = (unfilled: number, cancelled: number) => `Order ${unfilled} could not be filled, so it and the order paired with it, order ${cancelled}, have been cancelled.`;

/** The notice for an order of a pair that a share split cancelled. */
export const pairSplitSentence = (split: number, cancelled: number) => `Order ${split} was cancelled because of a change to the share, so the order paired with it, order ${cancelled}, has been cancelled too.`;

/** The notice for an order of a pair that went with its partner for a reason the log does not name beside it. */
export const pairLeftSentence = (cancelled: number) => `Order ${cancelled} has been cancelled because the order paired with it was cancelled.`;

/** The history line for an order cancelled with its pair: the log names the order, not why its partner left. */
export const describeLinkedCancel = (order: number) => `Order ${order} cancelled with the order paired with it`;
