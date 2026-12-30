/** The dev scenario: the live client against a running dev node built from the engine's main, with a man in the middle between them. */

import { execFileSync } from "node:child_process";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MOCK_REFUSED } from "../../src/lib/engine/attestation";
import type { ClientEvent } from "../../src/lib/engine/client";
import { LiveEngineClient } from "../../src/lib/engine/live";
import { UNCONFIRMED } from "../../src/lib/engine/live-stream";
import { realVerifier } from "../../src/lib/engine/test-vectors";
import { SignatureError, UntrustedError } from "../../src/lib/engine/trust";
import type { Verifier } from "../../src/lib/engine/verifier";
import { startProxy, type Proxy } from "./tamper-proxy";

const NODE = process.env.ENGINE_NODE_URL ?? "";
const VAULT = "0x0000000000000000000000000000000000000000";

let proxy: Proxy;
let dev: Verifier;
let production: Verifier;
const clients: LiveEngineClient[] = [];
const unsubscribes: (() => void)[] = [];

beforeAll(async () => {
  if (NODE === "") throw new Error("ENGINE_NODE_URL names the dev node, such as https://127.0.0.1:8080");
  proxy = await startProxy(NODE);
  dev = await realVerifier(true);
  production = await realVerifier(false);
});
beforeEach(() => {
  Object.assign(proxy.tamper, { flipBodyByte: false, replay: false, dropFrame: null, pqHeader: null, pqFrames: null, stripVersion: false });
});
afterAll(async () => {
  for (const stop of unsubscribes) stop();
  await proxy.close();
});

function clientFor(origin: string, options: { production?: boolean; answerVersion?: 1 | 2 } = {}) {
  const client = new LiveEngineClient({
    origin, streamOrigin: origin.replace(/^http/, "ws"), chainId: 31337, vault: VAULT, heartbeatMs: 5_000, answerVersion: options.answerVersion ?? 1,
    loadVerifier: async () => (options.production ? production : dev), releases: [], acceptsMock: !options.production,
    fetch: (input, init) => fetch(input, init), openSocket: (url) => new WebSocket(url),
    scheduler: { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    monotonicMs: () => performance.now(), nowMs: () => Date.now(),
  });
  clients.push(client);
  return client;
}

/** Waits until `done` holds, or fails after `ms`. */
async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error("timed out waiting for the node");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const curl = (path: string): unknown => JSON.parse(execFileSync("curl", ["-sk", `${NODE}${path}`], { encoding: "utf8" }));

/**
 * The House read less what moves between two reads of an idle node: each market's mark follows the mock feed
 * every 200 ms, and the snapshot's `seq` and `snapshot_ms` follow the node's 5 s refresh. A read of each at a
 * different instant would differ by that alone, so the comparison holds what the client must pass on unchanged.
 */
function steady(house: unknown) {
  const without = (row: Record<string, unknown>, ...names: string[]) => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)));
  const { markets, ...rest } = without(house as Record<string, unknown>, "seq", "snapshot_ms");
  return { ...rest, markets: (markets as Record<string, unknown>[]).map((market) => without(market, "mark")) };
}

describe("reads", () => {
  it("equal curl of the same routes, directly and through the untouched proxy", async () => {
    for (const origin of [NODE, proxy.url]) {
      const client = clientFor(origin);
      expect(steady(await client.house())).toEqual(steady(curl("/v1/house")));
      const symbols = (rows: unknown) => (rows as { id: number; symbol: string; schedule: unknown }[]).map(({ id, symbol, schedule }) => ({ id, symbol, schedule }));
      expect(symbols(await client.markets())).toEqual(symbols(curl("/v1/markets")));
      await expect(client.attestation()).resolves.toEqual(curl("/v1/attestation"));
      await expect(client.verify()).resolves.toEqual({ kind: "mock" });
    }
  });

  it("are refused when the proxy flips one byte of a body", async () => {
    const client = clientFor(proxy.url);
    await client.house();
    proxy.tamper.flipBodyByte = true;
    await expect(client.house()).rejects.toBeInstanceOf(UntrustedError);
  });

  it("are refused when the proxy replays an older response to a new request", async () => {
    const client = clientFor(proxy.url);
    await client.house();
    proxy.tamper.replay = true;
    await expect(client.house()).rejects.toBeInstanceOf(SignatureError);
  });

  it("are refused when the proxy strips or alters the ML-DSA signature the attested identity requires", async () => {
    for (const pqHeader of ["strip", "alter"] as const) {
      const client = clientFor(proxy.url);
      await client.house();
      proxy.tamper.pqHeader = pqHeader;
      await expect(client.house(), pqHeader).rejects.toThrow(pqHeader === "strip" ? "no ML-DSA signature, which the attested identity requires" : "the ML-DSA signature is not the attested key's");
      proxy.tamper.pqHeader = null;
    }
  });

  it("refuse a mock attestation in a production build, with the message", async () => {
    await expect(clientFor(proxy.url, { production: true }).verify()).resolves.toEqual({ kind: "unverified", reason: MOCK_REFUSED });
  });
});

