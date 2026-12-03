/**
 * Keeps each sub-account's exit proof, claim and balance, so the exit recovers every account of the
 * wallet and not the main account alone (monkey-trading/console#571). The vault pays a sub-account's
 * claim at the sub-account's own address, so each one is read through the wallet as its own exit,
 * never as the account in use, and its proof is held to the vault's own check before it is saved.
 */

import { exitProofAccount, holdsAnything, parseExitProof } from "../engine/exit-proof";
import { readStoredExit, writeStoredExit, type ExitRecord, type ExitScope } from "../engine/exit-file";
import type { ExitWallet } from "../engine/exit-types";
import type { Wallet } from "../engine/wallet";
import type { SubExitRow } from "./exit-accounts-state";
import { nodeWait } from "./exit-state";
import { errorText } from "./signing";
import type { ConsoleState } from "./state";
import type { ConsoleStore } from "./store";

export class SubAccountExits {
  /** The vault root the node was last asked for each account's proof at, so a root is asked once per account. */
  private readonly asked = new Map<string, string>();
  /** Why the node's last answer for an account was not kept, said again by each read until the vault's next root. */
  private readonly why = new Map<string, string>();
  /** Each account's verified proof, held in memory too, so a browser that will not store it does not lose it. */
  private readonly kept = new Map<string, ExitRecord>();
  /** The node's answer one root ahead of the vault, checked when the vault reaches it with no further read of the node. */
  private readonly ahead = new Map<string, ReturnType<typeof parseExitProof>>();
  private lastOwned = "";
  private reading: Promise<void> | null = null;
  private again = false;

  constructor(private readonly store: ConsoleStore) {}

  private setRows(subRows: SubExitRow[], subUnfound = false): void {
    const { exit } = this.store.getSnapshot();
    if (exit.subRows.length > 0 || subRows.length > 0 || exit.subUnfound !== subUnfound) this.store.patch({ exit: { ...exit, subRows, subUnfound } });
  }

  private scope(account: string): ExitScope {
    const { chainId, vault } = this.store.deps.client.deployment;
    return { chainId, vault: vault.toLowerCase(), account: account.toLowerCase() };
  }

  /** Forgets what was asked, for a new connection. */
  reset(): void {
    this.asked.clear();
    this.why.clear();
    this.kept.clear();
    this.ahead.clear();
    this.lastOwned = "";
  }

  /** Reads every sub-account afresh, after any read under way, which may have been taken before what the caller waits on. */
  async readFresh(): Promise<void> {
    if (this.reading !== null) await this.reading;
    await this.read();
  }

  /** Reads again when the wallet's list of sub-accounts changes, as it does once the node has listed them. */
  watch(state: ConsoleState): void {
    const owned = state.subAccounts.owned.map((a) => a.account).join(",");
    if (owned === this.lastOwned) return;
    this.lastOwned = owned;
    if (state.exit.vault !== null) void this.read();
  }

  /** Reads every sub-account again; one read runs at a time, and one asked for meanwhile follows it. */
  read(): Promise<void> {
    if (this.reading !== null) {
      this.again = true;
      return this.reading;
    }
    const run = this.readAll().finally(() => {
      this.reading = null;
      if (this.again) {
        this.again = false;
        void this.read();
      }
    });
    this.reading = run;
    return run;
  }

  private async readAll(): Promise<void> {
    const wallet = this.store.liveWallet;
    const { subAccounts, exit } = this.store.getSnapshot();
    if (wallet === null || wallet.exitFor === undefined || exit.vault === null || !exit.vault.hasCheckpoint) return this.setRows([]);
    // Derived from the owner and the factory, so the list needs no node; what the node lists is added, and says which are its own.
    const listed = new Set(subAccounts.owned.map((each) => each.account.toLowerCase()));
    const derived = wallet.sweep?.derived() ?? null;
    const accounts = new Map((derived ?? subAccounts.owned.map(({ index, account }) => ({ index, account }))).map(({ index, account }) => [account.toLowerCase(), index]));
    for (const { index, account } of subAccounts.owned) accounts.set(account.toLowerCase(), index);
    if (accounts.size === 0) return this.setRows([], derived === null && !subAccounts.read);
    const rows: SubExitRow[] = [];
    for (const [account, index] of [...accounts].sort((a, b) => a[1] - b[1])) {
      if (this.store.liveWallet !== wallet) return;
      rows.push(await this.readOne(wallet, wallet.exitFor(account), account, index, listed.has(account)));
    }
    if (this.store.liveWallet === wallet) this.setRows(rows);
  }

