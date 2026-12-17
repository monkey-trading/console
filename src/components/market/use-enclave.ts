/** The verified enclave whose answers a market page reads, for the feeds that keep them. */

import { enclaveOf } from "@/lib/engine/attestation";
import type { ConsoleState } from "@/lib/store/state";

/** The verified signer's pair as `enclaveOf` keys it, or null while none is verified. */
export const selectEnclave = (s: ConsoleState): string | null => enclaveOf(s.attestation);
