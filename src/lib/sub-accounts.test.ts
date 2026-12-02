/** Tests for the owner's accounts: their fixed names, which account the terminal acts for, and when the node takes them. */

import { describe, expect, it } from "vitest";

import { accountNameOf, actingAddress, isActing, MAIN_NAME, offersSubAccounts, ownedAddresses, poolsMonkey, subAccountName, type SubAccountsState } from "./sub-accounts";

const WALLET = { address: "0xAbC0000000000000000000000000000000000001" };
const SUB0 = "0x0000000000000000000000000000000000000011";
const SUB9 = "0x0000000000000000000000000000000000000099";
const owned = [{ index: 0, account: SUB0 }, { index: 9, account: SUB9 }];
const state = (acting: string | null, wallet: typeof WALLET | null = WALLET) => ({ wallet, subAccounts: { acting, owned, read: true } satisfies SubAccountsState });

describe("names", () => {
  it("name a sub-account by its index plus one, from Sub-account 1 to Sub-account 10", () => {
    expect([0, 1, 9].map(subAccountName)).toEqual(["Sub-account 1", "Sub-account 2", "Sub-account 10"]);
    expect(MAIN_NAME).toBe("Main account");
  });

  it("name an address of the wallet whatever its case, and none of another wallet's", () => {
    expect(accountNameOf(state(null), WALLET.address.toLowerCase())).toBe("Main account");
    expect(accountNameOf(state(null), SUB9.toUpperCase().replace("0X", "0x"))).toBe("Sub-account 10");
    expect(accountNameOf(state(null), `0x${"77".repeat(20)}`)).toBeNull();
    expect(accountNameOf(state(null, null), SUB0)).toBeNull();
  });
});

describe("the account in use", () => {
  it("is the wallet's own address unless a sub-account is selected, and none without a wallet", () => {
    expect(actingAddress(state(null))).toBe(WALLET.address);
    expect(actingAddress(state(SUB0))).toBe(SUB0);
    expect(actingAddress(state(SUB0, null))).toBeNull();
  });

  it("is told apart from the other accounts by address, whatever its case", () => {
    expect(isActing(state(SUB0), SUB0.toUpperCase().replace("0X", "0x"))).toBe(true);
    expect(isActing(state(SUB0), WALLET.address)).toBe(false);
    expect(isActing(state(null), WALLET.address.toLowerCase())).toBe(true);
  });

  it("lists every account of the wallet, the main account first, in lower case", () => {
    expect(ownedAddresses(state(null))).toEqual([WALLET.address.toLowerCase(), SUB0, SUB9]);
    expect(ownedAddresses(state(null, null))).toEqual([]);
  });
});

describe("poolsMonkey", () => {
  it("is true only from V98 and only once the wallet owns a sub-account: before V98 each account earns its own MONKEY", () => {
    const own = { acting: null, owned, read: true } satisfies SubAccountsState;
    const none = { acting: null, owned: [], read: true } satisfies SubAccountsState;
    expect([97, 98, null].map((protocolVersion) => poolsMonkey({ protocolVersion, subAccounts: own }))).toEqual([false, true, false]);
    expect(poolsMonkey({ protocolVersion: 98, subAccounts: none })).toBe(false);
  });
});

describe("offersSubAccounts", () => {
  it("is true from V98, and false before it and while the version is unknown", () => {
    expect([null, 97, 98, 99].map(offersSubAccounts)).toEqual([false, false, true, true]);
  });
});
