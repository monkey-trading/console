/** The address of a market's page, and the symbols it accepts. */

/** The spellings a market's symbol takes: letters, digits and hyphens, as `BTC-USD`. */
const SYMBOL = /^[A-Za-z0-9-]{1,32}$/;

/** The address of the page for the market named `symbol`. */
export function marketHref(symbol: string): string {
  return `/markets?symbol=${encodeURIComponent(symbol)}`;
}

/** The symbol a page address names, or null when it names none or is not a symbol's spelling. */
export function symbolOf(value: string | null): string | null {
  return value !== null && SYMBOL.test(value) ? value : null;
}
