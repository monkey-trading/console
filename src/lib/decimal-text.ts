/** A wire decimal as a sentence names it. */

import { fixedFromWire, formatFixedPlaces } from "./fixed";

/** A wire decimal grouped in thousands, with at most `places` places and no trailing zeros: `97500.50` is `97,500.5`. */
export function decimal(wire: string, places = 9): string {
  const text = formatFixedPlaces(fixedFromWire(wire), places);
  return text.replace(/0+$/, "").replace(/\.$/, "");
}
