/** Tests only: a fake node's HTTP routes, WebSocket, and timers for the live client. */

import { createHash, createPrivateKey, createPublicKey, sign as signMessage } from "node:crypto";

import { concat, hexToBytes, keccak256, numberToBytes, sha256, toBytes, type Hex } from "viem";
import { sign } from "viem/accounts";

import type { Scheduler, Socket } from "./live-stream";
import type { SignerPair } from "./signer-pair";
import type { FrameChecker, Verifier } from "./verifier";
import { CHALLENGE_HEADER, PQ_SIGNATURE_HEADER, SEQ_HEADER, SIGNATURE_HEADER, TIME_HEADER } from "./wire";
import vectors from "./wire-vectors.json";

const hex = (bytes: Buffer | Uint8Array) => `0x${Buffer.from(bytes).toString("hex")}`;

/** The read a first check makes of the node's own word on the vault's signer, which a test that counts the node's requests leaves out. */
export const OPERATOR_CLAIM = "/v1/operator?limit=1";

/** An answer a fake node makes up, with the fields the enclave's signature covers. */
export interface MadeUpAnswer {
  challenge: string;
  method: string;
  pathAndQuery: string;
  status: number;
  body: string;
  timeMs: number;
  seq: number;
}

/** The history a version 2 answer names, as the five headers carry it. */
export interface FakeHead {
  epoch: number;
  turn: number;
  position: number;
  seq: number;
  prefix: Hex;
}

/** How a fake node signs the answers it makes up: its signed time, and the ECDSA and ML-DSA signatures over an answer. */
export interface FakeSigning {
  timeMs(): number;
  signature(answer: MadeUpAnswer): Promise<string>;
  /** Null for a node that sends no `X-Engine-Signature-PQ`. */
  pqSignature(answer: MadeUpAnswer): string | null;
  /** The same two over a version 2 answer naming `head`; absent for a signing that makes only version 1 answers. */
  signatureV2?(answer: MadeUpAnswer, head: FakeHead): Promise<string>;
  pqSignatureV2?(answer: MadeUpAnswer, head: FakeHead): string | null;
}

/** For a verifier that accepts every answer: any signature, at a time near where the tests' clocks start. */
export const UNCHECKED: FakeSigning = { timeMs: () => 1, signature: async () => "0x", pqSignature: () => null };

/** The published mock enclave key, 32 bytes of 0x43 (the engine's `tee.use_published_mock_key`), whose address is `VECTORS.signer`. */
export const MOCK_ENCLAVE_KEY: Hex = `0x${"43".repeat(32)}`;
/** The published mock enclave's ML-DSA-65 seed, whose key is `VECTORS.pq_public_key`, and another enclave's, as the vectors publish them. */
export const MOCK_PQ_SEED = vectors.pq_seed as Hex; // the vectors hold it as 0x hex
/** The published mock enclave's ML-DSA-65 public key, in standard base64. */
export const MOCK_PQ_KEY: string = vectors.pq_public_key;
/** The PQ key id of the ML-DSA-65 key `base64`: keccak-256 of its bytes, as an attestation binds it and the vault names it. */
export const pqKeyIdOf = (base64: string): string => keccak256(Buffer.from(base64, "base64"));
/** The published mock enclave's PQ key id. */
export const MOCK_PQ_KEY_ID: string = pqKeyIdOf(MOCK_PQ_KEY);
/** The signer pair of `address` and the PQ key id `pqKeyId`, the published mock enclave's by default, as a read of the vault gives it. */
export const pairOf = (address: string, pqKeyId: string = MOCK_PQ_KEY_ID): SignerPair => ({ address, pqKeyId });
export const OTHER_PQ_SEED = vectors.other_pq_seed as Hex; // the vectors hold it as 0x hex

/** The ML-DSA-65 private key `seed` derives, through the test's own Node: PKCS #8 holding the 32-byte seed (OID 2.16.840.1.101.3.4.3.18). */
const pqPrivateKey = (seed: Hex) => createPrivateKey({ key: Buffer.concat([Buffer.from("3034020100300b060960864801650304031204228020", "hex"), Buffer.from(seed.slice(2), "hex")]), format: "der", type: "pkcs8" });

/** The standard base64 ML-DSA-65 public key `seed` derives, as an attestation serves it. */
export function pqPublicKeyOf(seed: Hex): string {
  const jwk = createPublicKey(pqPrivateKey(seed)).export({ format: "jwk" });
  if (typeof jwk.pub !== "string") throw new Error("Node exported no ML-DSA public key");
  return Buffer.from(jwk.pub, "base64url").toString("base64");
}

