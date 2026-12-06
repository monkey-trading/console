/** The deployment a build pins: the node it talks to, its chain and vault, and what the build trusts. */

export type EngineMode =
  /** The in-browser mock node, accepting its own mock attestation. */
  | "mock"
  /** A live node, a dev build: it may accept the node's mock attestation if the origin is a dev origin. */
  | "live-dev"
  /** A live node, a production build: it refuses a mock attestation and the dev stub verifier. */
  | "live";

export interface Deploy {
  mode: EngineMode;
  /** The node's origin, `https://host[:port]`; null for the mock. */
  origin: string | null;
  chainId: number | null;
  /** The vault address, lowercase `0x` hex. */
  vault: string | null;
  usdc: string | null;
  /** The staking contract the Staking page stakes into, lowercase `0x` hex; null leaves staking out. */
  staking: string | null;
  /** The MONKEY minter that mints emissions claims and names the MONKEY token the Staking page stakes, lowercase `0x` hex; null only for the mock. */
  minter: string | null;
  /** The MONKEY token the MONKEY page shows with a copy button; null when the build does not name it. */
  monkey: string | null;
  /** The node's `[api] heartbeat_interval`, which the attestation binds. */
  heartbeatMs: number;
  /** Node origins a `live-dev` build may accept a mock attestation from. */
  devOrigins: readonly string[];
  /** The chain's RPC URL a wallet that does not know the chain is offered, such as a local Anvil chain's; null when wallets know it. */
  rpcUrl: string | null;
  /** The WalletConnect project id; null leaves WalletConnect out of the build. */
  walletConnectProjectId: string | null;
  /** The operator registry that elects the operator, lowercase `0x` hex; null leaves delegation and following the operator out. */
  registry: string | null;
  /** The sub-account factory, lowercase `0x` hex; null leaves a sub-account's sweep to one whose contract already stands. */
  subAccountFactory: string | null;
  /** The origins of the timelock-approved candidates' registered hostnames: the nodes this build can follow, beside `origin`. */
  candidateOrigins: readonly string[];
  /** A `live-dev` build's stand-ins for the launch digest a mock quote cannot measure; empty leaves its mock node unchecked against the vault. */
  devLaunchDigests: readonly string[];
  /** Whether the build is for the alpha deployment, whose releases attest no post-quantum key and sign with ECDSA alone; every other build requires both signatures. */
  alphaClassical: boolean;
}

/** The raw `NEXT_PUBLIC_ENGINE_*` values. */
export interface RawDeploy {
  mode?: string | undefined;
  origin?: string | undefined;
  chainId?: string | undefined;
  vault?: string | undefined;
  usdc?: string | undefined;
  staking?: string | undefined;
  minter?: string | undefined;
  monkey?: string | undefined;
  heartbeatMs?: string | undefined;
  devOrigins?: string | undefined;
  rpcUrl?: string | undefined;
  walletConnectProjectId?: string | undefined;
  registry?: string | undefined;
  subAccountFactory?: string | undefined;
  candidateOrigins?: string | undefined;
  devLaunchDigests?: string | undefined;
  alphaClassical?: string | undefined;
}

const DEFAULT_HEARTBEAT_MS = 5_000;
/** The longest heartbeat interval the engine runs (`MAX_HEARTBEAT_INTERVAL_MS`), which bounds how long a frame waits for its chain point. */
const MAX_HEARTBEAT_MS = 5_000;

/** WalletConnect's relay: the one origin besides the node's that a build with a project id talks to. The connector pins the SDK to it and the CSP names it. */
export const WALLETCONNECT_RELAY = "wss://relay.walletconnect.org";

/** WalletConnect's Verify service, whose hidden frame tells the wallet which domain a pairing or request comes from; the CSP allows only its frame. */
export const WALLETCONNECT_VERIFY = "https://verify.walletconnect.org";

/** The raw values from the build environment; Next.js inlines only literal `process.env.NEXT_PUBLIC_*` reads. */
export function rawDeploy(): RawDeploy {
  return {
    mode: process.env.NEXT_PUBLIC_ENGINE_MODE,
    origin: process.env.NEXT_PUBLIC_ENGINE_ORIGIN,
    chainId: process.env.NEXT_PUBLIC_ENGINE_CHAIN_ID,
    vault: process.env.NEXT_PUBLIC_ENGINE_VAULT,
    usdc: process.env.NEXT_PUBLIC_ENGINE_USDC,
    staking: process.env.NEXT_PUBLIC_ENGINE_STAKING,
    minter: process.env.NEXT_PUBLIC_ENGINE_MINTER,
    monkey: process.env.NEXT_PUBLIC_ENGINE_MONKEY,
    heartbeatMs: process.env.NEXT_PUBLIC_ENGINE_HEARTBEAT_MS,
    devOrigins: process.env.NEXT_PUBLIC_ENGINE_DEV_ORIGINS,
    rpcUrl: process.env.NEXT_PUBLIC_ENGINE_RPC_URL,
    walletConnectProjectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
    registry: process.env.NEXT_PUBLIC_ENGINE_REGISTRY,
    subAccountFactory: process.env.NEXT_PUBLIC_ENGINE_SUB_ACCOUNT_FACTORY,
    candidateOrigins: process.env.NEXT_PUBLIC_ENGINE_CANDIDATE_ORIGINS,
    devLaunchDigests: process.env.NEXT_PUBLIC_ENGINE_DEV_LAUNCH_DIGESTS,
    alphaClassical: process.env.NEXT_PUBLIC_ENGINE_ALPHA_CLASSICAL,
  };
}

