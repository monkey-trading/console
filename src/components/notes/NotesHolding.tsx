"use client";

/** The connected account's senior notes: its claim, what the claim is worth now, the coupon's date, and any redemption waiting with when it is due. */

import type { NotesView } from "@/lib/engine/notes-types";
import { formatUsd } from "@/lib/fixed";
import { formatDue, ownRedemption, type HoldingModel, type NotesStanding } from "@/lib/notes-view";

import { Notice } from "../Notice";
import { Panel, Row } from "../house/Panel";
import { RedeemForm } from "./RedeemForm";
import { SubscribeForm } from "./SubscribeForm";

/** The holding panel with the forms that act on it; `holding` is undefined while the account holds none, and `standing` says whether the notes take subscriptions, which no form is offered for while they are closed. */
export function NotesHolding({ view, holding, address, standing, className }: { view: NotesView; holding: HoldingModel | undefined; address: string; standing: NotesStanding; className?: string }) {
  const queued = holding === undefined ? null : ownRedemption(view, address);
  const lower = holding !== undefined && holding.value < holding.claim;
  return (
    <Panel title="Your senior notes" tip="A holding is a claim in USD that grows by the coupon. Its value is the claim at the value of a note, which is the whole claim unless the house's own equity has been used up." className={className}>
      <div data-focus-home="" tabIndex={-1} className="flex flex-col gap-2 focus-visible:outline-2 focus-visible:outline-glow">
        {holding === undefined ? (
          <p className="text-data text-fg-2">You do not hold any senior notes.</p>
        ) : (
          <>
            <dl className="space-y-1">
              <Row label="Claim" tip="What the house owes you at the full value of your notes, including the coupon added so far. The coupon is added at the end of each staking period." value={formatUsd(holding.claim)} />
              <Row label="Worth now" tip="Your claim at the current value of a note. A redemption is paid at the value of a note on the day it is paid, which may differ." value={formatUsd(holding.value)} tone={lower ? "ember" : "fg"} />
              <Row label="Coupon added up to" tip="The time up to which the coupon has been added to your claim. The coupon since then is added at the end of the staking period." value={formatDue(holding.accruedTo)} />
              {holding.redeeming > 0n && <Row label="Redemption waiting" tip="The part of your claim that a redemption names. It is paid when it is due, and a redemption of the whole holding also takes the coupon earned while it waits." value={`${formatUsd(holding.redeeming)}${queued === null ? "" : `, due ${formatDue(queued.due)}`}`} tone="glow" />}
            </dl>
            {holding.redeeming > 0n && queued === null && view.queued > view.queue.length && <p className="text-label leading-relaxed text-fg-3">The time your redemption is due is shown once it is among the first {view.queue.length} in the queue.</p>}
            {lower && <p className="text-label leading-relaxed text-fg-2">Your notes are worth less than your claim, because the house&apos;s own equity has been used up. A redemption is paid at the value of a note on the day it is paid, and nothing if that value is zero.</p>}
          </>
        )}
        {/* A form that goes away, when the notes close or the holding ends, leaves its wallet prompt and refusal here, so a request still under way is heard. A form stays while the notes are full, so that focus is not lost when a subscription takes the last of their capacity. */}
        {standing !== "closed" ? <SubscribeForm view={view} redeeming={holding !== undefined && holding.redeeming > 0n} full={standing === "full"} /> : <Notice surface="notesSubscribe" />}
        {holding !== undefined ? <RedeemForm holding={holding} /> : <Notice surface="notesRedeem" />}
      </div>
    </Panel>
  );
}
