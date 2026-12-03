/** The session keys of the owner's sub-accounts: one per sub-account, registered by one wallet signature, never in the snapshot. The main account's key is the connection's own (`session.ts`). */

import type { SessionKeySigner } from "../engine/session-key";
import { sessionKeySigner } from "../engine/session-key-class";

interface Held {
  signer: SessionKeySigner;
  expiresAt: number;
}

export class SubKeys {
  private readonly held = new Map<string, Held>();
  private readonly candidates = new Map<string, SessionKeySigner>();
  /** The sub-account a move to another server carries, taken up by the successor's first account read once that read lists it. */
  selection: string | null = null;
  /** Whether a first account read has already waited for the server's version, which it does once: a server that states none must not hold the account unread for good. */
  deferred = false;

  /** The registered key for `account` while the node's clock `now` is before its expiry, or null. */
  live(account: string, now: number): SessionKeySigner | null {
    const found = this.held.get(account.toLowerCase());
    return found !== undefined && found.expiresAt > now ? found.signer : null;
  }

  /** The key to register for `account`: one candidate serves every attempt, as the main account's does. */
  candidate(account: string): SessionKeySigner {
    const lower = account.toLowerCase();
    const signer = this.candidates.get(lower) ?? sessionKeySigner().generate();
    this.candidates.set(lower, signer);
    return signer;
  }

  install(account: string, signer: SessionKeySigner, expiresAt: number): void {
    this.held.set(account.toLowerCase(), { signer, expiresAt });
  }

  /** Forgets `account`'s key, and with it the candidate, so the next login registers a new one. */
  drop(account: string): void {
    this.held.delete(account.toLowerCase());
    this.candidates.delete(account.toLowerCase());
  }

  /** The accounts that hold a key. */
  accounts(): string[] {
    return [...this.held.keys()];
  }

  /** The address of the key held for `account`, if any, whatever its expiry. */
  addressOf(account: string): string | undefined {
    return this.held.get(account.toLowerCase())?.signer.address.toLowerCase();
  }

  /** Every held key with its expiry, for a move to another server to carry. */
  entries(): { account: string; signer: SessionKeySigner; expiresAt: number }[] {
    return [...this.held].map(([account, { signer, expiresAt }]) => ({ account, signer, expiresAt }));
  }

  clear(): void {
    this.held.clear();
    this.candidates.clear();
    this.selection = null;
    this.deferred = false;
  }
}
