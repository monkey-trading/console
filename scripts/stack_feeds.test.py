"""Tests for stack_feeds.py, the local stack's vendor connections, its MIN_SOURCES=1 rule and the providers that seed its
charts' history, on fixtures shaped like the engine's production node template and geneses. Run with
`python3 scripts/stack_feeds.test.py`."""

import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stack_feeds import (backfill_sources, chart_history, lower_min_sources, single_source, sources_by_market,  # noqa: E402
                         spoken, vendor_backfill, vendor_connections)


def market(id_, symbol, asset_class, min_sources, contracts=()):
    """A genesis market with its price rules and any futures contracts it lists."""
    return {"id": id_, "symbol": symbol, "asset_class": asset_class, "price_rules": {"min_sources": min_sources},
            "contracts": [{"contract": c} for c in contracts]}


# The launch genesis names each market the template's symbols point at; the local genesis lists them under other ids.
LAUNCH = {"markets": [market(1, "BTC-USD", "crypto", 2), market(3, "EUR-USD", "fx", 2),
                      market(20, "US500", "index", 1, ["ESZ6"]), market(40, "AAPL", "equity", 2)]}
LOCAL = {"markets": [market(1, "BTC-USD", "crypto", 2), market(5, "EUR-USD", "fx", 2),
                     market(7, "US500", "index", 2, ["ESH7"]), market(9, "AAPL", "equity", 2)]}
TEMPLATE = {"feeds": {"venues": {"connections": [
    {"venue": "coinbase", "url": "wss://advanced-trade-ws.coinbase.com", "symbols": [{"market": 1, "symbol": "BTC-USD"}]},
    {"venue": "massive", "url": "wss://socket.massive.com/forex", "api_key_secret": "massive_api_key", "warm": False,
     "symbols": [{"market": 3, "symbol": "C:EUR-USD"}]},
    {"venue": "tradermade", "url": "wss://stream.tradermade.com/feedAdv", "api_key_secret": "tradermade_api_key",
     "symbols": [{"market": 3, "symbol": "EURUSD"}]},
    {"venue": "massive", "url": "wss://socket.massive.com/futures", "api_key_secret": "massive_api_key",
     "symbols": [{"market": 20, "symbol": "ESZ6", "contract": "ESZ6"}]},
    {"venue": "massive", "url": "wss://socket.massive.com/stocks", "api_key_secret": "massive_api_key",
     "symbols": [{"market": 40, "symbol": "AAPL"}]},
    {"venue": "alpaca", "url": "wss://stream.data.alpaca.markets/v2/sip",
     "key_pair": {"key_id_secret": "alpaca_key_id", "secret_key_secret": "alpaca_secret_key"},
     "symbols": [{"market": 40, "symbol": "AAPL"}]},
]}}, "history": {"marks": {"backfill": {
    "enabled": True, "base_url": "https://api.exchange.coinbase.com", "depth_1m": "30d", "depth_1h": "365d", "depth_1d": "730d",
    "massive": {"base_url": "https://api.massive.com", "requests_per_minute": 60, "depth_1m": "30d", "depth_1h": "365d",
                "depth_1d": "700d"},
    "alpaca": {"base_url": "https://data.alpaca.markets", "requests_per_minute": 120, "depth_1m": "30d",
               "depth_1h": "365d", "depth_1d": "700d"},
}}}}
# The stack's own Coinbase backfill, which the vendors' sections join.
COINBASE_BACKFILL = {"enabled": True, "base_url": "https://api.exchange.coinbase.com", "depth_1m": "60d", "depth_1h": "2y",
                     "depth_1d": "2y"}
CRYPTO = [{"venue": v, "url": f"wss://{v}.invalid", "symbols": [{"market": 1, "symbol": "BTC-USD"}]}
          for v in ("coinbase", "kraken")]


def opened(vendors):
    """The connections the stack opens for `vendors` on the local genesis."""
    return vendor_connections(TEMPLATE, LAUNCH, LOCAL, set(vendors))


