"""The local stack's market-data feeds: the vendor connections it opens for the keys the vendor keys file sets, and the
sources its feeds quote each market from, with the local-only MIN_SOURCES=1 rule. Imported by dev-local-stack.sh's config
script; its test is stack_feeds.test.py.
"""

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
