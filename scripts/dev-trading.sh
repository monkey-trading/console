#!/usr/bin/env bash
# The trading dev scenario: starts a private engine dev node (mock TEE, mock custody, mock feeds,
# EIP-712 client auth, and the synthetic loopback access source that clears every screening) and
# trades against it through the console's store and actions: a fixed-key wallet funds itself
# through the mock-custody dev endpoint, declares eligibility, fills a market order at the streamed
# executable quote sent as the quoted price with a slippage bound, rests and cancels a limit order,
# and closes a position reduce only at the streamed closing price. It then opens BTC-USD and
# EUR-USD positions, checks each partial close's preview is a bound the fill meets, restarts the
# node with their mock mids raised and ETH-USD's, which closes out an ETH-USD short, and after the
# fee's 15-minute curve checks each whole close's preview equals the fill: price, fee and cash move.
# It runs for about twenty minutes. The private genesis quotes every mock market every 3 s and keeps
# a quote fresh for 10 s on BTC-USD, ETH-USD and EUR-USD, so the index holds between a quote and its
# fill, and keeps EUR-USD open every day.
#
# TRADING_SCENARIO=tiers runs the volume tier scenario instead, on a node whose genesis names a tier table
# a fresh wallet climbs in a few minutes (scripts/live/dev-volume-tier.live.test.ts): a fresh wallet at tier 0
# sees its leverage, best-price size and order limit at the ticket, is stopped past each, trades to tier 1
# and withdraws, its fee discount, financing discount and emissions boost are read, and each figure the panel, the ticket and the
# withdraw form show equals the account read.
#
# TRADING_SCENARIO=levels runs the take-profit and stop-loss scenario instead (scripts/live/dev-levels.live.test.ts): a BTC-USD
# long opened from the ticket with both levels, a stop loss inside the minimum distance stopped at the ticket and refused by the
# node, the stop loss moved from the position row, a limit order rested and Cancel all leaving both levels, then a restart with
# BTC-USD's mock mid under the stop loss closing the position in one fill below it, and a new long's take profit filling at its
# level or better after a restart past it.
#
# TRADING_SCENARIO=trails runs the trailing stop scenario instead (scripts/live/dev-trails.live.test.ts): a distance below the market's minimum,
# one above 50% and one whose first stop is too close to the closing price stopped at the ticket, the first refused by the node too, a BTC-USD
# long opened with a take profit and a 1% trailing stop, then a restart with the mid 3% higher raising the stop and one with the mid back inside
# the trail leaving it, the distance moved from the position row, the trailing stop replaced by a stop loss price and set again, and a last restart
# with the mid under the stop closing the position in one fill below it.
#
# TRADING_SCENARIO=guaranteed runs the guaranteed stop scenario instead (scripts/live/dev-guaranteed.live.test.ts): a stop inside the market's distance
# stopped at the ticket, a working order not offered the guarantee, both refused by the node with the refusals worded at the ticket, a BTC-USD long opened
# with a guaranteed stop loss whose premium the account read states, the stop made ordinary (releasing the premium) and guaranteed again from the
# position row, and a restart with the mid far under the stop closing the position at exactly its level with no spread and the premium charged.
#
# TRADING_SCENARIO=oco runs the one-cancels-other scenario instead (scripts/live/dev-oco.live.test.ts), on a node whose genesis gives a fresh wallet four
# working order places: a buy stop below the market price and a sell stop above it stopped at the ticket, a breakout pair placed on one nonce and listed
# with each leg naming the other, the buy stop filled after a restart with a higher mid and the sell stop cancelled with it, a pair of exits placed on the
# long and stopped at the ticket for a size above the position, one leg cancelled from Orders taking the other, a second pair whose take profit fills after
# a restart and cancels its stop loss, and a pair stopped at the ticket and refused by the node with one place left.
#
# TRADING_SCENARIO=portfolio runs the portfolio margin scenario instead (scripts/live/dev-portfolio.live.test.ts), on a node whose
# genesis keeps the dev BTC-USD and ETH-USD offset group and gives tier 0 a 5% margin floor: a lone BTC-USD long shows no portfolio
# detail, a hedge of it is previewed and earns an offset, closing its ETH-USD leg alone is refused at the ticket and at its Close as the
# node refuses it, a buy stop on that leg fills after a restart with ETH-USD's mid above it, and a reopened pair closes from Close hedge.
#
# TRADING_SCENARIO=notes runs the senior notes scenario instead (scripts/live/dev-notes.live.test.ts), on a node whose genesis opens the
# notes at the engine's labelled fixture terms (a 5% coupon, a capacity of three times the house's own equity, a 28-day redemption notice):
# a funded wallet reads the terms, is refused by the server, with the refusal worded at the subscription's control, for a subscription under 10 USDC and one past its cash, subscribes and holds
# the notes at par in the account read, queues a redemption that the queue lists with its due time, and is refused a second one and a
# subscription while it waits.
#
# TRADING_SCENARIO=subaccounts runs the sub-accounts scenario instead (scripts/live/dev-subaccounts.live.test.ts), on a node whose config
# records a sub-account factory (mock custody reads none from a chain): the wallet opens two sub-accounts at the addresses the factory
# derives, the node's refusals of a wrong index and of a bad transfer are read, cash moves to the first, and the terminal switches to it,
# where one wallet signature authorizes this browser for it, its orders fill in it alone, a withdrawal is refused with the console's sentence,
# the second sub-account trades another market after a signature of its own, the main account trades with its own key, and a close-out of the
# first sub-account is noticed while the main account is in use, naming it, the second and the main account keeping their cash and positions.
#
# TRADING_SCENARIO=accounts runs the Accounts page scenario instead (scripts/live/dev-accounts.live.test.ts), on the same node: the wallet opens
# Sub-account 1 and 2 through the page's own action, moves cash to the first, is stopped before signing for a transfer under 1 USDC and one past
# the cash that may leave, reads the node's wording of each refusal, a transfer to another owner's account and an eleventh sub-account after ten,
# sees the transfer in both accounts' reads and History, and chooses Sub-account 1 so that the terminal acts for it.
#
# TRADING_SCENARIO=bets runs the bets scenario instead (scripts/live/dev-bets.live.test.ts), on the dev genesis's binary terms: no
# question is listed until the operator sets BTC-USD's and ETH-USD's volatility levels (`engine admin set-binary-vol`), then the
# signed read lists each one's daily and weekly questions; a funded wallet buys Yes at the price the read shows and holds it in the
# account read, is refused by the server, with each refusal worded at the ticket, for a moved price, for a No that would turn its Yes
# into No and for a bet past its cash, sells the holding back in full, and finds both trades in its history.
#
# Needs Node, curl, python3 (3.11 or later), and either ENGINE_BIN (a built `engine` binary with
# the access_source example built beside it) with ENGINE_DIR (the engine checkout holding
# config/dev.toml), or just ENGINE_DIR to build and run them with Cargo; set CARGO_CMD to prefix
# Cargo (for example a build-slot wrapper). The node runs on private temporary data,
# TRADING_API_PORT (default 18080), and the internet, for the node's Roughtime servers.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
engine_dir="$(cd "${ENGINE_DIR:?ENGINE_DIR is the engine checkout}" && pwd)"
if [[ -n "${ENGINE_BIN:-}" ]]; then
  engine_bin="$(cd "$(dirname "$ENGINE_BIN")" && pwd)/$(basename "$ENGINE_BIN")"
