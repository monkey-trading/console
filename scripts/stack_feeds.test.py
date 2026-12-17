"""Tests for stack_feeds.py, the local stack's vendor connections and its MIN_SOURCES=1 rule, on fixtures shaped like the
engine's production node template and geneses. Run with `python3 scripts/stack_feeds.test.py`."""

import copy
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stack_feeds import lower_min_sources, single_source, sources_by_market, vendor_connections  # noqa: E402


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
]}}}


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


if __name__ == "__main__":
    unittest.main()
