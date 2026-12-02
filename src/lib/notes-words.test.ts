import { describe, expect, it } from "vitest";

import { describeNotesRefusal, describeSubscriptionFunds, NOTES_CLOSED } from "./notes-words";

describe("describeNotesRefusal", () => {
  it("words a refusal for passing the capacity with the capacity the engine names", () => {
    expect(describeNotesRefusal("the notes' claims would pass their capacity, 1234567.5 USD")).toBe("This subscription was not accepted. It would take the notes above their capacity of $1,234,567.50. Please subscribe a smaller amount.");
    expect(describeNotesRefusal("the notes' claims would pass their capacity, 0 USD")).toContain("capacity of $0.00");
  });

  it("says the notes are closed for a closed or an uninitialised notes record, and that the server offers none before V95", () => {
    expect(describeNotesRefusal("the senior notes are closed")).toBe(NOTES_CLOSED);
    expect(describeNotesRefusal("the senior notes are not initialised")).toBe(NOTES_CLOSED);
    expect(describeNotesRefusal("senior notes need protocol V95")).toBe("This trading server does not offer senior notes yet.");
  });

  it("words each of the engine's other reasons for a subscription or a redemption", () => {
    expect(describeNotesRefusal("a subscription is at least 10 USD")).toBe("The minimum subscription is 10 USDC.");
    expect(describeNotesRefusal("a redemption is at least 10 USD, or the whole claim")).toBe("The minimum redemption is 10 USDC, unless you redeem your whole holding.");
    expect(describeNotesRefusal("a redemption of the account's notes is queued")).toMatch(/can subscribe again once it has been paid\.$/);
    expect(describeNotesRefusal("a redemption of the account's notes is already queued")).toMatch(/can request another once it has been paid\.$/);
    expect(describeNotesRefusal("the account holds no notes")).toBe("You do not hold any senior notes, so there is nothing to redeem.");
    expect(describeNotesRefusal("a redemption names an amount above nothing and in range")).toBe("Enter an amount above zero.");
    expect(describeNotesRefusal("a subscription names its amount, not the whole claim")).toMatch(/^A subscription names an amount\./);
  });

  it("shows a reason it does not know as a sentence of its own", () => {
    expect(describeNotesRefusal("something new")).toBe("This request was not accepted. Something new.");
  });
});

describe("describeSubscriptionFunds", () => {
  it("says what a subscription may use, not what a withdrawal may", () => {
    expect(describeSubscriptionFunds("120.5")).toBe("Insufficient funds. You can subscribe at most $120.50 at the moment, which is the cash you could withdraw.");
  });
});