else
  # One resolved path serves the node, the tests' admin CLI, and the example beside it. The target
  # directory is whatever Cargo resolves — CARGO_TARGET_DIR or build.target-dir move it — so ask
  # `cargo metadata`, as the local stack does.
  # shellcheck disable=SC2086
  target_dir="$( (cd "$engine_dir" && ${CARGO_CMD:-} cargo metadata --format-version 1 --no-deps) | python3 -c 'import json, sys; print(json.load(sys.stdin)["target_directory"])')"
  engine_bin="$target_dir/debug/engine"
fi
access_source="$(dirname "$engine_bin")/examples/access_source"
scenario="${TRADING_SCENARIO:-trading}"
case "$scenario" in
  trading) test_file=scripts/live/dev-trading.live.test.ts ;;
  tiers) test_file=scripts/live/dev-volume-tier.live.test.ts ;;
  levels) test_file=scripts/live/dev-levels.live.test.ts ;;
  trails) test_file=scripts/live/dev-trails.live.test.ts ;;
  guaranteed) test_file=scripts/live/dev-guaranteed.live.test.ts ;;
  portfolio) test_file=scripts/live/dev-portfolio.live.test.ts ;;
  notes) test_file=scripts/live/dev-notes.live.test.ts ;;
  oco) test_file=scripts/live/dev-oco.live.test.ts ;;
  subaccounts) test_file=scripts/live/dev-subaccounts.live.test.ts ;;
  accounts) test_file=scripts/live/dev-accounts.live.test.ts ;;
  bets) test_file=scripts/live/dev-bets.live.test.ts ;;
  *) echo "FAIL: TRADING_SCENARIO is trading, tiers, levels, trails, guaranteed, portfolio, notes, oco, subaccounts, accounts or bets, not $scenario" >&2; exit 1 ;;
