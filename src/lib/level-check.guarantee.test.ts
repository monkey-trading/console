/** Tests for a guaranteed stop loss on the deal ticket and in the position editor: when it is offered, what names it, and what stops it. */

import { describe, expect, it } from "vitest";

import { fixedFromInt, type Fixed } from "./fixed";
import { checkEditorLevels, checkTicketLevels, EMPTY_FIELDS, type EditorLevelsInput, type LevelFields, type TicketLevelsInput } from "./level-check";
import { NO_LEVELS } from "./levels";
import { btcAt, q } from "./ticket-fixtures";
import type { TicketLimits } from "./tier-view";

const market = await btcAt(100_000);
const usd = (x: Fixed) => x;
const limits: TicketLimits = { tier: 0, bestPriceBound: null, leverage: null, weekendSets: false, orderLimit: 25, resting: 0, levelSlots: 0 };
const TERMS = { spec: { premium_tenth_bps: 50, min_distance_bps: 100, gap_budget_bps: 1_000, cap_bps: 2_000 }, multiplierBps: 10_000, toUsdUp: usd };
const guaranteed = (stopLoss: string, patch: Partial<LevelFields> = {}): LevelFields => ({ ...EMPTY_FIELDS, stopLoss, guaranteed: true, ...patch });

/** A market buy of 1 BTC with nothing held; the long would close at 99,980, where a guaranteed stop must lie at 98,980.20 or lower. */
const ticket = (patch: Partial<TicketLevelsInput>): TicketLevelsInput => ({
  market, side: "buy", qty: fixedFromInt(1), resting: false, price: q("100020"), held: 0n, heldLevels: NO_LEVELS, closing: q("99980"), capped: null, unmeasured: null, limits, trails: true, guarantee: TERMS, fields: EMPTY_FIELDS, toUsdDown: usd, ...patch,
});

