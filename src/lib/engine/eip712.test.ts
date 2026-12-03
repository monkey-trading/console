import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import vectors from "./eip712-vectors.json";
import { multiTypedData, cancelAllTypedData, cancelTypedData, closeAllTypedData, eligibilityTypedData, ocoTypedData, orderTypedData, positionLevelsTypedData, redeemNotesTypedData, registerSessionKeyTypedData, requestDomain, reissueTypedData, revokeSessionKeyTypedData, subscribeNotesTypedData, withdrawalTypedData, type TypedRequest } from "./eip712";
import type { MultiOrderRequest } from "./multi-types";
import type { CloseAllRequest, EligibilityClass, OcoRequest, OrderRequest, PositionLevelsRequest } from "./types";
import { openSubAccountTypedData, transferTypedData } from "./eip712-sub-accounts";

// The vectors are the engine's own fixtures: typed data a wallet signs, and the signature
// `cast wallet sign --data` (or the engine's signer) made with Anvil's public account 0.
const key = vectors.private_key as `0x${string}`;
const signer = privateKeyToAccount(key);
const domain = requestDomain(vectors.chain_id, vectors.vault);

/** The typed data as JSON writes it, with every integer as its decimal text (a nested list's included), for comparing with the vectors. */
function canonical(data: { types: object; primaryType: string; domain: object; message: object }) {
  const text = (value: unknown): unknown =>
    typeof value === "bigint" || typeof value === "number" ? String(value) : Array.isArray(value) ? value.map(text) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, text(v)])) : value;
  const types = Object.fromEntries(Object.entries(data.types).filter(([name]) => name !== "EIP712Domain"));
  return { types, primaryType: data.primaryType, domain: data.domain, message: text(data.message) };
}

function fromVector(request: (typeof vectors.requests)[number]): TypedRequest {
  const terms = { nonce: request.nonce, expiresAt: request.expires_at };
  const body = request.body as Record<string, unknown>;
  switch (request.kind) {
    // The vector bodies are the API's own request bodies.
    case "order": return orderTypedData(domain, body as unknown as OrderRequest, terms);
    case "cancel": return cancelTypedData(domain, { account: String(body.account), order_id: Number(body.order_id) }, terms);
    case "cancel_all": return cancelAllTypedData(domain, { account: String(body.account) }, terms);
    // The body is the API's own: `quoted` is a wire decimal, signed as its raw int128.
    case "close_all": return closeAllTypedData(domain, body as unknown as Omit<CloseAllRequest, "auth">, terms);
    case "withdrawal": return withdrawalTypedData(domain, String(body.account), String(body.amount), terms);
    case "register_session_key": return registerSessionKeyTypedData(domain, String(body.account), String(body.session_key), Number(body.expires_at), terms);
    case "revoke_session_key": return revokeSessionKeyTypedData(domain, String(body.account), String(body.session_key), terms);
    case "notes_subscription": return subscribeNotesTypedData(domain, String(body.account), String(body.amount), terms);
    case "notes_redemption": return redeemNotesTypedData(domain, String(body.account), String(body.amount), body.whole === true, terms);
    case "multi_order": return multiTypedData(domain, body as unknown as MultiOrderRequest, terms);
    case "oco": return ocoTypedData(domain, body as unknown as OcoRequest, terms);
    case "position_levels": return positionLevelsTypedData(domain, body as unknown as PositionLevelsRequest, terms);
    case "open_sub_account": return openSubAccountTypedData(domain, String(body.account), Number(body.index), terms);
    case "transfer": return transferTypedData(domain, String(body.account), String(body.to), String(body.amount), terms);
    default: throw new Error(`unknown vector kind ${request.kind}`);
  }
}

// The typed data is viem's shape: domain, types, primaryType and message.
const sign = (data: TypedRequest) => signer.signTypedData(data as unknown as Parameters<typeof signer.signTypedData>[0]);

