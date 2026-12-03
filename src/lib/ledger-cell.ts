/** The words of the P&L tab's MONKEY column and the notes under its header. */

import { formatFixedPlaces, formatUsd } from "./fixed";
import { formatMonkeyFigure, groupThousands } from "./format";
import { formatMark } from "./price-format";
import { historyBeginsNote, historyStart } from "./store/history-begins";
import { formatStamp } from "./time";
import type { LedgerItem, LedgerTotals, Share } from "./ledger-share";
import type { LedgerState } from "./store/ledger";

/** Why a closed period can allocate an account nothing, for the "0" a losing row then shows. */
export const NO_ALLOCATION = "You earned no MONKEY in this reward period. This happens when a loss was written off, when an earlier write-off is still being repaid, or when your balance was negative at the end of the period.";
/** Why a loss shows no MONKEY of its own once the wallet has sub-accounts. */
export const POOLED = "Your MONKEY is counted across all your accounts together, so it is not shown for each loss. The MONKEY page shows what you have earned.";
export const ACCRUES = "The MONKEY earned by this loss. In each ten-minute reward period, a fixed amount of MONKEY is distributed among the traders who realised a loss in that period, in proportion to the size of their losses. Your MONKEY accumulates until you claim it.";
/** What the column's other words mean, shown under the ledger. */
export const COLUMN_NOTE = "Each realised loss earns a share of the MONKEY distributed in its ten-minute reward period, and your MONKEY accumulates until you claim it. Pending means the period has not yet ended, and 0 means the loss earned nothing, for example because it was written off.";

export interface MonkeyCell {
  text: string;
  title: string;
}

/** The MONKEY cell for a share; null for a win, which shows none. */
export function monkeyCell(share: Share, scheduleStatus: LedgerState["scheduleStatus"]): MonkeyCell | null {
  switch (share.kind) {
    case "none": return null;
    case "share": return { text: formatMonkeyFigure(share.units), title: ACCRUES };
    case "pending": return { text: "Pending", title: "This reward period has not yet ended. Your MONKEY for the period will be determined when it ends." };
    case "loading": return { text: "Loading", title: "This reward period's figures are still loading." };
    case "zero": return { text: "0", title: NO_ALLOCATION };
    case "pooled": return { text: "—", title: POOLED };
    case "unknown": return { text: "—", title: scheduleNotice(scheduleStatus) ?? "The reward period for this loss is not known." };
    default: return never(share);
  }
}

function never(value: never): never {
  throw new Error(`Unhandled MONKEY share: ${JSON.stringify(value)}`);
}

/** The visible line for a schedule that could not be had, or null when it was. */
export function scheduleNotice(status: LedgerState["scheduleStatus"]): string | null {
  if (status === "unavailable") return "This server does not publish its MONKEY reward schedule, so the MONKEY earned by each loss cannot be shown.";
  if (status === "failed") return "The MONKEY reward schedule could not be loaded, so the MONKEY earned by each loss cannot be shown. Reopen this tab to try again.";
  return null;
}

/** What the header's totals cover, so a total over a part of the history says so; `begins` is where the results held are complete from, once every list is read to its end. */
export function coverageNote(held: number, totals: LedgerTotals, more: boolean, full: boolean, begins: number | null = null, pooled = false): string {
  const results = `${groupThousands(held)} result${held === 1 ? "" : "s"}`;
  const covers = full
    ? `The totals cover the ${results} loaded, which is the maximum this list can hold. Older results are not included.`
    : more ? `The totals cover the ${results} loaded so far. Select Load more to include older results.` : begins === null ? "The totals cover all of your realised results." : `The totals cover all of your realised results since ${historyStart(begins)}.`;
  return totals.monkeyShort && !pooled ? `${covers} The MONKEY total excludes losses shown as Pending, Loading or —.` : covers;
}

/** The line under the rows saying that older results are not available: with the rows held, or while older pages remain behind a tab whose loaded rows realise nothing; null when no page has stated a start, or nothing is held and nothing remains, which the empty state says. */
export function startNote(begins: number | null, held: number, more: boolean): string | null {
  return begins !== null && (held > 0 || more) ? historyBeginsNote("results", begins) : null;
}

/**
 * What the header says: the totals are blank until a read has landed (a stream row alone would make them
 * that one row), and the status line gives a read's error together with the coverage note, so a failed
 * "Load more" leaves the totals qualified.
 */
export function ledgerHeader(state: Pick<LedgerState, "status" | "error" | "scheduleStatus">, held: number, totals: LedgerTotals, more: boolean, full: boolean, begins: number | null = null, pooled = false): { blank: boolean; status: string } {
  const ready = state.status === "ready";
  const parts = [state.error ?? "", ready ? coverageNote(held, totals, more, full, begins, pooled) : "", scheduleNotice(state.scheduleStatus) ?? ""];
  return { blank: !ready, status: parts.filter(Boolean).join(" ") };
}

/** The texts of one ledger row, the same for its card and its table row. */
export function rowTexts({ row, share }: LedgerItem, places: number, scheduleStatus: LedgerState["scheduleStatus"]) {
  return {
    time: formatStamp(row.ts),
    closed: row.closed === null ? "Cash in lieu" : row.closed === "long" ? "Long" : "Short",
    qty: row.qty === null ? "—" : formatFixedPlaces(row.qty, 6),
    price: row.price === null ? "—" : formatMark(row.price, places),
    pnl: formatUsd(row.realised),
    loss: row.realised < 0n,
    fee: row.fee === 0n ? "—" : formatUsd(row.fee),
    monkey: monkeyCell(share, scheduleStatus),
    liquidation: row.liquidation,
  };
}
