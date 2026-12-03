"use client";

/**
 * The bug bounty awards on the Staking section's Periods tab (monkey-trading/console#580): how each staking period's close pays
 * awards ahead of the stakers and the cap on it, every award still owed in the order it is paid with what has been paid and what
 * is owed, and the awards paid in full, from the server's signed `GET /v1/awards`, read while the tab is open.
 */

import { useMemo } from "react";

import { awardsModel, type AwardRow } from "@/lib/staking/awards";
import { AWARDS_UNAVAILABLE, AWARDS_UNREADABLE, LAUNCH_NOTE, NO_AWARDS, SEVERITY_LABEL, awardsNote, usdcText } from "@/lib/staking/award-words";
import { awardsFeed } from "@/lib/store/awards-feed";
import { feedProblem } from "@/lib/store/house-feed-text";
import { formatStampWithYear } from "@/lib/time";

import { useSession } from "../ConsoleProvider";
import { useFeed, useSelected } from "../house/use-feed";
import { useHouseReads } from "../house/use-house-reads";
import { selectEnclave } from "../market/use-enclave";
import { Card } from "../monkey/Card";

const TITLE_ID = "awards-title";
const TH = "px-1 py-1 text-left text-label font-normal tracking-caps text-fg-3 uppercase";
const TD = "px-1 py-1.5 align-top";
const LINE = "text-data text-fg-2";

/** One table of awards: those still owed with what is left, or those paid in full with when each was approved. */
function AwardTable({ caption, rows, owed, labelOf }: { caption: string; rows: AwardRow[]; owed: boolean; labelOf: (address: string) => string }) {
  return (
    <div role="region" aria-label={caption} tabIndex={0} className="overflow-x-auto outline-none focus-visible:outline-2 focus-visible:outline-glow">
      <table className="w-full text-data tabular-nums">
        <caption className="pb-1 text-left text-caption text-fg-2">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={TH}>Advisory</th>
            <th scope="col" className={TH}>Severity</th>
            <th scope="col" className={TH}>Recipient</th>
            <th scope="col" className={`${TH} text-right`}>Award</th>
            {owed ? (
              <>
                <th scope="col" className={`${TH} text-right`}>Paid</th>
                <th scope="col" className={`${TH} text-right`}>Owed</th>
              </>
            ) : (
              <th scope="col" className={TH}>Approved</th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-line">
              <td className={`${TD} break-all`}>{row.advisory}</td>
              <td className={TD}>{SEVERITY_LABEL[row.severity]}</td>
              <td className={TD}>{labelOf(row.recipient)}</td>
              <td className={`${TD} text-right`}>{usdcText(row.amount)}</td>
              {owed ? (
                <>
                  <td className={`${TD} text-right`}>{usdcText(row.paid)}</td>
                  <td className={`${TD} text-right`}>{usdcText(row.owed)}</td>
                </>
              ) : (
                <td className={TD}>{formatStampWithYear(row.approvedAt)}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The awards card; `labelOf` names a recipient as the page names an address. */
export function AwardsCard({ labelOf }: { labelOf: (address: string) => string }) {
  const { store } = useSession();
  useHouseReads(true);
  const enclave = useSelected(selectEnclave);
  const feed = useFeed(useMemo(() => awardsFeed(store, enclave), [store, enclave]));
  const model = useMemo(() => (feed.data === null ? null : awardsModel(feed.data)), [feed.data]);
  const problem = feedProblem(feed, "the bug bounty awards");
  return (
    <Card id={TITLE_ID} title="Bug bounty awards">
      {/* Every state holds the explanation's place and a common height, so the cards below do not move when the answer lands. */}
      <div className="min-h-32 space-y-2">
      {model === null && <p aria-hidden="true" className="invisible text-caption leading-relaxed">{LAUNCH_NOTE}</p>}
      {feed.data === null && feed.status === "unavailable" && <p className={LINE}>{AWARDS_UNAVAILABLE}</p>}
      {feed.data === null && feed.status !== "unavailable" && feed.status !== "failed" && <p className={LINE}>Loading the bug bounty awards…</p>}
      {feed.data !== null && model === null && <p className={LINE}>{AWARDS_UNREADABLE}</p>}
      {model !== null && (
        <>
          <p className="text-caption leading-relaxed text-fg-2">{awardsNote(model)}</p>
          {model.queue.length === 0 && model.paidInFull.length === 0 ? (
            <p className={LINE}>{NO_AWARDS}</p>
          ) : (
            <>
              {model.queue.length > 0 && <AwardTable caption="Awaiting payment, in the order they are paid" rows={model.queue} owed labelOf={labelOf} />}
              {model.paidInFull.length > 0 && <AwardTable caption="Paid in full" rows={model.paidInFull} owed={false} labelOf={labelOf} />}
              <p className={LINE}>Total paid to date: {usdcText(model.paidTotal)}</p>
            </>
          )}
        </>
      )}
      {problem !== null && <p className="text-label text-fg-3">{problem}</p>}
      </div>
    </Card>
  );
}
