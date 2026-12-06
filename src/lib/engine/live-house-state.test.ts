/** Tests for the live client's read of `GET /v1/house/state` and the stream values folded beside it, and of the protocol version `GET /v1/benchmarks` states. */

import { describe, expect, it } from "vitest";

import { EngineError } from "./client";
import { LiveEngineClient } from "./live";
import { acceptAll, FakeNode, FakeScheduler, FakeSocket, settle } from "./test-kit";
import { VECTORS, vectorResponse } from "./test-vectors";

const conflict = vectorResponse("nonce conflict");
const ROOT = `0x${"ab".repeat(32)}`;
const STRESS = [{ size_spread_multiplier_bps: 10_000, min_spread_bps: 0 }, { size_spread_multiplier_bps: 20_000, min_spread_bps: 2, trigger: { move_bps: 150 } }];
const CURVE = [{ hold_ms: 10_000, fee_bps: 10_000 }, { hold_ms: 900_000, fee_bps: 1_000 }];
const WIRE_PARAMS = { seq: 12, profit_fee_bps: 1000, closeout_level_bps: 5000, house_total_cap_bps: 3000, house_total_cap_floor: "50000", stress_levels: STRESS, profit_fee_curve: CURVE };
const NOTICE = { spread_tiers: [{ up_to: "2000000", tenth_bps: 30 }, { up_to: null, tenth_bps: 60 }], effective_at: 1_700_000_000_000 };
const wireCheckpoint = (seq: number) => ({ offset: `${seq}:1`, type: "checkpoint", seq, root: ROOT, signature: "0x11", signer: "0x22", parent: "0x33", domain: "d", deferred_withdrawals: false });
const frame = (n: number, msg: object) => JSON.stringify({ v: 1, n, time: 1_000, msg: JSON.stringify(msg), sig: "0x00" });
const setParams = (seq: number, profitFeeBps: number) => ({
  offset: `${seq}:0`, type: "command", seq, ts: 1_000, events: [],
  cmd: { type: "admin", action: "set_params", profit_fee_bps: profitFeeBps, closeout_level_bps: 5000, house_total_cap_bps: 3000, house_total_cap_floor: "50000" },
});

/** A client over a node whose `/v1/house/state` answer the test sets, with the stream's socket in `sockets`. */
function house() {
  const node = new FakeNode();
  node.attestation(() => VECTORS.signer);
  const sockets: FakeSocket[] = [];
  const client = new LiveEngineClient({
    origin: "https://node.test", streamOrigin: "wss://node.test", chainId: 31337, vault: conflict.vault, heartbeatMs: 5_000,
    loadVerifier: async () => acceptAll, releases: [], acceptsMock: true, fetch: node.fetch,
    openSocket: (url) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; },
    scheduler: new FakeScheduler(), monotonicMs: () => 0, nowMs: () => 1_000, challenge: () => "ab".repeat(32),
  });
  const reply = (status: number, body: unknown) => node.signed("/v1/house/state", () => ({ status, body: JSON.stringify(body), signature: "0x00", timeMs: 1_000, seq: 9 }));
  /** Opens the stream and returns a sender of its signed frames. */
  const stream = async () => {
    client.subscribe(() => {});
    await settle();
    const socket = sockets[0];
    if (!socket) throw new Error("no stream socket");
    socket.open();
    await settle();
    let n = 0;
    return (msg: object) => socket.receive(frame(n++, msg));
  };
  return { node, client, reply, stream };
}

