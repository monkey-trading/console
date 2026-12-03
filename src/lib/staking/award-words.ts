/** What the console says of bug bounty awards: the awards card's lines, and the activity lines of an approval and a payment. */

import type { AwardSeverity } from "../engine/award-types";
import type { EngineEvent } from "../engine/event-types";
import { usdcFixed } from "../monkey/figures";
import { formatUsdc } from "../vault";
import type { AwardsModel } from "./awards";

type AwardApproved = Extract<EngineEvent, { type: "award_approved" }>;
type AwardPaid = Extract<EngineEvent, { type: "award_paid" }>;

/** What the card says when the server holds no award. */
export const NO_AWARDS = "No bug bounty awards have been approved.";
/** What the card says when the server does not offer awards. */
export const AWARDS_UNAVAILABLE = "This trading server does not offer bug bounty awards.";
/** What the card says when an answer cannot be shown. */
export const AWARDS_UNREADABLE = "The bug bounty awards cannot be displayed at the moment.";

/** A severity as the card names it. */
export const SEVERITY_LABEL: Record<AwardSeverity, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

/** USDC base units, as a number or the wire's decimal text, as the Staking pages show them; malformed text shows a dash. */
export function usdcText(units: bigint | string): string {
  if (typeof units === "string" && !/^\d+$/.test(units)) return "—";
  return formatUsdc(usdcFixed(BigInt(units)));
}

/** `bps` of a whole as a percentage, without trailing zeros: 500 is 5%, 250 is 2.5%. */
function percent(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

/** How awards are paid and the cap on each staking period's payment, in at most two sentences. */
export function awardsNote(model: Pick<AwardsModel, "capBps" | "capMax">): string {
  return `Approved bug bounty awards are paid from each staking period's surplus before stakers receive their share. Each staking period pays at most ${percent(model.capBps)} of its surplus, and no more than ${usdcText(model.capMax)}, towards awards.`;
}

/** The explanation at the launch cap, which holds the explanation's place while the first answer is read. */
export const LAUNCH_NOTE = awardsNote({ capBps: 500, capMax: 50_000_000_000n });

/** The activity sentence of an award approved for the account. */
export function describeAwardApproved(event: AwardApproved): string {
  return `A bug bounty award of ${usdcText(event.amount)} was approved for advisory ${event.advisory}, graded ${(SEVERITY_LABEL[event.severity] ?? event.severity).toLowerCase()} severity.`;
}

/** The activity sentence of a payment of an award to the account, which adds it to the USDC distribution the account claims. */
export function describeAwardPaid(event: AwardPaid): string {
  const owed = event.owed === "0" ? "The award has now been paid in full." : `A further ${usdcText(event.owed)} of the award is still to be paid.`;
  return `A bug bounty award payment of ${usdcText(event.amount)} was added to your USDC distribution in staking period ${event.epoch}. ${owed}`;
}
