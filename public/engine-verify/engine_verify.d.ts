/* tslint:disable */
/* eslint-disable */

/**
 * Who must have signed an answer, for which deployment, and the challenge the request carried.
 */
export class ExpectedSigner {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `signer` and `pqPublicKey` are the verified attestation's `enclaveAddress` and `pqPublicKey`,
     * `chainId` and `vault` the deployment's, and `challenge` the 64 hex digits the request or
     * connection sent. A response then verifies only with both of its signatures.
     * Error cases:
     * - an address is not `0x` and 40 hex digits, the key is not base64 of an ML-DSA-65 key, or the
     *   challenge is not 64 hex digits
     */
    constructor(signer: string, pq_public_key: string, chain_id: bigint, vault: string, challenge: string);
}

/**
 * Checks one signed stream connection's frames in the order received, and which of them an ML-DSA
 * chain point has confirmed. A page may show a frame once `verifyFrame` returns it, and holds it as
 * final once `confirmed` reaches it. Once a frame fails, or the page's `check` finds the oldest
 * unconfirmed frame past its deadline, every later call fails too, and the page closes the
 * connection.
 */
export class FrameVerifier {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Checks at `nowMs` that the oldest unconfirmed frame is within its deadline, failing the
     * connection once it is not; a page calls it on a timer, so a connection that falls silent while it
     * holds an unconfirmed frame fails too.
     * Error cases:
     * - `nowMs` is not a finite number of zero or more
     * - see `engine_wire::FrameVerifier::check`
     */
    check(now_ms: number): void;
    /**
     * Checks a bare chain point, its JSON text as received at `nowMs`, which a server sends when its
     * trusted time halts its frames and before a message of 64 KiB or more: the point confirms the last
     * frame and every frame before it. A
     * page routes a message to this by its top-level `type`, `point`.
     * Error cases:
     * - `nowMs` is not a finite number of zero or more
     * - see `engine_wire::FrameVerifier::confirm_text`
     */
    confirmPoint(point: string, now_ms: number): void;
    /**
     * A verifier for a connection opened with `version=2`, as `new` makes one for v1: every frame must be a v2
     * frame naming its history, and a v1 frame fails the connection.
     */
    static newV2(expected: ExpectedSigner, path_and_query: string, heartbeat_interval_ms?: number | null): FrameVerifier;
    /**
     * A verifier for the connection that `GET` of `pathAndQuery`, exactly as sent, opened with
     * `expected`'s challenge, from a server whose heartbeat interval is `heartbeatIntervalMs`, or
     * 5,000, the longest a server runs, when it is not given. Frames verify under `expected`'s identity:
     * ECDSA on every frame and ML-DSA at its chain points.
     */
    constructor(expected: ExpectedSigner, path_and_query: string, heartbeat_interval_ms?: number | null);
    /**
     * Checks the connection's next frame, its JSON text as received at `nowMs` on the page's monotonic
     * clock (`performance.now()`), and returns its message: the unsigned stream's frame, as JSON text.
     * Error cases:
     * - `nowMs` is not a finite number of zero or more
     * - see `engine_wire::FrameVerifier::verify_text`
     */
    verifyFrame(frame: string, now_ms: number): string;
    /**
     * The offset of the newest log message a chain point confirmed, `<seq>:<index>`: once the connection
     * ends, the page resumes the stream after it (`after=`) and takes what the new connection sends in
     * place of what it showed after it; `undefined` before one.
     */
    readonly confirmedOffset: string | undefined;
    /**
     * The last frame an ML-DSA chain point has confirmed, with every frame before it; `undefined`
     * before one.
     */
    readonly confirmed: bigint | undefined;
    /**
     * The hash of everything but its history that the last frame verified binds (`engine_wire::frame_inner`), which
     * a fault proof takes beside the history: `0x` and 64 lower-case hex digits; `undefined` on a v1 connection or
     * before a frame.
     */
    readonly inner: string | undefined;
    /**
     * The history the last frame verified names; `undefined` on a v1 connection or before a frame.
     */
    readonly history: History | undefined;
    /**
     * The first frame verified since the last chain point, which a connection that ends here leaves
     * unconfirmed with every frame after it; `undefined` when there is none.
     */
    readonly unconfirmedFrom: bigint | undefined;
}

/**
 * The history a v2 answer or frame names.
 */
