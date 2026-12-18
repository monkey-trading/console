/**
 * The connected account's MONKEY emissions: where its entitlement stands against the minter's
 * record, the background read of that record, and the claim that closes the gap.
 */

import { Refusal } from "../engine/claim-refusal";
import { accruedOf, carryAccrued, checkpointOf, claimProof, heldProof, type Checkpoint } from "../engine/claim-standing";
import type { EntitlementProof } from "../engine/emissions";
import type { Wallet } from "../engine/wallet";
import { formatMonkey } from "../format";
import { formatStamp } from "../time";
import { abandoned, errorText, prompting, usableWallet } from "./signing";
import type { ConsoleState } from "./state";
import type { ConsoleStore } from "./store";

/** A part of a claim the vault pays once the review period of the snapshot that proves it has passed: `amount`, from `from` (Unix seconds), null while the node cannot read that time. */
export interface ReviewPart {
  amount: bigint;
  from: number | null;
}

/** Where the account's MONKEY stands: what it has earned, what the proofs the node gave against the vault's checkpoints owe, and what the vault has minted. */
export interface EmissionsPosition {
  /** The cumulative entitlement at the node's newest checkpoint (`newest_entitled`, else the proof's own), in MONKEY base units; zero before the node holds one. */
  accrued: bigint;
  /** The part of `accrued` no proof the vault has accepted covers: it can be claimed once the vault accepts the newest checkpoint. Zero from a node that does not say. */
  awaiting: bigint;
  /** What the vault has minted so far, or null before its record has been read. */
  claimed: bigint | null;
  /**
   * Whether the checkpoint of the proof a claim sends is one the vault has accepted: the node's `claimable` says so,
   * and a node without it falls back to the vault's latest posted seq (`unknown` until that is read).
   * `posted` is where a claim works: the vault checks the proof against the root it keeps for that seq.
   */
  checkpoint: Checkpoint;
  /** What a claim would mint now: its proof's entitlement less what the vault has minted; zero unless the checkpoint is posted. */
  claimable: bigint;
  /** What the accepted proofs owe beyond `claimable` and `claimed`, by the time from which the vault pays each part, earliest first. */
  review: ReviewPart[];
}

/**
 * The account's MONKEY position at node time `nowSeconds` from the node's `latest` proof and the one the claim `held`
 * (monkey-trading/console#637), which pays sooner; nothing is claimable without a proof.
 */
export function emissionsPosition(latest: EntitlementProof | null, vault: { claimed: bigint; latestSeq: number } | null, nowSeconds: number, held: EntitlementProof | null = null, keepHeld = false): EmissionsPosition {
  const claimed = vault?.claimed ?? null;
  if (latest === null) return { accrued: 0n, awaiting: 0n, claimed, checkpoint: "unknown", claimable: 0n, review: [] };
  const latestSeq = vault?.latestSeq ?? null;
  const proof = claimProof(latest, held, claimed, nowSeconds, keepHeld);
  const proven = BigInt(proof.entitled);
  const checkpoint = checkpointOf(proof, latestSeq, nowSeconds);
  const claimable = checkpoint === "posted" && claimed !== null && proven > claimed ? proven - claimed : 0n;
  const review: ReviewPart[] = [];
  // What the vault will have paid once the claim offered now lands, which each later part is counted above.
  let covered = claimed === null ? null : claimed + claimable;
  for (const part of proof === latest ? [latest] : [proof, latest]) {
    const amount = covered === null ? 0n : BigInt(part.entitled) - covered;
    if (covered === null || amount <= 0n || checkpointOf(part, latestSeq, nowSeconds) !== "review") continue;
    review.push({ amount, from: typeof part.payable_from === "number" ? part.payable_from : null });
    covered += amount;
  }
  const accrued = accruedOf(latest) > accruedOf(proof) ? accruedOf(latest) : accruedOf(proof);
  // The node's latest proof covers its amount once the vault has accepted its checkpoint.
  const recorded = checkpointOf(latest, latestSeq, nowSeconds) !== "waiting" && BigInt(latest.entitled) > proven ? BigInt(latest.entitled) : proven;
  return { accrued, awaiting: accrued - recorded, claimed, checkpoint, claimable, review };
}

