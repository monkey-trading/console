/** Tests for where a pair of linked orders shows: the ticket's choice, its shapes, fields and refusals, and Orders. */

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { fixedFromInt } from "@/lib/fixed";
import type { AccountModel } from "@/lib/models";
import { checkPair, type PairDraft } from "@/lib/pair";
import type { ConsoleState } from "@/lib/store/state";
import { btcAt } from "@/lib/ticket-fixtures";

import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { DealTicket } from "./DealTicket";
import { OrdersView } from "./OrdersView";
import { PairChoice } from "./PairChoice";
import { PairInputs } from "./PairInputs";
import { PairShapes } from "./PairShapes";

const market = await btcAt(100_000);
const account = (orders: AccountModel["orders"] = []): AccountModel => ({ balance: fixedFromInt(10_000), unfinalised: 0n, equity: fixedFromInt(10_000), margin: 0n, positions: [], orders });

function Seed({ patch }: { patch: Partial<ConsoleState> }) {
  const { store } = useSession();
  store.patch({ markets: [market], selected: 1, signatures: "none", ...patch });
  return null;
}
/** The screen's markup, its apostrophes as written. */
const render = (screen: ReactNode, patch: Partial<ConsoleState> = {}) => renderToStaticMarkup(createElement(ConsoleProvider, null, createElement(Seed, { patch }), screen)).replaceAll("&#x27;", "'");
const plain = (html: string) => html.replace(/<[^>]*>/g, "|").split("|").filter((cell) => cell !== "");

describe("the ticket's choice between one order and a pair", () => {
  it("is offered once the server runs V99, with the single order chosen, and not before", () => {
    const html = render(createElement(DealTicket), { protocolVersion: 99 });
    expect(html).toMatch(/<fieldset[^>]*><legend class="sr-only">Order entry<\/legend><button type="button" aria-pressed="true"[^>]*>Single order<\/button><button type="button" aria-pressed="false"[^>]*>One cancels the other<\/button><\/fieldset>/);
    // The single order's own fields stay.
    expect(html).toContain("Order type");
    for (const version of [98, null]) expect(render(createElement(DealTicket), { protocolVersion: version })).not.toContain("One cancels the other");
  });

  it("holds the choice's row, unseen and inert, while the protocol version is still to be read, so the controls below do not move when it lands", () => {
    const html = render(createElement(DealTicket), { protocolVersion: null, houseStateStatus: "pending" });
    expect(html).toMatch(/<div aria-hidden="true" inert="" class="invisible">.*?Single order.*?One cancels the other.*?<\/div>/);
    // The take profit and stop loss section waits for the version too, so its space is held the same way, with its choices as the newest version offers them.
    expect(html).toMatch(/<div aria-hidden="true" inert="" class="invisible"><fieldset[^>]*><legend[^>]*>.*?Take profit and stop loss \(optional\).*?Trailing stop.*?<\/div>/);
    expect(render(createElement(DealTicket), { protocolVersion: 99, houseStateStatus: "read" })).not.toContain('class="invisible"><fieldset class="mt-4"');
    // Once the read has landed without a version, or failed, nothing is held: a lasting failure would leave a blank row.
    for (const houseStateStatus of ["read", "unavailable", "failed"] as const) expect(render(createElement(DealTicket), { protocolVersion: null, houseStateStatus })).not.toContain("One cancels the other");
    // Once the version is read the real row stands in its place, and no hidden copy remains.
    const shown = render(createElement(DealTicket), { protocolVersion: 99, houseStateStatus: "read" });
    expect(shown).not.toContain('class="invisible"><fieldset');
    expect(shown.match(/One cancels the other/g)).toHaveLength(1);
  });

  it("shows the pair as chosen when it is", () => {
    expect(render(createElement(PairChoice, { pair: true, onChange: () => undefined }))).toMatch(/aria-pressed="false"[^>]*>Single order<\/button><button type="button" aria-pressed="true"[^>]*>One cancels the other/);
  });
});

describe("the pair's shapes", () => {
  const shapes = (shape: "breakout" | "exit", held: bigint) => render(createElement(PairShapes, { shape, onShape: () => undefined, held, symbol: "BTC-USD" }));

  it("name the breakout and say what it places", () => {
    const html = shapes("breakout", 0n);
    expect(html).toMatch(/<div role="radiogroup" aria-label="Type of pair"/);
    expect(html).toMatch(/<input type="radio"[^>]* checked=""[^>]*\/>Breakout<\/label>/);
    expect(html).toContain("A breakout places a buy stop above the market price and a sell stop below it. Whichever is reached first is executed, and the other order is cancelled.");
    expect(html).not.toContain("Your BTC-USD position");
  });

  it("name the exit, say what it places and the position it reduces", () => {
    const html = shapes("exit", fixedFromInt(-2));
    expect(html).toMatch(/<input type="radio"[^>]* checked=""[^>]*\/>Exit<\/label>/);
    expect(html).toContain("An exit places a take profit and a stop loss for your open position.");
    expect(html).toContain("Your BTC-USD position is short 2.000000 contracts.");
  });

  it("say an exit needs a position while none is held", () => {
    const html = shapes("exit", 0n);
    expect(html).toContain("Exit orders need an open position in this market.");
    expect(html).not.toContain("Whichever is reached first closes the position");
  });
});

