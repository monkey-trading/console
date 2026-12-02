/** Tests for the Positions tab's levels draft: which position it belongs to, and what a save that lands later does to it. */

import { describe, expect, it } from "vitest";

import { fixedFromInt } from "./fixed";
import { dialogAnnouncement, fieldsOf, focusUnmoved, landedSave, openDraft, positionClosed, savePending, sentFrom, type HeldPosition, type LevelsDraft } from "./level-draft";
import { NO_LEVELS } from "./levels";

const OWNER = "0xabc";
const LEVELS = { takeProfit: fixedFromInt(105_000), stopLoss: fixedFromInt(95_000), trailBps: null, guaranteed: false };
const HELD: HeldPosition = { market: 1, levels: LEVELS };
/** A draft opened on `LEVELS`, its take profit as it opened and its stop loss edited. */
const DRAFT: LevelsDraft = { market: 1, owner: OWNER, base: LEVELS, sent: [], fields: { takeProfit: "105000", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false }, instance: 3 };

describe("fieldsOf", () => {
  it("prefills each level as the plain digits it was set with, and a level not set as empty", () => {
    expect(fieldsOf({ takeProfit: fixedFromInt(105_000), stopLoss: null, trailBps: null, guaranteed: false })).toEqual({ takeProfit: "105000", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false });
    expect(fieldsOf(NO_LEVELS)).toEqual({ takeProfit: "", stopLoss: "", trail: "", stopMode: "price" as const, guaranteed: false });
  });
});

describe("a trailing stop's fields", () => {
  const TRAIL = { takeProfit: null, stopLoss: null, trailBps: 150, guaranteed: false };

  it("prefills a trailing stop as its distance in percent, with the trailing choice made, and keeps a stop loss price empty", () => {
    expect(fieldsOf(TRAIL)).toEqual({ takeProfit: "", stopLoss: "", trail: "1.5", stopMode: "trail", guaranteed: false });
    expect(fieldsOf({ ...TRAIL, trailBps: 5, guaranteed: false }).trail).toBe("0.05");
  });

  it("takes a stop changed elsewhere whole, a trailing stop replacing the stop loss shown, while a stop the trader edited stays", () => {
    const opened = openDraft({ ...DRAFT, fields: fieldsOf(LEVELS) }, OWNER, [HELD]);
    const trailed = { takeProfit: LEVELS.takeProfit, stopLoss: null, trailBps: 150, guaranteed: false };
    expect(openDraft(opened, OWNER, [{ ...HELD, levels: trailed }])?.fields).toEqual({ takeProfit: "105000", stopLoss: "", trail: "1.5", stopMode: "trail", guaranteed: false });
    // A choice of the other stop, made and not yet typed in, is an edit: the position changing under it does not take it back.
    const switched = { ...DRAFT, fields: { ...fieldsOf(LEVELS), stopMode: "trail" as const, guaranteed: false } };
    expect(openDraft(switched, OWNER, [{ ...HELD, levels: trailed }])?.fields).toEqual({ takeProfit: "105000", stopLoss: "95000", trail: "", stopMode: "trail", guaranteed: false });
  });

  it("keeps the draft while the position holds the trailing distance it opened with, and treats another distance as a change from elsewhere", () => {
    const draft = { ...DRAFT, base: TRAIL, fields: fieldsOf(TRAIL) };
    expect(openDraft(draft, OWNER, [{ ...HELD, levels: TRAIL }])).toBe(draft);
    expect(openDraft(draft, OWNER, [{ ...HELD, levels: { ...TRAIL, trailBps: 200, guaranteed: false } }])?.fields).toEqual({ takeProfit: "", stopLoss: "", trail: "2", stopMode: "trail", guaranteed: false });
  });
});

