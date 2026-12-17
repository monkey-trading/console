/**
 * Tests for the vault's word on its signer, read through the wallet (monkey-trading/console#280): the enclave trusted last is put aside
 * the moment the vault names another key, so an answer still in flight under it is refused whatever the check that follows decides.
 */

import { describe, expect, it } from "vitest";

import { dev } from "./live-setup";
import type { PinnedRelease } from "./manifests";
import type { VaultFacts } from "./registry";
import { releaseName } from "./release-check";
import { MOCK_PQ_KEY, MOCK_PQ_KEY_ID, mockAttestation, pairOf } from "./test-kit";
import { NodeTrust, NOT_NAMED, NOT_THE_SIGNER } from "./trust";
import type { Verifier } from "./verifier";

const OLD = "0x00000000000000000000000000000000000000aa";
const NEW = "0x00000000000000000000000000000000000000bb";
const CONFIG = `0x${"c0".repeat(32)}` as const;
const DIGEST = `0x${"1d".repeat(48)}` as const;
const UNPINNED = `0x${"0d".repeat(48)}` as const;
const OTHER_KEY_ID = `0x${"ab".repeat(32)}`;
const RELEASE: PinnedRelease = { name: "test-release-v1", launchDigest: DIGEST, policy: "0x30000", guestFeatures: "0x201", cpuModels: [{ productName: "Genoa", family: 0x19, model: 0xa0, stepping: 0x02, minimumTcb: { bootLoader: 3, tee: 0, snp: 8, microcode: 115 } }] };
const HARDWARE = JSON.stringify({ provider: "sev_snp", config_sha256: CONFIG });

/** What the next check meets: the vault's facts, the collateral the node serves, and whether its quote verifies. */
interface Node {
  /** Whether the node serves its attestation. */
  answers: boolean;
  vault: VaultFacts | null;
  collateral: string | null;
  /** What the node's collateral answer waits on, and what learns that it was asked for. */
  held: Promise<void>;
  asked: () => void;
  verifies: boolean;
  /** The PQ key id the node's quote attests beside OLD. */
  pqKeyId: string;
  /** How many times a check has asked the node for its attestation. */
  attestationReads: number;
}

/** A hardware node trusted under OLD, whose vault, collateral and quote each test then changes; `changes` hears each change of enclave. */
async function trustedHardware(changes: string[] = []) {
  const node: Node = { answers: true, vault: { release: releaseName(DIGEST, CONFIG), signer: pairOf(OLD) }, collateral: "{}", held: Promise.resolve(), asked: () => {}, verifies: true, pqKeyId: MOCK_PQ_KEY_ID, attestationReads: 0 };
  const verifier: Verifier = { ...dev, verifyAttestation: () => (node.verifies ? { ok: true, enclave: { address: OLD, pqKeyId: node.pqKeyId, pqPublicKey: MOCK_PQ_KEY, release: "test-release-v1", config: "attested" } } : { ok: false, reason: "the quote does not verify" }) };
  const trust = new NodeTrust({
    attestation: async () => { node.attestationReads += 1; if (!node.answers) throw new Error("The server did not respond."); return HARDWARE; }, collateral: async () => { node.asked(); await node.held; return node.collateral; }, verifier: async () => verifier, releases: [RELEASE], devDigests: [], acceptsMock: false, nowMs: () => 0,
    vaultFacts: () => (node.vault === null ? null : Promise.resolve(node.vault)), onStatus: () => {}, onEnclaveChanged: () => { changes.push(node.pqKeyId); },
  });
  await trust.verify();
  expect(trust.status.kind).toBe("verified");
  return { node, trust };
}

