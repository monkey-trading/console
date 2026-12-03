/** A store over the mock node for the account-switching tests: the browser wallet declared and funded, sub-accounts open, the wallet connected. */

import type { Wallet } from "../engine/wallet";
import { settle } from "../engine/test-kit";
import { memoryStorage } from "../engine/wallet-kit";
import { fixedFromInt } from "../fixed";
import { createMockNode, SIM_EPOCH_MS } from "../mock";
import { DEMO_ADDRESS } from "../mock/demo";
import { mockHistory } from "../mock/history";
import { subAccountAddress } from "../mock/sub-accounts";
import { loadAccount } from "./account";
import { placeOrder, connectWallet } from "./actions";
import { ConsoleStore } from "./store";

export const SIG = `0x${"ab".repeat(65)}`;
export const MAIN = DEMO_ADDRESS.toLowerCase();

/** A page load: a new store over `node`, sharing `storage`, with the browser wallet connected. */
export async function open(node: ReturnType<typeof createMockNode>, storage: ReturnType<typeof memoryStorage>) {
  const start = node.client.state.now;
  const store = new ConsoleStore({ client: node.client, wallets: node.wallets, drive: (ms) => node.client.tick(ms), history: mockHistory, persistence: storage, initial: { markets: node.client.marketViews(), house: node.client.houseView(), startMs: start, housePanel: node.client.housePanelSnapshot() } });
  store.start(start);
  await settle();
  await connectWallet(store, "browser", true);
  await settle();
  return { node, store, storage };
}

/** A store over a fresh node with the browser wallet's account declared and holding $100,000, `count` sub-accounts open and the first holding `funded` dollars, the wallet connected. */
export async function rig(count = 2, funded = 20_000, storage = memoryStorage()) {
  const node = createMockNode(SIM_EPOCH_MS);
  const auth = () => ({ nonce: node.client.state.account(DEMO_ADDRESS).nextNonce, expires_at: node.client.state.now + 60_000, signature: SIG });
  await node.client.attestEligibility({ account: DEMO_ADDRESS, class: "professional", auth: auth() });
  node.controls.deposit(DEMO_ADDRESS, fixedFromInt(100_000));
  node.client.tick(SIM_EPOCH_MS + 1_000);
  node.client.tick(SIM_EPOCH_MS + 7_000);
  for (let i = 0; i < count; i += 1) await node.client.subAccounts.open({ account: DEMO_ADDRESS, index: i, auth: auth() });
  if (count > 0 && funded > 0) await node.client.subAccounts.transfer({ account: DEMO_ADDRESS, to: subAccountAddress(DEMO_ADDRESS, 0), amount: String(funded), auth: auth() });
  const { store } = await open(node, storage);
  return { node, store, storage };
}

export const sub = (index: number) => subAccountAddress(DEMO_ADDRESS, index);
const market = (store: ConsoleStore) => {
  const found = store.getSnapshot().markets.find((m) => m.id === 1);
  if (found === undefined) throw new Error("the mock lists BTC-USD");
  return found;
};

/** The connected wallet. */
export function walletOf(store: ConsoleStore): Wallet {
  if (store.liveWallet === null) throw new Error("no wallet is connected");
  return store.liveWallet;
}
export const buy = (store: ConsoleStore) => placeOrder(store, { market: 1, side: "buy", qty: fixedFromInt(1) / 100n, reduceOnly: false, kind: { kind: "market", quoted: market(store).mark ?? 0n, slippageBps: 50 } });


/** A page load that only watches `address`, as `?account=` does: no wallet signs, and the account read is the address's own. */
export async function openWatching(node: ReturnType<typeof createMockNode>, storage: ReturnType<typeof memoryStorage>, address: string) {
  const start = node.client.state.now;
  const store = new ConsoleStore({ client: node.client, wallets: node.wallets, drive: (ms) => node.client.tick(ms), history: mockHistory, persistence: storage, initial: { markets: node.client.marketViews(), house: node.client.houseView(), startMs: start } });
  store.start(start);
  await settle();
  store.setWallet({ address, label: "Watched account", readOnly: true });
  await loadAccount(store, true);
  await settle();
  return store;
}