describe("the pair's fields", () => {
  const draft = (patch: Partial<PairDraft> = {}): PairDraft => ({ shape: "breakout", size: "0.1", prices: ["101000", "99000"], ...patch });
  const fields = (d: PairDraft, held = 0n) => {
    const check = checkPair(market, d, held, null);
    if (check === null) throw new Error("the shape has legs");
    return render(createElement(PairInputs, { market, draft: d, check, onSize: () => undefined, onPrice: () => undefined }));
  };

  it("are a price for each leg, named for it, and a size, with the prices as typed", () => {
    const html = fields(draft());
    expect(html).toMatch(/<label[^>]*>Buy stop price<\/label><input[^>]* value="101000"/);
    expect(html).toMatch(/<label[^>]*>Sell stop price<\/label><input[^>]* value="99000"/);
    expect(html).toMatch(/<label[^>]*>Size \(contracts\)<\/label><input[^>]* value="0\.1"/);
    expect(html).toContain("1 contract = 1 BTC · Both orders are for the size entered here");
  });

  it("name the exit's legs", () => {
    const html = fields(draft({ shape: "exit", size: "1", prices: ["110000", "90000"] }), fixedFromInt(1));
    expect(html).toMatch(/<label[^>]*>Take profit price<\/label>/);
    expect(html).toMatch(/<label[^>]*>Stop loss price<\/label>/);
  });

  it("say what stops a price under the fields, marking its field invalid, and prompt for an empty one without", () => {
    const html = fields(draft({ prices: ["99000", ""] }));
    expect(html).toContain("The buy stop price must be above the market price. The market price is now 100,000.00,");
    expect(html).toContain("Enter the sell stop price.");
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<p class="mt-1 text-fg-3">Enter the sell stop price\.<\/p>/);
  });

  it("read out only each problem's first sentence, which names no price, as the market moves", () => {
    const status = fields(draft({ prices: ["99000", ""] })).match(/<p role="status" class="sr-only">(.*?)<\/p>/)?.[1];
    expect(status).toBe("The buy stop price must be above the market price. Enter the sell stop price.");
  });

  it("say what stops the size", () => {
    expect(plain(fields(draft({ shape: "exit", size: "3", prices: ["110000", "90000"] }), fixedFromInt(1)))).toContain("The size is larger than your BTC-USD position of 1.000000 contracts. An exit order cannot be larger than the position. Enter a smaller size.");
  });
});

describe("working orders that are a pair", () => {
  const orders: AccountModel["orders"] = [
    { order_id: 7, client_id: 1, market: 1, side: "buy", qty: "0.1", kind: { kind: "stop", price: "101000" }, reduce_only: false, link: 8 },
    { order_id: 8, client_id: 2, market: 1, side: "sell", qty: "0.1", kind: { kind: "stop", price: "99000" }, reduce_only: false, link: 7 },
    { order_id: 9, client_id: 3, market: 1, side: "buy", qty: "0.2", kind: { kind: "limit", price: "90000" }, reduce_only: false },
  ];
  const html = render(createElement(OrdersView), { account: account(orders) });
  const rows = (html.split("<tbody>")[1] ?? "").split("</tr>").map((r) => plain(r));

  it("are listed with the other leg named, each leg's Cancel saying that both go", () => {
    expect(rows[0]).toEqual(["7", "BTC-USD", "Buy", "stop", "Linked with order 8", "0.100000", "101,000.00", "—", "—", "Cancel both"]);
    expect(rows[1]).toEqual(["8", "BTC-USD", "Sell", "stop", "Linked with order 7", "0.100000", "99,000.00", "—", "—", "Cancel both"]);
    expect(html).toContain('aria-label="Cancel both: orders 7 and 8, which are linked"');
    expect(html).toContain('aria-label="Cancel both: orders 8 and 7, which are linked"');
  });

  it("leave an order that is not a pair as it was, with a plain Cancel", () => {
    expect(rows[2]).toEqual(["9", "BTC-USD", "Buy", "limit", "0.200000", "90,000.00", "—", "—", "Cancel"]);
    expect(html).toContain('aria-label="Cancel order 9"');
  });

  it("show the link and Cancel both on the card, below the table's width, and count both legs in Cancel all", () => {
    const card = (html.split("<ul")[1] ?? "").split("</ul>")[0] ?? "";
    expect(card).toContain("Linked with order 8");
    expect(card).toContain("Linked with order 7");
    expect(card.match(/>Cancel both<\/button>/g)).toHaveLength(2);
    expect(html).toContain("Cancel all (3)");
  });
});

describe("market info beside a pair", () => {
  it("leaves out the figures of a single order, which a pair does not send, and keeps the market's own", async () => {
    const { MarketInfo } = await import("./MarketInfo");
    const { previewTicket } = await import("@/lib/ticket");
    const preview = previewTicket({ market, side: "buy", qty: fixedFromInt(1), slippageBps: 25, resting: false, triggerPrice: null, account: null, houseNav: fixedFromInt(20_000_000) });
    const info = (forOrder: boolean) => render(createElement(MarketInfo, { market, spreadTiers: market.view.spread_tiers, ownBands: false, preview, side: "buy", price: fixedFromInt(100_000), slippageBps: 25, stress: null, closeoutBps: null, notice: null, paramsNote: null, levelDistance: null, forOrder }));
    for (const label of ["Required margin", "Quoted price", "Worst price allowed", "Margin use after order", "Share of the exposure limit"]) {
      expect(info(true)).toContain(label);
      expect(info(false)).not.toContain(label);
    }
    expect(info(false)).toContain("Market hours");
  });
});
