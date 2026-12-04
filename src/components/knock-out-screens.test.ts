/** Tests for where knock-outs show (V103): the market list, the knock-out ticket, the position row and the take-profit dialog. */

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { KnockOutWire } from "@/lib/engine/knock-out-types";
import { fixedFromInt } from "@/lib/fixed";
import { NO_LEVELS } from "@/lib/levels";
import type { AccountModel, MarketModel, PositionModel } from "@/lib/models";
import type { ConsoleState } from "@/lib/store/state";
import { btcAt } from "@/lib/ticket-fixtures";

import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { KnockOutTicket } from "./KnockOutTicket";
import { LevelsEditor } from "./LevelsEditor";
import { OrderTicket } from "./OrderTicket";
import { PositionsView } from "./PositionsView";
import { Watchlist } from "./Watchlist";

const spot = await btcAt(100_000);
const knockOut = (id: number, symbol: string, direction: KnockOutWire["direction"]): MarketModel => ({ ...spot, id, symbol, name: `Bitcoin ${direction} knock-out`, knockOut: { direction, underlying: 1 }, view: { ...spot.view, id, symbol } });
const bull = knockOut(101, "BTC-USD-BULL", "bull");
const bear = knockOut(102, "BTC-USD-BEAR", "bear");
const held = (market: number): PositionModel => ({ market, qty: fixedFromInt(2), entry: fixedFromInt(100_000), closeout: null, closeFee: null, levels: { ...NO_LEVELS, stopLoss: fixedFromInt(92_000), guaranteed: true, takeProfit: fixedFromInt(110_000) }, knockOut: { level: fixedFromInt(92_000), premium: fixedFromInt(30), margin: fixedFromInt(16_000) } });
const account = (positions: PositionModel[]): AccountModel => ({ balance: fixedFromInt(10_000), unfinalised: 0n, equity: fixedFromInt(10_000), margin: 0n, positions, orders: [] });

function Seed({ patch }: { patch: Partial<ConsoleState> }) {
  const { store } = useSession();
  store.patch({ markets: [spot, bull, bear], selected: 101, signatures: "none", ...patch });
  return null;
}
const render = (screen: ReactNode, patch: Partial<ConsoleState> = {}) => renderToStaticMarkup(createElement(ConsoleProvider, null, createElement(Seed, { patch }), screen)).replaceAll("&#x27;", "'");

describe("the market list", () => {
  it("lists the knock-outs under a heading of their own, each as a product of its market", () => {
    const html = render(createElement(Watchlist));
    expect(html).toContain(">Knock-outs</h2>");
    expect(html).toContain("BTC / USD Bull");
    expect(html).toContain("BTC / USD Bear");
    expect(html).toContain("Bitcoin bull knock-out");
    expect(html.indexOf(">Global watchlist<")).toBeLessThan(html.indexOf(">Knock-outs<"));
    expect(html).not.toMatch(/>BTC-USD-BULL</);
  });

  it("has no such heading where no market is a knock-out", () => {
    expect(render(createElement(Watchlist), { markets: [spot] })).not.toContain("Knock-outs");
  });
});

describe("the ticket", () => {
  it("is the knock-out's for a knock-out market and the deal ticket's for any other", () => {
    expect(render(createElement(OrderTicket))).toContain("Knock-out ticket");
    const plain = render(createElement(OrderTicket), { selected: 1 });
    expect(plain).toContain("Deal ticket");
    expect(plain).not.toContain("Knock-out ticket");
  });

  it("asks for a level and a size, a buy and a sell, and offers no order type or stop loss", () => {
    const html = render(createElement(KnockOutTicket));
    expect(html).toContain("Level (the price at which the position closes)");
    expect(html).toContain("Take profit (optional)");
    expect(html).toContain(">Buy</button>");
    expect(html).toContain(">Sell</button>");
    expect(html).toContain("A knock-out follows the price of its market.");
    for (const absent of [">Limit<", ">Stop<", "Stop loss", "Trailing", "Guarantee"]) expect(html).not.toContain(absent);
  });

  it("says the range of the level the market allows, with the tier's floor where it is not zero", () => {
    expect(render(createElement(KnockOutTicket))).toContain("The level must lie at or below 95,000.00, at least 5% below the price, a range that widens while the market is under stress. Your volume tier needs at least 5%.");
    expect(render(createElement(KnockOutTicket), { markets: [spot, bear], selected: 102 })).toContain("The level must lie at or above 105,000.00, at least 5% above the price");
  });
});

describe("the position row", () => {
  it("shows a bull or bear, held positive, with its level and the most it can lose", () => {
    const html = render(createElement(PositionsView), { account: account([held(101)]) });
    expect(html).toContain("Bull");
    expect(html).toContain("Level 92,000.00, most you can lose $16,000.00");
    expect(html).not.toContain(">Long<");
    expect(render(createElement(PositionsView), { account: account([held(102)]), selected: 102 })).toContain("Bear");
  });

  it("shows a position that is not a knock-out as before", () => {
    const html = render(createElement(PositionsView), { account: account([{ ...held(1), knockOut: undefined }]) });
    expect(html).toContain("Long");
    expect(html).not.toContain("most you can lose");
  });
});

describe("the take-profit dialog of a knock-out", () => {
  const editor = (market: MarketModel, position: PositionModel) => createElement(LevelsEditor, {
    market, position, fields: { takeProfit: "110000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false }, onChange: () => undefined, closing: fixedFromInt(99_980), noClosing: "No closing price is available.", shut: false, capped: null, limits: null, trails: true, guarantee: null, toUsdDown: (a: bigint) => a,
    onCancel: () => undefined, onSend: () => undefined, onSaved: () => undefined, saving: false, onSettled: () => undefined, readOnly: false, describedBy: undefined, onRemovedWithFocus: () => undefined, announced: "", hedged: false,
  });

  it("offers a take profit only: no stop loss, trailing stop or guarantee, whose level is the knock-out's", () => {
    const html = render(editor(bull, held(101)));
    expect(html).toContain(">Take profit · BTC / USD Bull</h2>");
    expect(html).toMatch(/<label[^>]*>Take profit<\/label><input/);
    for (const absent of ["Stop loss", "Trailing", "Guarantee"]) expect(html).not.toContain(absent);
  });

  it("measures a bear's take profit as a short's, below the price, as the position gains when it falls", () => {
    const html = render(editor(bear, held(102)));
    expect(html).toContain("A new or moved take profit must be at least 0.3% below that closing price");
  });
});

describe("the profit and loss of a knock-out", () => {
  const down = knockOut(102, "BTC-USD-BEAR", "bear");
  const falling = { ...down, mark: fixedFromInt(90_000) };
  const pnl = (html: string) => /Profit and loss <\/span>(-?\$[\d,.]+)/.exec(html)?.[1];

  it("is a gain for a bear when its price falls, whichever way the position is shown", () => {
    const bearHeld = { ...held(102), entry: fixedFromInt(100_000) };
    const html = render(createElement(PositionsView), { markets: [spot, bull, falling], account: account([bearHeld]), selected: 102 });
    expect(pnl(html)).toMatch(/^\$\d/);
    // A bull on the same fall is a loss.
    const bullHeld = { ...held(101), entry: fixedFromInt(100_000) };
    const bullFalling = { ...bull, mark: fixedFromInt(90_000) };
    expect(pnl(render(createElement(PositionsView), { markets: [spot, bullFalling], account: account([bullHeld]), selected: 101 }))).toMatch(/^-\$/);
  });
});
