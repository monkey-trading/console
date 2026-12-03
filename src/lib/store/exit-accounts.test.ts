import { beforeEach, describe, expect, it } from "vitest";

import { readStoredExit } from "../engine/exit-file";
import { accepts, emptyProof, exitStorage, factsAt, FakeExitWallet, fullProof, NO_CLAIMS, VAULT } from "../engine/exit-kit";
import type { ExitProof } from "../engine/exit-types";
import { settle } from "../engine/test-kit";
import type { SweepStanding, SweepWallet } from "../engine/sub-account-sweep";
import { exitWatchKit } from "./exit-watch-kit";
import { claimSubAccountExit, registerSubAccountExit, sweepSubAccount } from "./exit-accounts-actions";
import { subExitNotice, subExitView } from "./exit-accounts-view";
import { startVaultExit } from "./exit-actions";
import { exitView } from "./exit-view";

const SUB = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const DUE = 1_000 + 2_592_000;
const OPEN = DUE + 10;
const CLOSED = DUE + 2_592_000 + 10;

/** What the node serves for a sub-account: its own equity and nothing else. */
const subProof = (seq: number): ExitProof => ({ ...emptyProof(seq), account: fullProof(seq, SUB).account });

class FakeSweep implements SweepWallet {
  standingOf: SweepStanding = { balance: 0n, deployed: true };
  swept: { account: string; index: number }[] = [];
  async standing(): Promise<SweepStanding> { return this.standingOf; }
  async sweep(account: string, index: number): Promise<string> { this.swept.push({ account, index }); this.standingOf = { ...this.standingOf, balance: 0n }; return "0x1"; }
}

