/** Tests for the session-key login: the one wallet signature setup asks for, the silent trading it enables, and the revocation at disconnect. */

import { describe, expect, it } from "vitest";

import { EngineError } from "../engine/client";
import vectors from "../engine/eip712-vectors.json";
import { cancelTypedData, eligibilityTypedData, registerSessionKeyTypedData, requestDomain, revokeSessionKeyTypedData, withdrawalTypedData } from "../engine/eip712";
import { SESSION_KEY_TTL_MS } from "../engine/session-key";
import type { CancelRequest, EligibilityRequest, SessionKeyRequest, SessionKeyRevocationRequest, WithdrawalRequest } from "../engine/types";
import { ACCOUNT } from "../engine/wallet-kit";
import { fixedFromInt, fixedFromWire } from "../fixed";
import { attestEligibility, cancelOrder, disconnectWallet, placeOrder, REQUEST_TTL_MS, walletSessionEnded, withdraw } from "./actions";
import { connected, keyed, NODE_TIME, signerOf, VAULT, ActionClient } from "./live-kit";

import { liveSessionKey, loginSession } from "./session";
import { settle } from "../engine/test-kit";

const DOMAIN = requestDomain(vectors.chain_id, VAULT);
/** The request expiry the tests' canned node time gives every signed request. */
const REQUEST_TTL = REQUEST_TTL_MS;

/** The registration request a client recorded, and the key address it named. */
function registrationOf(client: { posted: { route: string; body: unknown }[] }): SessionKeyRequest {
  const posted = client.posted.find((p) => p.route === "session_key");
  if (!posted) throw new Error("no session-key registration posted");
  return posted.body as SessionKeyRequest;
}

