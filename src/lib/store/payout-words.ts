/** What a payout row says while its authorization is not signed yet, or is signed and waits for the vault to pay it. */

import { formatStamp } from "../time";

/**
 * With the boundary of the log check the node names (monkey-trading/console#280), the check's time; a boundary already past says the
 * check has not completed; waiting for an installation (monkey-trading/console#521) or a routine verification within the turn in effect (monkey-trading/console#535), no time; without either, the checkpoint alone. `nowMs` is the node's clock.
 */
export function waitingWords(checkAtMs: number | undefined, nowMs: number, installation = false, routine = false): string {
  if (routine) return "The withdrawal is waiting for a routine verification of the server's records, which usually completes within a few minutes. You can claim the withdrawal here once the verification is complete and the vault has recorded the next snapshot.";
  if (installation) return "The withdrawal is waiting for the platform's operator to be confirmed. You can claim the withdrawal here once that has happened and the vault has recorded the next snapshot.";
  if (checkAtMs === undefined) return "You can claim the withdrawal here once the vault has recorded the next snapshot.";
  const when = nowMs > 0 && checkAtMs <= nowMs ? `The withdrawal is waiting for a check of the server's records that was due at ${formatStamp(checkAtMs)} UTC and has not yet been completed` : `The withdrawal is waiting for the next check of the server's records, which is due at ${formatStamp(checkAtMs)} UTC`;
  return `${when}. You can claim the withdrawal here once the vault has recorded the next snapshot and another operator's server has independently checked the records.`;
}

/**
 * While a signed withdrawal waits for the vault (monkey-trading/console#637): the review period of the snapshot that approved it, until
 * `from`, or the vault's daily limit on payments against snapshots less than a day old, until `from`, with the approval's expiry when the wait outlasts
 * it. `from` is null while the review period's end is not yet known. Times are Unix seconds.
 */
export function pendingWords(reason: "review" | "limit", from: number | null, expiresAt: number): string {
  if (reason === "review") {
    return from === null
      ? "The vault pays a withdrawal once its review period for the snapshot that approved it has passed. The time from which you can claim the withdrawal appears here shortly."
      : `The vault pays a withdrawal once its review period for the snapshot that approved it has passed. You can claim the withdrawal from ${formatStamp(from * 1000)} UTC.`;
  }
  const when = from === null ? "once that snapshot is a day old" : `from ${formatStamp(from * 1000)} UTC`;
  const renew = from !== null && from >= expiresAt ? ` Its approval expires at ${formatStamp(expiresAt * 1000)} UTC, so select Renew the claim then to request a new one.` : "";
  return `The vault has reached its daily limit on payments against snapshots less than a day old. You can claim the withdrawal ${when}.${renew}`;
}