class VendorConnections(unittest.TestCase):
    def test_reads_alpacas_pair_from_the_environment_and_keeps_no_secret_name(self):
        self.assertEqual(opened({"alpaca"}), [{
            "venue": "alpaca", "url": "wss://stream.data.alpaca.markets/v2/sip",
            "key_pair": {"key_id_env": "ALPACA_KEY_ID", "secret_key_env": "ALPACA_SECRET_KEY"},
            "symbols": [{"market": 9, "symbol": "AAPL"}]}])

    def test_maps_each_symbol_to_the_local_market_and_drops_a_contract_the_market_does_not_list(self):
        self.assertEqual([(c["url"], c["api_key_env"], c["symbols"]) for c in opened({"massive", "tradermade"})], [
            ("wss://socket.massive.com/forex", "MASSIVE_API_KEY", [{"market": 5, "symbol": "C:EUR-USD"}]),
            ("wss://stream.tradermade.com/feedAdv", "TRADERMADE_API_KEY", [{"market": 5, "symbol": "EURUSD"}]),
            ("wss://socket.massive.com/stocks", "MASSIVE_API_KEY", [{"market": 9, "symbol": "AAPL"}]),
        ])
        self.assertTrue(all("api_key_secret" not in c and "key_pair" not in c for c in opened({"massive", "tradermade"})))

    def test_opens_nothing_without_a_vendor_key(self):
        self.assertEqual(opened(set()), [])


class MinSources(unittest.TestCase):
    def lowered(self, vendors):
        """The local genesis's minimum sources by symbol, and its single-source markets, once MIN_SOURCES=1 applies to the
        crypto venues' and `vendors`' connections."""
        genesis = copy.deepcopy(LOCAL)
        crypto = [{"venue": v, "symbols": [{"market": 1, "symbol": "BTC-USD"}]} for v in ("coinbase", "kraken")]
        sources = sources_by_market(crypto + vendor_connections(TEMPLATE, LAUNCH, genesis, set(vendors)))
        lower_min_sources(genesis, sources)
        return {m["symbol"]: m["price_rules"]["min_sources"] for m in genesis["markets"]}, single_source(genesis, sources)

    def test_lowers_each_market_one_feed_quotes_and_keeps_crypto_and_unquoted_markets(self):
        self.assertEqual(self.lowered({"alpaca"}),
                         ({"BTC-USD": 2, "EUR-USD": 2, "US500": 2, "AAPL": 1}, ["AAPL"]))
        self.assertEqual(self.lowered({"massive"}),
                         ({"BTC-USD": 2, "EUR-USD": 1, "US500": 2, "AAPL": 1}, ["EUR-USD", "AAPL"]))

    def test_keeps_a_market_its_feeds_quote_from_enough_sources(self):
        self.assertEqual(self.lowered({"massive", "tradermade", "alpaca"}),
                         ({"BTC-USD": 2, "EUR-USD": 2, "US500": 2, "AAPL": 2}, []))

    def test_names_a_market_the_genesis_prices_from_one_source_as_single_source(self):
        genesis = {"markets": [market(20, "US500", "index", 1, ["ESZ6"])]}
        self.assertEqual(single_source(genesis, {20: {"massive"}}), ["US500"])


def backfill_for(vendors):
    """The stack's backfill table with the template's section for each of `vendors` whose connection it opens."""
    return {**COINBASE_BACKFILL, **vendor_backfill(TEMPLATE, opened(vendors))}


class VendorBackfill(unittest.TestCase):
    def test_takes_the_templates_section_for_each_vendor_whose_connection_opens(self):
        backfill = TEMPLATE["history"]["marks"]["backfill"]
        self.assertEqual(vendor_backfill(TEMPLATE, opened({"massive", "tradermade", "alpaca"})),
                         {"massive": backfill["massive"], "alpaca": backfill["alpaca"]})
        self.assertEqual(vendor_backfill(TEMPLATE, opened({"tradermade"})), {})
        self.assertEqual(vendor_backfill(TEMPLATE, opened(set())), {})

    def test_takes_no_section_a_vendor_has_no_connection_for(self):
        # The local genesis lists no contract the template's futures symbol names, and no other market, so a genesis of
        # BTC-USD and US500 opens no Massive connection.
        genesis = {"markets": [market(1, "BTC-USD", "crypto", 2), market(7, "US500", "index", 2, ["ESH7"])]}
        self.assertEqual(vendor_backfill(TEMPLATE, vendor_connections(TEMPLATE, LAUNCH, genesis, {"massive"})), {})

    def test_takes_none_from_a_template_without_vendor_sections(self):
        self.assertEqual(vendor_backfill({"feeds": TEMPLATE["feeds"]}, opened({"massive", "alpaca"})), {})


