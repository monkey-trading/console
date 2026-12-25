<!-- prose-check -->
# Checking the live client

The live client is the part of the console that talks to a live trading server and verifies its
answers. Two scripts check the live client against a real engine development server. This page
describes what each script does, what it needs, and how it reports its result.

Each script needs these:

- Node.js 24, the version in `.nvmrc`;
- `curl`;
- `ENGINE_DIR`, set to the path of the engine repository.

When `ENGINE_BIN` names a built `engine` binary, the scripts use it. Otherwise they build one with
Cargo.

## The live client

```shell
ENGINE_DIR=../engine scripts/dev-live-client.sh
```

`dev-live-client.sh` starts a development server on port 8080, with its metrics on port 9464.
`LIVE_CLIENT_API_PORT` and `LIVE_CLIENT_METRICS_PORT` move those ports. The script runs the live
client against the server through a proxy that tampers with answers.

The script checks that the client's reads of the house, the markets and the attestation match what
`curl` fetches from the server. The comparison leaves out the fields that change between two reads,
such as each market's mark, and compares each market by its id, symbol and schedule. Each signed
answer must also verify with both signatures.

The script also checks that the server's post-quantum signatures confirm the stream's messages. The
client must refuse each of these:

- a changed byte;
- a replayed response;
- a missing or altered post-quantum signature, on an answer or in the stream;
- a dropped stream message;
- a simulated attestation in a production build.

The script ends with
`PASS: signed reads verify with both signatures and frames are confirmed; tamper, a bad ML-DSA signature or chain point, replay, gap and mock-in-production are refused`.

## Trading

```shell
ENGINE_DIR=../engine scripts/dev-trading.sh
```

`dev-trading.sh` also needs Python 3.11 or later and an internet connection. With `ENGINE_BIN`, it
also needs the engine's `access_source` example built beside the binary. It starts a private
development server on port 18080, and trades against it through the console's own code for about
twenty minutes.

A wallet funds itself, declares its eligibility, executes a market order at the streamed price,
places and cancels a limit order, and closes positions.

The script opens BTC-USD and EUR-USD positions, and closes part of each. It checks each figure of
those executions against the deal ticket's preview. Each figure must be no worse than the limit that
the preview states. The figures are the price, the realised profit or loss, the cash moved and the
profit fee rate.

When the script later closes the rest of each position, it checks that the execution equals the
preview. It also trades through a close-out after a restart with moved prices. It ends with a line
that begins `PASS: funded, declared, filled at the streamed quote`.

Set `TRADING_SCENARIO` to run one of these scenarios in place of the default one. For example, to
run the volume tier scenario:

```shell
TRADING_SCENARIO=tiers ENGINE_DIR=../engine scripts/dev-trading.sh
```

The scenarios are these:

| `TRADING_SCENARIO` | What the scenario does |
| --- | --- |
| `tiers` | The volume tier scenario, which takes a few minutes. |
| `levels` | The take-profit and stop-loss scenario. The server restarts twice with moved prices, so that a stop loss and then a take profit close a position. |
| `trails` | The trailing stop scenario. A long's trailing stop rises with a higher price after a restart, and stays where it was when the price falls back. It closes the position once the price falls through it. |
| `guaranteed` | The guaranteed stop scenario. A long's guaranteed stop closes the position at exactly its level after a gap, and the account pays the premium. |
| `subaccounts` | The sub-accounts scenario, on a server whose configuration names a sub-account factory. A wallet opens two sub-accounts, moves cash to the first sub-account, and trades in it after one wallet signature. A withdrawal from the sub-account is rejected. A close-out in the sub-account is noticed by name while the main account is in use. |
| `oco` | The one-cancels-other scenario, on a server that gives a fresh wallet four working order places. A breakout pair is placed. Its buy stop fills after a restart, and that fill cancels the sell stop. One leg of a pair of exits is cancelled from Orders, which cancels both. A take profit fills and cancels its stop loss. |
| `accounts` | The Accounts page scenario, on a server whose configuration names a sub-account factory, as in the sub-accounts scenario. The wallet opens two sub-accounts and moves cash to the first. It is stopped before signing for a transfer under 1 USDC, or one past its cash. It reads the server's wording of each rejection, and chooses an account for the terminal to act for. |
| `portfolio` | The portfolio margin scenario. A BTC-USD and ETH-USD hedge earns a margin offset, and closing one of its positions alone is rejected. A stop order on that position is executed when it is triggered, and Close hedge closes the hedge whole. |
| `notes` | The senior notes scenario, on a server whose genesis opens the notes. A subscription under 10 USDC from a funded wallet is rejected. A subscription larger than the wallet's cash is rejected too. The wallet then subscribes, holds the notes at par, and queues a redemption, which the redemption queue lists with its due time. |
| `bets` | The bets scenario. Once the operator sets the volatility levels, the server lists BTC-USD's and ETH-USD's daily and weekly questions. A funded wallet buys Yes at the price shown. The server rejects three bets from the wallet: one at a moved price, a No against its Yes, and one larger than its cash. The wallet then sells its bet back in full. |

Neither script loads the browser build. To check how the page loads the verifier, and its Content
Security Policy, run `npm run dev:live`, or a production build with the same variables, against a
server.