describe("reading the house state", () => {
  it("answers the parameters, the stress levels, the fee curve, the listing notices and the checkpoint in one read, with the floor as a fixed-point amount", async () => {
    const { node, client, reply } = house();
    reply(200, { seq: 946_000, params: WIRE_PARAMS, params_notice: null, listing_notices: { "1": NOTICE }, checkpoint: wireCheckpoint(945_999) });
    await expect(client.houseState()).resolves.toEqual({
      seq: 946_000,
      params: { profitFeeBps: 1000, closeoutLevelBps: 5000, totalCapBps: 3000, totalCapFloor: 50_000_000_000_000n, stressLevels: STRESS, profitFeeCurve: CURVE, seq: 12 },
      checkpoint: wireCheckpoint(945_999),
      listingNotices: { 1: NOTICE },
      governance: null,
    });
    expect(node.requests.filter((r) => r.path === "/v1/house/state")).toHaveLength(1);
  });

  it("passes the parameter votes the log holds through as the node signed them", async () => {
    const { client, reply } = house();
    const governance = {
      config: { vote: "0x00000000000000000000000000000000000000a1", restriction_ttl_ms: 86_400_000 },
      pending: [{ proposal: 4, command: { action: "set_stress_floor", market: null, level: 2 }, applies_at: 1_700_604_800_000 }],
      restrictions: { "5": { limit: { kind: "reduce_only", market: 2 }, command_hash: `0x${"ab".repeat(32)}`, expires_at: 1_700_086_400_000 } },
    };
    reply(200, { seq: 946_000, params: WIRE_PARAMS, checkpoint: null, governance });
    await expect(client.houseState()).resolves.toMatchObject({ seq: 946_000, governance });
  });

  it("answers an empty log with no parameters and no checkpoint", async () => {
    const { client, reply } = house();
    reply(200, { seq: null, params: null, checkpoint: null });
    await expect(client.houseState()).resolves.toEqual({ seq: null, params: null, checkpoint: null, listingNotices: {}, governance: null });
  });

  it("reads a floor the node left out as zero", async () => {
    const { client, reply } = house();
    const noFloor: Record<string, unknown> = { ...WIRE_PARAMS };
    delete noFloor["house_total_cap_floor"];
    reply(200, { seq: 20, params: noFloor, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { totalCapFloor: 0n, seq: 12 } });
  });

  it("keeps a null params seq, which a restore from an older snapshot leaves", async () => {
    const { client, reply } = house();
    reply(200, { seq: 20, params: { ...WIRE_PARAMS, seq: null }, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ seq: 20, params: { profitFeeBps: 1000, seq: null } });
  });

  it("answers null from a node that predates the route, and rejects any other failure", async () => {
    const { client, reply } = house();
    reply(404, { error: "not found" });
    await expect(client.houseState()).resolves.toBeNull();
    reply(500, { error: "node down" });
    await expect(client.houseState()).rejects.toBeInstanceOf(EngineError);
  });
});

describe("reading the protocol version", () => {
  it("reads the version the benchmarks read states, and none from a node that states none or predates the route", async () => {
    const { node, client } = house();
    const benchmarks = (status: number, body: unknown) => node.signed("/v1/benchmarks", () => ({ status, body: JSON.stringify(body), signature: "0x00", timeMs: 1_000, seq: 9 }));
    const state = { next_rollover: null, rollover: null, required: ["sofr"], history: { sofr: { "2026-11-18": "0.0431" } } };
    benchmarks(200, { ...state, protocol_version: "v79" });
    await expect(client.protocolVersion()).resolves.toBe(79);
    benchmarks(200, { ...state, protocol_version: "v78" });
    await expect(client.protocolVersion()).resolves.toBe(78);
    for (const stated of [{ protocol_version: "V79" }, { protocol_version: 79 }, {}]) {
      benchmarks(200, { ...state, ...stated });
      await expect(client.protocolVersion()).resolves.toBeNull();
    }
    benchmarks(404, { error: "not found" });
    await expect(client.protocolVersion()).resolves.toBeNull();
    benchmarks(500, { error: "node down" });
    await expect(client.protocolVersion()).rejects.toBeInstanceOf(EngineError);
  });
});