describe("client request typed data", () => {
  it.each(vectors.requests.map((r) => [`${r.kind} nonce ${r.nonce}`, r] as const))("matches the engine's %s field for field and signs to its signature", async (_, request) => {
    const data = fromVector(request);
    expect(canonical(data)).toEqual(canonical(request.typed_data));
    expect(await sign(data)).toBe(request.signature);
  });

  it.each(vectors.declarations.map((d) => [d.body.class, d] as const))("matches the engine's %s declaration and signs to its signature", async (_, declaration) => {
    const { account, auth } = declaration.body;
    const data = eligibilityTypedData(domain, account, declaration.body.class as EligibilityClass, { nonce: auth.nonce, expiresAt: auth.expires_at });
    expect(canonical(data)).toEqual(canonical(declaration.typed_data));
    expect(await sign(data)).toBe(auth.signature);
  });

  it("binds the chain and the vault: the same order under another domain recovers another signer", async () => {
    const request = vectors.requests[0];
    if (!request) throw new Error("no order vector");
    const data = fromVector(request);
    for (const other of [requestDomain(1, vectors.vault), requestDomain(vectors.chain_id, "0x00000000000000000000000000000000000000aa")]) {
      // The typed data is viem's shape: domain, types, primaryType and message.
      const recovered = await recoverTypedDataAddress({ ...(data as unknown as Parameters<typeof recoverTypedDataAddress>[0]), domain: other, signature: request.signature as `0x${string}` });
      expect(recovered.toLowerCase()).not.toBe(vectors.account);
    }
  });

  it("signs an order that takes the market's slippage bound with hasMaxSlippage false", () => {
    const order = { account: vectors.account, client_id: 3, market: 1, side: "buy", qty: "1", kind: { kind: "market", quoted: "100" } } as const;
    expect(orderTypedData(domain, order, { nonce: 1, expiresAt: 2 }).message).toMatchObject({ hasMaxSlippage: false, maxSlippageBps: 0n, price: 100_000_000_000n, reduceOnly: false });
  });

  it("signs a close entry's wire decimal as its raw int128: 3000 is 3000000000000", () => {
    const close = { account: vectors.account, closes: [{ market: 2, quoted: "3000" }, { market: 1, quoted: "0.5" }] };
    const withBound = closeAllTypedData(domain, { ...close, max_slippage_bps: 25 }, { nonce: 1, expiresAt: 2 });
    expect(withBound.message).toMatchObject({ closes: [{ market: 2, quoted: 3_000_000_000_000n }, { market: 1, quoted: 500_000_000n }], hasMaxSlippage: true, maxSlippageBps: 25n });
  });

  it("signs an omitted slippage bound as hasMaxSlippage false and 0", () => {
    const data = closeAllTypedData(domain, { account: vectors.account, closes: [{ market: 1, quoted: "100" }] }, { nonce: 1, expiresAt: 2 });
    expect(data.message).toMatchObject({ hasMaxSlippage: false, maxSlippageBps: 0n });
  });

  it("signs the closes in the order given: the same two entries swapped recover another signer", async () => {
    const request = vectors.requests.find((r) => r.kind === "close_all");
    if (!request) throw new Error("no close_all vector");
    const body = request.body as unknown as CloseAllRequest;
    const swapped = closeAllTypedData(domain, { ...body, closes: [...body.closes].reverse() }, { nonce: request.nonce, expiresAt: request.expires_at });
    const recovered = await recoverTypedDataAddress({ ...(swapped as unknown as Parameters<typeof recoverTypedDataAddress>[0]), signature: request.signature as `0x${string}` });
    expect(recovered.toLowerCase()).not.toBe(vectors.account);
  });

  it("holds the engine's vector for a pair of linked orders, with its two legs nested in the one request, which the replay above signs", () => {
    const pair = vectors.requests.find((r) => r.kind === "oco");
    expect(pair?.typed_data.primaryType).toBe("OcoRequest");
    expect(Object.keys(pair?.typed_data.types ?? {})).toEqual(expect.arrayContaining(["OcoRequest", "OcoLeg"]));
  });

  it("signs the legs of a pair in the order given: the same two legs swapped recover another signer", async () => {
    const request = vectors.requests.find((r) => r.kind === "oco");
    if (!request) throw new Error("no oco vector");
    const body = request.body as unknown as OcoRequest;
    const swapped = ocoTypedData(domain, { ...body, legs: [body.legs[1], body.legs[0]] }, { nonce: request.nonce, expiresAt: request.expires_at });
    const recovered = await recoverTypedDataAddress({ ...(swapped as unknown as Parameters<typeof recoverTypedDataAddress>[0]), signature: request.signature as `0x${string}` });
    expect(recovered.toLowerCase()).not.toBe(vectors.account);
  });

  it("signs a leg's trigger price as its raw int128, its kind by name, and a leg that names no reduce-only as false", () => {
    const leg = { client_id: 5, market: 2, side: "buy", qty: "0.5", kind: { kind: "stop", price: "3000.25" } } as const;
    const data = ocoTypedData(domain, { account: vectors.account, legs: [leg, { ...leg, client_id: 6, side: "sell", kind: { kind: "stop", price: "2900" }, reduce_only: true }] }, { nonce: 1, expiresAt: 2 });
    expect(data.message.legs).toEqual([
      { clientId: 5n, market: 2, side: "buy", qty: 500_000_000n, kind: "stop", price: 3_000_250_000_000n, reduceOnly: false },
      { clientId: 6n, market: 2, side: "sell", qty: 500_000_000n, kind: "stop", price: 2_900_000_000_000n, reduceOnly: true },
    ]);
  });

  it("replays the engine's vectors for both level structs", () => {
    expect(vectors.requests.map((r) => r.typed_data.primaryType)).toEqual(expect.arrayContaining(["OrderWithLevels", "SetPositionLevels"]));
  });

  it("signs an order naming one level as OrderWithLevels, the other not named and 0, and one naming none as OrderRequest", () => {
    const order = { account: vectors.account, client_id: 3, market: 1, side: "buy", qty: "1", kind: { kind: "limit", price: "100" } } as const;
    const data = orderTypedData(domain, { ...order, stop_loss: "97.5" }, { nonce: 1, expiresAt: 2 });
    expect(data.primaryType).toBe("OrderWithLevels");
    expect(data.message).toMatchObject({ hasTakeProfit: false, takeProfit: 0n, hasStopLoss: true, stopLoss: 97_500_000_000n });
    expect(orderTypedData(domain, order, { nonce: 1, expiresAt: 2 }).primaryType).toBe("OrderRequest");
  });

  it("signs a levels request that names neither, which removes both, with both flags false", () => {
    const data = positionLevelsTypedData(domain, { account: vectors.account, market: 2 }, { nonce: 4, expiresAt: 5 });
    expect(data).toEqual({
      domain, primaryType: "SetPositionLevels", types: { SetPositionLevels: expect.any(Array) },
      message: { account: vectors.account, nonce: 4n, expiresAt: 5n, market: 2, hasTakeProfit: false, takeProfit: 0n, hasStopLoss: false, stopLoss: 0n },
    });
  });

  it("builds the reissue request the node checks: account, payout nonce and the replaced expiry", () => {
    expect(reissueTypedData(domain, vectors.account, 7, 1_792_627_200)).toEqual({
      domain, primaryType: "ReissueRequest",
      types: { ReissueRequest: [{ name: "account", type: "address" }, { name: "payoutNonce", type: "uint64" }, { name: "replacesExpiresAt", type: "uint64" }] },
      message: { account: vectors.account, payoutNonce: 7n, replacesExpiresAt: 1_792_627_200n },
    });
  });

  it("refuses a vault that is not an address", () => {
    expect(() => requestDomain(1, "0x1234")).toThrow("not a 20-byte 0x address: 0x1234");
  });
});

describe("senior notes typed data", () => {
  it("signs a redemption's whole flag, so the same amount signed as a part is another request", () => {
    const part = redeemNotesTypedData(domain, vectors.account, "100", false, { nonce: 1, expiresAt: 2 });
    const whole = redeemNotesTypedData(domain, vectors.account, "100", true, { nonce: 1, expiresAt: 2 });
    expect(part.message).toMatchObject({ amount: 100_000_000_000n, whole: false });
    expect(whole.message).toMatchObject({ amount: 100_000_000_000n, whole: true });
  });

  it("signs a subscription's amount as its raw int128 with no whole flag", () => {
    const data = subscribeNotesTypedData(domain, vectors.account, "25000", { nonce: 1, expiresAt: 2 });
    expect(data.message).toEqual({ account: vectors.account, nonce: 1n, expiresAt: 2n, amount: 25_000_000_000_000n });
  });
});