  private async readOne(wallet: Wallet, exit: ExitWallet, account: string, index: number, listed: boolean): Promise<SubExitRow> {
    const row: SubExitRow = { account, index, listed, record: null, claims: null, standing: null, problem: null };
    const work = <T>(task: () => Promise<T>) => this.store.monkeySession.walletWork.work(wallet, task);
    try {
      const vault = this.store.getSnapshot().exit.vault;
      if (vault === null) return row;
      if (wallet.sweep !== undefined) row.standing = await work(() => wallet.sweep?.standing(account) ?? Promise.resolve(null)).catch((error) => { row.problem = `The funds held at this sub-account could not be read: ${errorText(error)}`; return null; });
      // A proof that could not be read or checked does not hold up what the vault already registered.
      try {
        row.record = await this.proof(wallet, exit, row, vault.latestRoot, vault.latestSeq, vault.lastCheckpointAt);
      } catch (error) {
        row.problem = errorText(error);
      }
      if (vault.exitStartedAt !== 0) row.claims = await work(() => exit.claims(row.record?.proof ?? null));
    } catch (error) {
      row.problem = errorText(error);
    }
    return row;
  }

  /** The proof for `row.account` at the vault's latest root that the vault's verifier accepts: the saved one, else the node's. A proof that holds nothing is not kept. */
  private async proof(wallet: Wallet, exit: ExitWallet, row: SubExitRow, root: string, seq: number, checkpointAt: number): Promise<ExitRecord | null> {
    const scope = this.scope(row.account);
    const storage = this.store.deps.exitStorage ?? (() => null);
    const work = <T>(task: () => Promise<T>) => this.store.monkeySession.walletWork.work(wallet, task);
    const take = async (proof: ReturnType<typeof parseExitProof>): Promise<ExitRecord | null> => {
      const named = exitProofAccount(proof);
      if (named !== null && named.toLowerCase() !== scope.account) return null;
      if (proof.root !== root || proof.seq !== seq) return null;
      const verdict = await work(() => exit.check(proof, root));
      if (!verdict.ok) {
        row.problem = `The vault's check rejected the proof for this sub-account: ${verdict.reason}.`;
        return null;
      }
      const { accountClaim, distributionOwed, paidApprovals } = verdict;
      if (!holdsAnything(proof, accountClaim, verdict.finalDistributionOwed, verdict.finalPaidApprovals)) return null;
      return { ...scope, proof, checkpointAt, accountClaim, distributionOwed, paidApprovals };
    };
    const held = this.kept.get(row.account);
    const stored = readStoredExit(storage, scope).record;
    const saved = held?.proof.root === root ? held : (stored ?? held ?? null);
    if (saved !== null && saved.proof.root === root) {
      const kept = await take(saved.proof);
      if (kept !== null) return kept;
    }
    const waiting = this.ahead.get(row.account);
    if (waiting !== undefined && waiting.root === root) {
      const kept = await take(waiting); // a check that fails to run keeps it for the next read
      this.ahead.delete(row.account);
      if (kept !== null) {
        this.kept.set(row.account, kept);
        const storing = writeStoredExit(storage, kept);
        if (storing !== null) row.problem = storing;
        return kept;
      }
    }
    // The node is asked once for each root, and again only once a read of it failed.
    const wait = nodeWait(this.store.getSnapshot().attestation, this.store.getSnapshot().stream);
    if (wait !== "ready") return null;
    if (this.asked.get(row.account) === root) {
      row.problem ??= this.why.get(row.account) ?? null;
      return null;
    }
    this.asked.set(row.account, root);
    this.why.delete(row.account);
    try {
      const answer = await this.store.deps.client.exitProof(row.account);
      const proof = answer === null ? null : parseExitProof(answer);
      // An answer at another root is the node ahead of the vault or behind it: it is asked again at the next read.
      if (proof !== null && proof.root !== root) {
        this.asked.delete(row.account);
        if (proof.seq > seq) this.ahead.set(row.account, proof);
      }
      const kept = proof === null ? null : await take(proof);
      if (kept !== null) {
        this.kept.set(row.account, kept);
        const storing = writeStoredExit(storage, kept);
        if (storing !== null) row.problem = storing;
      }
      if (row.problem !== null) this.why.set(row.account, row.problem);
      return kept;
    } catch (error) {
      this.asked.delete(row.account); // a read that failed is made again
      if (row.listed) row.problem = errorText(error); // a derived address the node cannot answer for says nothing
      return null;
    }
  }
}