describe("the stream beside the read", () => {
  it("shows a checkpoint the stream carried after the read, and keeps the read's when the stream's is older", async () => {
    const { client, reply, stream } = house();
    reply(200, { seq: 100, params: WIRE_PARAMS, checkpoint: wireCheckpoint(100) });
    const send = await stream();
    send(wireCheckpoint(110));
    await expect(client.houseState()).resolves.toMatchObject({ checkpoint: { seq: 110 } }); // newer than the read's 100
    send(wireCheckpoint(90));
    await expect(client.houseState()).resolves.toMatchObject({ checkpoint: { seq: 110 } }); // older: never moves it back
    reply(200, { seq: 130, params: WIRE_PARAMS, checkpoint: wireCheckpoint(120) });
    await expect(client.houseState()).resolves.toMatchObject({ checkpoint: { seq: 120 } }); // a newer read replaces the stream's
  });

  it("shows a set_params the stream carried after the read, and keeps the read's when the stream's is older", async () => {
    const { client, reply, stream } = house();
    reply(200, { seq: 100, params: WIRE_PARAMS, checkpoint: null });
    const send = await stream();
    send(setParams(105, 1200));
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 1200, seq: 105 } });
    send(setParams(8, 900)); // older than both
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 1200, seq: 105 } });
    // A read at 100 predates the stream's value and does not replace it.
    reply(200, { seq: 104, params: { ...WIRE_PARAMS, profit_fee_bps: 1000 }, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 1200, seq: 105 } });
  });

  it("folds a stream set_params's stress levels and fee curve, which the trading pages read", async () => {
    const { client, reply, stream } = house();
    reply(200, { seq: 100, params: WIRE_PARAMS, checkpoint: null });
    const send = await stream();
    const raised = [{ hold_ms: 10_000, fee_bps: 10_000 }, { hold_ms: 1_200_000, fee_bps: 1_500 }];
    const levels = [STRESS[0], { size_spread_multiplier_bps: 30_000, min_spread_bps: 4 }];
    send({ ...setParams(106, 1500), cmd: { ...setParams(106, 1500).cmd, stress_levels: levels, profit_fee_curve: raised } });
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 1500, stressLevels: levels, profitFeeCurve: raised, seq: 106 } });
  });

  it("reads the volume tiers a read gives and a stream set_params carries, and none from a node that predates them", async () => {
    const { client, reply, stream } = house();
    const tiers = [{ threshold: "0", day_divisor: 1, best_price_share_bps: 2500, margin_floor_bps: 500, max_resting_orders: 25, requests_per_second: 2 }];
    reply(200, { seq: 100, params: WIRE_PARAMS, checkpoint: null });
    expect(await client.houseState()).toMatchObject({ params: expect.not.objectContaining({ volumeTiers: expect.anything() }) });
    reply(200, { seq: 101, params: { ...WIRE_PARAMS, volume_tiers: tiers }, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { volumeTiers: tiers } });
    const send = await stream();
    const raised = [{ ...tiers[0], threshold: "0", best_price_share_bps: 2000 }];
    send({ ...setParams(106, 1500), cmd: { ...setParams(106, 1500).cmd, volume_tiers: raised } });
    await expect(client.houseState()).resolves.toMatchObject({ params: { volumeTiers: raised, seq: 106 } });
  });

  it("takes parameters a protocol activation changed in place, at the same SetParams seq, from a read at a newer log head", async () => {
    const { client, reply } = house();
    reply(200, { seq: 100, params: { ...WIRE_PARAMS, profit_fee_curve: undefined }, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeCurve: [], seq: 12 } });
    // V55's activation installs the default curve over the parameters set at seq 12.
    reply(200, { seq: 140, params: WIRE_PARAMS, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeCurve: CURVE, seq: 12 } });
    // A read at an older head, racing the newer one, does not move the parameters back.
    reply(200, { seq: 120, params: { ...WIRE_PARAMS, profit_fee_curve: undefined }, checkpoint: null });
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeCurve: CURVE } });
  });

  it("compares a null params seq at the read's log head", async () => {
    const { client, reply, stream } = house();
    reply(200, { seq: 100, params: { ...WIRE_PARAMS, seq: null }, checkpoint: null });
    const send = await stream();
    await client.houseState();
    send(setParams(95, 700)); // at or before the head the read already covers
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 1000, seq: null } });
    send(setParams(101, 800)); // after it
    await expect(client.houseState()).resolves.toMatchObject({ params: { profitFeeBps: 800, seq: 101 } });
  });
});
