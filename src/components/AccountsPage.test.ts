/** Tests for the Accounts page's parts: an account's card, the open control, the transfer form and the top bar's link. */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { accountRows, type AccountRow } from "@/lib/accounts-view";
import { CLOSEOUT_NOTE, TRANSFER_NOTE, UNFUNDED_NOTE } from "@/lib/accounts-words";
import { withdrawableOf } from "@/lib/account-figures";
import { fixedFromInt, fixedToWire } from "@/lib/fixed";
import type { AccountModel } from "@/lib/models";
import type { ConsoleState } from "@/lib/store/state";

import { AccountCard } from "./AccountCard";
import { ConsoleProvider, useSession } from "./ConsoleProvider";
import { OpenSubAccount } from "./OpenSubAccount";
import { TopBar } from "./TopBar";
import { TransferForm } from "./TransferForm";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const OWNER = "0xabc0000000000000000000000000000000000001";
const SUB = "0x0000000000000000000000000000000000000011";
const WALLET = { address: OWNER, label: "Browser wallet" };
const OWNED = [{ index: 0, account: SUB }];
const account = (equity: number, over: Partial<AccountModel> = {}): AccountModel => ({
  balance: fixedFromInt(equity), unfinalised: 0n, equity: fixedFromInt(equity), margin: fixedFromInt(100), positions: [], orders: [],
  requirements: { initialMargin: fixedFromInt(200), maintenanceMargin: fixedFromInt(100), withdrawable: fixedFromInt(equity - 200), maxLeverage: new Map() }, ...over,
});

function Seed({ patch }: { patch: Partial<ConsoleState> }) {
  const { store } = useSession();
  store.patch(patch);
  return null;
}
const render = (child: unknown, patch: Partial<ConsoleState> = {}) => renderToStaticMarkup(createElement(ConsoleProvider, null, createElement(Seed, { patch }), child as never));
const subAccounts = { acting: null, owned: OWNED, read: true };
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("an account's card", () => {
  const row = (name: string, a: AccountModel | null): AccountRow => ({ address: name === "Main account" ? OWNER : SUB, name, account: a });

  it("shows the account's figures, and a button that makes the terminal act for it", () => {
    const html = render(createElement(AccountCard, { row: row("Sub-account 1", account(1_000)), inUse: false, read: true }));
    expect(text(html)).toContain("Sub-account 1");
    expect(text(html)).toContain("Equity $1,000.00");
    expect(text(html)).toContain("Free margin $800.00");
    expect(text(html)).toContain("Open positions 0");
    expect(html).toContain("<button");
    expect(text(html)).toContain("Use Sub-account 1");
  });

  it("says In use, with no button, for the account the terminal acts for", () => {
    const html = render(createElement(AccountCard, { row: row("Main account", account(1_000)), inUse: true, read: true }));
    expect(text(html)).toContain("In use");
    expect(html).not.toContain("<button");
  });

  it("warns an account near its close-out level beside its figures, and no other", () => {
    const near = render(createElement(AccountCard, { row: row("Main account", account(190, { positions: [{ market: 1, qty: 1n, entry: 1n, closeout: null, closeFee: null }] })), inUse: true, read: true }));
    expect(text(near)).toContain(CLOSEOUT_NOTE);
    expect(text(render(createElement(AccountCard, { row: row("Main account", account(5_000)), inUse: true, read: true })))).not.toContain(CLOSEOUT_NOTE);
  });

  it("says no cash has reached a sub-account the node holds nothing for, and shows dashes until the accounts are read", () => {
    expect(text(render(createElement(AccountCard, { row: row("Sub-account 1", null), inUse: false, read: true })))).toContain(UNFUNDED_NOTE);
    const unread = text(render(createElement(AccountCard, { row: row("Sub-account 1", null), inUse: false, read: false })));
    expect(unread).not.toContain(UNFUNDED_NOTE);
    expect(unread).toContain("Equity —");
  });
});

describe("the open control", () => {
  it("names the sub-account it opens and asks for one signature", () => {
    const html = text(render(createElement(OpenSubAccount), { wallet: WALLET, subAccounts }));
    expect(html).toContain("This opens Sub-account 2. Your wallet asks for one signature.");
    expect(html).toContain("Open sub-account Sub-account 2");
  });

  it("is not offered once the wallet has ten", () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({ index, account: `0x${String(index).padStart(40, "0")}` }));
    const html = text(render(createElement(OpenSubAccount), { wallet: WALLET, subAccounts: { acting: null, owned: ten, read: true } }));
    expect(html).toContain("You have 10 sub-accounts, which is the most you can open.");
    expect(html).not.toContain("Open sub-account Sub-account");
  });
});

describe("the transfer form", () => {
  const rows = accountRows(OWNER, OWNED, { [OWNER]: account(1_000), [SUB]: null });

  it("offers the wallet's accounts by name, the cash the source may send, and says where cash for a sub-account comes from", () => {
    const html = text(render(createElement(TransferForm, { rows, read: true }), { wallet: WALLET, subAccounts }));
    expect(html).toContain("Main account");
    expect(html).toContain("Sub-account 1");
    expect(html).toContain("Max $800.00");
    expect(html).toContain("To add cash to a sub-account, deposit to your main account on the Funding page, then transfer it here.");
  });

  it("shows no maximum before the accounts are read", () => {
    expect(text(render(createElement(TransferForm, { rows, read: false }), { wallet: WALLET, subAccounts }))).toContain("Max —");
  });
});

describe("the top bar's Accounts link", () => {
  const links = (patch: Partial<ConsoleState>) => [...render(createElement(TopBar), patch).matchAll(/href="(\/[a-z]*)"/g)].map((m) => m[1]);

  it("follows Funding where the server runs V98 or later and a wallet that can sign is connected", () => {
    expect(links({ wallet: WALLET, protocolVersion: 98 })).toContain("/accounts");
    const shown = links({ wallet: WALLET, protocolVersion: 98 });
    expect(shown.indexOf("/accounts")).toBe(shown.indexOf("/funding") + 1);
  });

  it("is absent before V98, with no wallet and for a read-only account", () => {
    expect(links({ wallet: WALLET, protocolVersion: 97 })).not.toContain("/accounts");
    expect(links({ wallet: null, protocolVersion: 98 })).not.toContain("/accounts");
    expect(links({ wallet: { ...WALLET, readOnly: true }, protocolVersion: 98 })).not.toContain("/accounts");
  });
});

describe("the Accounts page's review fixes", () => {
  const rows = accountRows(OWNER, OWNED, { [OWNER]: account(1_000), [SUB]: null });

  it("does not let a transfer be signed before the source's cash is read", () => {
    const html = render(createElement(TransferForm, { rows, read: false }), { wallet: WALLET, subAccounts });
    expect(html).toMatch(/<button type="submit" aria-disabled="true"/);
  });

  it("fills Max with every decimal place of the cash that may leave", () => {
    const precise = accountRows(OWNER, OWNED, { [OWNER]: { ...account(1_000), requirements: { initialMargin: 0n, maintenanceMargin: 0n, withdrawable: 1_234_567_891n, maxLeverage: new Map() } }, [SUB]: null });
    expect(fixedToWire(withdrawableOf(precise[0]?.account as AccountModel))).toBe("1.234567891");
  });

  it("tells the transfer's help in two sentences", () => {
    expect(TRANSFER_NOTE.split(/(?<=\.) /).length).toBe(2);
  });
});

