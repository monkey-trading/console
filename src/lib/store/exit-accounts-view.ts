/** What the exit panel says of each sub-account, and the actions it offers, from what was read (monkey-trading/console#571). */

import { exitPhase, provenTotal, registeredTotal, registerSteps } from "../engine/exit-steps";
import { formatUsdc, USDC_UNIT } from "../vault";
import { subAccountName } from "../sub-accounts";
import type { SubExitRow } from "./exit-accounts-state";
import type { ExitState } from "./exit-state";

export type SubExitActionKind = "register" | "claim" | "sweep";

export interface SubExitEntry {
  account: string;
  name: string;
  lines: string[];
  actions: { kind: SubExitActionKind; label: string }[];
}

const usdc = (units: bigint): string => formatUsdc(units * USDC_UNIT);

function entryOf(row: SubExitRow, phase: ReturnType<typeof exitPhase> | null): SubExitEntry | null {
  const { record, claims, standing } = row;
  const entry: SubExitEntry = { account: row.account, name: subAccountName(row.index), lines: [], actions: [] };
  const registered = claims === null ? 0n : registeredTotal(claims);
  const balance = standing?.balance ?? 0n;
  const steps = record !== null && claims !== null ? registerSteps(record, claims) : [];
  if (record !== null && (phase === "none" || phase === "due" || phase === null)) entry.lines.push(`A proof for ${usdc(provenTotal(record))} is saved in this browser.`);
  if (phase === "open" && steps.length > 0 && record !== null) {
    entry.lines.push(`${usdc(provenTotal(record))} is waiting to be registered with the vault.`);
    entry.actions.push({ kind: "register", label: "Register the claim" });
  } else if (phase === "open" && registered > 0n) entry.lines.push(`${usdc(registered)} is registered. It can be claimed once the claim window closes.`);
  if (phase === "closed" && registered > 0n) {
    entry.lines.push(`${usdc(registered)} is registered and can be claimed now.`);
    entry.actions.push({ kind: "claim", label: "Claim the funds" });
  }
  if (balance > 0n) {
    entry.lines.push(`${usdc(balance)} is held at this sub-account's address and can be moved to your wallet.`);
    entry.actions.push({ kind: "sweep", label: "Move to your wallet" });
  }
  if (row.listed && record === null && registered === 0n && balance === 0n && phase !== null && phase !== "none") entry.lines.push("No proof of funds is saved for this sub-account.");
  // A derived address that holds nothing says nothing, though the node's answer for it failed.
  if (row.problem !== null && (row.listed || entry.lines.length > 0)) entry.lines.push(row.problem);
  return entry.lines.length === 0 ? null : entry;
}

/** The sub-accounts that have something to say, in index order. */
export function subExitView(exit: Pick<ExitState, "vault" | "subRows">): SubExitEntry[] {
  const phase = exit.vault === null ? null : exitPhase(exit.vault);
  return exit.subRows.flatMap((row) => entryOf(row, phase) ?? []);
}

/** What the panel says when it cannot find the wallet's sub-accounts without the node; null when it can. */
export function subExitUnfound(exit: Pick<ExitState, "vault" | "subUnfound">): string | null {
  const phase = exit.vault === null ? null : exitPhase(exit.vault);
  return exit.subUnfound && phase !== null && phase !== "none" ? "Sub-accounts cannot be found without the trading server, because this version of the app does not know where they are created." : null;
}

/** The line every page shows while a sub-account's funds need the owner in the vault's exit; null otherwise. */
export function subExitNotice(exit: Pick<ExitState, "vault" | "subRows">): string | null {
  return subExitView(exit).some((entry) => entry.actions.length > 0) ? "Funds in your sub-accounts need your action to be recovered from the vault." : null;
}
