"use client";

/** The notes' terms and totals: the coupon and the reader's boost, what a note is worth, the capacity left, the notice before a redemption is paid, and any change waiting. */

import type { NotesView } from "@/lib/engine/notes-types";
import { fixedFromWire, formatUsd } from "@/lib/fixed";
import { formatRate } from "@/lib/format";
import { boostBpsOf, describeBoosts, describeWaiting, formatMultiple, formatNotice, formatValueShare, rateBpsOf, standingOf } from "@/lib/notes-view";
import { NOTES_CLOSED } from "@/lib/notes-words";

import { Panel, Quiet, Row } from "../house/Panel";

/** The senior notes' terms from the read, and for a connected account the volume tier whose boost applies to it (`null` without one). */
export function NotesTerms({ view, tier, className }: { view: NotesView; tier: number | null; className?: string }) {
  const { terms } = view;
  const standing = standingOf(view);
  if (terms === null) return <Panel title="Terms" className={className}><Quiet>{NOTES_CLOSED}</Quiet></Panel>;
  const boosts = describeBoosts(terms.tier_boosts_bps);
  return (
    <Panel title="Terms" tip="Only a vote of the elected operators, weighted by the MONKEY staked with each of them, changes these terms. A change that is worse for holders applies only after a notice, so that you can redeem first." className={className}>
      {standing === "closed" && <p className="text-data text-fg-2">{NOTES_CLOSED}</p>}
      {standing === "full" && <p className="text-data text-fg-2">The notes have no capacity at the moment, so no subscription can be accepted. Capacity is a multiple of the house&apos;s own equity, which counts in full only above the reserve kept for MONKEY stakers, and it returns as that equity grows.</p>}
      <dl className="space-y-1">
        <Row label="Coupon" tip="The yearly rate at which a claim grows, before any boost for the volume tier of the holder. It is added to the claim at the end of each staking period." value={`${formatRate(terms.coupon_bps)} a year`} />
        {boosts !== "" && <Row label="Volume tier boosts" tip="A holder with a higher volume tier earns a higher coupon. Each boost is a share of the coupon, so a boost of 10% raises a coupon of 5% to 5.5%." value={boosts} />}
        {tier !== null && <Row label="Your yearly rate" tip="The coupon raised by the boost of your volume tier, which is the rate at which your claim grows." value={`${formatRate(rateBpsOf(terms, tier))} (tier ${tier}, boost +${formatRate(boostBpsOf(terms, tier))})`} tone="glow" />}
        <Row label="Value of a note" tip="A note is worth its full claim while the house has equity of its own. If that equity is used up, the notes share what is left in proportion, and recover as the house recovers." value={`${formatValueShare(view)} of its claim`} tone={fixedFromWire(view.value) < 1_000_000_000n ? "ember" : "fg"} />
        <Row label="Capacity multiple" tip="The claims of all holders together may be at most the capacity multiple times the house's own equity. Below the reserve kept for MONKEY stakers, only capital given to the house with no claim on it counts." value={`${formatMultiple(terms.coverage_bps)} times the house's own equity`} />
        <Row label="Capacity left" tip="What new subscriptions can still add to the notes. It falls as claims grow and rises with the house's own equity." value={formatUsd(fixedFromWire(view.available))} />
        <Row label="Total claims" tip="The claims of every holder added together, at their full value, with the coupon added so far." value={`${formatUsd(fixedFromWire(view.claims))} (${view.holders} ${view.holders === 1 ? "holder" : "holders"})`} />
        <Row label="Redemption notice" tip="A redemption is paid once the redemption notice has run, in the order requested, while the house has the cash to pay it. One requested after another is never due before it." value={formatNotice(terms.redemption_notice_ms)} />
      </dl>
      {view.waiting !== undefined && <div className="space-y-1 border-t border-line pt-2">{describeWaiting(terms, view.waiting).map((line) => <p key={line} className="text-label leading-relaxed text-fg-2">{line}</p>)}</div>}
    </Panel>
  );
}
