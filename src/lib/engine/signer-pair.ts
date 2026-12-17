/** The enclave's signing identity as a pair: the ECDSA address and its ML-DSA-65 key's id, as the attestation binds them and the vault names them. */

/** A signer: both halves, each lowercase `0x` hex. */
export interface SignerPair {
  /** `0x` and 40 hex digits. */
  address: string;
  /** The PQ key id, keccak-256 of the ML-DSA-65 public key: `0x` and 64 hex digits. */
  pqKeyId: string;
}

/** Whether `a` and `b` are the same signer: a key that matches on one half only is another signer. */
export const samePair = (a: SignerPair, b: SignerPair): boolean => a.address === b.address && a.pqKeyId === b.pqKeyId;