describe("the ticket's guaranteed stop", () => {
  it("is named by a stop loss price marked guaranteed, with the premium it would charge on the position the order leaves", () => {
    const check = checkTicketLevels(ticket({ fields: guaranteed("98000") }));
    expect(check).toMatchObject({ blocked: false, guarantee: true, named: { stopLoss: q("98000"), guaranteed: true } });
    expect(check?.guaranteeNote).toContain("$49.00");
  });

  it("charges the premium on the whole position an add leaves, not on the size the order adds", () => {
    const check = checkTicketLevels(ticket({ held: fixedFromInt(1), fields: guaranteed("98000") }));
    expect(check?.guaranteeNote).toContain("$98.00");
  });

  it("is stopped closer to the closing price than the market's distance, naming the nearest level, and passes at it", () => {
    expect(checkTicketLevels(ticket({ fields: guaranteed("98980.21") }))?.problems.stop_loss).toContain("Set a stop loss of 98,980.20 or lower.");
    expect(checkTicketLevels(ticket({ fields: guaranteed("98980.2") }))?.blocked).toBe(false);
  });

  it("is widened by the market's stress level", () => {
    const stressed = { ...TERMS, multiplierBps: 30_000 };
    expect(checkTicketLevels(ticket({ guarantee: stressed, fields: guaranteed("98000") }))?.problems.stop_loss).toContain("at least 3% below");
  });

  it("needs a valid stop loss price, which an empty or unreadable field does not give", () => {
    expect(checkTicketLevels(ticket({ fields: guaranteed("") }))).toMatchObject({ blocked: false, named: { guaranteed: false }, guaranteeNote: null });
    expect(checkTicketLevels(ticket({ fields: guaranteed("9x") }))?.named.guaranteed).toBe(false);
  });

  it("is not offered for an order that only reduces the position", () => {
    const check = checkTicketLevels(ticket({ side: "sell", held: fixedFromInt(1), qty: fixedFromInt(1), fields: guaranteed("98000") }));
    expect(check).toMatchObject({ guarantee: false, named: { guaranteed: false } });
  });

  it("is not offered for a working order, and a flag typed for one is not sent", () => {
    const check = checkTicketLevels(ticket({ resting: true, price: q("99000"), fields: guaranteed("97000") }));
    expect(check).toMatchObject({ guarantee: false, named: { stopLoss: q("97000"), guaranteed: false }, guaranteeNote: null });
  });

  it("is not offered where the market lists none, and not named with a trailing stop", () => {
    expect(checkTicketLevels(ticket({ guarantee: null, fields: guaranteed("98000") }))).toMatchObject({ guarantee: false, named: { guaranteed: false } });
    const trailing = checkTicketLevels(ticket({ fields: guaranteed("98000", { stopMode: "trail", trail: "2" }) }));
    expect(trailing?.named).toMatchObject({ guaranteed: false, trailBps: 200 });
  });

  it("is estimated as a stop loss that closes at exactly its level", () => {
    expect(checkTicketLevels(ticket({ fields: guaranteed("98000") }))?.estimates.stop_loss).toBe(fixedFromInt(-2_020));
  });

  it("says the premium on the larger position when an add names no stop and keeps the one held, without measuring it", () => {
    const held = { takeProfit: null, stopLoss: q("99500"), trailBps: null, guaranteed: true };
    const check = checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, fields: EMPTY_FIELDS }));
    expect(check).toMatchObject({ blocked: false, named: NO_LEVELS });
    expect(check?.guaranteeNote).toContain("$99.50");
    // A stop it names replaces it, and a reversal keeps none.
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, fields: { ...EMPTY_FIELDS, stopLoss: "97000" } }))?.guaranteeNote).toBeNull();
    expect(checkTicketLevels(ticket({ held: fixedFromInt(-1), heldLevels: held, fields: EMPTY_FIELDS }))?.guaranteeNote).toBeNull();
  });

  it("says the premium on the larger position for an add that names only a take profit", () => {
    const held = { takeProfit: null, stopLoss: q("99500"), trailBps: null, guaranteed: true };
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, fields: { ...EMPTY_FIELDS, takeProfit: "101000" } }))?.guaranteeNote).toContain("$99.50");
    // Trailing mode with no distance typed names no stop either.
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, fields: { ...EMPTY_FIELDS, stopMode: "trail" } }))?.guaranteeNote).toContain("$99.50");
  });

  it("holds a guaranteed stop's distance unchecked while the market's stress terms are not current", () => {
    const check = checkTicketLevels(ticket({ guarantee: { ...TERMS, multiplierBps: null }, fields: guaranteed("98000") }));
    expect(check).toMatchObject({ blocked: true, problems: { stop_loss: expect.stringContaining("cannot be checked at the moment") } });
  });

  it("leaves a stop an add already holds guaranteed unmeasured, but measures a new guarantee on a stop held ordinary", () => {
    const held = { takeProfit: null, stopLoss: q("99000"), trailBps: null, guaranteed: true };
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: held, fields: guaranteed("99000") }))?.problems.stop_loss).toBeNull();
    expect(checkTicketLevels(ticket({ held: fixedFromInt(1), heldLevels: { ...held, guaranteed: false }, fields: guaranteed("99000") }))?.problems.stop_loss).toContain("Guaranteed stop too close");
  });
});

/** A long of 1 BTC entered at 99,000 holding a guaranteed stop at 98,000, closing at 99,980. */
const HELD = { takeProfit: null, stopLoss: q("98000"), trailBps: null, guaranteed: true };
const editor = (patch: Partial<EditorLevelsInput>): EditorLevelsInput => ({
  market, qty: fixedFromInt(1), entry: fixedFromInt(99_000), held: HELD, closing: q("99980"), noClosing: "No closing price.", shut: false, capped: null, limits, trails: false, guarantee: TERMS, fields: guaranteed("98000"), toUsdDown: usd, ...patch,
});

