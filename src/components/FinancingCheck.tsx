"use client";

/**
 * The check of an overnight financing charge, opened from its line in the account's history (monkey-trading/console#581):
 * the account's charges at the rollover the charging command ran, read once from the server when the check opens, and
 * whether they match the record of that rollover the server published, checked in the browser.
 */

import { useEffect, useState } from "react";

import type { MarketId } from "@/lib/engine/types";
import { CHECK_FAILED, CHECKING, NOT_HELD, chargeLine, checkRollovers, rolloverHeading, verdictText, type ChargeCheck } from "@/lib/financing-check";

import { useSession } from "./ConsoleProvider";

/** The check of the charges of `account` at the command `seq`, shown under its history line with the id `id`. */
export function FinancingCheck({ id, account, seq, symbolOf }: { id: string; account: string; seq: number; symbolOf: (id: MarketId) => string }) {
  const { store } = useSession();
  const [check, setCheck] = useState<ChargeCheck>({ kind: "reading" });
  useEffect(() => {
    let live = true;
    store.deps.client.stats.financing(account, seq).then(
      (view) => live && setCheck(view === null ? { kind: "not_held" } : { kind: "read", rollovers: checkRollovers(view, account) }),
      () => live && setCheck({ kind: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [store, account, seq]);
  return (
    <div id={id} role="status" className="mt-2 space-y-2 rounded border border-line p-3 text-caption text-fg-2">
      {check.kind === "reading" && <p>{CHECKING}</p>}
      {check.kind === "not_held" && <p>{NOT_HELD}</p>}
      {check.kind === "failed" && <p>{CHECK_FAILED}</p>}
      {check.kind === "read" &&
        check.rollovers.map((rollover) => (
          <div key={rollover.at} className="space-y-1">
            <p className="text-fg-3">{rolloverHeading(rollover.at)}</p>
            {rollover.kind !== "uncharged" && (
              <ul>
                {rollover.charges.map((charge) => (
                  <li key={charge.market} className="tabular-nums text-fg">{chargeLine(charge, symbolOf)}</li>
                ))}
              </ul>
            )}
            <p className={rollover.kind === "mismatch" ? "text-ember" : undefined}>{verdictText(rollover)}</p>
          </div>
        ))}
    </div>
  );
}