describe("the stream", () => {
  function follow(client: LiveEngineClient) {
    const seen = { messages: 0, feed: [] as string[], problems: [] as string[] };
    client.watch((event: ClientEvent) => {
      if (event.type === "feed") seen.feed.push(event.status);
      if (event.type === "problem") seen.problems.push(event.reason);
    });
    unsubscribes.push(client.subscribe(() => seen.messages++));
    return seen;
  }

  it("delivers verified messages through the untouched proxy and goes live", async () => {
    const seen = follow(clientFor(proxy.url));
    await until(() => seen.messages >= 5);
    expect(seen.feed).toContain("live");
    expect(seen.problems).toEqual([]);
  });

  it("confirms the frames it shows through the server's chain points", async () => {
    const client = clientFor(proxy.url);
    const seen = follow(client);
    await until(() => seen.messages >= 5 && client.confirmedOffset() !== null);
    expect(seen.problems).toEqual([]);
  });

  it("drops the connection when the proxy strips the chain points, once the oldest frame waits past the heartbeat interval and 2 s", async () => {
    proxy.tamper.pqFrames = "strip";
    const client = clientFor(proxy.url);
    const seen = follow(client);
    await until(() => seen.problems.length > 0);
    expect([seen.problems[0], client.confirmedOffset()]).toEqual([UNCONFIRMED, null]);
    expect(seen.feed).toContain("stale");
  });

  it("drops the connection at once when the proxy alters a chain point", async () => {
    proxy.tamper.pqFrames = "alter";
    const seen = follow(clientFor(proxy.url));
    await until(() => seen.problems.length > 0, 3_000);
    expect(seen.problems[0]).toBe(UNCONFIRMED);
  });

  it("drops the connection and goes stale when the proxy drops one frame", async () => {
    proxy.tamper.dropFrame = 2;
    const seen = follow(clientFor(proxy.url));
    await until(() => seen.problems.length > 0);
    expect(seen.problems[0]).toContain("out of order");
    expect(seen.feed).toContain("stale");
  });
});

describe("version 2 answers and frames", () => {
  it("verify under the attested identity, each naming a history at or before the log head it was answered at", async () => {
    const client = clientFor(proxy.url, { answerVersion: 2 });
    expect(steady(await client.house())).toEqual(steady(curl("/v1/house")));
    await client.markets();
    const answers = client.evidence.all().flatMap((evidence) => (evidence.source.kind === "answer" ? [{ source: evidence.source, history: evidence.history }] : []));
    expect(answers.length).toBeGreaterThanOrEqual(2);
    for (const { source, history } of answers) {
      expect(history.inner).toMatch(/^0x[0-9a-f]{64}$/);
      expect(Number(history.head.seq), source.pathAndQuery).toBeLessThanOrEqual(source.seq ?? -1);
    }
  });

  it("verify twenty stream frames at their arrivals, and a chain point confirms them", async () => {
    const client = clientFor(proxy.url, { answerVersion: 2 });
    const frames = () => client.evidence.all().filter((evidence) => evidence.source.kind === "frame").length;
    const problems: string[] = [];
    client.watch((event: ClientEvent) => { if (event.type === "problem") problems.push(event.reason); });
    unsubscribes.push(client.subscribe(() => {}));
    await until(() => frames() >= 20 && client.confirmedOffset() !== null, 60_000);
    expect(problems).toEqual([]);
  });

  it("are never read in version 1: an answer to a request that a relay stripped of its version header is refused", async () => {
    const client = clientFor(proxy.url, { answerVersion: 2 });
    await client.house();
    proxy.tamper.stripVersion = true;
    await expect(client.house()).rejects.toBeInstanceOf(SignatureError);
  });
});
