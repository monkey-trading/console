"use client";

/** Resting orders, with the take profit and stop loss each will attach, a Cancel button each and a Cancel all above them: a table from 1024 px, cards below. */

import { useEffect, useId } from "react";

import { pressBatch } from "@/lib/close-all";
import { CONFIRM_MIN_GAP_MS, CONFIRM_MS } from "@/lib/confirm-window";
import { fixedFromWire, formatFixedPlaces } from "@/lib/fixed";
import { CANCEL_ALL_KEEPS_LEVELS } from "@/lib/level-words";
import { decodeLevels, formatLevel, trailText } from "@/lib/levels";
import type { RestingOrder } from "@/lib/engine/types";
import { cancelOrder } from "@/lib/store/actions";
import { cancelAll } from "@/lib/store/batch-actions";

import { useConsole, useSession } from "./ConsoleProvider";
import { keepFocus } from "./keep-focus";
import { Notice } from "./Notice";
import { useReadOnlyNote } from "./SignGate";
import { useConfirmWindow } from "./use-confirm-window";
import { usePrefs } from "./use-prefs";

const TH = "px-4 py-3 text-left text-label font-normal tracking-caps text-fg-3 uppercase";
const BUTTON = "min-h-11 rounded border border-line-2 px-3 py-1 text-caption text-fg-2 hover:border-glow hover:text-glow focus-visible:outline-2 focus-visible:outline-glow disabled:opacity-40 lg:min-h-0 lg:px-2";

/** The button while it waits for its second press: the hover colours, held. */
const ARMED = "min-h-11 rounded border border-glow px-3 py-1 text-caption text-glow focus-visible:outline-2 focus-visible:outline-glow disabled:opacity-40 lg:min-h-0 lg:px-2";