describe("the vault naming another signer than the enclave trusted last", () => {
  /** Each step a check can then fail at, under a vault naming another key or OLD's address with another ML-DSA key. */
  const failures: { failure: string; change: (node: Node) => void; reason: string | RegExp }[] = [pairOf(NEW), pairOf(OLD, OTHER_KEY_ID)].flatMap((named) => [
    { failure: `the release check, ${named.pqKeyId}`, change: (node: Node) => { node.vault = { release: releaseName(UNPINNED, CONFIG), signer: named }; }, reason: NOT_NAMED },
    { failure: `the collateral, ${named.pqKeyId}`, change: (node: Node) => { node.vault = { release: releaseName(DIGEST, CONFIG), signer: named }; node.collateral = null; }, reason: /certificates/ },
    { failure: `the quote, ${named.pqKeyId}`, change: (node: Node) => { node.vault = { release: releaseName(DIGEST, CONFIG), signer: named }; node.verifies = false; }, reason: /does not verify/ },
    { failure: `the signer check, ${named.pqKeyId}`, change: (node: Node) => { node.vault = { release: releaseName(DIGEST, CONFIG), signer: named }; }, reason: NOT_THE_SIGNER },
  ]);

  it("tells a failed answer's retry that the signer changed when a re-check finds OLD's address with a new ML-DSA key", async () => {
    const { node, trust } = await trustedHardware();
    node.pqKeyId = OTHER_KEY_ID;
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(OLD, OTHER_KEY_ID) };
    await expect(trust.recheck(pairOf(OLD))).resolves.toBe(true);
  });

  it("re-verifies the first failure under OLD's address with a new ML-DSA key while OLD's own pair waits out its cooldown, and not the next within the cooldown", async () => {
    const { node, trust } = await trustedHardware();
    const reads = [node.attestationReads];
    // A failure that re-verifies unchanged holds OLD's own pair back for the cooldown.
    await expect(trust.recheck(pairOf(OLD))).resolves.toBe(false);
    reads.push(node.attestationReads);
    node.pqKeyId = OTHER_KEY_ID;
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(OLD, OTHER_KEY_ID) };
    await trust.verify();
    reads.push(node.attestationReads);
    // The new pair's failure is not the one OLD's pair is held back for: it is re-verified, unchanged, and held back in its turn.
    await expect(trust.recheck(pairOf(OLD, OTHER_KEY_ID))).resolves.toBe(false);
    reads.push(node.attestationReads);
    await expect(trust.recheck(pairOf(OLD, OTHER_KEY_ID))).resolves.toBe(false);
    reads.push(node.attestationReads);
    // One read each for the first check, OLD's recheck, the check that takes the new pair and its first recheck; none for its second.
    expect(reads).toEqual([1, 2, 3, 4, 4]);
  });

  it("hears a change of enclave when a check attests OLD's address with a new ML-DSA key", async () => {
    const changes: string[] = [];
    const { node, trust } = await trustedHardware(changes);
    node.pqKeyId = OTHER_KEY_ID;
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(OLD, OTHER_KEY_ID) };
    await trust.verify();
    expect([trust.status.kind, changes]).toEqual(["verified", [OTHER_KEY_ID]]);
  });

  it("puts that enclave aside before the check's own read can fail, whichever step then fails", async () => {
    for (const { failure, change, reason } of failures) {
      const { node, trust } = await trustedHardware();
      change(node);
      await trust.verify();
      expect(trust.status, failure).toMatchObject({ kind: "unverified", reason: typeof reason === "string" ? reason : expect.stringMatching(reason) });
      expect(trust.refuses(pairOf(OLD)), failure).toBe(true);
    }
  });

  it("puts that enclave aside the moment the wallet's read elsewhere says so, before the check it starts can fail", async () => {
    for (const { failure, change } of failures) {
      const { node, trust } = await trustedHardware();
      change(node);
      const facts = node.vault;
      if (facts === null) throw new Error("each change names a vault");
      const judging = trust.heedVault(facts.signer);
      // An answer in flight under OLD lands while the check runs: OLD is already refused.
      expect(trust.refuses(pairOf(OLD)), failure).toBe(true);
      await judging;
      expect(trust.refuses(pairOf(OLD)), failure).toBe(true);
    }
  });

  it("puts that enclave aside when the wallet's read comes after a check that failed, which leaves no verdict to outdate", async () => {
    const { node, trust } = await trustedHardware();
    node.answers = false;
    await trust.verify();
    expect(trust.status).toEqual({ kind: "unverified", reason: "The server did not respond." });
    await trust.heedVault(pairOf(NEW));
    expect(trust.refuses(pairOf(OLD))).toBe(true);
  });

  it("keeps that enclave aside when a check that read the vault before the wallet's newer read ends after it", async () => {
    const { node, trust } = await trustedHardware();
    let release = () => {};
    node.held = new Promise<void>((resolve) => { release = resolve; });
    const asked = new Promise<void>((resolve) => { node.asked = resolve; });
    const checking = trust.verify(); // reads the vault, which still names OLD, then waits on the node's collateral
    await asked;
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(NEW) };
    const heeding = trust.heedVault(pairOf(NEW));
    expect(trust.refuses(pairOf(OLD))).toBe(true);
    release();
    await checking;
    expect(trust.refuses(pairOf(OLD))).toBe(true);
    expect(trust.status.kind).toBe("unverified");
    await heeding;
    expect(trust.refuses(pairOf(OLD))).toBe(true);
  });

  it("keeps that enclave aside when a word then names it at a later epoch, a floor rise or a late answer's, until a read of the vault names it", async () => {
    const { node, trust } = await trustedHardware();
    trust.heedOperator({ enclave: OLD, signer: { epoch: 4, address: OLD } });
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(NEW) };
    await trust.heedVault(pairOf(NEW));
    trust.heedSigner({ epoch: 5, address: OLD });
    expect(trust.refuses(pairOf(OLD))).toBe(true);
    node.vault = { release: releaseName(DIGEST, CONFIG), signer: pairOf(OLD) };
    await trust.verify();
    expect([trust.status.kind, trust.refuses(pairOf(OLD))]).toEqual(["verified", false]);
  });

  it("leaves the enclave it names alone when a check of it fails, and puts nothing aside at a first check", async () => {
    const { node, trust } = await trustedHardware();
    node.collateral = null;
    await trust.verify();
    expect(trust.refuses(pairOf(OLD))).toBe(false);
    const fresh = new NodeTrust({
      attestation: async () => HARDWARE, collateral: async () => "{}", verifier: async () => dev, releases: [RELEASE], devDigests: [], acceptsMock: false, nowMs: () => 0,
      vaultFacts: () => Promise.resolve({ release: releaseName(UNPINNED, CONFIG), signer: pairOf(NEW) }), onStatus: () => {}, onEnclaveChanged: () => {},
    });
    await fresh.verify();
    expect(fresh.status).toEqual({ kind: "unverified", reason: NOT_NAMED });
    expect([fresh.refuses(pairOf(OLD)), fresh.refuses(pairOf(NEW))]).toEqual([false, false]);
  });
});

