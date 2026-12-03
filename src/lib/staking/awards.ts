/**
 * The bug bounty awards card's figures, from the server's signed `GET /v1/awards` (the engine's V89): the cap on what one
 * staking period's close pays, each award still owed in the order it is paid, the awards paid in full, and what has been paid
 * in all. Each award is checked as it is read, so a malformed one is never shown as a figure.
 */

import type { AwardSeverity, AwardsView, AwardWire } from "../engine/award-types";

/** One award as the card shows it, its amounts in USDC base units. */
export interface AwardRow {
  id: number;
  advisory: string;
  severity: AwardSeverity;
  recipient: string;
  amount: bigint;
  paid: bigint;
  owed: bigint;
  approvedAt: number;
}

/** The card's figures: the cap, the queue oldest first, the awards paid in full, and the total paid. */
export interface AwardsModel {
  capBps: number;
  capMax: bigint;
  queue: AwardRow[];
  paidInFull: AwardRow[];
  paidTotal: bigint;
}

const SEVERITIES: ReadonlySet<string> = new Set<AwardSeverity>(["critical", "high", "medium", "low"]);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Whole base units from the wire's decimal text, or null for anything else. */
const units = (text: unknown): bigint | null => (typeof text === "string" && /^\d+$/.test(text) ? BigInt(text) : null);

/** `award` as a row, or null when it is malformed: an amount that is not whole base units, an unknown severity, or a paid and owed that do not make up its amount. */
function rowOf(award: AwardWire): AwardRow | null {
  const [amount, paid, owed] = [units(award.amount), units(award.paid), units(award.owed)];
  if (amount === null || paid === null || owed === null || paid + owed !== amount) return null;
  if (!SEVERITIES.has(award.severity) || !ADDRESS.test(award.recipient) || typeof award.advisory !== "string") return null;
  if (!Number.isSafeInteger(award.id) || !Number.isSafeInteger(award.approved_at)) return null;
  return { id: award.id, advisory: award.advisory, severity: award.severity, recipient: award.recipient, amount, paid, owed, approvedAt: award.approved_at };
}

/**
 * The card's figures from `view`, or null when the answer cannot be shown: a malformed award or cap, an award still owed
 * nothing in the queue, or one in the paid list with something still owed.
 */
export function awardsModel(view: AwardsView): AwardsModel | null {
  const capMax = units(view.cap?.max);
  const paidTotal = units(view.paid_total);
  if (capMax === null || paidTotal === null || !Number.isSafeInteger(view.cap.excess_bps) || !Array.isArray(view.queue) || !Array.isArray(view.paid)) return null;
  const queue = view.queue.map(rowOf);
  const paidInFull = view.paid.map(rowOf);
  if (queue.some((row) => row === null || row.owed === 0n) || paidInFull.some((row) => row === null || row.owed !== 0n)) return null;
  return { capBps: view.cap.excess_bps, capMax, queue: queue as AwardRow[], paidInFull: paidInFull as AwardRow[], paidTotal };
}