esac
api_port="${TRADING_API_PORT:-18080}"
access_port="${TRADING_ACCESS_PORT:-28846}"
metrics_port="${TRADING_METRICS_PORT:-19464}"
work="$(mktemp -d)"
node_pid=""
access_pid=""
cleanup() {
  # Quietly: bash reports each child a signal stops.
  [[ -z "$node_pid" ]] || { kill "$node_pid" 2>/dev/null || true; wait "$node_pid" 2>/dev/null || true; }
  # The node the test restarted, if it did: its PID is the one the test recorded.
  if [[ -s "$work/node.pid" && "$(cat "$work/node.pid")" != "$node_pid" ]]; then
    restarted="$(cat "$work/node.pid")"
    kill "$restarted" 2>/dev/null || true
    for _ in $(seq 1 50); do kill -0 "$restarted" 2>/dev/null || break; sleep 0.2; done
  fi
  [[ -z "$access_pid" ]] || { kill "$access_pid" 2>/dev/null || true; wait "$access_pid" 2>/dev/null || true; }
  rm -rf "$work"
}
trap cleanup EXIT

api="https://127.0.0.1:$api_port"
# A node already on the port would answer the health check below in place of the one started here.
[[ "$(curl -sk --max-time 2 "$api/v1/health" || true)" == ok ]] && { echo "FAIL: something already answers on $api; stop it or choose another TRADING_API_PORT" >&2; exit 1; }

# The private config is dev.toml with the API, access source and metrics on this scenario's ports
# and EIP-712 client auth, so the node verifies every signed request the console sends it. The
# access source is the synthetic loopback fixture that clears every screening, as the local stack
# runs it.
python3 - "$engine_dir/config/dev.toml" "$work/node.toml" "$api_port" "$access_port" "$metrics_port" "$scenario" <<'PY' || { echo "FAIL: could not write the node config" >&2; exit 1; }
import json
import re
import sys
import tomllib
from pathlib import Path

src, out, api, access, metrics, scenario = sys.argv[1:]
cfg = tomllib.loads(Path(src).read_text())
cfg["node"]["listen"] = f"127.0.0.1:{api}"
cfg["node"]["auth"] = "eip712"
# One mock quote every 3 s, fresh for 10 s on the scenario's markets, so the index holds between a quote and its fill.
cfg["feeds"]["interval"] = "3s"
for market in cfg["genesis"]["markets"]:
    if market["id"] in (1, 2, 10):
        market["price_rules"]["max_age_ms"] = 10000
    # EUR-USD trades every day here, so the scenario runs on a weekend too.
    if market["id"] == 10:
        market["schedule"] = {"kind": "always_open"}
