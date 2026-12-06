/** Tests for what the Accounts page shows of the wallet's accounts and checks before a transfer. */

import { describe, expect, it } from "vitest";

import { accountRows, cardFigures, MIN_TRANSFER, nearCloseout, nextIndex, transferProblem, type AccountRow } from "./accounts-view";
import { fixedFromInt } from "./fixed";
import { decodeAccount } from "./models";
import type { AccountModel } from "./models";
import { pagesFor, PAGES } from "./nav";

const OWNER = "0xAbC0000000000000000000000000000000000001";
const OWNED = [{ index: 0, account: "0x0000000000000000000000000000000000000011" }, { index: 1, account: "0x0000000000000000000000000000000000000022" }];

const account = (equity: number, over: Partial<AccountModel> = {}): AccountModel => ({
  balance: fixedFromInt(equity), unfinalised: 0n, equity: fixedFromInt(equity), margin: fixedFromInt(100), positions: [], orders: [],
  requirements: { initialMargin: fixedFromInt(200), maintenanceMargin: fixedFromInt(100), withdrawable: fixedFromInt(equity - 200), maxLeverage: new Map() }, ...over,
});
const held = { market: 1, qty: fixedFromInt(1), entry: fixedFromInt(100), closeout: null, closeFee: null };

describe("accountRows", () => {
  it("lists the main account first and each sub-account in index order, named by its index plus one", () => {
    const rows = accountRows(OWNER, OWNED, { [OWNER.toLowerCase()]: account(5_000), [OWNED[0]?.account ?? ""]: account(300) });
    expect(rows.map((r) => [r.name, r.address, r.account?.equity])).toEqual([
      ["Main account", OWNER.toLowerCase(), fixedFromInt(5_000)], ["Sub-account 1", OWNED[0]?.account, fixedFromInt(300)], ["Sub-account 2", OWNED[1]?.account, undefined],
    ]);
  });

  it("holds nothing for an account before the read, and for one the node has no account for", () => {
    expect(accountRows(OWNER, OWNED, null).every((r) => r.account === null)).toBe(true);
    expect(accountRows(OWNER, OWNED, { [OWNER.toLowerCase()]: null })[0]?.account).toBeNull();
  });
});

describe("nextIndex", () => {
  it("is the number of sub-accounts open, until ten", () => {
    expect(nextIndex([])).toBe(0);
    expect(nextIndex(OWNED)).toBe(2);
    expect(nextIndex(Array.from({ length: 9 }, (_, index) => ({ index, account: `0x${index}` })))).toBe(9);
    expect(nextIndex(Array.from({ length: 10 }, (_, index) => ({ index, account: `0x${index}` })))).toBeNull();
  });
});

describe("nearCloseout", () => {
  it("warns an account holding positions whose equity is under twice its close-out level, and below it", () => {
    const base = { positions: [held] };
    expect(nearCloseout(account(199, base))).toBe(true);
    expect(nearCloseout(account(200, base))).toBe(false); // twice the level is not under it
    expect(nearCloseout(account(60, base))).toBe(true);
    expect(nearCloseout(account(500, base))).toBe(false);
  });

  it("does not warn an account with no position, no requirement read, or no account", () => {
    expect(nearCloseout(account(50))).toBe(false); // equity below the level, but no position to close out
    expect(nearCloseout(account(50, { positions: [held], requirements: undefined }))).toBe(false);
    expect(nearCloseout(null)).toBe(false);
  });
});

describe("cardFigures", () => {
  it("gives equity, free margin, withdrawable cash, margin and the counts of positions and orders", () => {
    expect(cardFigures(account(1_000, { positions: [held], orders: [{} as never, {} as never] }))).toEqual([
      ["Equity", "$1,000.00"], ["Free margin", "$800.00"], ["Withdrawable", "$800.00"], ["Margin", "$100.00"], ["Open positions", "1"], ["Working orders", "2"],
    ]);
  });

  it("shows zeros for an account the node holds nothing for", () => {
    expect(cardFigures(null).map(([, value]) => value)).toEqual(["$0.00", "$0.00", "$0.00", "$0.00", "0", "0"]);
  });
});

describe("transferProblem", () => {
  const rows: AccountRow[] = accountRows(OWNER, OWNED, null);
  const [main, one] = rows;
  const available = fixedFromInt(500);

  it("asks for two accounts and refuses the same one twice", () => {
    expect(transferProblem(undefined, one, null, available)).toBe("Choose the account the cash leaves and the account it goes to.");
    expect(transferProblem(main, main, fixedFromInt(5), available)).toBe("Choose two different accounts.");
  });

  it("stops an amount under 1 USDC and one above what the source may send, naming it", () => {
    expect(transferProblem(main, one, MIN_TRANSFER - 1n, available)).toBe("The minimum transfer is 1 USDC.");
    expect(transferProblem(main, one, MIN_TRANSFER, available)).toBeNull();
    expect(transferProblem(main, one, available, available)).toBeNull();
    expect(transferProblem(main, one, available + 1n, available)).toBe("You can transfer at most $500.00 from Main account at the moment.");
  });

  it("does not judge the amount against cash it has not read, and says nothing of an amount not typed", () => {
    expect(transferProblem(main, one, fixedFromInt(900), null)).toBeNull();
    expect(transferProblem(main, one, null, available)).toBeNull();
  });
});

describe("the navigation", () => {
  it("links Accounts after Funding only where the server takes sub-accounts", () => {
    expect(pagesFor(true).map((p) => p.label)).toEqual(["Trade", "Bets", "House", "MONKEY", "Staking", "Notes", "Dashboard", "Funding", "Accounts", "Settings"]);
    expect(pagesFor(false)).toBe(PAGES);
  });
});

describe("the owner's toxicity score", () => {
  it("is kept by the account decode, and absent when the node states none", () => {
    const view = { balance: "0", equity: "0", margin: "0", positions: {}, orders: {}, toxicity_bps: 0 } as never;
    expect(decodeAccount({ ...(view as object), toxicity: { score: "2.5", fills: "3", tier: 0, add_on_bps: 0 } } as never).toxicity).toEqual({ tier: 0, addOnBps: 0, score: "2.5" });
    expect(decodeAccount(view).toxicity).toBeUndefined();
  });
});

describe("the working orders an account's card counts", () => {
  it("counts each position holding levels as one, beside the resting orders, as the ticket does", () => {
    const levels = { takeProfit: fixedFromInt(1), stopLoss: null, trailBps: null, guaranteed: false } as never;
    const held = { ...account(1_000), orders: [{} as never], positions: [{ market: 1, qty: 1n, entry: 1n, closeout: null, closeFee: null, levels }, { market: 2, qty: 1n, entry: 1n, closeout: null, closeFee: null }] };
    expect(cardFigures(held).find(([label]) => label === "Working orders")?.[1]).toBe("2");
  });
});