/** The entitlement the node answered with, into the store: its earned figure carried, and the proof the claim holds (`heldProof`). */
export function entitlementLanded(state: ConsoleState, proof: EntitlementProof): Pick<ConsoleState, "entitlement" | "claimHolds"> {
  const emissions = heldProof(state.claimHolds.emissions, proof, state.emissionsVault?.claimed ?? null);
  return { entitlement: carryAccrued(state.entitlement, proof), claimHolds: { ...state.claimHolds, emissions } };
}

/**
 * How many rounds a claim re-reads the vault record and the node's proof before it keeps the
 * waiting state, for a node that does not say whether its proof is claimable: each round is a pair
 * of network reads, and a few are enough for the vault to post the checkpoint the proof stands at.
 */
const CLAIM_PROOF_ATTEMPTS = 3;

/** What a claim says when the vault has not accepted the checkpoint of the node's proof. */
export const WAITING_ON_VAULT = "This amount can be claimed once the vault has recorded the next snapshot.";

/** What a distribution claim says while the vault's daily limit holds it, until `from` (Unix seconds), when its snapshot is a day old. */
export function dailyLimit(from: number): string {
  return `The vault has reached its daily limit on payments against snapshots less than a day old. Your distribution can be claimed from ${formatStamp(from * 1000)} UTC.`;
}

/** What a claim says while the vault's review period for the snapshot of its proof has not passed, with its end in Unix seconds, null while unknown. */
export function inReview(payableFrom: number | null | undefined): string {
  const from = typeof payableFrom === "number" ? `from ${formatStamp(payableFrom * 1000)} UTC` : "shortly";
  return `The vault pays a claim once the review period of the snapshot on which the claim is based has ended. You can claim this amount ${from}.`;
}

/** What a card says of `amount`, a part of what it shows, that the vault pays once the review period of its snapshot has passed, from `from` (Unix seconds). */
export function reviewLine(amount: string, from: number | null): string {
  return from === null
    ? `${amount} of this amount can be claimed once the review period of the snapshot that records it has ended. The time will appear here shortly.`
    : `${amount} of this amount can be claimed from ${formatStamp(from * 1000)} UTC, when the review period of the snapshot that records it ends.`;
}

/**
 * Reads the minter's record of the connected account's MONKEY through the wallet's chain provider:
 * what it has minted, and the vault's latest posted checkpoint seq. One read per wallet at a time; a read
 * already running, or a wallet that cannot read the chain, resolves at once. A failed read leaves
 * the record unread and rejects with its own reason, which the MONKEY page's panel shows on the
 * card, and its next wallet read tries it again.
 * Error cases:
 * - the wallet's read of the minter or the vault fails, such as on another chain than the deployment's
 */
export async function checkEmissionsClaimed(store: ConsoleStore): Promise<void> {
  const wallet = store.liveWallet;
  if (!wallet?.emissionsClaimed || store.emissionsCheck === wallet) return;
  store.emissionsCheck = wallet;
  const current = () => store.liveWallet === wallet;
  try {
    const record = await wallet.emissionsClaimed();
    // The wallet may have changed while the read ran; another account's record is not shown.
    if (current()) store.patch({ emissionsVault: record });
  } finally {
    if (store.emissionsCheck === wallet) store.emissionsCheck = null;
  }
}

/**
 * Claims the connected account's MONKEY emissions on the minter. The wallet is asked to send what the
 * node's proof says, so the claim waits on a verdict that may sign: the minter checks the proof against the vault's root, and a
 * node it has not judged could cost the user a reverted transaction's gas.
 */