if scenario == "trading":
    # The dev genesis's BTC-USD and ETH-USD offset group closes both legs out together from V81; this scenario closes out a lone ETH-USD
    # short and keeps the BTC-USD long open, so it runs without the group, which the portfolio scenario covers.
    del cfg["genesis"]["params"]["portfolio_grid"]
if scenario == "tiers":
    # The production genesis's shares, margin floors (5%, 2%, none) and the shape of its limits, with thresholds a fresh
    # wallet reaches in minutes: $50,000 of counted volume in a day takes tier 1, $5,000,000 tier 2. The orders a tier
    # rests and the requests a second it sends are small, so a few orders reach the limit and a short burst reaches the rate.
    # From V68 tiers 1 and 2 take 10% and 20% off the profit fee, 5% and 10% off the financing markup, and weigh emissions 1.1 and 1.25 times.
    cfg["genesis"]["params"]["volume_tiers"] = [
        {"threshold": "0", "day_divisor": 1, "best_price_share_bps": 2500, "margin_floor_bps": 500, "max_resting_orders": 3, "requests_per_second": 3},
        {"threshold": "50000", "day_divisor": 1, "best_price_share_bps": 5000, "margin_floor_bps": 200, "max_resting_orders": 5, "requests_per_second": 6,
         "fee_discount_bps": 1000, "financing_discount_bps": 500, "emissions_boost_bps": 1000},
        {"threshold": "5000000", "day_divisor": 1, "best_price_share_bps": 10000, "max_resting_orders": 10, "requests_per_second": 12,
         "fee_discount_bps": 2000, "financing_discount_bps": 1000, "emissions_boost_bps": 2500},
    ]
if scenario == "oco":
    # The dev tiers with four working order places at tier 0, which three orders and a pair that needs two leave one short of; a table names a limit for every tier or none, never falling.
    for places, tier in enumerate(cfg["genesis"]["params"]["volume_tiers"], start=4):
        tier["max_resting_orders"] = places
if scenario == "portfolio":
    # The dev tiers with production's 5% margin floor at tier 0, under which closing one leg of a hedge can raise the initial margin past the equity.
    cfg["genesis"]["params"]["volume_tiers"][0]["margin_floor_bps"] = 500
if scenario == "notes":
    # The engine's labelled fixture (config/anvil.toml's [genesis.notes]) with a boost for tiers 1 and 2.
    cfg["genesis"]["notes"] = {"coupon_bps": 500, "tier_boosts_bps": [0, 500, 1000], "coverage_bps": 30000, "redemption_notice_ms": 2419200000, "cut_notice_ms": 3024000000}
    # From V100 the notes have no capacity while staking is not initialised: a liquidity floor of 1 USD, the least the engine takes, so
    # the house's capital above it counts in full toward the capacity, and a first epoch in 2100, as the engine's exit scenario names, so
    # no epoch closes during the run.
    cfg["genesis"]["staking"] = {"liquidity_floor": "1", "epoch_ms": 300000, "start_ms": 4102444800000, "cooldown_ms": 300000}
if scenario in ("subaccounts", "accounts"):
    # Mock custody reads no factory from a chain, so the config names one (a dev build only; a production build refuses the section).
    cfg["custody"]["sub_accounts"] = {"factory": "0x00000000000000000000000000000000000000f1", "init_code_hash": "0x" + "5a" * 32,
                               # Read from the chain by a node with EVM custody; mock custody reads none, but the section names them.
                               "factory_code_hash": "0x" + "5b" * 32, "implementation_code_hash": "0x" + "5c" * 32}