export class History {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The vault's signer epoch the enclave signed under.
     */
    readonly epoch: bigint;
    readonly position: number;
    /**
     * The seq of the log head it names.
     */
    readonly seq: bigint;
    /**
     * The turn assignment the enclave held: the turn, zero while none runs, and its position.
     */
    readonly turn: bigint;
    /**
     * The cumulative command prefix at `seq`: `0x` and 64 lower-case hex digits.
     */
    readonly prefix: string;
}

/**
 * What an attestation proves: the enclave whose signed answers the page then accepts.
 */
export class VerifiedAttestation {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The release's name for the node's configuration file; absent for a mock.
     */
    readonly configName: string | undefined;
    /**
     * `0x` and 40 lower-case hex digits: the address that signs the enclave's answers.
     */
    readonly enclaveAddress: string;
    /**
     * True only for a mock attestation read by `verifyMockAttestation`, where nothing proves an
     * enclave; a page that accepts one says so on screen.
     */
    readonly mock: boolean;
    /**
     * `0x` and 64 hex digits: the PQ key id, keccak-256 of that key, which the bundle binds.
     */
    readonly pqKeyId: string;
    /**
     * The enclave's ML-DSA-65 public key in base64, which `ExpectedSigner` takes.
     */
    readonly pqPublicKey: string;
    /**
     * The release manifest that admitted the quote; absent for a mock.
     */
    readonly releaseName: string | undefined;
    /**
     * `0x` and 64 hex digits: SHA-256 of the API TLS key's DER SubjectPublicKeyInfo.
     */
    readonly tlsPublicKeySha256: string;
    /**
     * The first Unix millisecond at which every date check passes; absent for a mock. Dates are
     * checked in whole seconds, so `nowMs` verifies exactly from `validFromMs` to `validUntilMs`.
     */
    readonly validFromMs: number | undefined;
    /**
     * The last Unix millisecond at which every date check passes; absent for a mock. A clock
     * outside the window, such as the node's signed time, would not have given this verdict.
     */
    readonly validUntilMs: number | undefined;
}

/**
 * What a verified response's signature vouches for besides its body.
 */
export class VerifiedResponse {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The log head's seq when it answered.
     */
    readonly headSeq: bigint;
    readonly status: number;
    /**
     * The node's time when it answered, in Unix milliseconds.
     */
    readonly timeMs: number;
}

/**
 * What a verified v2 response's signature vouches for besides its body.
 */
export class VerifiedResponseV2 {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The seq of the last command the log had stored when it answered.
     */
    readonly headSeq: bigint;
    /**
     * The history it names.
     */
    readonly history: History;
    readonly status: number;
    /**
     * The node's time when it answered, in Unix milliseconds.
     */
    readonly timeMs: number;
    /**
     * The hash of everything but its history that it binds (`engine_wire::response_inner`), which a fault proof takes
     * beside the history: `0x` and 64 lower-case hex digits.
     */
    readonly inner: string;
}

/**
 * Verifies the attestation `/v1/attestation` served against the release manifests' TOML texts, with
 * the collateral `/v1/attestation/collateral` served, checking every date at `nowMs`, and pinning
 * the chain to the vendor roots plus `extraRootPem` when given (a test or private chain only). A
 * v1 bundle, which binds no ML-DSA key, never verifies, nor does a mock quote.
 * Error cases:
 * - `nowMs` is not a finite number, or an input does not parse
 * - see `engine_verify::verify_attestation`
 */
export function verifyAttestation(attestation: string, manifests: string[], collateral: string, now_ms: number, extra_root_pem?: string | null): VerifiedAttestation;

/**
 * Reads a mock attestation, for a development node only: the result says `mock`, and no release,
 * configuration, or time window vouches for it. A page calls this only in a development build and
 * shows that the attestation is a mock.
 * Error cases:
 * - the attestation does not parse
 * - see `engine_verify::verify_mock_attestation`
 */
export function verifyMockAttestation(attestation: string): VerifiedAttestation;

/**
 * Verifies a response as `expected`'s answer to the request sent: its method, path and query, and
 * body exactly as sent; the status; the values of `X-Engine-Signature`, `X-Engine-Signature-PQ`,
 * `X-Engine-Time`, `X-Engine-Seq`, and `X-Engine-Challenge` (`null` or `undefined` when absent); and
 * the body as received. A response without a signature is never relied on, nor one without its
 * ML-DSA signature.
 * Error cases:
 * - see `engine_wire::verify_received`
 */