describe("a dev build's mock node under the vault's word", () => {
  /** The config hash `mockAttestation` serves. */
  const MOCK_CONFIG = `0x${"01".repeat(32)}` as const;

  it("puts the mock enclave aside when the vault names another, at its release check or at its signer check, as a hardware quote's", async () => {
    const vault: { facts: VaultFacts } = { facts: { release: releaseName(DIGEST, MOCK_CONFIG), signer: pairOf(OLD) } };
    const trust = new NodeTrust({
      attestation: async () => mockAttestation(OLD), collateral: async () => null, verifier: async () => dev, releases: [], devDigests: [DIGEST], acceptsMock: true, nowMs: () => 0,
      vaultFacts: () => Promise.resolve(vault.facts), onStatus: () => {}, onEnclaveChanged: () => {},
    });
    await trust.verify();
    expect(trust.status.kind).toBe("mock");
    vault.facts = { release: releaseName(UNPINNED, MOCK_CONFIG), signer: pairOf(NEW) };
    await trust.verify();
    expect(trust.status).toEqual({ kind: "unverified", reason: NOT_NAMED });
    expect(trust.refuses(pairOf(OLD))).toBe(true);
    // The vault names the mock enclave again: its next check takes it back.
    vault.facts = { release: releaseName(DIGEST, MOCK_CONFIG), signer: pairOf(OLD) };
    await trust.verify();
    expect([trust.status.kind, trust.refuses(pairOf(OLD))]).toEqual(["mock", false]);
    vault.facts = { release: releaseName(DIGEST, MOCK_CONFIG), signer: pairOf(NEW) };
    await trust.verify();
    expect(trust.status).toEqual({ kind: "unverified", reason: NOT_THE_SIGNER });
    expect(trust.refuses(pairOf(OLD))).toBe(true);
  });

  it("puts nothing aside for a mock node the vault does not judge, as a dev build with no stand-in digests runs", async () => {
    const trust = new NodeTrust({
      attestation: async () => mockAttestation(OLD), collateral: async () => null, verifier: async () => dev, releases: [], devDigests: [], acceptsMock: true, nowMs: () => 0,
      vaultFacts: () => Promise.resolve({ release: releaseName(DIGEST, MOCK_CONFIG), signer: pairOf(NEW) }), onStatus: () => {}, onEnclaveChanged: () => {},
    });
    await trust.verify();
    expect(trust.status.kind).toBe("mock");
    await trust.heedVault(pairOf(NEW));
    expect([trust.status.kind, trust.refuses(pairOf(OLD))]).toEqual(["mock", false]);
  });
});