cfg["metrics"]["listen"] = f"127.0.0.1:{metrics}"
# Anvil account 0, the published access-source test authority the fixture signs with.
cfg["access"] = {"source": "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", "endpoint": f"http://127.0.0.1:{access}",
                 "timeout": "2s", "max_age": "30s", "max_response_bytes": 4096, "max_in_flight": 8,
                 "max_in_flight_per_account": 2, "max_in_flight_per_client": 4, "reserved_in_flight": 2}

def key(name):
    return name if re.fullmatch(r"[A-Za-z0-9_-]+", name) else json.dumps(name)

def value(item):
    if isinstance(item, bool):
        return "true" if item else "false"
    if isinstance(item, int):
        return str(item)
    if isinstance(item, str):
        return json.dumps(item)
    if isinstance(item, list):
        return "[" + ", ".join(map(value, item)) + "]"
    if isinstance(item, dict):
        return "{ " + ", ".join(f"{key(k)} = {value(v)}" for k, v in item.items()) + " }"
    raise TypeError(f"no TOML writer for {item!r}")

def table(section, path, lines):
    lines += [f"{key(k)} = {value(v)}" for k, v in section.items() if not isinstance(v, dict)]
    for k, v in section.items():
        if isinstance(v, dict):
            lines += ["", "[" + ".".join(map(key, path + [k])) + "]"]
            table(v, path + [k], lines)

lines = []
table(cfg, [], lines)
text = "\n".join(lines).lstrip("\n") + "\n"
assert tomllib.loads(text) == cfg, "the written config does not read back the same"
Path(out).write_text(text)
PY
node_config="$work/node.toml"

# The node writes data/dev under its working directory.
cd "$work"
# Cargo builds whenever ENGINE_BIN is unset: its incremental checks make the no-op case cheap,
# and this never reports PASS against binaries that predate the source in ENGINE_DIR.
if [[ -z "${ENGINE_BIN:-}" ]]; then
  # shellcheck disable=SC2086
  (cd "$engine_dir" && ${CARGO_CMD:-} cargo build -p engine-node --bin engine --example access_source >&2)
fi
[[ -x "$access_source" ]] || { echo "FAIL: $access_source is not built; build the access_source example beside $engine_bin" >&2; exit 1; }
"$engine_bin" run --config "$node_config" > "$work/node.log" 2>&1 &
node_pid=$!
# The test restarts the node by this PID, and records the new one here.
echo "$node_pid" > "$work/node.pid"

printf '%s\n' '{"mode":"clear","jurisdictions":{},"sanctioned":[]}' >"$work/access-fixture.json"
"$access_source" "127.0.0.1:$access_port" 31337 0x0000000000000000000000000000000000000000 "$work/access-fixture.json" >"$work/access-source.log" 2>&1 &
access_pid=$!

for _ in $(seq 1 90); do
  kill -0 "$node_pid" 2>/dev/null || { echo "FAIL: the dev node exited" >&2; tail -20 "$work/node.log" >&2; exit 1; }
  kill -0 "$access_pid" 2>/dev/null || { echo "FAIL: the access source exited" >&2; tail -20 "$work/access-source.log" >&2; exit 1; }
  [[ "$(curl -sk --max-time 2 "$api/v1/health" || true)" == ok ]] && break
  sleep 1
done
[[ "$(curl -sk --max-time 2 "$api/v1/health" || true)" == ok ]] || { echo "FAIL: the dev node did not start" >&2; tail -20 "$work/node.log" >&2; exit 1; }

cd "$root"
# The dev node's certificate is self-signed; the scenario's proxy forwards to it without checking.
if ! ENGINE_NODE_URL="$api" ENGINE_BIN="$engine_bin" NODE_CONFIG="$node_config" SCENARIO_WORK="$work" \
  nice -n 10 npx vitest run --config vitest.live.config.ts "$test_file"; then
  # The work directory is removed on exit, so a failed run prints the logs that explain it.
  echo "--- the last lines of $work/node.log ---" >&2
  tail -n 40 "$work/node.log" >&2
  echo "--- the last lines of $work/access-source.log ---" >&2
  tail -n 20 "$work/access-source.log" >&2
  exit 1
