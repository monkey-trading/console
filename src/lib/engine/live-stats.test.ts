/** Tests for the live client's dashboard reads: the exact routes and query parameters it asks the node for, and the refusals it surfaces. */

import { describe, expect, it } from "vitest";

import { EngineError } from "./client";
import { LiveEngineClient } from "./live";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, OPERATOR_CLAIM } from "./test-kit";
import type { Verifier } from "./verifier";
import { VECTORS, vectorResponse } from "./test-vectors";

function client(verifier: Verifier = acceptAll) {
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const live = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: vectorResponse("markets").vault, heartbeatMs: 5_000,
    loadVerifier: async () => verifier, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => new FakeSocket(url), scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => 1, challenge: () => "ab".repeat(32),
  });
  const reply = (path: string, status: number, body: object) => node.signed(path, () => ({ status, body: JSON.stringify(body), signature: "0x", timeMs: 1, seq: 1 }));
  return { node, live, reply };
}

describe("the live client's dashboard reads", () => {
  it("asks for a house-wide series without a market, and a per-market series with one", async () => {
    const { node, live, reply } = client();
    reply("/v1/stats/series?metric=nav&resolution=1m&from_ms=100&to_ms=200&limit=50", 200, { entries: [], next: null });
    reply("/v1/stats/series?metric=long&resolution=1h&from_ms=100&to_ms=200&limit=50&market=2", 200, { entries: [], next: null });
    await live.stats.series({ metric: "nav", market: null, resolution: "1m", fromMs: 100, toMs: 200, limit: 50 });
    await live.stats.series({ metric: "long", market: 2, resolution: "1h", fromMs: 100, toMs: 200, limit: 50 });
    expect(node.requests.map((r) => r.path).filter((path) => path.startsWith("/v1/stats"))).toEqual([
      "/v1/stats/series?metric=nav&resolution=1m&from_ms=100&to_ms=200&limit=50",
      "/v1/stats/series?metric=long&resolution=1h&from_ms=100&to_ms=200&limit=50&market=2",
    ]);
  });

  it("asks for a market's positions and for the MONKEY totals", async () => {
    const { node, live, reply } = client();
    reply("/v1/house/positions?market=3", 200, { market: 3 });
    reply("/v1/monkey", 200, { seq: 1 });
    await expect(live.stats.positions(3)).resolves.toMatchObject({ market: 3 });
    await expect(live.stats.monkey()).resolves.toMatchObject({ seq: 1 });
    expect(node.requests.map((r) => r.path).filter((path) => !path.includes("attestation") && path !== OPERATOR_CLAIM)).toEqual(["/v1/house/positions?market=3", "/v1/monkey"]);
  });

  it("derives the ledger's emission schedule from the one /v1/monkey read, and reads null from a node without the route", async () => {
    const { node, live, reply } = client();
    reply("/v1/monkey", 200, { emissions: { start_ms: 5, period_ms: 600_000, period: 3 } });
    await expect(live.emissionSchedule()).resolves.toEqual({ startMs: 5, periodMs: 600_000, period: 3 });
    expect(node.requests.filter((r) => r.path === "/v1/monkey")).toHaveLength(1);
    reply("/v1/monkey", 404, { error: "not found" });
    await expect(live.emissionSchedule()).resolves.toBeNull();
  });

  it("surfaces a signed 503 before the first scan, and a node without the route, as engine errors the page can tell apart", async () => {
    const { live, reply } = client();
    reply("/v1/house/positions?market=1", 503, { error: "no position snapshot yet" });
    await expect(live.stats.positions(1)).rejects.toMatchObject({ status: 503 });
    reply("/v1/monkey", 404, { error: "not found" });
    await expect(live.stats.monkey()).rejects.toMatchObject({ status: 404 });
    await expect(live.stats.monkey()).rejects.toBeInstanceOf(EngineError);
  });

  it("asks for the MONKEY activity page and the MONKEY series with the queries the node reads", async () => {
    const { node, live, reply } = client();
    reply("/v1/monkey/activity?limit=25&before=77", 200, { entries: [], next: null });
    reply("/v1/stats/series?metric=total_staked&resolution=1h&from_ms=5&to_ms=9&limit=100", 200, { metric: "total_staked", entries: [] });
    await expect(live.stats.activity({ limit: 25, before: "77" })).resolves.toMatchObject({ entries: [] });
    await expect(live.stats.series({ metric: "total_staked", market: null, resolution: "1h", fromMs: 5, toMs: 9, limit: 100 })).resolves.toMatchObject({ metric: "total_staked" });
    expect(node.requests.map((r) => r.path).filter((path) => path.startsWith("/v1/monkey") || path.startsWith("/v1/stats"))).toEqual([
      "/v1/monkey/activity?limit=25&before=77",
      "/v1/stats/series?metric=total_staked&resolution=1h&from_ms=5&to_ms=9&limit=100",
    ]);
  });

  it("answers a missing distribution proof as none, and any other refusal as an error", async () => {
    const { live, reply } = client();
    reply("/v1/accounts/0x00a1/distributions", 404, { error: "not found" });
    reply("/v1/accounts/0x00b2/distributions", 503, { error: "busy" });
    await expect(live.stats.distributions("0x00a1")).resolves.toBeNull();
    await expect(live.stats.distributions("0x00b2")).rejects.toBeInstanceOf(EngineError);
  });

  it("reads an account's financing at a command, a command whose charges the server does not hold as none, and any other refusal as an error", async () => {
    const { live, reply } = client();
    const view = { seq: 42, rollovers: [{ event: "42:7", at: 1_000, root: `0x${"ab".repeat(32)}`, proof: null }] };
    reply("/v1/accounts/0x00a1/financing/42", 200, view);
    reply("/v1/accounts/0x00a1/financing/43", 404, { error: "not found" });
    reply("/v1/accounts/0x00a1/financing/44", 503, { error: "busy" });
    await expect(live.stats.financing("0x00a1", 42)).resolves.toEqual(view);
    await expect(live.stats.financing("0x00a1", 43)).resolves.toBeNull();
    await expect(live.stats.financing("0x00a1", 44)).rejects.toBeInstanceOf(EngineError);
  });

  it("reads a waiting or held deposit under its reference, a reference the server holds nothing under as none, and any other refusal as an error", async () => {
    const { live, reply } = client();
    const deposit = { account: "0x00a1", payer: "0x00a1", amount: "250", chain_ref: "0xabc:1" };
    reply("/v1/access/pending/0xabc%3A1", 200, deposit);
    reply("/v1/access/holds/0xabc%3A1", 200, { deposit, reason: "payer_sanctioned" });
    reply("/v1/access/pending/0xdef%3A0", 404, { error: "not found" });
    reply("/v1/access/holds/0xdef%3A0", 503, { error: "busy" });
    await expect(live.stats.pendingDeposit("0xabc:1")).resolves.toEqual(deposit);
    await expect(live.stats.heldDeposit("0xabc:1")).resolves.toEqual({ deposit, reason: "payer_sanctioned" });
    await expect(live.stats.pendingDeposit("0xdef:0")).resolves.toBeNull();
    await expect(live.stats.heldDeposit("0xdef:0")).rejects.toBeInstanceOf(EngineError);
  });

  it("asks for the operator list and the closed epochs, older pages by the epoch before which they end", async () => {
    const { node, live, reply } = client();
    reply("/v1/operators", 200, { block: { number: 7, hash: "0x", time_ms: 1 }, candidates: [] });
    reply("/v1/monkey/distributions?limit=20", 200, { epochs: [], next: 5 });
    reply("/v1/monkey/distributions?limit=20&before=5", 200, { epochs: [], next: null });
    await expect(live.stats.operators()).resolves.toMatchObject({ block: { number: 7 } });
    await expect(live.stats.distributionEpochs({ limit: 20 })).resolves.toMatchObject({ next: 5 });
    await expect(live.stats.distributionEpochs({ limit: 20, before: 5 })).resolves.toMatchObject({ next: null });
    expect(node.requests.map((r) => r.path).filter((path) => path.startsWith("/v1/operators") || path.startsWith("/v1/monkey/distributions"))).toEqual([
      "/v1/operators", "/v1/monkey/distributions?limit=20", "/v1/monkey/distributions?limit=20&before=5",
    ]);
  });

  it("surfaces a node without the lens, and one that has not read the list yet, as engine errors the page can tell apart", async () => {
    const { live, reply } = client();
    reply("/v1/operators", 404, { error: "not found" });
    await expect(live.stats.operators()).rejects.toMatchObject({ status: 404 });
    const second = client();
    second.reply("/v1/operators", 503, { error: "the operator list has not been read yet" });
    await expect(second.live.stats.operators()).rejects.toMatchObject({ status: 503 });
  });

  it("refuses an operator list or an epoch page whose signature does not verify, as it refuses any signed answer", async () => {
    const { live, reply } = client({ ...acceptAll, verifyResponse: () => ({ ok: false, reason: "the signature does not recover to the attested signer" }) });
    reply("/v1/operators", 200, { candidates: [] });
    reply("/v1/monkey/distributions?limit=20", 200, { epochs: [] });
    const said = "The server's response failed verification: the signature does not recover to the attested signer.";
    await expect(live.stats.operators()).rejects.toThrow(said);
    await expect(live.stats.distributionEpochs({ limit: 20 })).rejects.toThrow(said);
  });
});