describe("the position editor's guaranteed stop", () => {
  it("offers no save for the stop as it is held, and one for guaranteeing a stop held ordinary", () => {
    expect(checkEditorLevels(editor({}))).toMatchObject({ changed: false, blocked: false });
    expect(checkEditorLevels(editor({ held: { ...HELD, guaranteed: false } }))).toMatchObject({ changed: true, blocked: false, named: { guaranteed: true } });
  });

  it("measures a stop that becomes guaranteed, though it lies where it did", () => {
    const check = checkEditorLevels(editor({ held: { ...HELD, stopLoss: q("99500"), guaranteed: false }, fields: guaranteed("99500") }));
    expect(check.problems.stop_loss).toContain("Guaranteed stop too close");
    expect(check.blocked).toBe(true);
  });

  it("makes a guaranteed stop ordinary, or removes it, with no check at all", () => {
    expect(checkEditorLevels(editor({ fields: { ...EMPTY_FIELDS, stopLoss: "98000" } }))).toMatchObject({ changed: true, blocked: false, named: { stopLoss: q("98000"), guaranteed: false } });
    expect(checkEditorLevels(editor({ fields: EMPTY_FIELDS }))).toMatchObject({ changed: true, blocked: false, named: NO_LEVELS });
  });

  describe("while its market is shut", () => {
    const shut = (patch: Partial<EditorLevelsInput>) => editor({ closing: null, shut: true, ...patch });

    it("moves a guaranteed stop further away, and no other change that needs a price", () => {
      expect(checkEditorLevels(shut({ fields: guaranteed("97000") }))).toMatchObject({ changed: true, blocked: false, general: null });
      const nearer = checkEditorLevels(shut({ fields: guaranteed("98500") }));
      expect(nearer.blocked).toBe(true);
      expect(nearer.problems.stop_loss).toContain("While this market is closed or has no price, a guaranteed stop loss can only be moved further away");
      expect(checkEditorLevels(shut({ held: { ...HELD, guaranteed: false }, fields: guaranteed("98000") })).blocked).toBe(true);
    });

    it("is read from the market's state, not from whether the console has an estimate of the close: a shut market with a mark is held to the same rules", () => {
      const estimated = (patch: Partial<EditorLevelsInput>) => editor({ shut: true, ...patch });
      expect(checkEditorLevels(estimated({ fields: guaranteed("97000") }))).toMatchObject({ changed: true, blocked: false, problems: { stop_loss: null } });
      // A move further away is not measured against the estimate, whatever the stress has widened the distance to.
      const stressed = { ...TERMS, multiplierBps: 30_000 };
      expect(checkEditorLevels(estimated({ guarantee: stressed, fields: guaranteed("97000") })).blocked).toBe(false);
      expect(checkEditorLevels(estimated({ fields: guaranteed("98500") })).problems.stop_loss).toContain("While this market is closed or has no price");
      expect(checkEditorLevels(estimated({ held: { ...HELD, guaranteed: false }, fields: guaranteed("98000") })).problems.stop_loss).toContain("While this market is closed or has no price");
    });

    it("gives the shut-market reason before the ordinary distance, which the console's estimate of the close would otherwise give", () => {
      const check = checkEditorLevels(editor({ shut: true, fields: guaranteed("99800") }));
      expect(check.problems.stop_loss).toContain("While this market is closed or has no price");
      expect(check.problems.stop_loss).not.toContain("Set a stop loss of");
    });

    it("says nothing of a shut market for an open one whose close the console cannot yet estimate", () => {
      const check = checkEditorLevels(editor({ closing: null, shut: false, fields: guaranteed("97000") }));
      expect(check.problems.stop_loss).toBeNull();
      expect(check.general).toBe("No closing price.");
    });

    it("makes a guaranteed stop ordinary, or removes it", () => {
      expect(checkEditorLevels(shut({ fields: { ...EMPTY_FIELDS, stopLoss: "98000" } }))).toMatchObject({ changed: true, blocked: false });
      expect(checkEditorLevels(shut({ fields: EMPTY_FIELDS }))).toMatchObject({ changed: true, blocked: false });
    });

    it("moves a short's stop further, upward", () => {
      const short = { held: { ...HELD, stopLoss: q("102000") }, qty: fixedFromInt(-1) };
      expect(checkEditorLevels(shut({ ...short, fields: guaranteed("103000") }))).toMatchObject({ blocked: false });
      expect(checkEditorLevels(shut({ ...short, fields: guaranteed("101000") })).blocked).toBe(true);
    });
  });

  it("says the premium the position's stop would charge, and nothing for a market that offers none", () => {
    expect(checkEditorLevels(editor({})).guaranteeNote).toContain("$49.00");
    expect(checkEditorLevels(editor({ guarantee: null }))).toMatchObject({ guarantee: false, guaranteeNote: null, named: { guaranteed: false } });
  });
});
