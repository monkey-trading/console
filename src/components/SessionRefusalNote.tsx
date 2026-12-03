"use client";

/** Why the node refused to register this browser's key, with the way out when revoking a key would clear it: one action that revokes the account's oldest session and registers this browser's. */

import Link from "next/link";

import { describeReject } from "@/lib/messages";
import { revokeClears } from "@/lib/setup-steps";
import { replaceOldestKey } from "@/lib/store/key-slot";
import type { NoticeSurface } from "@/lib/store/state";

import { useConsole, useSession } from "./ConsoleProvider";

/** Nothing while no registration was refused. `onNavigate` runs when the Settings link is followed; `surface` is where the action says why it failed. */
export function SessionRefusalNote({ onNavigate, surface = "ticket" }: { onNavigate?: () => void; surface?: NoticeSurface }) {
  const { sessionRefusal, subAccounts, busy } = useConsole();
  const { store } = useSession();
  if (sessionRefusal === null) return null;
  const clears = revokeClears(sessionRefusal);
  return (
    <p className="mt-3 text-label leading-relaxed text-ember">
      {describeReject(sessionRefusal)} Until the problem is resolved, your wallet will ask you to approve each order.
      {clears && <> <button type="button" aria-disabled={busy} onClick={() => { if (!busy) void replaceOldestKey(store, surface); }} className="text-glow underline focus-visible:outline-2 focus-visible:outline-glow aria-disabled:text-fg-3">Replace my oldest session</button>, which asks your wallet to sign twice.</>}
      {clears && subAccounts.acting === null && <> Or <Link href="/settings" onClick={onNavigate} className="text-glow underline focus-visible:outline-2 focus-visible:outline-glow">revoke a session in Settings</Link>.</>}
    </p>
  );
}