describe("the exit of a sub-account", () => {
  let kit: ReturnType<typeof exitWatchKit>;
  let sub: FakeExitWallet;
  let sweep: FakeSweep;
  let storage: ReturnType<typeof exitStorage>;

  beforeEach(async () => {
    kit = exitWatchKit();
    storage = kit.storage;
    kit.client.exitAnswer = subProof(100);
    sub = new FakeExitWallet();
    sub.vault = factsAt(100);
    sub.verdict = (proof) => accepts({ accountClaim: proof.account === null ? 0n : 700_000_000n });
    sweep = new FakeSweep();
    kit.wallet.exitFor = () => sub;
    kit.wallet.sweep = sweep;
    kit.exit.vault = factsAt(100);
    await kit.connect();
    kit.store.patch({ subAccounts: { acting: null, owned: [{ index: 0, account: SUB }], read: true } });
    await settle();
    await kit.store.subExits.readFresh();
  });

  const row = () => kit.store.getSnapshot().exit.subRows[0];

  it("reads, checks with the vault and saves the sub-account's own proof", () => {
    expect(sub.checks).toContain(factsAt(100).latestRoot);
    expect(row()?.record?.proof.account?.account).toBe(SUB);
    expect(readStoredExit(() => storage, { chainId: 31337, vault: VAULT, account: SUB }).record?.proof.seq).toBe(100);
    expect(subExitView(kit.store.getSnapshot().exit)[0]?.lines[0]).toContain("A proof for");
  });

  it("saves nothing the vault's check refuses", async () => {
    const other = exitWatchKit();
    other.client.exitAnswer = subProof(100);
    const refusing = new FakeExitWallet();
    refusing.verdict = () => ({ ok: false, reason: "a leaf does not match" });
    other.wallet.exitFor = () => refusing;
    other.exit.vault = factsAt(100);
    await other.connect();
    await other.store.exit.refresh();
    other.store.patch({ subAccounts: { acting: null, owned: [{ index: 0, account: SUB }], read: true } });
    await other.store.subExits.read();
    expect(other.store.getSnapshot().exit.subRows[0]?.problem).toContain("rejected");
    expect(other.store.getSnapshot().exit.subRows[0]?.record).toBeNull();
    expect(readStoredExit(() => other.storage, { chainId: 31337, vault: VAULT, account: SUB }).record).toBeNull();
  });

  it("refuses a proof that names another account", async () => {
    const other = exitWatchKit();
    other.client.exitAnswer = { ...emptyProof(100), account: fullProof(100).account };
    other.wallet.exitFor = () => sub;
    other.exit.vault = factsAt(100);
    await other.connect();
    await other.store.exit.refresh();
    other.store.patch({ subAccounts: { acting: null, owned: [{ index: 0, account: SUB }], read: true } });
    await other.store.subExits.read();
    expect(other.store.getSnapshot().exit.subRows[0]?.problem).toBeNull();    expect(other.store.getSnapshot().exit.subRows[0]?.record).toBeNull();
  });

  it("registers the claim once the window is open, on the sub-account's own exit", async () => {
    kit.exit.vault = factsAt(100, { chainNow: OPEN, exitStartedAt: DUE });
    sub.vault = kit.exit.vault;
    await kit.store.exit.refresh();
    expect(subExitView(kit.store.getSnapshot().exit)[0]?.actions.map((a) => a.kind)).toEqual(["register"]);
    expect(subExitNotice(kit.store.getSnapshot().exit)).not.toBeNull();
    await registerSubAccountExit(kit.store, SUB);
    expect(sub.sent.map((step) => step.kind)).toEqual(["account"]);
    expect(kit.exit.sent).toEqual([]);
  });

  it("sends nothing before the window opens or after it has closed", async () => {
    await registerSubAccountExit(kit.store, SUB);
    kit.exit.vault = factsAt(100, { chainNow: CLOSED, exitStartedAt: DUE });
    sub.vault = kit.exit.vault;
    await kit.store.exit.refresh();
    await registerSubAccountExit(kit.store, SUB);
    expect(sub.sent).toEqual([]);
  });

  it("claims what is registered once the window has closed, and sweeps what the vault paid", async () => {
    kit.exit.vault = factsAt(100, { chainNow: CLOSED, exitStartedAt: DUE });
    sub.vault = kit.exit.vault;
    sub.claimsHeld = { ...NO_CLAIMS, accountRegistered: true, accountClaimed: 700_000_000n, exitClaim: 700_000_000n };
    await kit.store.exit.refresh();
    expect(subExitView(kit.store.getSnapshot().exit)[0]?.actions.map((a) => a.kind)).toEqual(["claim"]);
    await claimSubAccountExit(kit.store, SUB);
    expect(sub.sent.map((step) => step.kind)).toEqual(["claim"]);
    sweep.standingOf = { balance: 700_000_000n, deployed: false };
    await kit.store.subExits.readFresh();
    expect(subExitView(kit.store.getSnapshot().exit)[0]?.actions.map((a) => a.kind)).toContain("sweep");
    await sweepSubAccount(kit.store, SUB);
    expect(sweep.swept).toEqual([{ account: SUB, index: 0 }]);
  });

  it("claims nothing while nothing is registered, and sweeps nothing from an empty address", async () => {
    kit.exit.vault = factsAt(100, { chainNow: CLOSED, exitStartedAt: DUE });
    sub.vault = kit.exit.vault;
    await kit.store.exit.refresh();
    await claimSubAccountExit(kit.store, SUB);
    await sweepSubAccount(kit.store, SUB);
    expect(sub.sent).toEqual([]);
    expect(sweep.swept).toEqual([]);
  });

  it("starts the vault's exit from a sub-account's proof when the main account has none", async () => {
    kit.exit.vault = factsAt(100, { chainNow: DUE });
    await kit.store.exit.refresh();
    await startVaultExit(kit.store);
    expect(kit.exit.sent.map((step) => step.kind)).toEqual(["start"]);
  });

  it("offers to start the exit from a sub-account's proof alone", async () => {
    kit.exit.vault = factsAt(100, { chainNow: DUE });
    await kit.store.exit.refresh();
    expect(exitView(kit.store.getSnapshot().exit, kit.store.getSnapshot().wallet).canStart).toBe(true);
  });

  it("asks the node again once it has caught up with the vault", async () => {
    const other = exitWatchKit();
    other.client.exitAnswer = subProof(90);
    other.wallet.exitFor = () => sub;
    other.exit.vault = factsAt(100);
    await other.connect();
    await other.store.exit.refresh();
    other.store.patch({ subAccounts: { acting: null, owned: [{ index: 0, account: SUB }], read: true } });
    await other.store.subExits.read();
    expect(other.store.getSnapshot().exit.subRows[0]?.record).toBeNull();
    other.client.exitAnswer = subProof(100);
    await other.store.subExits.readFresh();
    expect(other.store.getSnapshot().exit.subRows[0]?.record?.proof.seq).toBe(100);
  });

  it("claims what is registered although the proof could not be checked", async () => {
    kit.exit.vault = factsAt(100, { chainNow: CLOSED, exitStartedAt: DUE });
    sub.vault = kit.exit.vault;
    sub.checkError = new Error("the wallet could not read the vault");
    sub.claimsHeld = { ...NO_CLAIMS, accountRegistered: true, accountClaimed: 700_000_000n, exitClaim: 700_000_000n };
    storage.held.clear();
    await kit.store.exit.refresh();
    await claimSubAccountExit(kit.store, SUB);
    expect(sub.sent.map((step) => step.kind)).toEqual(["claim"]);
  });

  it("keeps the node's answer one root ahead and takes it when the vault reaches it", async () => {
    const other = exitWatchKit();
    other.client.exitAnswer = subProof(101);
    other.wallet.exitFor = () => sub;
    other.exit.vault = factsAt(100);
    await other.connect();
    await other.store.exit.refresh();
    other.store.patch({ subAccounts: { acting: null, owned: [{ index: 0, account: SUB }], read: true } });
    await other.store.subExits.read();
    expect(other.store.getSnapshot().exit.subRows[0]?.record).toBeNull();
    other.client.exitError = new Error("the node is gone");
    other.exit.vault = factsAt(101);
    await other.store.exit.refresh();
    await other.store.subExits.readFresh();
    expect(other.store.getSnapshot().exit.subRows[0]?.record?.proof.seq).toBe(101);
  });
});
