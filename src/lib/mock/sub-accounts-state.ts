/** The mock's sub-accounts: each one's link to its owner, and each owner's list in index order. */

import { EngineError } from "../engine/client";
import type { OwnedAccount } from "../sub-accounts";

export class MockSubAccounts {
  /** A sub-account's owner and index, by lower-case address. */
  readonly links = new Map<string, { owner: string; index: number }>();
  private readonly byOwner = new Map<string, OwnedAccount[]>();

  /** The owner's sub-accounts, in index order. */
  of(owner: string): readonly OwnedAccount[] {
    return this.byOwner.get(owner.toLowerCase()) ?? [];
  }

  add(owner: string, index: number, account: string): void {
    const key = owner.toLowerCase();
    this.links.set(account.toLowerCase(), { owner: key, index });
    this.byOwner.set(key, [...this.of(key), { index, account: account.toLowerCase() }]);
  }

  /** Forgets the owner's sub-accounts, as a reset account does. */
  forget(owner: string): void {
    for (const sub of this.of(owner)) this.links.delete(sub.account);
    this.byOwner.delete(owner.toLowerCase());
  }

  /** Refuses a withdrawal signed for a sub-account, as the node does before the request reaches the log: its cash leaves through its owner's account. */
  refuseWithdrawal(address: string): void {
    if (this.links.has(address.toLowerCase())) throw new EngineError(403, "a sub-account withdraws through its owner's account");
  }

  /** The account whose screening and declaration stand for `address`: its owner for a sub-account, itself otherwise. */
  standing(address: string): string {
    return this.links.get(address.toLowerCase())?.owner ?? address.toLowerCase();
  }
}