export function OrdersView() {
  const { account, markets, busy, notices } = useConsole();
  const { store } = useSession();
  const readOnly = useReadOnlyNote(useId(), "Cancel");
  const count = account?.orders.length ?? 0;
  const { armed, state, arm, cancel } = useConfirmWindow(CONFIRM_MS, CONFIRM_MIN_GAP_MS);
  const { confirmBatch } = usePrefs().prefs;
  // The window confirms the count it was armed for: when an order rests or goes, it closes and the next press arms again.
  useEffect(() => cancel(), [count, cancel]);
  // An account that could not be read (the panel above says so) shows no orders, rather than none as if it had none.
  if (account === null && notices.accountRead !== undefined) return <p className="px-4 py-6 text-caption text-fg-3">Your working orders will be shown once your account has loaded.</p>;
  if (count === 0) return <><p className="px-4 py-6 text-caption text-fg-3">You have no working orders.</p><div className="px-4 has-[p]:pb-3"><Notice surface="orders" /></div></>;
  const rows = (account?.orders ?? []).map((o) => {
    const market = markets.find((m) => m.id === o.market);
    return {
      id: o.order_id,
      symbol: String(market?.symbol ?? o.market),
      buy: o.side === "buy",
      type: o.kind.kind,
      // From V99, the other leg of the pair this order rests with: cancelling either cancels both.
      linked: o.link ?? null,
      size: formatFixedPlaces(fixedFromWire(o.qty), 6),
      trigger: o.kind.kind === "market" ? "—" : formatFixedPlaces(fixedFromWire(o.kind.price), market?.places ?? 2),
      // From V79, the levels the order attaches to its position when it fills.
      ...levelsOf(o, market?.places ?? 2),
      cancel: (event: { currentTarget: HTMLElement }) => { keepFocus(event.currentTarget); void cancelOrder(store, o.order_id); },
    };
  });
  const confirming = armed && count > 0;
  const keepsLevels = account?.positions.some((p) => p.levels !== undefined) === true;
  const cancelEverything = (event: { currentTarget: HTMLElement }) => {
    const press = pressBatch(confirmBatch, state(), count);
    if (press === "arm") arm();
    if (press !== "send") return;
    cancel();
    keepFocus(event.currentTarget);
    void cancelAll(store);
  };
  // A held Enter repeats its click: only a separate press may confirm.
  const holdsDown = (event: { repeat: boolean; preventDefault: () => void }) => { if (event.repeat) event.preventDefault(); };
  const noun = count === 1 ? "order" : "orders";
  return (
    <>
      {readOnly.note}
      <div className="border-b border-line px-4 py-3 lg:py-2">
        {/* One signature and one request for every resting order in every market; the second press is the Settings preference. */}
        <button type="button" disabled={busy || readOnly.readOnly} className={`${confirming ? ARMED : BUTTON} w-full lg:w-auto`} aria-describedby={readOnly.describedBy} onClick={cancelEverything} onKeyDown={holdsDown}>
          {confirming ? `Confirm: cancel ${count} ${noun}` : `Cancel all (${count})`}
        </button>
        <p role="status" className="sr-only">{confirming ? `Press again within ${CONFIRM_MS / 1000} seconds to cancel ${count} working ${noun}.${keepsLevels ? ` ${CANCEL_ALL_KEEPS_LEVELS}` : ""}` : ""}</p>
        {confirming && keepsLevels && <p className="mt-2 text-label leading-relaxed text-fg-2">{CANCEL_ALL_KEEPS_LEVELS}</p>}
        <Notice surface="orders" />
      </div>
      <ul className="lg:hidden">
        {rows.map((r) => (
          <li key={r.id} className="border-b border-line px-4 py-3 text-caption last:border-b-0">
            <p className="flex items-center justify-between gap-3">
              <span><span className="text-fg">{r.symbol}</span> <span className={r.buy ? "text-glow" : "text-ember"}>{r.buy ? "Buy" : "Sell"}</span> <span className="text-fg-2 capitalize">{r.type}</span></span>
              <span className="text-fg-3">Order {r.id}</span>
            </p>
            <dl className="mt-2 grid grid-cols-2 gap-2 text-fg-2">
              <div><dt className="text-label text-fg-3">Size</dt><dd>{r.size}</dd></div>
              <div><dt className="text-label text-fg-3">Trigger</dt><dd>{r.trigger}</dd></div>
              {r.takeProfit !== null && <div><dt className="text-label text-fg-3">Take profit</dt><dd>{r.takeProfit}</dd></div>}
              {r.stopLoss !== null && <div><dt className="text-label text-fg-3">Stop loss</dt><dd>{r.stopLoss}</dd></div>}
            </dl>
            {r.linked !== null && <p className="mt-2 text-label text-fg-3">Linked with order {r.linked}</p>}
            <button type="button" disabled={busy || readOnly.readOnly} className={`${BUTTON} mt-3 w-full`} aria-label={cancelName(r.id, r.linked)} aria-describedby={readOnly.describedBy} onClick={r.cancel}>{r.linked === null ? "Cancel" : "Cancel both"}</button>
          </li>
        ))}
      </ul>
      <div className="relative hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[560px] text-caption">
          <thead><tr className="border-b border-line"><th className={TH}>Order</th><th className={TH}>Market</th><th className={TH}>Side</th><th className={TH}>Type</th><th className={TH}>Size</th><th className={TH}>Trigger</th><th className={TH}>Take profit</th><th className={TH}>Stop loss</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-b-0">
                <td className="px-4 py-4 text-fg-3">{r.id}</td>
                <td className="px-4 py-4 text-fg">{r.symbol}</td>
                <td className={`px-4 py-4 ${r.buy ? "text-glow" : "text-ember"}`}>{r.buy ? "Buy" : "Sell"}</td>
                <td className="px-4 py-4 capitalize">{r.type}{r.linked !== null && <span className="block text-label normal-case text-fg-3">Linked with order {r.linked}</span>}</td>
                <td className="px-4 py-4">{r.size}</td>
                <td className="px-4 py-4">{r.trigger}</td>
                <td className="px-4 py-4">{r.takeProfit ?? "—"}</td>
                <td className="px-4 py-4">{r.stopLoss ?? "—"}</td>
                <td className="px-4 py-4 text-right">
                  <button type="button" disabled={busy || readOnly.readOnly} className={BUTTON} aria-label={cancelName(r.id, r.linked)} aria-describedby={readOnly.describedBy} onClick={r.cancel}>{r.linked === null ? "Cancel" : "Cancel both"}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** The name of an order's Cancel button: a leg of a pair cancels its partner too. */
const cancelName = (id: number, linked: number | null) => (linked === null ? `Cancel order ${id}` : `Cancel both: orders ${id} and ${linked}, which are linked`);

/** The take profit and stop loss a working order attaches when it fills, each null while it names none. */
function levelsOf(order: RestingOrder, places: number): { takeProfit: string | null; stopLoss: string | null } {
  const { takeProfit, stopLoss, trailBps } = decodeLevels(order);
  // A trailing stop attaches at the market's price when the order is executed, so only its distance is known now.
  return { takeProfit: takeProfit === null ? null : formatLevel(takeProfit, places), stopLoss: trailBps !== null ? `Trailing ${trailText(trailBps)}%` : stopLoss === null ? null : formatLevel(stopLoss, places) };
}