class BackfillSources(unittest.TestCase):
    def test_seeds_a_share_from_alpaca_where_its_section_is_held_and_from_massive_otherwise(self):
        self.assertEqual(backfill_sources(CRYPTO + opened({"massive", "alpaca"}), backfill_for({"massive", "alpaca"})),
                         {1: "coinbase", 5: "massive", 9: "alpaca"})
        self.assertEqual(backfill_sources(CRYPTO + opened({"massive"}), backfill_for({"massive"})),
                         {1: "coinbase", 5: "massive", 9: "massive"})

    def test_seeds_nothing_from_a_vendor_without_its_section_or_one_with_no_bars(self):
        self.assertEqual(backfill_sources(CRYPTO + opened({"massive", "tradermade", "alpaca"}), COINBASE_BACKFILL),
                         {1: "coinbase"})
        indices = {"venue": "massive", "url": "wss://socket.massive.com/indices", "symbols": [{"market": 7, "symbol": "I:SPX"}]}
        self.assertEqual(backfill_sources([indices], backfill_for({"massive"})), {})

    def test_seeds_a_futures_market_from_massives_futures_connection(self):
        futures = {"venue": "massive", "url": "wss://socket.massive.com/futures",
                   "symbols": [{"market": 7, "symbol": "ESH7", "contract": "ESH7"}]}
        self.assertEqual(backfill_sources([futures], backfill_for({"massive"})), {7: "massive"})


class ChartHistory(unittest.TestCase):
    def test_names_each_providers_markets_and_depths(self):
        self.assertEqual(chart_history(LOCAL, CRYPTO + opened({"massive", "alpaca"}), backfill_for({"massive", "alpaca"})), [
            "BTC-USD: Coinbase's public candles, 60 days of minute bars and 2 years of hourly and daily bars",
            "EUR-USD: Massive's aggregates, 30 days of minute bars, 365 days of hourly bars and 700 days of daily bars",
            "AAPL: Alpaca's bars, 30 days of minute bars, 365 days of hourly bars and 700 days of daily bars",
        ])

    def test_says_a_futures_markets_history_starts_at_its_first_listed_contract(self):
        futures = {"venue": "massive", "url": "wss://socket.massive.com/futures",
                   "symbols": [{"market": 7, "symbol": "ESH7", "contract": "ESH7"}]}
        self.assertEqual(chart_history(LOCAL, [futures], backfill_for({"massive"})), [
            "US500: Massive's aggregates, 30 days of minute bars, 365 days of hourly bars and 700 days of daily bars",
            "A futures market's history starts no earlier than the first contract the genesis lists for it.",
        ])

    def test_says_a_knock_out_market_shows_its_underlyings_history(self):
        genesis = {**LOCAL, "knock_outs": ["BTC-USD"]}
        self.assertEqual(chart_history(genesis, CRYPTO, COINBASE_BACKFILL), [
            "BTC-USD: Coinbase's public candles, 60 days of minute bars and 2 years of hourly and daily bars",
            "A knock-out market shows its underlying's history.",
        ])

    def test_says_nothing_when_no_market_is_seeded(self):
        self.assertEqual(chart_history({**LOCAL, "knock_outs": ["BTC-USD"]}, opened({"tradermade"}), COINBASE_BACKFILL), [])

    def test_spells_out_days_and_years_and_keeps_other_forms(self):
        self.assertEqual([spoken(d) for d in ("1d", "60d", "1y", "2y", "720h")],
                         ["1 day", "60 days", "1 year", "2 years", "720h"])


if __name__ == "__main__":
    unittest.main()