/** The ML-DSA-65 signature an enclave holding `seed` makes over `digest`: over `engine.hybrid.v1` and the digest, with an empty context, in standard base64. */
export function pqSign(seed: Hex, digest: Hex): string {
  return signMessage(null, Buffer.concat([Buffer.from("engine.hybrid.v1"), hexToBytes(digest)]), pqPrivateKey(seed)).toString("base64");
}

/**
 * Signs as an enclave holding `key()` and the ML-DSA seed `pqSeed()` for `deployment` at `timeMs()`, over the response digest engine-wire
 * defines (`response_digest`: the tag, chain id, vault, challenge, time, seq, status, request hash and the two body hashes), so the real
 * verifier checks both signatures.
 */
export function enclaveSigning(deployment: { chainId: number; vault: string }, timeMs: () => number, key: () => Hex = () => MOCK_ENCLAVE_KEY, pqSeed: () => Hex = () => MOCK_PQ_SEED): FakeSigning {
  /** Values 4 to 10 of the version 1 digest: what a version 2 digest binds after its history. */
  const fields = (answer: MadeUpAnswer) => {
    const request = sha256(concat([toBytes(answer.method), new Uint8Array([0]), toBytes(answer.pathAndQuery)]), "bytes");
    return concat([
      hexToBytes(`0x${answer.challenge}`), numberToBytes(answer.timeMs, { size: 8 }), numberToBytes(answer.seq, { size: 8 }), numberToBytes(answer.status, { size: 2 }),
      request, sha256(new Uint8Array(), "bytes"), sha256(toBytes(answer.body), "bytes"),
    ]);
  };
  const digest = (answer: MadeUpAnswer) => keccak256(concat([toBytes("engine.response.v1"), numberToBytes(deployment.chainId, { size: 8 }), hexToBytes(deployment.vault as Hex), fields(answer)]));
  /** The version 2 digest: the tag, chain, vault and history, then the hash of what version 1 binds. */
  const digestV2 = (answer: MadeUpAnswer, head: FakeHead) => keccak256(concat([
    toBytes("engine.response.v2"), numberToBytes(deployment.chainId, { size: 8 }), hexToBytes(deployment.vault as Hex), numberToBytes(head.epoch, { size: 8 }), numberToBytes(head.turn, { size: 8 }),
    numberToBytes(head.position, { size: 2 }), numberToBytes(head.seq, { size: 8 }), hexToBytes(head.prefix), keccak256(fields(answer), "bytes"),
  ]));
  return {
    timeMs,
    signature: (answer) => sign({ hash: digest(answer), privateKey: key(), to: "hex" }),
    pqSignature: (answer) => pqSign(pqSeed(), digest(answer)),
    signatureV2: (answer, head) => sign({ hash: digestV2(answer, head), privateKey: key(), to: "hex" }),
    pqSignatureV2: (answer, head) => pqSign(pqSeed(), digestV2(answer, head)),
  };
}

/**
 * A node's mock attestation naming `address` and the ML-DSA key `pqPublicKey`, as `GET /v1/attestation` serves it: the v2 bundle, its
 * binding report data, and the mock quote; with no key, a v1 bundle of the address alone, which the verifier refuses.
 */
export function mockAttestation(address: string, pqPublicKey: string | null = MOCK_PQ_KEY): string {
  const key = pqPublicKey === null ? null : Buffer.from(pqPublicKey, "base64");
  const fields = [Buffer.from(address.slice(2), "hex"), Buffer.alloc(32, 1), Buffer.alloc(32, 2)];
  const bundle = key === null ? Buffer.concat([Buffer.from("engine.attestation.v1"), ...fields]) : Buffer.concat([Buffer.from("engine.attestation.v2"), ...fields, hexToBytes(keccak256(key))]);
  const reportData = Buffer.concat([createHash("sha256").update(bundle).digest(), Buffer.alloc(32)]);
  return JSON.stringify({
    provider: "mock", enclave_address: address, config_sha256: hex(Buffer.alloc(32, 1)), tls_public_key_sha256: hex(Buffer.alloc(32, 2)),
    ...(pqPublicKey === null ? {} : { pq_public_key: pqPublicKey }),
    bundle: hex(bundle), report_data: hex(reportData), quote: hex(Buffer.concat([Buffer.from("MOCK-ATTESTATION-NOT-A-TEE:"), reportData])),
  });
}

