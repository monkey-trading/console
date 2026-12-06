/** Tests that a signed request failing after it went out clears its busy state and shows its error while the console's reads are still running. */

import { describe, expect, it } from "vitest";

import { settle } from "../engine/test-kit";
import { UntrustedError } from "../engine/trust";
import { fixedFromInt, fixedFromWire } from "../fixed";
import { placeOrder, withdraw } from "./actions";
import { ActionClient, connected, keyed } from "./live-kit";
import type { ConsoleStore } from "./store";

const send = (store: ConsoleStore) => placeOrder(store, { market: 1, side: "buy", qty: fixedFromWire("0.5"), kind: { kind: "market", quoted: fixedFromInt(100_000), slippageBps: 10 }, reduceOnly: false });

/** Fails the order after it went out, and holds every read of the markets open, as a slow connection under ticking reads does. */
function failAfterSend(client: ActionClient) {
  client.answer = (posted) => {
    if (posted.route === "session_key") return new ActionClient().answer(posted);
    throw new UntrustedError("The node's answer did not verify.");
  };
  client.markets = () => { client.marketReads++; return new Promise(() => {}); };
}

describe("a signed request that fails after it went out while a console read is running", () => {
  for (const [path, open, run, surface] of [["session-signed", keyed, send, "ticket"], ["wallet-signed", connected, (store: ConsoleStore) => withdraw(store, fixedFromInt(10)), "withdraw"]] as const) {
    it(`shows its error and releases its controls without waiting for the read, on the ${path} path`, async () => {
      const { client, store } = await open();
      failAfterSend(client);
      let finished = false;
      void run(store).then(() => { finished = true; });
      await settle();
      expect(finished).toBe(true);
      expect(store.getSnapshot().busy).toBe(false);
      expect(store.getSnapshot().notices[surface]?.text).toBe("The node's answer did not verify, and the request may still have been executed, so check your positions, orders, withdrawals and history before you try again.");
    });
  }

  it("still reads the account after the failure", async () => {
    const { client, store } = await keyed();
    failAfterSend(client);
    const reads = client.marketReads;
    await send(store);
    await settle();
    expect(client.marketReads).toBe(reads + 1);
  });
});