/** The `https://host[:port]` origin of `value`, which must be a bare https origin. */
function httpsOrigin(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new Error(`${name} is not a URL: ${value}`, { cause });
  }
  const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password && !value.endsWith("?") && !value.endsWith("#");
  if (url.protocol !== "https:" || !bare) throw new Error(`${name} must be a bare https origin, such as https://api.example.com: ${value}`);
  return url.origin;
}

/** A DNS name or IPv4 address with an optional port: every character a registered hostname may hold, so a wildcard, a path, credentials or a homograph never parse as one. */
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;
/** The registry's bound on a hostname, with room for nothing more. */
const MAX_HOSTNAME_CHARS = 253;

/**
 * The `https://` origin of `hostname`, as a candidate registered it on chain, or null for anything
 * but a plain host and port. It is untrusted text: only `listedOrigins` decides whether the console
 * connects to the origin this names.
 */
export function hostnameOrigin(hostname: string): string | null {
  const host = hostname.toLowerCase();
  if (host.length > MAX_HOSTNAME_CHARS || !HOST.test(host)) return null;
  try {
    return new URL(`https://${host}`).origin;
  } catch {
    return null; // a port out of range passes the pattern and fails here
  }
}

/** Every node origin the build may talk to, which is exactly what its CSP names: the build's node and the approved candidates'. */
export function listedOrigins(deploy: Pick<Deploy, "origin" | "candidateOrigins">): readonly string[] {
  return [...new Set([...(deploy.origin === null ? [] : [deploy.origin]), ...deploy.candidateOrigins])];
}

/** One entry of the candidate list: a bare origin whose host is a plain host and port, never a wildcard. */
function candidateOrigin(value: string): string {
  const origin = httpsOrigin(value, "NEXT_PUBLIC_ENGINE_CANDIDATE_ORIGINS");
  if (hostnameOrigin(new URL(origin).host) === null) throw new Error(`NEXT_PUBLIC_ENGINE_CANDIDATE_ORIGINS names a host that is not a plain host and port: ${value}`);
  return origin;
}

/** The comma-separated items of `value`, trimmed, without empty ones. */
const listOf = (value: string | undefined): string[] => (value ?? "").split(",").map((item) => item.trim()).filter((item) => item !== "");