describe("the session-key login", () => {
  it("generates a key, asks the wallet for the one registration signature, and keeps the key out of the snapshot", async () => {
    const { client, provider, store } = await connected();
    expect(liveSessionKey(store)).toBeNull();
    expect(await loginSession(store, "setup")).toBe(true);
    const request = registrationOf(client);
    const key = store.sessionKey;
    if (key === null) throw new Error("no session key after login");
    expect(request).toMatchObject({ account: ACCOUNT, session_key: key.address, expires_at: NODE_TIME + SESSION_KEY_TTL_MS, auth: { nonce: 4, expires_at: NODE_TIME + REQUEST_TTL } });
    const typed = registerSessionKeyTypedData(DOMAIN, request.account, request.session_key, request.expires_at, { nonce: request.auth.nonce, expiresAt: request.auth.expires_at });
    expect(await signerOf(typed, request.auth.signature)).toBe(ACCOUNT);
    // Exactly one wallet signature, and the keypair sits on the store — never the snapshot.
    expect(provider.calls.filter((c) => c.method === "eth_signTypedData_v4")).toHaveLength(1);
    expect(Object.values(store.getSnapshot()).some((value) => value === key)).toBe(false);
    expect(liveSessionKey(store)).toBe(key);
  });

  it("treats the key as dead once its registration expires by the node's clock", async () => {
    const { client, store } = await connected();
    await loginSession(store, "setup");
    store.patch({ now: NODE_TIME + SESSION_KEY_TTL_MS });
    expect(liveSessionKey(store)).not.toBeNull(); // a clock no chain point has confirmed ends no key
    client.confirmedTs = NODE_TIME + SESSION_KEY_TTL_MS;
    expect(liveSessionKey(store)).toBeNull();
  });

  it("shows the node's refusal when the registration is refused, and keeps no key", async () => {
    const { client, store } = await connected();
    client.answer = () => ({ seq: 1, events: [{ type: "session_key_rejected", account: ACCOUNT, session_key: "0x0000000000000000000000000000000000000abc", reason: { kind: "session_key_unsupported" } }] });
    expect(await loginSession(store, "wallet")).toBe(false);
    expect(liveSessionKey(store)).toBeNull(); // the candidate stays for the connection's next attempt; nothing is authorized
    expect(store.getSnapshot().notices.wallet).toMatchObject({ tone: "error", text: "This server does not support session keys yet." });
  });

  it("says why a node refuses a registration before the log, and keeps no key", async () => {
    const { client, store } = await connected();
    client.answer = () => { throw new EngineError(403, "a never-credited account must declare first"); };
    expect(await loginSession(store, "wallet")).toBe(false);
    expect(liveSessionKey(store)).toBeNull();
    expect(store.getSnapshot().notices.wallet).toMatchObject({ tone: "error", text: "a never-credited account must declare first" });
  });

  it("tells the user when they decline the login signature, and keeps no key", async () => {
    const { store } = await connected({ fail: { eth_signTypedData_v4: { code: 4001, message: "User rejected" } } });
    expect(await loginSession(store, "wallet")).toBe(false);
    expect(liveSessionKey(store)).toBeNull();
    expect(store.getSnapshot().notices.wallet).toMatchObject({ tone: "error", text: "You declined to sign in your wallet." });
  });

  it("revokes the key with one wallet signature at disconnect, then ends the wallet's session", async () => {
    const { client, provider, store, wallet } = await connected();
    let ended = 0;
    wallet.disconnect = async () => void (ended += 1);
    await loginSession(store, "setup");
    const key = store.sessionKey;
    if (key === null) throw new Error("no session key after login");
    disconnectWallet(store);
    await settle();
    expect(store.sessionKey).toBeNull();
    expect(ended).toBe(1);
    const posted = client.posted.find((p) => p.route === "session_key_revoke");
    if (!posted) throw new Error("no revocation posted");
    const revocation = posted.body as SessionKeyRevocationRequest;
    expect(revocation).toMatchObject({ account: ACCOUNT, session_key: key.address });
    const typed = revokeSessionKeyTypedData(DOMAIN, revocation.account, revocation.session_key, { nonce: revocation.auth.nonce, expiresAt: revocation.auth.expires_at });
    expect(await signerOf(typed, revocation.auth.signature)).toBe(ACCOUNT);
    expect(provider.calls.filter((c) => c.method === "eth_signTypedData_v4")).toHaveLength(2);
    expect(store.getSnapshot().notices.wallet).toBeUndefined();
  });

  it("skips the revocation prompt when the wallet app already ended the session", async () => {
    const { client, store } = await connected();
    store.liveWallet = { address: ACCOUNT, label: "WalletConnect", sign: async () => "0x", deposit: async () => "0x0", claim: async () => "0x0" };
    await loginSession(store, "setup");
    expect(liveSessionKey(store)).not.toBeNull(); // the login signed once
    walletSessionEnded(store, "topic-1"); // as the WalletConnect-ended path does
    await settle();
    expect(client.posted.some((p) => p.route === "session_key_revoke")).toBe(false);
    expect(store.sessionKey).toBeNull();
  });

  it("revokes best effort: a declined revocation still disconnects, and says the key expires on its own", async () => {
    const { client, store, wallet } = await connected();
    let ended = 0;
    wallet.disconnect = async () => void (ended += 1);
    await loginSession(store, "setup");
    // The wallet now declines: only the revocation's signature is left to ask for.
    wallet.sign = async () => { throw new Error("You declined to sign in your wallet."); };
    disconnectWallet(store);
    await settle();
    expect(ended).toBe(1);
    expect(client.posted.some((p) => p.route === "session_key_revoke")).toBe(false);
    expect(store.getSnapshot().notices.wallet).toMatchObject({ text: "The trading session for this browser was not revoked, but it will expire automatically." });
  });

  it("reuses one candidate key across a connection's failed login attempts, as the client contract settles", async () => {
    const { client, store } = await connected();
    client.answer = () => { throw new EngineError(0, "The server did not respond."); };
    expect(await loginSession(store, "setup")).toBe(false);
    const candidate = store.sessionKey?.address;
    if (candidate === undefined) throw new Error("no candidate kept");
    client.answer = () => ({ seq: 1, events: [{ type: "session_key_rejected", account: ACCOUNT, session_key: candidate, reason: { kind: "session_key_unsupported" } }] });
    expect(await loginSession(store, "setup")).toBe(false);
    expect(store.sessionKey?.address).toBe(candidate); // the same key, re-registered: never counts again
  });

  it("installs and registers nothing when the wallet disconnects while the login prompt waits", async () => {
    const { client, store, wallet } = await connected();
    let proceed!: () => void;
    wallet.sign = () => new Promise<string>((resolve) => { proceed = () => resolve("0x" + "11".repeat(65)); });
    const loggingIn = loginSession(store, "setup");
    await settle();
    disconnectWallet(store); // the user leaves while the wallet decides
    proceed(); // ...and approves anyway
    expect(await loggingIn).toBe(false);
    expect(liveSessionKey(store)).toBeNull(); // approved after the disconnect: nothing goes to the node, and nothing installs here
    expect(store.getSnapshot().sessionExpiresAt).toBe(0);
    expect(client.posted.some((p) => p.route === "session_key")).toBe(false);
  });

  it("re-signs a declaration with the nonce a 409 names, and only once", async () => {
    const { client, provider, store } = await connected();
    let taken = false;
    client.answer = (posted) => {
      if (posted.route === "eligibility" && !taken) {
        taken = true;
        throw new EngineError(409, "invalid nonce", { kind: "invalid_nonce", expected: 9 });
      }
      return new ActionClient().answer(posted);
    };
    await attestEligibility(store, "eligible_client");
    const declarations = client.posted.filter((p) => p.route === "eligibility");
    expect(declarations.map((p) => (p.body as EligibilityRequest).auth.nonce)).toEqual([4, 9]);
    expect(provider.calls.filter((c) => c.method === "eth_signTypedData_v4")).toHaveLength(2); // the declaration's two attempts; a declaration runs no login
    expect(store.getSnapshot().notices.setup).toBeUndefined();
  });

  it("abandons an order silently when the wallet disconnects between the nonce read and the send", async () => {
    const { client, store, wallet } = await connected();
    await loginSession(store, "setup");
    const waiters: (() => void)[] = [];
    const original = client.nonce.bind(client);
    client.nonce = () => new Promise<Awaited<ReturnType<typeof original>>>((resolve) => { waiters.push(() => void resolve(original())); });
    const ordering = placeOrder(store, { market: 1, side: "buy", qty: fixedFromWire("0.5"), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 10 }, reduceOnly: false });
    await settle();
    disconnectWallet(store); // the user leaves while the nonce read waits (the revocation's nonce read queues behind it)
    for (const proceed of waiters.splice(0)) proceed();
    await ordering;
    expect(client.posted.some((p) => p.route === "order")).toBe(false);
    expect(store.getSnapshot().notices).toEqual({});
    void wallet;
  });

  it("signs the cancel with the session key and the withdrawal and declaration with the wallet, over the bodies posted", async () => {
    const { client, store } = await keyed();
    await cancelOrder(store, 42);
    await withdraw(store, fixedFromInt(10));
    await attestEligibility(store, "eligible_client");
    const registration = registrationOf(client);
    const terms = { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS };
    const [cancel, withdrawal, declaration] = client.posted.filter((p) => p.route !== "session_key").map((p) => p.body) as [CancelRequest, WithdrawalRequest, EligibilityRequest];
    expect(await signerOf(cancelTypedData(DOMAIN, cancel, terms), cancel.auth?.signature)).toBe(registration.session_key.toLowerCase());
    expect(await signerOf(withdrawalTypedData(DOMAIN, ACCOUNT, withdrawal.amount, terms), withdrawal.auth?.signature)).toBe(ACCOUNT);
    expect(await signerOf(eligibilityTypedData(DOMAIN, ACCOUNT, "eligible_client", terms), declaration.auth.signature)).toBe(ACCOUNT);
  });

  it("falls back to the wallet-signed path when the node refuses registrations, so a position can always close", async () => {
    const { client, provider, store } = await connected();
    client.answer = () => ({ seq: 1, events: [{ type: "session_key_rejected", account: ACCOUNT, session_key: "0x0000000000000000000000000000000000000abc", reason: { kind: "too_many_session_keys", max: 10 } }] });
    await loginSession(store, "setup"); // setup's registration, which the node refuses
    expect(store.getSnapshot().sessionRefusal).toEqual({ kind: "too_many_session_keys", max: 10 });
    await cancelOrder(store, 42);
    const cancel = client.posted.find((p) => p.route === "cancel");
    if (!cancel) throw new Error("no cancel posted");
    expect(await signerOf(cancelTypedData(DOMAIN, cancel.body as CancelRequest, { nonce: 4, expiresAt: NODE_TIME + REQUEST_TTL_MS }), (cancel.body as CancelRequest).auth?.signature)).toBe(ACCOUNT);
    expect(provider.calls.filter((c) => c.method === "eth_signTypedData_v4")).toHaveLength(2); // the refused registration, then the wallet signing the cancel itself
    expect(store.getSnapshot().notices.orders).toBeUndefined(); // the ticket's refusal note says so; the request just goes through the wallet
  });
});
