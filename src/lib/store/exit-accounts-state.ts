/** What the exit panel holds of each sub-account: the vault pays its claim at its own address, so each has a proof, a claim and USDC to sweep (monkey-trading/console#571). */

import type { ExitRecord } from "../engine/exit-file";
import type { ExitClaimFacts } from "../engine/exit-types";
import type { SweepStanding } from "../engine/sub-account-sweep";

export interface SubExitRow {
  /** The sub-account's address, in lower case. */
  account: string;
  index: number;
  /** Whether the node's own account read lists it, as opposed to its address only being derived from the owner. */
  listed: boolean;
  /** The proof the vault's verifier accepted at the vault's latest root, from this browser's storage or the node; null when there is none. */
  record: ExitRecord | null;
  /** What the vault holds for the account once the exit has started; null before, or when it could not be read. */
  claims: ExitClaimFacts | null;
  /** The USDC at the address and whether the sweeping contract stands there; null when it could not be read. */
  standing: SweepStanding | null;
  /** Why something about the account could not be read or checked, written for the user. */
  problem: string | null;
}
