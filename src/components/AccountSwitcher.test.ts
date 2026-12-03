/** Tests for the top bar's account switcher and the funding panel for a sub-account. */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ConsoleState } from "@/lib/store/state";
import { SUB_ACCOUNT_DEPOSIT_NOTE, SUB_ACCOUNT_WITHDRAW_NOTE } from "@/lib/sub-accounts";

import { AccountSummary } from "./AccountSummary";
import { AccountSwitcher, accountOptions } from "./AccountSwitcher";
import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { MoveMoney } from "./MoveMoney";
import { SessionRefusalNote } from "./SessionRefusalNote";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const WALLET = { address: "0xabc0000000000000000000000000000000000001", label: "Browser wallet" };
const SUB = "0x0000000000000000000000000000000000000011";
const OWNED = [{ index: 0, account: SUB }, { index: 2, account: "0x0000000000000000000000000000000000000033" }];

function Seed({ patch }: { patch: Partial<ConsoleState> }) {
  const { store } = useSession();
  store.patch(patch);
  return null;
}

const render = (patch: Partial<ConsoleState>, child: () => unknown) =>
  renderToStaticMarkup(createElement(ConsoleProvider, null, createElement(Seed, { patch }), createElement(child as () => null)));
const subAccounts = (acting: string | null, owned = OWNED) => ({ acting, owned, read: true });

describe("the account switcher", () => {
  it("lists the main account first and the sub-accounts in index order, named by their index plus one", () => {
    expect(accountOptions([{ index: 0, account: SUB }, { index: 2, account: "0x0000000000000000000000000000000000000033" }]).map((o) => o.label)).toEqual(["Main account", "Sub-account 1", "Sub-account 3"]);
  });

  it("shows the account in use by its fixed name, labelled for a screen reader, and holds a control whose name starts with that text", () => {
    const html = render({ wallet: WALLET, protocolVersion: 98, subAccounts: subAccounts(null) }, AccountSwitcher);
    expect(html).toContain("Account in use");
    expect(html).toContain("Main account");
  });

  it("holds the control while a request is out, so no request is left under another account", () => {
    const closed = render({ wallet: WALLET, protocolVersion: 98, subAccounts: subAccounts(null) }, AccountSwitcher);
    // The name starts with the visible text: the button's own id comes before the hidden label's.
    const id = /<button[^>]*aria-labelledby="([^ "]+) ([^ "]+)"/.exec(closed);
    expect(id?.[1]).toMatch(/-button$/);
    expect(id?.[2]).toMatch(/-label$/);
    expect(closed).toMatch(/<span id="[^"]*-label" class="sr-only">Account in use<\/span>/);
    expect(render({ wallet: WALLET, protocolVersion: 98, busy: true, subAccounts: subAccounts(null) }, AccountSwitcher)).toMatch(/<button[^>]*\sdisabled=""/);
    expect(render({ wallet: WALLET, protocolVersion: 98, busy: false, subAccounts: subAccounts(null) }, AccountSwitcher)).not.toMatch(/<button[^>]*\sdisabled=""/);
  });

  it("names a sub-account by its index plus one", () => {
    const html = render({ wallet: WALLET, protocolVersion: 98, subAccounts: subAccounts(OWNED[1]?.account ?? null) }, AccountSwitcher);
    expect(html).toContain("Sub-account 3");
    expect(html).not.toContain("Main account");
  });

  it("holds its place, empty, until the wallet's account is read, so nothing moves when it appears", () => {
    const held = render({ wallet: WALLET, protocolVersion: 98, subAccounts: { acting: null, owned: [], read: false } }, AccountSwitcher);
    expect(held).toContain('class="h-11 w-44 lg:h-9"');
    expect(held).not.toContain("<button");
    expect(render({ wallet: WALLET, protocolVersion: 97, subAccounts: { acting: null, owned: [], read: false } }, AccountSwitcher)).toBe("");
  });

  it("is absent for a wallet with no sub-account once read, for a node before V98 and with no wallet", () => {
    expect(render({ wallet: WALLET, protocolVersion: 98, subAccounts: subAccounts(null, []) }, AccountSwitcher)).toBe("");
    expect(render({ wallet: WALLET, protocolVersion: 97, subAccounts: subAccounts(null) }, AccountSwitcher)).toBe("");
    expect(render({ wallet: null, protocolVersion: 98, subAccounts: subAccounts(null) }, AccountSwitcher)).toBe("");
  });

  it("is absent for a read-only account", () => {
    expect(render({ wallet: { ...WALLET, readOnly: true }, protocolVersion: 98, subAccounts: subAccounts(null) }, AccountSwitcher)).toBe("");
  });
});

describe("funding while a sub-account is in use", () => {
  it("replaces the Withdraw control with the owner's sentence, and keeps the Deposit form, which deposits to the main account, under a sentence that says so", () => {
    const html = render({ wallet: WALLET, protocolVersion: 98, accountRead: true, subAccounts: subAccounts(SUB) }, MoveMoney);
    expect(html).toContain(SUB_ACCOUNT_WITHDRAW_NOTE);
    expect(html).toContain(SUB_ACCOUNT_DEPOSIT_NOTE);
    expect(SUB_ACCOUNT_DEPOSIT_NOTE).toBe("Deposits are made to your main account. To fund this sub-account, transfer cash to it from your main account.");
    expect(html).toContain("Deposit USDC");
    expect(html).not.toContain("Request withdrawal");
  });

  it("shows the main account's figures on Funding while a sub-account is in use, under its name", () => {
    const main = { balance: 5_000_000_000_000n, unfinalised: 0n, equity: 5_000_000_000_000n, margin: 0n, positions: [], orders: [] };
    const html = render({ wallet: WALLET, protocolVersion: 98, accountRead: true, subAccounts: subAccounts(SUB), mainAccount: main, account: { ...main, equity: 123_000_000_000n } }, AccountSummary);
    expect(html).toContain("$5,000.00");
    expect(html).not.toContain("$123.00");
    expect(html).toContain("Main account");
  });

  it("keeps both forms for the main account", () => {
    const html = render({ wallet: WALLET, protocolVersion: 98, subAccounts: subAccounts(null) }, MoveMoney);
    expect(html).toContain("Request withdrawal");
    expect(html).not.toContain(SUB_ACCOUNT_WITHDRAW_NOTE);
  });
});

describe("a key-limit refusal", () => {
  const refusal = { kind: "too_many_session_keys", max: 10 } as const;

  it("offers the one action that replaces the account's oldest session, and Settings only for the main account", () => {
    const main = render({ wallet: WALLET, sessionRefusal: refusal, subAccounts: subAccounts(null) }, () => createElement(SessionRefusalNote));
    expect(main).toContain("Replace my oldest session");
    expect(main).toContain("which asks your wallet to sign twice");
    expect(main).toContain('href="/settings"');
    const sub = render({ wallet: WALLET, sessionRefusal: refusal, subAccounts: subAccounts(SUB) }, () => createElement(SessionRefusalNote));
    expect(sub).toContain("Replace my oldest session");
    expect(sub).not.toContain("/settings");
  });
});
