/** Making room for a trading key when the node's limit of live keys refuses a new one: revoke the account's oldest key, then register this browser's, so the trader is never stuck. */

import { revokeSessionKeyTypedData } from "../engine/eip712";
import { readLiveKeys } from "../live-keys";
import { describeReject } from "../messages";
import { shortHex } from "../format";
import { actingAddress, isActing } from "../sub-accounts";
import { authorizeBrowser } from "./session";
import { confirmedNow } from "./unconfirmed";
import { domainOf, errorText, signed } from "./signing";
import type { NoticeSurface } from "./state";
import type { ConsoleStore } from "./store";

/**
 * Revokes the oldest live trading key of the account in use, one wallet signature, then registers this browser's key, a second.
 * True when this browser holds a key afterwards; a failure says why on `surface`.
 */
export async function replaceOldestKey(store: ConsoleStore, surface: NoticeSurface): Promise<boolean> {
  const account = actingAddress(store.getSnapshot());
  if (account === null || store.liveWallet === null) return false;
  const wallet = store.liveWallet;
  if (store.getSnapshot().busy) return false; // a press while the history is read, or a request is out, starts nothing more
  store.clearNotice(surface);
  store.patch({ busy: true });
  let keys: Awaited<ReturnType<typeof readLiveKeys>>["keys"];
  try {
    ({ keys } = await readLiveKeys((params) => store.deps.client.history(account, params), confirmedNow(store)));
  } catch (error) {
    if (isActing(store.getSnapshot(), account)) store.notify(surface, `Your trading sessions could not be read. ${error instanceof Error ? error.message : "Please try again."}`);
    return false;
  } finally {
    // The reads are done; the signing steps hold the controls themselves.
    if (store.liveWallet === wallet) store.patch({ busy: false });
  }
  // Both signatures are for the account chosen, so a switch while the history was read ends it.
  if (store.liveWallet !== wallet || !isActing(store.getSnapshot(), account)) return false;
  try {
    const own = new Set([store.sessionKey, store.subKeys.live(account, confirmedNow(store))].flatMap((k) => (k === null ? [] : [k.address.toLowerCase()])));
    // Newest start first: the last one that is not this browser's is the oldest.
    const oldest = [...keys].reverse().find((key) => !own.has(key.address));
    if (oldest !== undefined) {
      const out = await signed(store, surface, `revoke the oldest trading session ${shortHex(oldest.address)}`, (terms, signedFor) => revokeSessionKeyTypedData(domainOf(store), signedFor, oldest.address, terms), (auth, _wallet, signedFor) =>
        store.deps.client.revokeSessionKey({ account: signedFor, session_key: oldest.address, auth }), "sign-again", account, true);
      if (!out.ok) return false;
      const refused = out.result.events.find((e) => e.type === "session_key_rejected");
      if (refused?.type === "session_key_rejected") {
        if (isActing(store.getSnapshot(), account)) store.notify(surface, describeReject(refused.reason));
        return false;
      }
    }
  } catch (error) {
    if (isActing(store.getSnapshot(), account)) store.notify(surface, errorText(error));
    return false;
  }
  // The first signature may have taken a while: the second still belongs to the same account.
  if (store.liveWallet !== wallet || !isActing(store.getSnapshot(), account)) return false;
  store.patch({ sessionRefusal: null });
  return authorizeBrowser(store, surface);
}