describe("a guaranteed stop's field", () => {
  const GUARANTEED = { takeProfit: null, stopLoss: fixedFromInt(98_000), trailBps: null, guaranteed: true };

  it("prefills as chosen for a guaranteed stop, and not for any other", () => {
    expect(fieldsOf(GUARANTEED)).toEqual({ takeProfit: "", stopLoss: "98000", trail: "", stopMode: "price", guaranteed: true });
    expect(fieldsOf({ ...GUARANTEED, guaranteed: false }).guaranteed).toBe(false);
  });

  it("is taken with the stop it belongs to when the position changes under the draft, and kept once the trader has changed it", () => {
    const opened = { ...DRAFT, base: { ...GUARANTEED, guaranteed: false }, fields: fieldsOf({ ...GUARANTEED, guaranteed: false }) };
    expect(openDraft(opened, OWNER, [{ ...HELD, levels: GUARANTEED }])?.fields).toMatchObject({ stopLoss: "98000", guaranteed: true });
    const chosen = { ...opened, fields: { ...opened.fields, guaranteed: true } };
    expect(openDraft(chosen, OWNER, [{ ...HELD, levels: { ...GUARANTEED, guaranteed: false, stopLoss: fixedFromInt(97_000) } }])?.fields).toMatchObject({ stopLoss: "98000", guaranteed: true });
  });
});

describe("openDraft", () => {
  it("keeps the draft, unchanged, while its account holds a position in its market with the levels it opened with", () => {
    expect(openDraft(DRAFT, OWNER, [{ ...HELD, market: 2 }, HELD])).toBe(DRAFT);
    expect(openDraft(null, OWNER, [HELD])).toBeNull();
  });

  it("drops it once another account is connected, or none", () => {
    expect(openDraft(DRAFT, "0xdef", [HELD])).toBeNull();
    expect(openDraft(DRAFT, null, [HELD])).toBeNull();
  });

  it("drops it once the account holds no position in its market", () => {
    expect(openDraft(DRAFT, OWNER, [])).toBeNull();
    expect(openDraft(DRAFT, OWNER, [{ ...HELD, market: 2 }])).toBeNull();
  });

  it("takes levels changed by anything but its own save as its base, a field still showing the old level showing the new one and an edited field kept", () => {
    const moved = { takeProfit: fixedFromInt(106_000), stopLoss: fixedFromInt(96_000), trailBps: null, guaranteed: false };
    expect(openDraft(DRAFT, OWNER, [{ ...HELD, levels: moved }])).toEqual({ ...DRAFT, base: moved, fields: { takeProfit: "106000", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false } });
    // A reversal removes the levels: the take profit as it opened goes, and the edited stop loss stays for the check to measure on the new side.
    expect(openDraft(DRAFT, OWNER, [{ ...HELD, levels: NO_LEVELS }])).toEqual({ ...DRAFT, base: NO_LEVELS, fields: { takeProfit: "", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false } });
  });

  it("keeps it while the position holds the levels it opened with or those any of its own saves sent, taking the newest the account shows as its base", () => {
    const first = { ...LEVELS, stopLoss: fixedFromInt(94_000) };
    const second = { ...LEVELS, stopLoss: fixedFromInt(93_000) };
    const sending = sentFrom(sentFrom(DRAFT, first), second);
    expect(sending.sent).toEqual([first, second]);
    expect(openDraft(sending, OWNER, [HELD])).toBe(sending);
    expect(openDraft(sending, OWNER, [{ ...HELD, levels: first }])).toEqual({ ...sending, base: first, sent: [second] });
    expect(openDraft(sending, OWNER, [{ ...HELD, levels: second }])).toEqual({ ...sending, base: second, sent: [] });
    // Levels none of its saves sent are a change from elsewhere, which leaves the saves still on their way.
    expect(openDraft(sending, OWNER, [{ ...HELD, levels: NO_LEVELS }])).toEqual({ ...sending, base: NO_LEVELS, fields: { takeProfit: "", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false } });
    // Once the account shows a later save's levels, the levels before them are no longer the position's, but a change from elsewhere.
    const shown = openDraft(sending, OWNER, [{ ...HELD, levels: second }]);
    expect(openDraft(shown, OWNER, [HELD])).toEqual({ ...shown, base: LEVELS });
  });

  it("keeps newer fields typed while a save was on its way when the save lands but its account read fails", () => {
    const sent = { ...LEVELS, stopLoss: fixedFromInt(94_000) };
    const typed = { ...sentFrom(DRAFT, sent), fields: { takeProfit: "106000", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false } };
    // The save lands with other fields open, so it is announced and leaves the draft as it is.
    expect(landedSave(typed, 3, DRAFT.fields)).toBe("announce");
    // The account read after it failed, so the account still shows the levels the editor opened with.
    expect(openDraft(typed, OWNER, [HELD])).toBe(typed);
    // The next read shows the save's levels, which become the base, the fields typed still open.
    expect(openDraft(typed, OWNER, [{ ...HELD, levels: sent }])).toEqual({ ...typed, base: sent, sent: [] });
  });
});