export interface SignedReply {
  status: number;
  body: string;
  signature: string;
  /** The ML-DSA signature; null stands for a node that omits it, which the verifier refuses. */
  pqSignature?: string | null;
  timeMs: number;
  seq: number;
  /** A `Retry-After` header the answer carries. */
  retryAfter?: string;
}

/**
 * A fake `fetch`: each route's handler answers one request, and the log records the paths and headers requested. The node predates the
 * operator route until a test sets it: the first check's read of it gets a 404 signed with `signing`, as the engine signs each `/v1` answer.
 */
export class FakeNode {
  readonly requests: { path: string; challenge: string | null }[] = [];
  /** Each request's method, content type and body, beside `requests`. */
  readonly posts: { path: string; method: string; contentType: string | null; body: string }[] = [];
  /** The init each request was made with, beside `requests`. */
  readonly inits: (RequestInit | undefined)[] = [];
  routes = new Map<string, (challenge: string | null, headers?: Headers) => Response | Promise<Response>>();
  /**
   * The history this node names in a version 2 answer: set, a request carrying `X-Engine-Version: 2` gets a version 2 answer from
   * `madeUp`, signed with the digest the engine defines; null, or a request without the header, gets version 1.
   */
  head: FakeHead | null = null;

  constructor(private readonly signing: FakeSigning = UNCHECKED) {
    this.madeUp(OPERATOR_CLAIM, 404, '{"error":"not found"}');
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    const headers = new Headers(init?.headers);
    this.requests.push({ path, challenge: headers.get("X-Engine-Challenge") });
    this.inits.push(init);
    if (init?.method === "POST") this.posts.push({ path, method: init.method, contentType: headers.get("Content-Type"), body: String(init.body) });
    const route = this.routes.get(path);
    return route ? route(headers.get("X-Engine-Challenge"), headers) : new Response('{"error":"not found"}', { status: 404 });
  };

  /** Serves a mock attestation naming `address()` and the key `pqPublicKey()`, the published mock enclave's by default. */
  attestation(address: () => string, pqPublicKey: () => string | null = () => MOCK_PQ_KEY): void {
    this.routes.set("/v1/attestation", () => new Response(mockAttestation(address(), pqPublicKey())));
  }

  /** Answers `GET path` with `status` and `body`, signed with the node's own signing for each request's challenge. */
  madeUp(path: string, status: number, body: string, seq = 1): void {
    this.routes.set(path, async (challenge, request) => {
      const echoed = challenge ?? "0".repeat(64);
      const timeMs = this.signing.timeMs();
      const answer = { challenge: echoed, method: "GET", pathAndQuery: path, status, body, timeMs, seq };
      const { head } = this;
      const second = head !== null && request?.get("X-Engine-Version") === "2" && this.signing.signatureV2 !== undefined;
      const [signature, pq] = second && head !== null ? [await this.signing.signatureV2?.(answer, head) ?? "0x", this.signing.pqSignatureV2?.(answer, head) ?? null] : [await this.signing.signature(answer), this.signing.pqSignature(answer)];
      const history: Record<string, string> = second && head !== null ? { "X-Engine-Version": "2", "X-Engine-Epoch": String(head.epoch), "X-Engine-Turn": String(head.turn), "X-Engine-Position": String(head.position), "X-Engine-History-Seq": String(head.seq), "X-Engine-Prefix": head.prefix } : {};
      return new Response(body, { status, headers: { [SIGNATURE_HEADER]: signature, ...(pq === null ? {} : { [PQ_SIGNATURE_HEADER]: pq }), [TIME_HEADER]: String(timeMs), [SEQ_HEADER]: String(seq), [CHALLENGE_HEADER]: echoed, ...history } });
    });
  }

  signed(path: string, reply: () => SignedReply): void {
    // The node echoes the request's challenge, or 32 zero bytes when it sent none.
    this.routes.set(path, (challenge) => {
      const { status, body, signature, pqSignature, timeMs, seq, retryAfter } = reply();
      const echoed = challenge ?? "0".repeat(64);
      const headers: Record<string, string> = { [SIGNATURE_HEADER]: signature, [TIME_HEADER]: String(timeMs), [SEQ_HEADER]: String(seq), [CHALLENGE_HEADER]: echoed };
      if (pqSignature !== undefined && pqSignature !== null) headers[PQ_SIGNATURE_HEADER] = pqSignature;
      if (retryAfter !== undefined) headers["Retry-After"] = retryAfter;
      return new Response(body, { status, headers });
    });
  }
}