function address(value: string | undefined, name: string): string {
  if (value === undefined || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${name} must be a 20-byte 0x address: ${value ?? "unset"}`);
  return value.toLowerCase();
}

/**
 * The deployment `raw` describes. A live mode needs the node's origin, chain id, vault and MONKEY minter, since
 * the node's answers are only trusted for the deployment the build pins.
 * Error cases:
 * - an unknown mode, or a live mode missing or misspelling a pinned value
 * - a `live-dev` origin that is not listed as a dev origin
 * - an RPC URL that is not http(s), or a WalletConnect project id that is not 32 hex characters
 * - a candidate origin with a wildcard or anything but a plain host and port, or dev launch digests outside a `live-dev` build
 * - an alpha setting other than `true` or `false`, or one set in a mock build
 */
export function parseDeploy(raw: RawDeploy): Deploy {
  const mode = raw.mode === undefined || raw.mode === "" ? "mock" : raw.mode;
  if (mode !== "mock" && mode !== "live-dev" && mode !== "live") throw new Error(`NEXT_PUBLIC_ENGINE_MODE must be mock, live-dev or live: ${mode}`);
  const alpha = raw.alphaClassical === undefined || raw.alphaClassical === "" ? "false" : raw.alphaClassical;
  if (alpha !== "true" && alpha !== "false") throw new Error(`NEXT_PUBLIC_ENGINE_ALPHA_CLASSICAL must be true or false: ${alpha}`);
  if (mode === "mock" && alpha === "true") throw new Error("NEXT_PUBLIC_ENGINE_ALPHA_CLASSICAL applies only to a live build: the mock has no server to verify");
  if (mode === "mock") return { mode, origin: null, chainId: null, vault: null, usdc: null, staking: null, minter: null, monkey: null, heartbeatMs: DEFAULT_HEARTBEAT_MS, devOrigins: [], rpcUrl: null, walletConnectProjectId: null, registry: null, subAccountFactory: null, candidateOrigins: [], devLaunchDigests: [], alphaClassical: false };
  if (raw.origin === undefined) throw new Error(`NEXT_PUBLIC_ENGINE_ORIGIN is required in ${mode} mode`);
  const origin = httpsOrigin(raw.origin, "NEXT_PUBLIC_ENGINE_ORIGIN");
  const chain = Number(raw.chainId);
  if (raw.chainId === undefined || !Number.isSafeInteger(chain) || chain <= 0) throw new Error(`NEXT_PUBLIC_ENGINE_CHAIN_ID must be a positive integer: ${raw.chainId ?? "unset"}`);
  const heartbeatMs = raw.heartbeatMs === undefined ? DEFAULT_HEARTBEAT_MS : Number(raw.heartbeatMs);
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1_000 || heartbeatMs > MAX_HEARTBEAT_MS) throw new Error(`NEXT_PUBLIC_ENGINE_HEARTBEAT_MS must be from 1000 to ${MAX_HEARTBEAT_MS}: ${raw.heartbeatMs ?? ""}`);
  const devOrigins = listOf(raw.devOrigins).map((item) => httpsOrigin(item, "NEXT_PUBLIC_ENGINE_DEV_ORIGINS"));
  if (mode === "live-dev" && !devOrigins.includes(origin)) throw new Error(`NEXT_PUBLIC_ENGINE_ORIGIN ${origin} is not in NEXT_PUBLIC_ENGINE_DEV_ORIGINS, so a dev build will not talk to it`);
  const projectId = raw.walletConnectProjectId === undefined || raw.walletConnectProjectId === "" ? null : raw.walletConnectProjectId;
  if (projectId !== null && !/^[0-9a-f]{32}$/.test(projectId)) throw new Error(`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID must be 32 lowercase hex characters: ${projectId}`);
  const devLaunchDigests = listOf(raw.devLaunchDigests).map((item) => item.toLowerCase());
  if (mode !== "live-dev" && devLaunchDigests.length > 0) throw new Error("NEXT_PUBLIC_ENGINE_DEV_LAUNCH_DIGESTS applies only to a live-dev build: a production build trusts only the releases manifests.ts pins");
  for (const digest of devLaunchDigests) if (!/^0x[0-9a-f]{96}$/.test(digest)) throw new Error(`NEXT_PUBLIC_ENGINE_DEV_LAUNCH_DIGESTS must hold 48-byte 0x values: ${digest}`);
  return {
    mode, origin, chainId: chain, vault: address(raw.vault, "NEXT_PUBLIC_ENGINE_VAULT"),
    usdc: raw.usdc === undefined ? null : address(raw.usdc, "NEXT_PUBLIC_ENGINE_USDC"),
    staking: raw.staking === undefined ? null : address(raw.staking, "NEXT_PUBLIC_ENGINE_STAKING"),
    minter: address(raw.minter, "NEXT_PUBLIC_ENGINE_MINTER"), monkey: raw.monkey === undefined ? null : address(raw.monkey, "NEXT_PUBLIC_ENGINE_MONKEY"), heartbeatMs, devOrigins,
    rpcUrl: raw.rpcUrl === undefined || raw.rpcUrl === "" ? null : httpUrl(raw.rpcUrl, "NEXT_PUBLIC_ENGINE_RPC_URL"), walletConnectProjectId: projectId,
    registry: raw.registry === undefined || raw.registry === "" ? null : address(raw.registry, "NEXT_PUBLIC_ENGINE_REGISTRY"), subAccountFactory: raw.subAccountFactory === undefined || raw.subAccountFactory === "" ? null : address(raw.subAccountFactory, "NEXT_PUBLIC_ENGINE_SUB_ACCOUNT_FACTORY"),
    candidateOrigins: listOf(raw.candidateOrigins).map(candidateOrigin), devLaunchDigests, alphaClassical: alpha === "true",
  };
}

/** `value` as an http(s) URL. */
function httpUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new Error(`${name} is not a URL: ${value}`, { cause });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${name} must be an http or https URL: ${value}`);
  return url.href;
}

/** The `wss://` origin of the stream for an `https://` node origin. */
export function streamOrigin(origin: string): string {
  return `wss://${new URL(origin).host}`;
}

/** Whether a build in this deployment accepts a mock attestation from the node at `origin`: only the mock itself, or a dev build for a listed dev origin. */
export function acceptsMockAttestation(deploy: Deploy, origin: string | null = deploy.origin): boolean {
  return deploy.mode === "mock" || (deploy.mode === "live-dev" && origin !== null && deploy.devOrigins.includes(origin));
}
