/** What a node that cannot be trusted raises, apart from the check itself, so a screen can tell the refusals apart without loading the verifier. */

import { asSentence } from "../format";
import type { AttestationStatus } from "./attestation";
import { EngineError } from "./client";
import type { OperatorRoute } from "./stats-types";

/** A signed request stopped before it left the page, because the node may not be signed for: unlike a request that went out, it cannot have run. */
export class NotSentError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Your request was not sent. ${reason}`, options);
    this.name = "NotSentError";
  }
}

/** Something the node sent cannot be trusted; the reason is written for the user. */
export class UntrustedError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(reason, options);
    this.name = "UntrustedError";
  }
}

/** An answer with no signature: the node signs nothing while it cannot bound its own clock, so whatever answered cannot currently be verified. */
export class UnsignedAnswer extends UntrustedError {
  constructor(reason: string) {
    super(reason);
    this.name = "UnsignedAnswer";
  }
}

/** The node's check failed only because it is not serving yet (`notReady` of the check's status), which `notReady` reads through whatever wraps it. */
export class NotServingYet extends UntrustedError {
  constructor(reason: string) {
    super(reason);
    this.name = "NotServingYet";
  }
}

/** A signed answer that verified but that the console refuses to take as the node's word on the vault's signer; `answer` is what it said, which can still say where the operator now runs. */
export class RefusedAnswer extends UntrustedError {
  constructor(reason: string, readonly answer: OperatorRoute, options?: ErrorOptions) {
    super(reason, options);
    this.name = "RefusedAnswer";
  }
}

/** A signed answer that verified under `signer`, a key put aside while it was in flight: refused to its caller, while `body`, its JSON, can still say what it named of the vault's signer (monkey-trading/console#377). */
export class SupersededAnswer extends UntrustedError {
  constructor(reason: string, readonly body: unknown, readonly signer: string) {
    super(reason);
    this.name = "SupersededAnswer";
  }
}

/** An answer whose signature does not verify under the trusted address: a forgery, a replay, or a restarted enclave. */
export class SignatureError extends UntrustedError {
  constructor(reason: string) {
    super(reason);
    this.name = "SignatureError";
  }
}

/** What the console says when a quote is not for the release the vault names. */
export const NOT_NAMED = "The server is not running the software release that the vault expects, or this version of the app does not yet recognise that release and needs to be updated.";
/** What the console says when the quote's enclave is not the one the vault pays out on: its address or its ML-DSA key is not the vault's signer's. */
export const NOT_THE_SIGNER = "The server's signing keys do not match the signing keys that the vault uses.";
/** What the console says of a server whose attestation binds no post-quantum signing key, as a release from before the hybrid identity serves. */
export const NO_PQ_KEY = "The server's verification data does not include a post-quantum signing key, which this version of the app requires. The server cannot be verified.";
/** How the verifier's refusal of such an attestation, a v1 bundle, opens. */
const V1_BUNDLE = "the attestation is a v1 bundle";

/** The verifier's refusal of an attestation as the console says it: its refusal of a v1 bundle in plain words, any other as it is. */
export const attestationRefusal = (reason: string): string => (reason.startsWith(V1_BUNDLE) ? NO_PQ_KEY : reason);
/** Why a quote that verified is not trusted to sign for: no wallet has read the vault. */
export const CONNECT_TO_CHECK = "Connect a wallet to complete verification. Your wallet will check the server against the on-chain vault that holds deposits, and you can trade and move funds once that check succeeds.";

/** Why a wallet's read of the vault could not judge the server, with `reason` as a sentence of its own. */
export const vaultUnchecked = (reason: string): string => `Your wallet could not check the server against the vault. ${asSentence(reason)}`;

/** Why a signed request may not leave under `status`, as a sentence, or null when it may: only a verdict that read the vault, or a dev build's mock, signs. */
export function sendRefusal(status: AttestationStatus): string | null {
  switch (status.kind) {
    case "verified":
    case "mock":
      return null;
    case "attested":
      return status.why;
    case "unverified":
      return status.reason;
    case "clock":
      return `Your device clock differs from the server's time by ${Math.round(Math.abs(status.skewMs) / 1000)} seconds. Correct the clock and reload the page.`;
    case "checking":
    case "reverifying":
      return "The server has not yet been verified.";
    default: {
      const unhandled: never = status;
      throw new Error(`Unknown attestation status: ${String(unhandled)}`);
    }
  }
}

/** What the signer gate throws while no check has trusted the node: `NotServingYet` when the failed check was only that, so a refusal wrapping it stays readable as such. */
export function gateRefusal(status: AttestationStatus): UntrustedError {
  const reason = sendRefusal(status) ?? "The server has not yet been verified.";
  return status.kind === "unverified" && status.notReady === true ? new NotServingYet(reason) : new UntrustedError(reason);
}

/**
 * Whether `error` says the node is not serving yet rather than that it cannot be trusted: no answer, a gateway in front of it that could not
 * reach it, or an answer it did not sign, as a node does until its time is confirmed. A server that has just taken over is like this for a
 * moment; nothing it says is trusted either way.
 */
export function notReady(error: unknown): boolean {
  // A refusal that carries what the node said last wraps the read's own failure, which decides.
  if (error instanceof RefusedAnswer) return notReady(error.cause);
  return error instanceof UnsignedAnswer || error instanceof NotServingYet || (error instanceof EngineError && (error.status === 0 || error.status === 502 || error.status === 503 || error.status === 504));
}