export class FakeSocket implements Socket {
  onopen: Socket["onopen"] = null;
  onmessage: Socket["onmessage"] = null;
  onclose: Socket["onclose"] = null;
  onerror: Socket["onerror"] = null;
  closed = false;
  /** The text frames the page sent, in order. */
  readonly sent: string[] = [];

  constructor(readonly url: string) {}

  close(): void {
    this.closed = true;
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    this.sent.push(String(data));
  }

  /** The connection opens, as the browser reports it. */
  open(): void {
    const handler = this.onopen as (() => void) | null;
    handler?.();
  }

  /** The connection closes or fails, as the browser reports it. */
  drop(event: "close" | "error"): void {
    const handler = (event === "close" ? this.onclose : this.onerror) as (() => void) | null;
    handler?.();
  }

  /** Delivers one text frame, as the browser would. */
  receive(data: string): void {
    // The page only reads `data`; a full MessageEvent adds nothing here.
    const handler = this.onmessage as ((event: { data: string }) => void) | null;
    handler?.({ data });
  }
}

/** Timers that run when the test advances the clock. */
export class FakeScheduler implements Scheduler {
  now = 0;
  private next = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  setTimeout(run: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, run });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** How many timers wait to run. */
  pending(): number {
    return this.timers.size;
  }

  /** Moves the clock forward, running each timer that falls due in order. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].run();
    }
    this.now = end;
  }
}

/** Lets pending promise callbacks run. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

/** A frame checker that accepts every frame and point, each confirmed as it arrives. */
export const acceptingFrames = (): FrameChecker => ({
  verify: (text) => ({ ok: true, msg: (JSON.parse(text) as { msg: string }).msg }), confirmPoint: () => ({ ok: true }), check: () => ({ ok: true }),
  waiting: () => false, history: () => null, free: () => {},
});

/**
 * A frame checker that takes every signature as valid and follows chain points as the verifier does: a frame carrying `pq`, or a bare
 * point, confirms itself and every frame before it, and the oldest unconfirmed frame waits for one at most `budgetMs` on the caller's clock.
 */
export function scriptedFrames(budgetMs = 7_000): FrameChecker {
  let failed: string | null = null;
  let waitingSince: number | null = null;
  const refuse = (reason: string) => ({ ok: false as const, reason: (failed = failed ?? reason) });
  const check = (nowMs: number) => (failed !== null ? refuse(failed) : waitingSince !== null && nowMs - waitingSince > budgetMs ? refuse("no chain point in time") : { ok: true as const });
  const confirm = () => { waitingSince = null; };
  return {
    verify: (text, nowMs) => {
      const checked = check(nowMs);
      if (!checked.ok) return checked;
      const frame = JSON.parse(text) as { msg: string; pq?: string };
      if (frame.pq !== undefined) confirm();
      else waitingSince = waitingSince ?? nowMs;
      return { ok: true, msg: frame.msg };
    },
    confirmPoint: (_text, nowMs) => { const checked = check(nowMs); if (checked.ok) confirm(); return checked; },
    check, waiting: () => waitingSince !== null, history: () => null, free: () => {},
  };
}

/** A verifier that accepts every answer, for tests of what the client does with an answer once it verifies. */
export const acceptAll: Verifier = {
  verifyAttestation: () => ({ ok: false, reason: "unused" }),
  verifyMockAttestation: () => ({ ok: true, enclave: { address: "0x0000000000000000000000000000000000000001", pqKeyId: MOCK_PQ_KEY_ID, pqPublicKey: MOCK_PQ_KEY, release: null, config: null } }),
  verifyResponse: (input) => ({ ok: true, response: { timeMs: Number(input.time) } }),
  // As the real verifier, it refuses an answer that does not carry the headers naming its history.
  verifyResponseV2: (input) => (input.epoch === null || input.turn === null || input.position === null || input.historySeq === null || input.prefix === null
    ? { ok: false, reason: "the answer names no history" }
    : { ok: true, response: { timeMs: Number(input.time) }, history: { head: { epoch: input.epoch, turn: input.turn, position: Number(input.position), seq: input.historySeq, prefix: input.prefix }, inner: `0x${"11".repeat(32)}` } }),
  openFrames: acceptingFrames,
};
