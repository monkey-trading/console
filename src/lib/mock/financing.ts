/**
 * `GET /v1/accounts/{address}/financing/{seq}` over the mock's log: the account's charges at the rollover the command at `seq`
 * ran, with their path to the root over every account's charges, built as the engine builds it
 * (`engine_core::financing::commitment`). The mock logs no `financing_applied`, so the rollover's place is past the command's events.
 */

import { leafHash, nodeHash, type FinancingCharge, type FinancingView } from "../engine/financing-proof";
import { fixedFromWire, fixedToWire } from "../fixed";
import type { MockState } from "./state";

type Hash = `0x${string}`;

/** The level above `nodes`: each pair's node, and an odd last node carried up. */
function levelAbove(nodes: readonly Hash[]): Hash[] {
  const above: Hash[] = [];
  for (let i = 0; i < nodes.length; i += 2) {
    const [left, right] = [nodes[i], nodes[i + 1]];
    if (left !== undefined) above.push(right === undefined ? left : nodeHash(left, right));
  }
  return above;
}

/** The command's rollover with `address`'s proof, or null when the log no longer holds the command or it charged nothing, as the engine answers 404. */
export function financingView(state: MockState, address: string, seq: number): FinancingView | null {
  const message = state.log.find((logged) => logged.seq === seq);
  const charges = new Map<string, FinancingCharge[]>();
  for (const event of message?.events ?? []) {
    if (event.type !== "financing") continue;
    const account = event.account.toLowerCase();
    charges.set(account, [...(charges.get(account) ?? []), { market: event.market, amount: fixedFromWire(event.amount) }]);
  }
  if (message === undefined || charges.size === 0) return null;
  // The leaves are the charged accounts in ascending order, each one's charges in market order.
  const accounts = [...charges.keys()].sort();
  const sorted = (account: string) => [...(charges.get(account) ?? [])].sort((x, y) => x.market - y.market);
  const levels: Hash[][] = [accounts.map((account) => leafHash(account as Hash, sorted(account)))];
  for (let top = levels[0] ?? []; top.length > 1; ) {
    top = levelAbove(top);
    levels.push(top);
  }
  const index = accounts.indexOf(address.toLowerCase());
  const siblings = levels.slice(0, -1).flatMap((level, height) => {
    const at = index >> height;
    const sibling = at % 2 === 1 ? level[at - 1] : level[at + 1];
    return sibling === undefined ? [] : [sibling];
  });
  const owner = accounts[index];
  const proof = owner === undefined ? null : { account: owner, charges: sorted(owner).map((charge) => ({ market: charge.market, amount: fixedToWire(charge.amount) })), index, count: accounts.length, siblings };
  return { seq, rollovers: [{ event: `${seq}:${message.events.length}`, at: message.ts, root: levels.at(-1)?.[0] ?? "", proof }] };
}