fi
if [[ "$scenario" == bets ]]; then
  echo "PASS: no question listed before the volatility levels were set, then BTC-USD's and ETH-USD's daily and weekly questions, Yes bought at the price shown and held at it, a moved price, a No against a held Yes and a bet past the cash refused by the server and worded at the ticket, and the holding sold back in full with both trades in the history"
  exit 0
fi
if [[ "$scenario" == oco ]]; then
  echo "PASS: a pair with a leg on the wrong side of the price stopped at the ticket, a breakout pair placed on one nonce with each leg linked to the other, the buy stop filled and the sell stop cancelled with it, a pair of exits stopped for a size above the position, one leg's cancel taking the other, a take profit filled with its stop loss cancelled, and a pair stopped at the ticket and refused by the server with one working order place left"
  exit 0
fi
if [[ "$scenario" == accounts ]]; then
  echo "PASS: two sub-accounts opened from the page's action, cash moved to the first and shown in both accounts' reads and History, a transfer under 1 USDC and one past the cash stopped before signing and worded when the node refuses them, a transfer to another owner's account and an eleventh sub-account refused, and the terminal acting for the account chosen"
  exit 0
fi
if [[ "$scenario" == subaccounts ]]; then
  echo "PASS: two sub-accounts opened at the addresses the factory derives, a wrong index and bad transfers refused, cash moved to the first, the terminal acting for it after one wallet signature, its orders filled in it alone, a withdrawal refused, the second sub-account trading another market after a signature of its own, the main account trading with its own key, and a close-out of the first sub-account noticed by name with the others untouched"
  exit 0
fi
if [[ "$scenario" == notes ]]; then
  echo "PASS: the notes' terms read, a subscription under 10 USDC and one past the cash refused by the server and worded at the control, a subscription held at par, a redemption queued with its due time, and a second redemption and a subscription refused while it waits"
  exit 0
fi
if [[ "$scenario" == portfolio ]]; then
  echo "PASS: a lone long showed no portfolio detail, a hedge was previewed and earned an offset, a lone close was refused at the ticket and its Close as the node refused it, a stop on that leg filled when triggered, and a reopened pair closed from Close hedge"
  exit 0
fi
if [[ "$scenario" == guaranteed ]]; then
  echo "PASS: a guaranteed stop inside the market's distance stopped at the ticket, one on a working order not offered, both refused by the node and worded at the ticket, a long's guaranteed stop loss with its premium from the ticket, made ordinary and guaranteed again from the position row, and the position closed at exactly the stop's level with the premium charged"
  exit 0
fi
if [[ "$scenario" == trails ]]; then
  echo "PASS: a trailing distance outside the limits or too close to the closing price stopped at the ticket and the first refused by the node, a long's take profit and 1% trailing stop from the ticket, the stop raised by a higher mid and left by a lower one, the distance moved from the position row, replaced by a stop loss price and set again, and the position closed in one fill below the stop"
  exit 0
fi
if [[ "$scenario" == levels ]]; then
  echo "PASS: a long's take profit and stop loss from the ticket, a close stop loss stopped at the ticket and refused by the node, the stop loss moved from the position row and kept through Cancel all, the position closed in one fill below its stop loss, and a take profit filled at its level or better"
  exit 0
fi
if [[ "$scenario" == tiers ]]; then
  echo "PASS: a fresh wallet's tier 0 limits at the ticket, stopped past its leverage and order limit and over its request rate, traded to tier 1 and withdrew, every figure equal to the account read"
  exit 0
fi
echo "PASS: funded, declared, filled at the streamed quote with the slippage bound, rested and cancelled, closed reduce only, priced partial closes as bounds and whole closes exactly in BTC-USD and EUR-USD, and traded through a close-out"
