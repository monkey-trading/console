/** The vault's `withdraw` call for a signed authorization: the approval, its proof against an accepted checkpoint, and both halves of the signer's pair. */

import { bytesToHex, encodeFunctionData, parseAbi, type Hex } from "viem";

import type { SignedWithdrawal, WithdrawalAuthorization } from "./withdrawal-types";

/** A signed withdrawal the vault can pay: it carries its approval's seq, the authorization's proof and the ML-DSA-65 half. */
export type ClaimableWithdrawal = SignedWithdrawal & { approved_seq: number; authorization: WithdrawalAuthorization; pq_signature: string };

const VAULT = parseAbi([
  "struct Withdrawal { address account; uint256 amount; uint64 nonce; uint64 approvedSeq; uint64 signerEpoch; uint64 issuedAt; uint64 expiresAt; }",
  "function withdraw(Withdrawal withdrawal, uint64 checkpointSeq, bytes32[] siblings, bytes signature, bytes pqSignature)",
]);

/** The length of an ML-DSA-65 signature in bytes (FIPS 204), which the vault's verifier takes. */
const PQ_SIGNATURE_BYTES = 3309;
/** Standard base64 with padding, as the engine writes the ML-DSA half. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Whether the vault can be asked to pay `withdrawal`: an authorization from before the vault took the pair has no ML-DSA half. */
export const claimable = (withdrawal: SignedWithdrawal): withdrawal is ClaimableWithdrawal =>
  withdrawal.approved_seq !== undefined && withdrawal.authorization !== undefined && withdrawal.pq_signature !== undefined;

/**
 * The ML-DSA-65 signature `base64` carries, as the bytes the vault's `pqSignature` takes.
 * Error cases:
 * - it is not standard base64 with padding, or does not decode to the 3,309 bytes of an ML-DSA-65 signature
 */
export function pqSignatureBytes(base64: string): Hex {
  const bytes = BASE64.test(base64) ? Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)) : null;
  if (bytes?.length !== PQ_SIGNATURE_BYTES) throw new Error("The server's approval of this withdrawal could not be read, so the claim was not sent. Please try again once the withdrawal shows a new approval.");
  return bytesToHex(bytes);
}

/**
 * The calldata of the vault's `withdraw` paying `withdrawal` to `account`, `units` USDC base units, with the signer's ECDSA `signature`
 * and ML-DSA-65 `pq_signature` over the same digest.
 * Error cases:
 * - the ML-DSA-65 signature does not read (see `pqSignatureBytes`)
 */
export function withdrawCalldata(withdrawal: ClaimableWithdrawal, account: Hex, units: bigint, signature: Hex, siblings: readonly Hex[]): Hex {
  const auth = withdrawal.authorization;
  return encodeFunctionData({
    abi: VAULT, functionName: "withdraw",
    args: [
      { account, amount: units, nonce: BigInt(withdrawal.nonce), approvedSeq: BigInt(withdrawal.approved_seq), signerEpoch: BigInt(auth.signer_epoch), issuedAt: BigInt(auth.issued_at), expiresAt: BigInt(auth.expires_at) },
      BigInt(auth.checkpoint_seq), siblings, signature, pqSignatureBytes(withdrawal.pq_signature),
    ],
  });
}
