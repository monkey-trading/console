"use client";

/** The right pane: the deal ticket, remounted when the market changes so a trigger price typed for one market never reaches another. */

import { useConsole } from "./ConsoleProvider";
import { DealTicket } from "./DealTicket";
import { KnockOutTicket } from "./KnockOutTicket";

export function OrderTicket() {
  const { selected, markets } = useConsole();
  // From V103 a knock-out market has a ticket of its own: a level instead of an order type, and a sell that only reduces.
  return markets.find((m) => m.id === selected)?.knockOut != null ? <KnockOutTicket key={selected} /> : <DealTicket key={selected} />;
}
