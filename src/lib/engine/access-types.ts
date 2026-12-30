/** Why screening refused a request. */

/**
 * As `engine_core::access::AccessReject` serializes it. The first group are the screening
 * source's decisions about the trader; the second say the request could not be checked, from the server's side.
 */
export type AccessReject =
  | "united_states" | "sanctioned_jurisdiction" | "eligibility_required" | "already_attested"
  /** From V123, no screening slot was free for the request, the account or its client: logged as a refusal that used its nonce. */
  | "screening_capacity"
  | "jurisdiction_unknown" | "account_sanctioned" | "account_unknown" | "payer_sanctioned" | "payer_unknown" | "payer_missing" | "deposit_held" | "deposit_pending"
  | "protocol_inactive" | "policy_missing" | "evidence_missing" | "source_not_configured" | "peer_unknown" | "source_unavailable" | "source_invalid" | "evidence_mismatch" | "evidence_stale";

/** A deposit the server has not credited, as `GET /v1/access/pending/{chain_ref}` serves it (`engine_core::access::AccessDeposit`): a null account is the house's. */
export interface AccessDepositWire {
  account: string | null;
  payer: string | null;
  /** In USD, the engine's nine-place decimal. */
  amount: string;
  chain_ref: string;
}

/** A deposit held for good, as `GET /v1/access/holds/{chain_ref}` serves it (`engine_core::access::HeldDeposit`). */
export interface HeldDepositWire {
  deposit: AccessDepositWire;
  reason: AccessReject;
}