export async function claimEmissions(store: ConsoleStore): Promise<void> {
  store.clearNotice("emissions");
  const wallet = store.liveWallet;
  if (!wallet) return store.notify("emissions", "Connect a wallet to continue.");
  // Bound to the wallet: calling the method without a receiver unbinds `this` in the provider wallet.
  const claim = wallet.claimEmissions?.bind(wallet);
  const readRecord = wallet.emissionsClaimed?.bind(wallet);
  if (claim === undefined || readRecord === undefined) return store.notify("emissions", "This wallet cannot send transactions, so it cannot claim MONKEY.");
  store.patch({ busy: true });
  // Set once the mint has landed: the token offer is made after the claim has finished, so a caller that queues the claim holds the wallet until the offer has been answered too.
  let offered: Wallet | null = null;
  try {
    // The claim needs the node's current word on its proof and what the vault has minted, not the
    // page's last-read pair. The node's `claimable` decides whether the proof can land, so a wallet
    // read of the vault's latest seq that lags behind never refuses it; if the vault would still
    // revert, the wallet's or the chain's failure is shown. A node without the field is re-read, bounded.
    for (let attempt = 1; ; attempt += 1) {
      const [record, proof] = await Promise.all([readRecord(), store.deps.client.emissions(wallet.address)]);
      if (store.liveWallet !== wallet) return; // the wallet changed while the reads ran; its claim is not this one's
      store.patch({ emissionsVault: record });
      store.patch(proof === null ? { entitlement: null } : entitlementLanded(store.getSnapshot(), proof));
      if (proof === null) return store.notify("emissions", "There is currently no MONKEY to claim for this account.", "info");
      // The node's proof once the vault pays it, else the one held from an earlier snapshot, which pays sooner.
      const nowSeconds = Math.floor(store.getSnapshot().now / 1000);
      const sent = claimProof(proof, store.getSnapshot().claimHolds.emissions, record.claimed, nowSeconds);
      const standing = checkpointOf(sent, record.latestSeq, nowSeconds);
      if (standing === "review") return store.notify("emissions", inReview(sent.payable_from), "info");
      if (standing === "posted") {
        const due = BigInt(sent.entitled) - record.claimed;
        if (due <= 0n) return; // the card already says all of it is claimed
        // Checked last: the verdict may have ended while the reads above waited on the wallet.
        if (usableWallet(store, "claim MONKEY", "emissions") === null) return;
        const amount = formatMonkey(due);
        await prompting(store, wallet, "emissions", `Confirm the request in your wallet to claim ${amount}.`, (progress) => claim(sent, progress)).catch((error: unknown) => {
          releaseRefused(store, wallet, "emissions", error);
          throw error;
        });
        offered = wallet;
        break;
      }
      if (proof.claimable !== undefined || attempt >= CLAIM_PROOF_ATTEMPTS) {
        // The node says the vault has not accepted its proof's checkpoint (or, from an older node, the vault is behind it): the card's waiting line stands; say why the claim did not fire.
        return store.notify("emissions", WAITING_ON_VAULT, "info");
      }
    }
  } catch (error) {
    if (!abandoned(store, wallet, error)) store.notify("emissions", errorText(error));
  } finally {
    // The vault's record changed with the claim, or the reads above refreshed it; the page reads it
    // again once the claim has finished, which settles the claimed-versus-accrued line.
    if (store.liveWallet === wallet) store.patch({ busy: false, emissionsVault: null });
  }
  if (offered !== null) await offerMonkeyImport(offered);
}

/**
 * Drops the proof a claim holds once the vault refused a claim for a reason that waiting does not end, such as a new signing key, under
 * which no proof of the old one pays, so the next claim starts from the node's next answer; a refusal that names when the vault pays keeps it.
 */
export function releaseRefused(store: ConsoleStore, wallet: Wallet, kind: "emissions" | "distribution", error: unknown): void {
  const holds = store.getSnapshot().claimHolds;
  if (store.liveWallet !== wallet || !(error instanceof Refusal) || error.at !== undefined) return;
  store.patch({ claimHolds: { ...holds, [kind]: null, ...(kind === "distribution" ? { limit: null } : {}) } });
}

/** Offers to add the vault's MONKEY to the wallet that just claimed. The wallet shows its own balance and a decline needs no word. */
function offerMonkeyImport(wallet: Wallet): Promise<void> {
  if (wallet.readOnly || wallet.suggestMonkey === undefined) return Promise.resolve();
  return wallet.suggestMonkey().then(() => undefined, () => undefined);
}
