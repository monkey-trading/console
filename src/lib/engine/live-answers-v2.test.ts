/** Tests for the version 2 answers the console asks a server for when its deployment marks it as serving them, through the real verifier. */

import { describe, expect, it } from "vitest";

import { setup } from "./live-setup";
import { MOCK_PQ_KEY_ID } from "./test-kit";
import { VECTORS } from "./test-vectors";
import { SignatureError } from "./trust";
import type { FakeHead } from "./test-kit";

const HEAD: FakeHead = { epoch: 2, turn: 20_765, position: 1, seq: 1_300, prefix: `0x${"9a".repeat(32)}` };
const BODY = '{"cash":"1000.000000"}';

/** A client over a node that answers `/v1/house` in version 2 and names `HEAD`, which the deployment marks as serving version 2 unless `answerVersion` says otherwise. */
function node(answerVersion: 1 | 2 = 2) {
  const kit = setup({ answerVersion });
  kit.node.head = HEAD;
  kit.node.madeUp("/v1/house", 200, BODY, 1_302);
  return kit;
}

describe("a deployment that marks the server as serving version 2", () => {
  it("asks for version 2 on every request, and verifies the answer under the history it names", async () => {
    const { client, node: server } = node();
    expect(await client.house()).toEqual({ cash: "1000.000000" });
    // The attestation and its collateral are unsigned reads, which the attestation itself authenticates; every signed read asks.
    const asked = server.inits.flatMap((init, i) => (server.requests[i]?.path.startsWith("/v1/attestation") === true ? [] : [new Headers(init?.headers).get("X-Engine-Version")]));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((version) => version === "2")).toBe(true);
    // Every answer names this one history, so one is held, with the key that signed it and both signature halves.
    const [held, ...others] = client.evidence.all();
    expect(others).toEqual([]);
    expect(held).toMatchObject({
      source: { kind: "answer", method: "GET" },
      signer: { address: VECTORS.signer, pqKeyId: MOCK_PQ_KEY_ID },
      history: { head: { epoch: "2", turn: "20765", position: 1, seq: "1300", prefix: HEAD.prefix } },
    });
    expect(held?.signatures.ecdsa).toMatch(/^0x[0-9a-f]{130}$/);
    expect(held?.signatures.pq).toEqual(expect.any(String));
  });

  it("holds one answer for each distinct history, with the inner hash beside it", async () => {
    const { client, node: server } = node();
    await client.house();
    server.head = { ...HEAD, seq: 1_301 };
    await client.house();
    const held = client.evidence.all();
    expect(held.map((evidence) => evidence.history.head.seq)).toEqual(["1300", "1301"]);
    for (const evidence of held) expect(evidence.history.inner).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("holds the history of a signed refusal, which the console shows as a refusal", async () => {
    const { client, node: server } = node();
    await client.house();
    server.head = { ...HEAD, seq: 1_400 };
    server.madeUp("/v1/house", 403, '{"error":"no"}', 1_402);
    await expect(client.house()).rejects.toMatchObject({ status: 403 });
    expect(client.evidence.all().filter((e) => e.history.head.seq === "1400").map((e) => e.source)).toEqual([{ kind: "answer", method: "GET", pathAndQuery: "/v1/house", seq: 1_402 }]);
  });

  it("holds the history of an answer that verified and that the console then refuses for the device's clock", async () => {
    const kit = setup({ answerVersion: 2, nowMs: 5_000_000_000_000 });
    kit.node.head = HEAD;
    kit.node.madeUp("/v1/house", 200, BODY, 1_302);
    await expect(kit.client.house()).rejects.toThrow();
    expect(kit.client.evidence.all().length).toBeGreaterThan(0);
  });

  it("never reads the server in version 1: an answer whose version header was stripped in transit is refused", async () => {
    const { client, node: server } = node();
    await client.house();
    server.head = null; // a relay removed the request header, and the server answered in version 1
    await expect(client.house()).rejects.toBeInstanceOf(SignatureError);
  });

  it("refuses an answer naming another history than the one its signature covers", async () => {
    const { client, node: server } = node();
    await client.house();
    const answer = server.routes.get("/v1/house");
    server.routes.set("/v1/house", async (challenge, headers) => {
      const reply = await answer?.(challenge, headers);
      const forged = new Headers(reply?.headers);
      forged.set("X-Engine-Prefix", `0x${"00".repeat(32)}`);
      return new Response(await reply?.text(), { status: reply?.status ?? 500, headers: forged });
    });
    await expect(client.house()).rejects.toBeInstanceOf(SignatureError);
  });
});

describe("a deployment that does not mark the server", () => {
  it("asks for no version, reads version 1 and holds no history, whatever the server could name", async () => {
    const { client, node: server } = node(1);
    expect(await client.house()).toEqual({ cash: "1000.000000" });
    expect(server.inits.every((init) => new Headers(init?.headers).get("X-Engine-Version") === null)).toBe(true);
    expect(client.evidence.all()).toEqual([]);
  });
});