export function verifyResponse(expected: ExpectedSigner, method: string, path_and_query: string, request_body: Uint8Array, status: number, signature: string | null | undefined, pq_signature: string | null | undefined, time: string | null | undefined, seq: string | null | undefined, challenge: string | null | undefined, body: Uint8Array): VerifiedResponse;

/**
 * Verifies a response as `expected`'s v2 answer to the request sent with `X-Engine-Version: 2`: its method, path
 * and query, and body exactly as sent; the status; the values of `X-Engine-Signature`, `X-Engine-Signature-PQ`,
 * `X-Engine-Time`, `X-Engine-Seq`, `X-Engine-Challenge`, `X-Engine-Epoch`, `X-Engine-Turn`, `X-Engine-Position`,
 * `X-Engine-History-Seq` and `X-Engine-Prefix` (`null` or `undefined` when absent); and the body as received. A v1
 * answer, which names no history, is refused.
 * Error cases:
 * - see `engine_wire::verify_received_v2`
 */
export function verifyResponseV2(expected: ExpectedSigner, method: string, path_and_query: string, request_body: Uint8Array, status: number, signature: string | null | undefined, pq_signature: string | null | undefined, time: string | null | undefined, seq: string | null | undefined, challenge: string | null | undefined, epoch: string | null | undefined, turn: string | null | undefined, position: string | null | undefined, history_seq: string | null | undefined, prefix: string | null | undefined, body: Uint8Array): VerifiedResponseV2;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_expectedsigner_free: (a: number, b: number) => void;
    readonly __wbg_frameverifier_free: (a: number, b: number) => void;
    readonly __wbg_get_history_epoch: (a: number) => bigint;
    readonly __wbg_get_history_position: (a: number) => number;
    readonly __wbg_get_history_seq: (a: number) => bigint;
    readonly __wbg_get_history_turn: (a: number) => bigint;
    readonly __wbg_get_verifiedattestation_configName: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_enclaveAddress: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_mock: (a: number) => number;
    readonly __wbg_get_verifiedattestation_pqKeyId: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_pqPublicKey: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_releaseName: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_tlsPublicKeySha256: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_validFromMs: (a: number) => [number, number];
    readonly __wbg_get_verifiedattestation_validUntilMs: (a: number) => [number, number];
    readonly __wbg_get_verifiedresponse_headSeq: (a: number) => bigint;
    readonly __wbg_get_verifiedresponse_status: (a: number) => number;
    readonly __wbg_get_verifiedresponse_timeMs: (a: number) => number;
    readonly __wbg_get_verifiedresponsev2_headSeq: (a: number) => bigint;
    readonly __wbg_get_verifiedresponsev2_history: (a: number) => number;
    readonly __wbg_get_verifiedresponsev2_status: (a: number) => number;
    readonly __wbg_get_verifiedresponsev2_timeMs: (a: number) => number;
    readonly __wbg_history_free: (a: number, b: number) => void;
    readonly __wbg_verifiedattestation_free: (a: number, b: number) => void;
    readonly __wbg_verifiedresponse_free: (a: number, b: number) => void;
    readonly __wbg_verifiedresponsev2_free: (a: number, b: number) => void;
    readonly expectedsigner_new: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number) => [number, number, number];
    readonly frameverifier_check: (a: number, b: number) => [number, number];
    readonly frameverifier_confirmPoint: (a: number, b: number, c: number, d: number) => [number, number];
    readonly frameverifier_confirmed: (a: number) => [number, bigint];
    readonly frameverifier_confirmedOffset: (a: number) => [number, number];
    readonly frameverifier_frame_inner: (a: number) => [number, number];
    readonly frameverifier_history: (a: number) => number;
    readonly frameverifier_new: (a: number, b: number, c: number, d: number) => number;
    readonly frameverifier_newV2: (a: number, b: number, c: number, d: number) => number;
    readonly frameverifier_unconfirmedFrom: (a: number) => [number, bigint];
    readonly frameverifier_verifyFrame: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly history_prefix: (a: number) => [number, number];
    readonly verifiedresponsev2_inner: (a: number) => [number, number];
    readonly verifyAttestation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number];
    readonly verifyMockAttestation: (a: number, b: number) => [number, number, number];
    readonly verifyResponse: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number) => [number, number, number];
    readonly verifyResponseV2: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number, b1: number, c1: number, d1: number) => [number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
