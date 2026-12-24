"""The local stack's market-data feeds: the vendor connections it opens for the keys the vendor keys file sets, the
sources its feeds quote each market from, with the local-only MIN_SOURCES=1 rule, and the providers whose bars seed each
market's chart history. Imported by dev-local-stack.sh's config script; its test is stack_feeds.test.py.
"""

import re
from urllib.parse import urlparse

# What each vendor's connection reads its key from: the environment, which the stack sets for the engine processes alone.
# Massive and TraderMade take one API key each, and Alpaca a key ID and its secret key together.
KEY_FIELDS = {
    "massive": {"api_key_env": "MASSIVE_API_KEY"},
    "tradermade": {"api_key_env": "TRADERMADE_API_KEY"},
    "alpaca": {"key_pair": {"key_id_env": "ALPACA_KEY_ID", "secret_key_env": "ALPACA_SECRET_KEY"}},
}


def vendor_connections(template: dict, launch_genesis: dict, genesis: dict, vendors: set[str]) -> list[dict]:
    """The connections the engine's production node template gives each vendor in `vendors`, for the markets of `genesis`
    they quote: each of the template's symbols is matched to a market of `genesis` by the symbol its market has in
    `launch_genesis`, and a futures contract only when that market lists it. Each connection keeps the template's fields but
    its secrets, and reads its key from the environment instead; a vendor that quotes no market of `genesis` opens none."""
    launch_symbols = {m["id"]: m["symbol"] for m in launch_genesis["markets"]}
    by_symbol = {m["symbol"]: m for m in genesis["markets"]}
    connections = []
    for conn in template["feeds"]["venues"]["connections"]:
        if conn["venue"] not in vendors:
            continue
        symbols = []
        for quoted in conn["symbols"]:
            market = by_symbol.get(launch_symbols.get(quoted["market"]))
            listed = {c["contract"] for c in market.get("contracts", [])} if market else set()
            if market and ("contract" not in quoted or quoted["contract"] in listed):
                symbols.append({**quoted, "market": market["id"]})
        if symbols:
            kept = {k: v for k, v in conn.items() if k not in ("api_key_secret", "key_pair")}
            connections.append({**kept, **KEY_FIELDS[conn["venue"]], "symbols": symbols})
    return connections


def sources_by_market(connections: list[dict]) -> dict[int, set[str]]:
    """The distinct venues `connections` quote each market from."""
    sources: dict[int, set[str]] = {}
    for conn in connections:
        for quoted in conn["symbols"]:
            sources.setdefault(quoted["market"], set()).add(conn["venue"])
    return sources


def lower_min_sources(genesis: dict, sources: dict[int, set[str]]) -> None:
    """MIN_SOURCES=1: lowers to one, in place, the `min_sources` of each market of `genesis` that at least one but fewer
    than its price rules need of `sources` quote. A market both keyless crypto venues quote keeps its rule, and so does one
    no feed quotes."""
    for market in genesis["markets"]:
        if 0 < len(sources.get(market["id"], ())) < market["price_rules"]["min_sources"]:
            market["price_rules"]["min_sources"] = 1


def single_source(genesis: dict, sources: dict[int, set[str]]) -> list[str]:
    """The symbols of the markets of `genesis` priced from a single source: one of `sources` quotes each, and its price
    rules need one."""
    return [m["symbol"] for m in genesis["markets"]
            if len(sources.get(m["id"], ())) == 1 and m["price_rules"]["min_sources"] == 1]


# The vendors whose bars seed the marks cache, each under the key its feed connection reads; the engine reads no
# TraderMade bars.
BACKFILL_VENDORS = ("massive", "alpaca")
# The provider the engine prefers for a market more than one of them can seed: Coinbase's candles, then Alpaca's bars,
# then Massive's aggregates (`history::marks::backfill::sources`).
BACKFILL_PREFERENCE = {"coinbase": 0, "alpaca": 1, "massive": 2}
# The paths of the Massive connections whose markets its aggregates serve: forex, futures and stocks.
MASSIVE_BACKFILL_PATHS = ("/forex", "/futures", "/stocks")
# How the summary names each provider's bars.
BACKFILL_PROVIDERS = {"coinbase": "Coinbase's public candles", "massive": "Massive's aggregates", "alpaca": "Alpaca's bars"}


def vendor_backfill(template: dict, connections: list[dict]) -> dict[str, dict]:
    """The `[history.marks.backfill]` vendor sections of the engine's production node template for each vendor that one of
    `connections` reads, so its bars seed the markets those connections quote under the connection's key. A vendor the
    template gives no section, as before the engine backfilled vendors, gets none."""
    backfill = template.get("history", {}).get("marks", {}).get("backfill", {})
    venues = {c["venue"] for c in connections}
    return {v: backfill[v] for v in BACKFILL_VENDORS if v in venues and v in backfill}


def backfill_sources(connections: list[dict], backfill: dict) -> dict[int, str]:
    """The provider whose bars seed each market `connections` quote under the `[history.marks.backfill]` table `backfill`,
    as the engine chooses it: Coinbase's candles for a Coinbase connection's markets, and a vendor's bars only where the
    table has the vendor's section, Massive's for its forex, futures and stocks connections alone; a market more than one
    can seed takes the one `BACKFILL_PREFERENCE` ranks first."""
    chosen: dict[int, str] = {}
    for conn in connections:
        venue = conn["venue"]
        if venue not in BACKFILL_PREFERENCE or (venue != "coinbase" and venue not in backfill):
            continue
        if venue == "massive" and urlparse(conn["url"]).path not in MASSIVE_BACKFILL_PATHS:
            continue
        for quoted in conn["symbols"]:
            held = chosen.get(quoted["market"])
            if held is None or BACKFILL_PREFERENCE[venue] < BACKFILL_PREFERENCE[held]:
                chosen[quoted["market"]] = venue
    return chosen


def spoken(depth: str) -> str:
    """A backfill depth in days or years, as the configs write it (`60d`, `2y`), in words; any other form as written."""
    parsed = re.fullmatch(r"(\d+)([dy])", depth)
    if not parsed:
        return depth
    count, unit = parsed.groups()
    return f"{count} {'day' if unit == 'd' else 'year'}{'' if count == '1' else 's'}"


def chart_history(genesis: dict, connections: list[dict], backfill: dict) -> list[str]:
    """What the summary says of the charts' history: a line for each provider that seeds a market of `genesis`, naming
    those markets, the provider and its depths under `backfill`; when a futures market is seeded, a line saying its
    history starts at its first listed contract, which the engine reads no earlier than; and, when any market is seeded
    and the genesis lists knock-out markets, a line saying each takes its underlying's history."""
    seeded = backfill_sources(connections, backfill)
    lines = []
    for venue, provider in BACKFILL_PROVIDERS.items():
        symbols = [m["symbol"] for m in genesis["markets"] if seeded.get(m["id"]) == venue]
        if not symbols:
            continue
        section = backfill if venue == "coinbase" else backfill[venue]
        minutes, hours, days = (spoken(section[f"depth_{r}"]) for r in ("1m", "1h", "1d"))
        reach = f"{minutes} of minute bars and {hours} of hourly and daily bars" if hours == days else \
            f"{minutes} of minute bars, {hours} of hourly bars and {days} of daily bars"
        lines.append(f"{', '.join(symbols)}: {provider}, {reach}")
    if any(m.get("contracts") and m["id"] in seeded for m in genesis["markets"]):
        lines.append("A futures market's history starts no earlier than the first contract the genesis lists for it.")
    if lines and genesis.get("knock_outs"):
        lines.append("A knock-out market shows its underlying's history.")
    return lines
