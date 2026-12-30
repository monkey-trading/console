<!-- prose-check -->
# Monkey Trading console

The web app for trading on [Monkey Trading](https://github.com/monkey-trading/engine). It is a
trading terminal in the browser. Before it shows the trading server's answers, it verifies the
server's attestation and the signature on each answer.

- [Status](#status)
- [How it works](#how-it-works)
- [Getting it](#getting-it)
- [What you get](#what-you-get)
- [Running it](#running-it)
- [Building for a live trading server](#building-for-a-live-trading-server)
- [Verifying it](#verifying-it)
- [Deploying it](#deploying-it)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

Monkey Trading is a platform for trading contracts for difference against a house, whose rules are
the public code of the engine. The house is the account that takes the other side of every trade.
The console is the platform's client. You can watch markets, place and manage orders, fund the
account and withdraw from it, claim and stake MONKEY, and inspect the house's solvency. The console
has the following pages:

| Page | What it shows |
| --- | --- |
| Trade | The watchlist, a candlestick chart, the deal ticket, and your positions, working orders, history and profit and loss ledger |
| Bets | Yes or no questions on where BTC-USD and ETH-USD settle at each daily and weekly expiry, your bets with their sale-back value, and what settled bets paid |
| Funding | Deposits, withdrawals and the withdrawal queue |
| MONKEY | The MONKEY you have earned and claimed, and the latest activity |
| Staking | Staking, delegation to operator candidates, USDC distributions, the operators and their rotation, and governance votes |
| Notes | Senior notes: lending USDC to the house for a coupon, your holding with its value, and redeeming it through the redemption queue |
| Dashboard | Charts of the house's net asset value, exposure and withdrawal queue, MONKEY emissions and supply, and distributions |
| Market | One market's client positions, close-out map, history, financing, volatility, correlations and terms, from the watchlist or the House page |
| House | The house's net asset value, cash and exposure against its limits, the withdrawal queue, and the signed checkpoints these figures rest on |
| Settings | Trading preferences, and the browsers authorised to trade for your account |

## Status

The console has not been released, and nothing it connects to holds real funds.

| Part | State |
| --- | --- |
| Simulated trading server | The default build, which runs entirely in the browser |
| Live trading server | Runs against a local development server, and against a local chain with wallets |
| Hardware attestation | No engine release is pinned yet, so a `live` build trusts no trading server |
| Hosting | Built to deploy to Vercel at console.monkey.trading |

## How it works

### Two modes

By default, the console runs against a simulated trading server inside the browser. Prices,
executions and funds are all simulated, and the console says so on screen. The console opens on a
demo account with positions, working orders, history and a withdrawal in the queue.

The Demo controls button in the top bar changes the simulated server. It sets the region that the
server sees you in, the server's attestation, the vault's liquidity and an operator notice. It also
applies price shocks that trigger a close-out, halts markets, and changes stress levels.

A build configured for a live trading server talks to that server instead. The engine's code and
logs call the trading server a node. The console reads the server's REST API, and follows its
WebSocket stream from the live end of the log. When the stream stops, the console marks the prices
as stale and disables order entry until the stream resumes.

### What the console verifies

The trading server runs inside an enclave, a virtual machine whose memory the host machine can
neither read nor alter. The enclave's processor signs an attestation, a report that identifies the
exact code the enclave runs and the key it signs with. Before the console trusts a server, it
checks the attestation:

- The report must show the launch digest and the guest policy of an engine release that this build
  of the console pins in `src/lib/engine/manifests.ts`. It must also show at least that release's
  minimum TCB version, which is the processor's firmware level.
- With a wallet connected, the console checks the vault too. The attested launch digest and config
  hash must hash to the vault's `currentRelease()`. The attested enclave's address and the id of its
  ML-DSA-65 key must be the vault's signer pair, `checkpointSigner()` and `checkpointSignerPq()`.
  A key that matches only one of the two is another signer.

  Until the console has found that the vault's release and signer pair both match the attestation,
  it reads the server but signs nothing for that server. When the vault names another release or
  another signer pair, the console rejects the server and shows none of its answers.

The attestation names two keys of the enclave: an ECDSA key and an ML-DSA-65 post-quantum key.
From then on, the console shows an answer only if the enclave signed it for that request with both
keys. It shows a stream message once the message's ECDSA signature verifies.

The console holds a stream message as confirmed once a post-quantum signature covers it. That
signature may be on the message itself, or on a later message in the same stream. Only a confirmed
message changes the house's parameters, checkpoints and withdrawal authorisations, revokes a
session key, or adds to the deposit and distribution histories.

The console closes a connection when a post-quantum signature fails. It also closes one when no
post-quantum signature arrives within the server's heartbeat interval and two seconds.

After an interruption of up to a minute, the console resumes the stream after the last confirmed
message. The server must then send again, unchanged, every message shown after the last confirmed
one. After a longer interruption, the console removes what it showed from unconfirmed messages, and
reads the server again from signed answers.

The checks run in the engine's own verifier, compiled to WebAssembly. The verifier is checked in
under `public/engine-verify/`, and pinned by SHA-256 in `src/lib/engine/wasm-pin.json`.
`npm run build` refuses a package whose hashes do not match.
[Updating the verifier](docs/updating-the-verifier.md) describes how to replace the verifier with a
newer build.

A development server simulates its enclave, and its attestation proves nothing. A `live` build
refuses such an attestation. A `live-dev` build accepts one only from the servers that its build
names. It then shows a banner saying that the server cannot be verified and is suitable for testing
only. Without `NEXT_PUBLIC_ENGINE_DEV_LAUNCH_DIGESTS`, a `live-dev` build does not check the vault,
and signs for the servers that its build names.

### Signing

You connect a browser wallet, or a wallet app through WalletConnect. The wallet always signs
deposits, withdrawals and MONKEY claims. The wallet also always signs subscriptions to senior notes
and their redemptions.

Orders, bets, cancellations, Cancel all and Close all are signed by a session key. A session key is
a key held in this browser that places orders without a wallet prompt. The wallet authorises the
session key with one signature. An account that has already declared its eligibility gives that
signature right after it connects, and a new account gives it in the setup dialog.

A session key can trade for at most 24 hours, and can never move funds. It is kept in the browser's
storage until it expires or you disconnect.

Orders are sent at the executable price that the server streams for your account, with your
maximum slippage. Every request that acts for your account carries an EIP-712 signature over the
chain id and the vault's address that the build names.

### Following the operator

The operator who runs the trading server can change, either by an election or by the daily rotation
of operators. With a wallet connected, the console reads the operator registry through that wallet.
When the registry names a new operator's registered address, the console moves to that server
without a rebuild.

The console moves only to an address that the build lists, and only once that server has passed
every check above. A console that does not list the current operator stays where it is, and says
that it needs updating. A change of the engine's code needs a new console release, which pins the
new engine release.

### What leaves the browser

The console has no backend of its own. Its Content Security Policy allows connections only to the
trading server the build names and to each listed candidate, over `https:` and `wss:`. A build with
a WalletConnect project id also allows WalletConnect's relay and its verification frame.

Chain reads go through your wallet, never through an RPC endpoint of the console's own. The one
exception is a development build's faucet. The faucet funds a local Anvil wallet through the RPC
address that the build names.

The console stores your wallet connection, session key, trading preferences and latest exit proof
in the browser. The `/notices` page lists everything that leaves the browser or is stored in it.

### Restricted regions

A request from a restricted country is answered with the static `/restricted` page. That page says
that the console is not available in the visitor's region. The country comes from a header that
the hosting edge sets from the visitor's IP address. On Vercel, the header is `x-vercel-ip-country`.
A request with no country is served normally.

The list of countries is `RESTRICTED_COUNTRIES` in [`src/lib/geo-block.ts`](src/lib/geo-block.ts),
which names the United States and its territories. Because the block follows the IP address, a VPN
or proxy bypasses it. The engine requires each account to sign an eligibility declaration before it
credits a deposit or accepts an order.

Search engines are asked not to index the console. Every page carries a `noindex` robots tag and an
`X-Robots-Tag: noindex, nofollow` header, and `robots.txt` disallows every path.

## Getting it

You need Node.js 24, the version in [`.nvmrc`](.nvmrc), and npm. Running against a trading server
also needs the [engine repository](https://github.com/monkey-trading/engine) and what it requires,
which [the local stack](docs/local-stack.md#requirements) lists.

```shell
git clone https://github.com/monkey-trading/console.git
cd console
npm ci
```

The commands clone the repository into `console`, and install its locked dependencies.

## What you get

| Command | Purpose |
| --- | --- |
| `npm run dev` | The console against the simulated trading server |
| `npm run dev:live` | The console against an engine development server at `https://127.0.0.1:8080` |
| `npm run build`, `npm start` | The production build, and a server for it |
| `scripts/dev-local-stack.sh` | A local chain, the vault, one or more trading servers and the console, for trading with a wallet |
| `scripts/dev-local-stack-ctl.sh` | Drives the local stack's elections, handovers, votes and operator rotation |
| `scripts/dev-live-client.sh` | Checks that the console refuses tampered, replayed and missing answers from a live trading server |
| `scripts/dev-trading.sh` | Trades against a private development server through the console's own code |

## Running it

### With the simulated trading server

To try the console without anything else running, run:

```shell
npm run dev
```

The development server prints `✓ Ready` and serves the console at `http://localhost:3000`. To use
another port, run `npm run dev -- --port 3001`. The console opens on the demo account. A banner says
that the console is a simulation running in your browser, and that its prices, trades and funds are
not real.

### Against an engine development server

To see the console read a real trading server, start the engine's development server. In the
engine repository, run:

```shell
cargo run -p engine-node -- run --config config/dev.toml
```

The server simulates its enclave, custody and price feeds. It serves its API over TLS at
`https://127.0.0.1:8080`, with a self-signed certificate. Open `https://127.0.0.1:8080/v1/health` in
your browser once and accept the certificate, so that the console can fetch from the server and open
its stream. Then, in this repository, run:

```shell
npm run dev:live
```

Open the console at `http://localhost:3000`, not at `127.0.0.1`, because the engine's development
config allows browser requests from that origin only. Markets and prices stream in, under a banner
saying that the server cannot be verified and is suitable for testing only. To view an account, add
`?account=<address>` to the page address. The account is then shown read-only, and nothing can be
signed for it.

`npm run dev:live` sets the build variables described under
[Building for a live trading server](#building-for-a-live-trading-server). To use other ports, set
those variables yourself, and change `node.listen`, `metrics.listen` and `api.allowed_origins` in a
copy of the engine's config to match. For a server on port 9080 and the console on port 3001, run:

```shell
NEXT_PUBLIC_ENGINE_MODE=live-dev NEXT_PUBLIC_ENGINE_ORIGIN=https://127.0.0.1:9080 \
  NEXT_PUBLIC_ENGINE_DEV_ORIGINS=https://127.0.0.1:9080 NEXT_PUBLIC_ENGINE_CHAIN_ID=31337 \
  NEXT_PUBLIC_ENGINE_VAULT=0x0000000000000000000000000000000000000000 \
  NEXT_PUBLIC_ENGINE_MINTER=0x0000000000000000000000000000000000000000 npx next dev --port 3001
```

### On a local chain with a wallet

To deposit, trade, withdraw, claim and stake with a browser wallet, run the local stack. It needs
the engine repository beside this one, with its contracts' dependencies installed:

```shell
(cd ../engine/contracts && forge soldeer install)
./scripts/dev-local-stack.sh
```

The script starts these:

- an Anvil chain on port 8545, with the vault, a MONKEY minter and a mock USDC token;
- a trading server at `https://127.0.0.1:8080`, which prices BTC-USD and ETH-USD from live crypto
  venues;
- the console at `http://localhost:3000`.

It then prints the settings for adding the chain to a browser wallet, and the key of a funded
development wallet. The first run builds the trading server with Cargo, which takes several
minutes. The stack is up when it prints `==> The local stack is up.` Press Ctrl-C to stop
everything it started. `ANVIL_PORT`, `API_PORT`, `CONSOLE_PORT`, `METRICS_PORT` and
`ACCESS_SOURCE_PORT` move its ports.

[The local stack](docs/local-stack.md) describes each step. It also describes the options that run
the launch genesis, an election and handover between two engines, parameter votes, and operator
rotation.

## Building for a live trading server

A build that talks to a trading server reads these variables when it is built, and fixes their
values in the bundle:

| Variable | Meaning |
| --- | --- |
| `NEXT_PUBLIC_ENGINE_MODE` | `mock` for the simulated server, which is the default; `live-dev` for a development server; or `live` |
| `NEXT_PUBLIC_ENGINE_ORIGIN` | The trading server's `https://` origin, with no path. The stream is on the same host over `wss:` |
| `NEXT_PUBLIC_ENGINE_CHAIN_ID`, `NEXT_PUBLIC_ENGINE_VAULT` | The chain and vault that every signature names |
| `NEXT_PUBLIC_ENGINE_MINTER` | The MONKEY minter, which mints a MONKEY claim and names the token the Staking page stakes. Required in a live build |
| `NEXT_PUBLIC_ENGINE_USDC` | The USDC token the vault accepts. Without it, the build cannot deposit |
| `NEXT_PUBLIC_ENGINE_STAKING` | The staking contract. Without it, the Staking page cannot stake |
| `NEXT_PUBLIC_ENGINE_MONKEY` | The MONKEY token's address, which the MONKEY page shows. Optional |
| `NEXT_PUBLIC_ENGINE_REGISTRY` | The operator registry. Without it, the build does not follow a change of operator, and the Staking page lists no operators |
| `NEXT_PUBLIC_ENGINE_SUB_ACCOUNT_FACTORY` | The sub-account factory. Without it, the exit panel can sweep only a sub-account whose contract already stands |
| `NEXT_PUBLIC_ENGINE_CANDIDATE_ORIGINS` | A comma-separated list of the `https://` origins of every approved operator candidate, which the build may move to |
| `NEXT_PUBLIC_ENGINE_HEARTBEAT_MS` | The server's `[api] heartbeat_interval`, in milliseconds, from 1000 to 5000. The default is 5000 |
| `NEXT_PUBLIC_ENGINE_ANSWER_VERSION` | The version of signed answers and stream frames that the build asks the server for, 1 or 2. Set it to 2 only after the server's release serves version 2. At 2, the build refuses any version 1 answer, so it cannot read from an older server. The default is 1 |
| `NEXT_PUBLIC_ENGINE_RPC_URL` | An RPC address to offer a wallet that does not know the chain, such as a local Anvil chain. In a `live-dev` build, the faucet also uses it. Optional |
| `NEXT_PUBLIC_ENGINE_DEV_ORIGINS` | In a `live-dev` build, the comma-separated servers whose simulated attestation the build accepts |
| `NEXT_PUBLIC_ENGINE_DEV_LAUNCH_DIGESTS` | In a `live-dev` build, comma-separated 48-byte values that stand in for the launch digest a simulated attestation cannot measure, so that a local stack can run the vault's release check |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | A WalletConnect project id of 32 lowercase hexadecimal characters. Without it, the build does not offer WalletConnect |

## Verifying it

The live client is the part of the console that talks to a live trading server and verifies its
answers. Two scripts check the live client against a real development server. Each needs Node.js,
`curl`, and `ENGINE_DIR`, the path of the engine repository.

```shell
ENGINE_DIR=../engine scripts/dev-live-client.sh
ENGINE_DIR=../engine scripts/dev-trading.sh
```

`dev-live-client.sh` runs the live client through a proxy that tampers with answers. It checks that
the client refuses a changed byte, a replayed response, a missing or altered post-quantum signature,
a dropped stream message, and a simulated attestation in a production build.

`dev-trading.sh` trades against a private development server through the console's own code, for
about twenty minutes. The script closes part of two positions, and later the rest of each. It checks
each of those executions against the deal ticket's preview. `TRADING_SCENARIO` runs one of ten
other scenarios in its place.

[Checking the live client](docs/live-client-checks.md) describes both scripts, their settings and
ports, what each checks, and every trading scenario. It also says how to check the browser build,
which neither script loads.

## Deploying it

```shell
npm run build
npm start
```

`npm run build` prerenders every route, and `npm start` serves the build at
`http://localhost:3000`. The build reads two optional variables for the canonical address in the
page metadata:

- `SITE_URL`, a bare origin such as `https://console.monkey.trading`, takes precedence.
- `VERCEL_PROJECT_PRODUCTION_URL` is the bare host that Vercel sets for a connected project.
- With neither, the address is `http://localhost:3000`.

A build for a live trading server also needs the variables under
[Building for a live trading server](#building-for-a-live-trading-server), set in the hosting
provider's settings.

`next.config.ts` builds the rewrite for restricted regions from `RESTRICTED_COUNTRIES`.
`scripts/check-geo-block.sh` serves a production build on port 3217 and checks the rewrite. If a
host stops applying the rewrite, the same effect comes from a firewall rule in the host's
dashboard. The rule matches the request's country against the list and rewrites the path to
`/restricted`, leaving `/_next/`, `/restricted` and `/robots.txt` unmatched.

## Contributing

Pull requests against `main` are welcome. For a large change, please open an issue first.

Before you open a pull request, run the checks that CI runs:

```shell
npm run lint
npm run typecheck
npm test
npm run build
scripts/check-geo-block.sh
node scripts/check-audit.mjs
python3 scripts/check-docs.py
python3 -I scripts/check-prose.py
```

- `npm run lint` fails on any warning, and on a source file with more than 300 lines of code.
  Comment lines do not count, and blank lines outside comments do.
- `node scripts/check-audit.mjs` runs `npm audit` and fails on a high or critical advisory, except
  for the unexpired entries in `scripts/audit-exceptions.json`.
- The documentation check confirms that every relative link in `agents/` and in the root Markdown
  files resolves.
- The prose check holds each page that starts with the line `<!-- prose-check -->` to at most 30
  words a sentence and five lines a paragraph, with no contractions.
- After you change a workflow under `.github/workflows/`, also run `actionlint`.

Text that a trader reads in the console is written as a broker writes help text for its clients,
in complete, formal sentences that use the standard terms of trading. This README and the pages
under `docs/` are written in the same voice.

Commit and pull request titles take the form `[<scopes>] Subject`, where the scopes are `app`,
`workspace` and `agents`, for example `[app] Show the closing spread cap on the deal ticket`. A pull
request merges once CI passes and a maintainer has approved it.

## Security

Please report vulnerabilities privately, by email to william.jevons@proton.me, and never in a
public issue.

## License

The console is licensed under the Apache License 2.0, in [`LICENSE`](LICENSE). Two parts it ships
are under their own licences:

- The Geist Mono font is under the SIL Open Font License, in
  [`src/app/fonts/OFL.txt`](src/app/fonts/OFL.txt).
- The WalletConnect connection uses Reown's WalletConnect SDK, unmodified, under the WalletConnect
  Community License Agreement, which is not an open-source licence. A copy is in
  [`public/walletconnect/LICENSE.txt`](public/walletconnect/LICENSE.txt), and `/notices` shows it.
