/** Tests for where a trailing stop shows: the ticket's choice of stop, the position's dialog and row, and the working orders that carry one. */

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { fixedFromInt, parseFixed } from "@/lib/fixed";
import { fieldsOf } from "@/lib/level-draft";
import type { AccountModel, MarketModel, PositionModel } from "@/lib/models";
import type { ConsoleState } from "@/lib/store/state";
import { btcAt } from "@/lib/ticket-fixtures";

import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { DealTicket } from "./DealTicket";
import { LevelsEditor } from "./LevelsEditor";
import { OrdersView } from "./OrdersView";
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

describe("the trailing stop's choice and field", () => {
  const TRAIL_LEVELS = { takeProfit: fixedFromInt(102_000), stopLoss: null, trailBps: 150, guaranteed: false };
  const trailing: PositionModel = { ...position, levels: TRAIL_LEVELS, trailingStop: fixedFromInt(98_500) };
  const row = (html: string) => (html.split("<tbody>")[1] ?? "").split("</tr>")[0] ?? "";
  const controls = (html: string) => [...html.matchAll(/<button type="button" id="[^"]*-levels-control-[^"]*"[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[1], m[2]?.replace(/<[^>]*>/g, "|")]);

  it("is offered on the ticket beside the stop loss once the server runs V96, and not before", () => {
    const html = render(createElement(DealTicket), { protocolVersion: 96 });
    expect(html).toMatch(/<div role="radiogroup" aria-label="Type of stop"[^>]*><label[^>]*><input type="radio"[^>]* checked=""[^>]*\/>Stop loss price<\/label><label[^>]*><input type="radio"[^>]*\/>Trailing stop<\/label><\/div>/);
    expect(html).toMatch(/<label[^>]*>Stop loss<\/label><input/);
    expect(html).not.toContain("Trailing distance (%)");
    expect(render(createElement(DealTicket), { protocolVersion: 95 })).not.toContain("Type of stop");
    expect(render(createElement(DealTicket), { protocolVersion: 95 })).toMatch(/<label[^>]*>Stop loss<\/label><input/);
    expect(render(createElement(DealTicket), { markets: [older], protocolVersion: 96 })).not.toContain("Type of stop");
  });

  it("opens in a position's dialog as the position holds it: the distance in percent, in a field of its own, with what a trailing stop does", () => {
    const dialog = (patch: Partial<Parameters<typeof LevelsEditor>[0]> = {}) => createElement(LevelsEditor, {
      market, position: trailing, fields: fieldsOf(TRAIL_LEVELS), onChange: () => undefined, closing: fixedFromInt(99_980), noClosing: "No closing price is available.", shut: false, capped: null, limits: null, trails: true, guarantee: null, toUsdDown: (x) => x,
      onCancel: () => undefined, onSend: () => undefined, onSaved: () => undefined, saving: false, onSettled: () => undefined, readOnly: false, describedBy: undefined, onRemovedWithFocus: () => undefined, announced: "", hedged: false, ...patch,
    });
    const html = render(dialog());
    expect(html).toMatch(/<label[^>]*>Trailing distance \(%\)<\/label><input[^>]* value="1\.5"/);
    expect(html).toMatch(/<input type="radio"[^>]*checked=""[^>]*\/>Trailing stop<\/label>/);
    expect(html).not.toMatch(/<label[^>]*>Stop loss<\/label>/);
    expect(html).toContain("A trailing stop follows the best price the market reaches after it is set, at the distance you choose, and never moves against your position. Like a stop loss, it closes your entire position when its closing price reaches it, and may be executed at a worse price if the market gaps.");
    // The distance held is not measured again, so nothing is offered to save, and the starting level is not claimed.
    expect(html).not.toContain("would start at");
    expect(html).toMatch(/<button type="submit" aria-disabled="true"[^>]*>Save<\/button>/);
    const moved = render(dialog({ fields: { ...fieldsOf(TRAIL_LEVELS), trail: "1" } }));
    expect(moved).toContain("The trailing stop would start at 99,000.00");
    expect(moved).toMatch(/<button type="submit" aria-disabled="false"[^>]*>Save<\/button>/);
    expect(render(dialog({ fields: { ...fieldsOf(TRAIL_LEVELS), trail: "0.1" } }))).toContain("Trailing distance outside the limits.");
  });

  it("shows on the position row the level the stop stands at, its distance beneath, in the table and on the card, named for both", () => {
    const html = render(createElement(PositionsView), { account: account([trailing]) });
    const name = "Change take profit and stop loss for your BTC-USD long position: take profit 102,000.00, trailing stop 98,500.00, trailing 1.5%";
    expect(controls(html)).toEqual([[name, "102,000.00 / 98,500.00 (trailing 1.5%)"], [name, "|102,000.00||98,500.00||Trailing 1.5%|"]]);
    expect(row(html)).toContain(`<span class="block text-label ${LEVEL}">Trailing 1.5%</span>`);
  });

  it("shows the level the stop stands at to the market's places, though the engine computes it to nine", () => {
    const html = render(createElement(PositionsView), { account: account([{ ...trailing, trailingStop: parseFixed("98500.123456789") ?? 0n }]) });
    expect(controls(html)[0]?.[1]).toBe("102,000.00 / 98,500.12 (trailing 1.5%)");
  });

  it("shows a dash for a stop the account read has not yet given a level", () => {
    const html = render(createElement(PositionsView), { account: account([{ ...trailing, trailingStop: undefined }]) });
    expect(controls(html)[0]).toEqual(["Change take profit and stop loss for your BTC-USD long position: take profit 102,000.00, trailing stop, trailing 1.5%", "102,000.00 / — (trailing 1.5%)"]);
  });

  it("shows a working order's distance in place of a stop loss price", () => {
    const orders: AccountModel["orders"] = [{ order_id: 7, client_id: 1, market: 1, side: "buy", qty: "0.1", kind: { kind: "limit", price: "95000" }, reduce_only: false, take_profit: "98000", trail_bps: 35 }];
    const rows = (render(createElement(OrdersView), { account: account([], orders) }).split("<tbody>")[1] ?? "").split("</tr>").map((r) => r.replace(/<[^>]*>/g, "|").split("|").filter((cell) => cell !== ""));
    expect(rows[0]).toEqual(["7", "BTC-USD", "Buy", "limit", "0.100000", "95,000.00", "98,000.00", "Trailing 0.35%", "Cancel"]);
  });
});
