/** What the owner does for a sub-account in the vault's exit: register its claim, claim it, and move the USDC the vault paid it to the wallet (monkey-trading/console#571). */

import { exitPhase, registeredTotal, registerSteps } from "../engine/exit-steps";
import { subAccountName } from "../sub-accounts";
import { formatUsdc, USDC_UNIT } from "../vault";
import type { SubExitRow } from "./exit-accounts-state";
import { holding, sendSteps, type Ended } from "./exit-actions";
import { abandoned, errorText, prompting } from "./signing";
import type { ConsoleStore } from "./store";

/** The wallet and the account's row once the vault and every sub-account have been read afresh; a reason when they could not be. */
async function fresh(store: ConsoleStore, account: string): Promise<{ row: SubExitRow } | { failed: string }> {
  if (!(await store.exit.readFresh())) return { failed: "The vault could not be reached, so nothing was sent." };
  await store.subExits.readFresh();
  const row = store.getSnapshot().exit.subRows.find((each) => each.account === account.toLowerCase());
  if (row === undefined) return { failed: "The vault's record of this sub-account could not be checked, so nothing was sent." };
  return { row };
}

/** Registers what the sub-account's saved proof has left, asking the wallet once for each step. */
export async function registerSubAccountExit(store: ConsoleStore, account: string): Promise<void> {
  const wallet = store.liveWallet;
  const exit = wallet?.exitFor?.(account);
  if (wallet === null || exit === undefined) return;
  await holding(store, wallet, async (): Promise<Ended> => {
    const read = await fresh(store, account);
    if ("failed" in read) return read;
    const { vault } = store.getSnapshot().exit;
    const { record, claims } = read.row;
    if (vault === null || exitPhase(vault) !== "open") return { failed: "The claim window is not open, so nothing was sent." };
    if (record === null || claims === null) return { failed: "The vault has not accepted a proof for this sub-account at its latest snapshot, so nothing was sent." };
    const steps = registerSteps(record, claims);
    if (steps.length === 0) return { did: "Everything covered by the proof has been registered." };
    const name = subAccountName(read.row.index);
    return (await sendSteps(store, wallet, exit, steps, (step) => `Confirm the request in your wallet to register step ${steps.indexOf(step) + 1} of ${steps.length} of the claim for ${name}.`)).ended(`The claim for ${name} is registered, and the vault will pay it once the claim window closes.`);
  });
}

/** Claims what is registered for the sub-account; the vault pays the sub-account's own address, from which it is then moved. */
export async function claimSubAccountExit(store: ConsoleStore, account: string): Promise<void> {
  const wallet = store.liveWallet;
  const exit = wallet?.exitFor?.(account);
  if (wallet === null || exit === undefined) return;
  await holding(store, wallet, async (): Promise<Ended> => {
    const read = await fresh(store, account);
    if ("failed" in read) return read;
    const { vault } = store.getSnapshot().exit;
    if (vault === null || exitPhase(vault) !== "closed") return { failed: "The vault's claim window has not closed, so nothing was sent." };
    if (read.row.claims === null || registeredTotal(read.row.claims) === 0n) return { failed: "No claim is registered for this sub-account, or the vault has already paid it, so nothing was sent." };
    const name = subAccountName(read.row.index);
    const { ended, paid } = await sendSteps(store, wallet, exit, [{ kind: "claim" }], () => `Confirm the request in your wallet to claim the funds of ${name} from the vault.`);
    return ended(paid === null ? `The vault has paid ${name}.` : `The vault has paid ${formatUsdc(paid * USDC_UNIT)} to ${name}. Move it to your wallet next.`);
  });
}

/** Moves the USDC at the sub-account's address to the wallet, creating the sub-account's contract first when none stands there. Only the owner receives it. */
export async function sweepSubAccount(store: ConsoleStore, account: string): Promise<void> {
  const wallet = store.liveWallet;
  const sweep = wallet?.sweep;
  if (wallet === null || sweep === undefined) return;
  await holding(store, wallet, async (): Promise<Ended> => {
    await store.subExits.readFresh();
    const row = store.getSnapshot().exit.subRows.find((each) => each.account === account.toLowerCase());
    if (row === undefined || row.standing === null) return { failed: "The funds held at this sub-account could not be read, so nothing was sent." };
    if (row.standing.balance === 0n) return { did: "No USDC is held at this sub-account's address." };
    const name = subAccountName(row.index);
    try {
      await prompting(store, wallet, "exit", `Confirm the request in your wallet to move the USDC of ${name} to your wallet.`, (progress) => sweep.sweep(row.account, row.index, progress, () => store.liveWallet === wallet));
      return { did: `The USDC of ${name} has been moved to your wallet.` };
    } catch (error) {
      return abandoned(store, wallet, error) ? null : { failed: errorText(error) };
    }
  });
}
