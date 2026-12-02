/** Tests for where a guaranteed stop shows: the ticket's choice, the position's dialog and row, and the chart's line. */

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { fixedFromInt } from "@/lib/fixed";
import { fieldsOf } from "@/lib/level-draft";
import { markersFor } from "./ChartPanel";
import type { AccountModel, MarketModel, PositionModel } from "@/lib/models";
import type { ConsoleState } from "@/lib/store/state";
import { btcAt } from "@/lib/ticket-fixtures";

import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { DealTicket } from "./DealTicket";
import { LevelsEditor } from "./LevelsEditor";
import { PositionsView } from "./PositionsView";

const market = await btcAt(100_000);
/** BTC-USD as a node that predates V79 lists it: no minimum level distance. */
const older: MarketModel = { ...market, view: { ...market.view, min_level_distance_bps: undefined } };
const position: PositionModel = { market: 1, qty: fixedFromInt(1), entry: fixedFromInt(99_000), closeout: null, closeFee: null };
const account = (positions: PositionModel[], orders: AccountModel["orders"] = []): AccountModel => ({ balance: fixedFromInt(10_000), unfinalised: 0n, equity: fixedFromInt(10_000), margin: 0n, positions, orders });
/** The levels column's bounded width, inside which a long level wraps. */
const LEVEL = "max-w-[12ch] whitespace-normal [overflow-wrap:anywhere]";

function Seed({ patch }: { patch: Partial<ConsoleState> }) {
  const { store } = useSession();
  store.patch({ markets: [market], selected: 1, signatures: "none", ...patch });
  return null;
}
/** The screen's markup, its apostrophes as written. */
const render = (screen: ReactNode, patch: Partial<ConsoleState> = {}) => renderToStaticMarkup(createElement(ConsoleProvider, null, createElement(Seed, { patch }), screen)).replaceAll("&#x27;", "'");

const STOP = { takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true };
const held: PositionModel = { ...position, levels: STOP, guaranteedPremium: fixedFromInt(49) };
const controls = (html: string) => [...html.matchAll(/<button type="button" id="[^"]*-levels-control-[^"]*"[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[1], m[2]?.replace(/<[^>]*>/g, "|")]);

describe("the ticket's guaranteed stop", () => {
  it("is offered beside the stop loss price once the server runs V97, for a market that lists it, and not before", () => {
    const html = render(createElement(DealTicket), { protocolVersion: 97 });
    expect(html).toMatch(/<label[^>]*><input type="checkbox"[^>]* disabled=""[^>]*\/>Guarantee this stop loss<\/label>/);
    expect(render(createElement(DealTicket), { protocolVersion: 96 })).not.toContain("Guarantee this stop loss");
    expect(render(createElement(DealTicket), { protocolVersion: 97, markets: [{ ...market, view: { ...market.view, guaranteed_stop: undefined } }] })).not.toContain("Guarantee this stop loss");
    expect(render(createElement(DealTicket), { protocolVersion: 97, markets: [older] })).not.toContain("Guarantee this stop loss");
  });
});

describe("a guaranteed stop on a position", () => {
  const dialog = (patch: Partial<Parameters<typeof LevelsEditor>[0]> = {}) => createElement(LevelsEditor, {
    market, position: held, fields: fieldsOf(STOP), onChange: () => undefined, closing: fixedFromInt(99_980), noClosing: "No closing price is available.", shut: false, capped: null, limits: null, trails: true,
    guarantee: { spec: { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 }, multiplierBps: 10_000, toUsdUp: (x) => x },
    toUsdDown: (x) => x, onCancel: () => undefined, onSend: () => undefined, onSaved: () => undefined, saving: false, onSettled: () => undefined, readOnly: false, describedBy: undefined, onRemovedWithFocus: () => undefined, announced: "", hedged: false, ...patch,
  });

  it("opens in the dialog as held: guaranteed, with what the guarantee does, the premium it would charge and the premium the server holds back", () => {
    const html = render(dialog());
    expect(html).toMatch(/<input type="checkbox"[^>]* checked=""[^>]*\/>Guarantee this stop loss<\/label>/);
    expect(html).toContain("A guaranteed stop loss closes your entire position at exactly its level, even if the market gaps past it. You pay a premium only if it is triggered, and until then the premium is held back from your free margin.");
    expect(html).toContain("The premium on this position would be $49.00, charged only if the stop loss is triggered.");
    expect(html).toContain("The premium currently held back from your free margin for this position is $49.00.");
    expect(html).toMatch(/<input type="checkbox"[^>]* aria-describedby="[^" ]*-guarantee [^" ]*-premium"/);
    expect(html).toContain("Estimated loss $1,000.00 for the whole position, before the profit fee and the premium");
    expect(html).toMatch(/<button type="submit" aria-disabled="true"[^>]*>Save<\/button>/);
  });

  it("offers a save once the guarantee is dropped, and says nothing of a premium then", () => {
    const html = render(dialog({ fields: { ...fieldsOf(STOP), guaranteed: false } }));
    expect(html).toMatch(/<button type="submit" aria-disabled="false"[^>]*>Save<\/button>/);
    expect(html).not.toContain("The premium on this position would be");
  });

  it("stops a stop moved too near the closing price, and says why a guaranteed stop cannot be set while the market is shut", () => {
    expect(render(dialog({ fields: { ...fieldsOf(STOP), stopLoss: "99500" } }))).toContain("Guaranteed stop too close to the closing price.");
    const shut = render(dialog({ closing: null, shut: true, fields: { ...fieldsOf(STOP), stopLoss: "98500" } }));
    expect(shut).toContain("While this market is closed or has no price, a guaranteed stop loss can only be moved further away");
    expect(render(dialog({ closing: null, shut: true, fields: { ...fieldsOf(STOP), stopLoss: "97000" } }))).not.toContain("While this market is closed");
  });

  it("is marked on the position row and card, named for it, and its premium is not shown as a level", () => {
    const html = render(createElement(PositionsView), { account: account([held]) });
    const name = "Change take profit and stop loss for your BTC-USD long position: no take profit, stop loss 98,000.00, guaranteed";
    expect(controls(html)).toEqual([[name, "— / 98,000.00 (guaranteed)"], [name, "|—||98,000.00||Guaranteed|"]]);
    expect(html).toContain(`<span class="block text-label ${LEVEL}">Guaranteed</span>`);
    const ordinary = render(createElement(PositionsView), { account: account([{ ...held, levels: { ...STOP, guaranteed: false } }]) });
    expect(ordinary).not.toContain(">Guaranteed<");
  });

  it("is drawn on the chart as a guaranteed stop loss", () => {
    const state = { ...({} as ConsoleState), account: account([held]) } as ConsoleState;
    expect(markersFor(state, market).filter((line) => line.style === "solid").map((line) => line.title)).toEqual(["Guaranteed stop loss"]);
    const ordinary = { ...state, account: account([{ ...held, levels: { ...STOP, guaranteed: false } }]) } as ConsoleState;
    expect(markersFor(ordinary, market).filter((line) => line.style === "solid").map((line) => line.title)).toEqual(["Stop loss"]);
  });
});