describe("positionClosed", () => {
  it("says the position closed only while its account is still connected and holds nothing in its market", () => {
    expect(positionClosed(DRAFT, OWNER, [])).toBe(true);
    expect(positionClosed(DRAFT, OWNER, [{ ...HELD, market: 2 }])).toBe(true);
    expect(positionClosed(DRAFT, OWNER, [HELD])).toBe(false);
    // Another wallet, or none, drops the draft without saying a position closed.
    expect(positionClosed(DRAFT, "0xdef", [])).toBe(false);
    expect(positionClosed(DRAFT, null, [])).toBe(false);
  });
});

describe("dialogAnnouncement", () => {
  const SAID = { text: "The stop loss on your BTC-USD position is now 94,000.00.", instance: 3 };
  it("reads out a save's words in the dialog instance that sent it, and nothing in another or with none open", () => {
    expect(dialogAnnouncement(DRAFT, SAID)).toBe(SAID.text);
    expect(dialogAnnouncement({ ...DRAFT, instance: 4 }, SAID)).toBe("");
    expect(dialogAnnouncement(null, SAID)).toBe("");
    expect(dialogAnnouncement(DRAFT, null)).toBe("");
  });
});

describe("landedSave", () => {
  it("closes the editor the save was sent from while it still holds the fields sent", () => {
    expect(landedSave(DRAFT, 3, DRAFT.fields)).toBe("close");
  });

  it("only says what was saved while fields typed since are open", () => {
    expect(landedSave({ ...DRAFT, fields: { takeProfit: "106000", stopLoss: "94000", trail: "", stopMode: "price" as const, guaranteed: false } }, 3, DRAFT.fields)).toBe("announce");
  });

  it("reports the save of an editor closed, or closed and opened again, since it was sent, above the positions", () => {
    expect(landedSave(null, 3, DRAFT.fields)).toBe("report");
    expect(landedSave({ ...DRAFT, instance: 4 }, 3, DRAFT.fields)).toBe("report");
  });
});

describe("savePending", () => {
  it("holds Save in a dialog opened again for the market whose save is still on its way", () => {
    expect(savePending({ market: 1 }, { market: 1 }, 1)).toBe(true);
  });

  it("holds nothing for another market, a closed dialog or a save that has settled", () => {
    expect(savePending({ market: 2 }, { market: 1 }, 1)).toBe(false);
    expect(savePending({ market: 1 }, null, 1)).toBe(false);
    expect(savePending(null, { market: 1 }, 1)).toBe(false);
  });
});

describe("focusUnmoved", () => {
  const [page, panel, other] = [{}, {}, {}];
  it("lets focus go to the levels control while it is on the page or the panel", () => {
    expect(focusUnmoved(null, page, panel)).toBe(true);
    expect(focusUnmoved(page, page, panel)).toBe(true);
    expect(focusUnmoved(panel, page, panel)).toBe(true);
  });

  it("leaves focus where the trader moved it", () => {
    expect(focusUnmoved(other, page, panel)).toBe(false);
  });
});
