/** Builds the live client for a build's deployment from the browser's own `fetch`, WebSocket and clock, and what the build gives its wallets. */

import { acceptsMockAttestation, listedOrigins, streamOrigin, type Deploy } from "./deploy";
import { postJsonRpc } from "./faucet";
import { LiveEngineClient } from "./live";
import type { Scheduler, Socket } from "./live-stream";
import type { HistoryEvidence } from "./history-evidence";
import { loadVerifier } from "./load-verifier";
import type { VerifierModule } from "./wasm-verifier";
import { PINNED_RELEASES } from "./manifests";
import type { ProviderWalletDeps } from "./provider-wallet";
import { clearStaleNonce } from "./stale-nonce";

/** Where the build serves the verifier's pinned WebAssembly from. */
export const WASM_PATH = "/engine-verify/engine_verify_bg.wasm";
export const GLUE_PATH = "/engine-verify/engine_verify.js";

export interface Browser {
  fetch: typeof fetch;
  openSocket(url: string): Socket;
  scheduler: Scheduler;
  nowMs(): number;
  /** The page's monotonic clock, `performance.now()`. */
  monotonicMs(): number;
  /** Imports the verifier's glue from the app's own origin. */
  loadGlue(): Promise<VerifierModule>;
  /** Where the histories that version 2 answers and frames name are held. Every client of the session shares it, so a move to another node keeps them. */
  evidence?: HistoryEvidence;
}

/**
 * The client for the node at `origin`, the build's own by default. Only a dev build for a listed dev
 * origin gets a verifier that can read a mock attestation. A client answers for one node for its
 * whole life: another node is another client, so nothing read from one reaches the other.
 * Error cases:
 * - the deployment is the mock, which has no node to talk to
 * - `origin` is not one the build lists, which its CSP would refuse anyway
 */
export function createLiveClient(deploy: Deploy, browser: Browser, load: typeof loadVerifier = loadVerifier, origin: string | null = deploy.origin): LiveEngineClient {
  if (origin === null || deploy.chainId === null || deploy.vault === null) throw new Error("This version of the app is missing its server, chain or vault settings.");
  if (!listedOrigins(deploy).includes(origin)) throw new Error(`This version of the app does not recognise the server at ${origin}.`);
  const allowMock = acceptsMockAttestation(deploy, origin);
  return new LiveEngineClient({
    origin, streamOrigin: streamOrigin(origin), chainId: deploy.chainId, vault: deploy.vault, heartbeatMs: deploy.heartbeatMs, answerVersion: deploy.answerVersion,
    loadVerifier: () => load({ allowMock, loadGlue: browser.loadGlue, fetchWasm: async () => new Uint8Array(await (await browser.fetch(WASM_PATH)).arrayBuffer()) }),
    releases: PINNED_RELEASES, devDigests: deploy.devLaunchDigests, acceptsMock: allowMock, ...browser,
  });
}

/**
 * What every wallet the build connects is given: `wait` for its receipt polls and, in a `live-dev`
 * build with a pinned RPC, the check for a transaction stuck behind a nonce from an earlier chain,
 * which moves past it once that RPC says it is Anvil.
 */
export function walletDeps(deploy: Deploy, wait: (ms: number) => Promise<void>): ProviderWalletDeps {
  const { rpcUrl } = deploy;
  if (deploy.mode !== "live-dev" || rpcUrl === null) return { wait };
  return { wait, stuck: (hash, account) => clearStaleNonce(rpcUrl, postJsonRpc, hash, account) };
}
