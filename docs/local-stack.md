<!-- prose-check -->
# The local stack

`scripts/dev-local-stack.sh` runs everything that a browser wallet needs to trade through the
console on one machine. It starts a local chain with the custody vault, one or more trading servers
built from the engine repository, and the console itself. This page describes the stack, what it
prints, and the options that add an operator election, parameter votes and operator rotation. Each
option starts from a fresh chain and a fresh log every time.

- [Requirements](#requirements)
- [Starting the stack](#starting-the-stack)
- [Locally trusted certificates](#locally-trusted-certificates)
- [The launch genesis](#the-launch-genesis)
- [Market-data vendor keys](#market-data-vendor-keys)
- [Delegation, an election and a handover](#delegation-an-election-and-a-handover)
- [Parameter votes](#parameter-votes)
- [Operator rotation](#operator-rotation)

The local stack is for development only. Every key it uses is a public test key, and nothing it
runs holds real funds.

## Requirements

- Anvil, Forge and Cast, from Foundry 1.8.3.
- Rust 1.96 or later, with Cargo, as the engine requires.
- Node.js 24 and npm, with this repository's dependencies installed by `npm ci`.
- `curl`, `jq` and Python 3.11 or later.
- The engine repository, cloned beside this one or named by `ENGINE_DIR`, with its contracts'
  dependencies installed by `forge soldeer install` in its `contracts/` directory.
- An internet connection. The trading server checks the time against public Roughtime servers, and
  prices its crypto markets from the public feeds of Coinbase and Kraken.

## Starting the stack

```shell
npm ci
./scripts/dev-local-stack.sh
```

The script builds the trading server, then starts these:

- an Anvil chain, chain id 31337, on port 8545, with a mock USDC token, the vault and the MONKEY
  minter, which mints MONKEY against the vault's checkpoints;
- the operator registry, which deploys the MONKEY staking contract as the launch deployment does,
  with operator rotation off;
- the sub-account factory, which derives the address of each sub-account that a wallet opens;
- 5,000,000 mock USDC of house capital in the vault, and 100,000 mock USDC in a development wallet;
- a synthetic screening source on port 18846, which clears every account;
- a trading server on the chain's custody, with its API at `https://127.0.0.1:8080` and its metrics
  at `http://127.0.0.1:9464/metrics`;
- the console's development server at `http://localhost:3000`, built against that trading server
  and the stack's MONKEY minter, MONKEY token and staking contract.

The vault names the trading server's signing keys as a pair, which is the server's address and its
ML-DSA-65 key. The vault checks the ML-DSA-65 signatures through a verifier deployed beside it. When
mkcert's root exists, the stack also serves the trading server's API at `https://127.0.0.1:8480`,
under a locally trusted certificate.

### Prices, checkpoints and claims

The trading server prices BTC-USD and ETH-USD from the live crypto venues. The other markets of the
development genesis take their prices from market-data vendors, as
[Market-data vendor keys](#market-data-vendor-keys) describes.

The server initialises MONKEY emissions and staking. It posts a checkpoint to the vault every 1,000
instructions, so that withdrawals and MONKEY claims can be paid on the chain.

The vault pays a withdrawal or a USDC distribution claim 30 seconds after the checkpoint that it
proves against is posted. The MONKEY minter mints a claim after the same wait. A claim sent before
then is rejected, and can be sent again once that time has passed.

Withdrawals and distribution claims against checkpoints under 60 seconds old take at most 10% of
the vault's USDC a day. A payment past that limit waits until its checkpoint is older.

At launch, the vault waits an hour instead of 30 seconds. It counts a checkpoint as recent for a day
instead of 60 seconds. Both launch values are interim.

### Chart history

The trading server seeds its charts' history from its providers' bars, so that the charts have
depth before its log does. In the first minutes after it starts, it loads the history of one market
at a time. For each crypto market that Coinbase quotes, it loads 60 days of one-minute bars and two
years of hourly and daily bars from Coinbase's public candles, which need no key.

With Massive's or Alpaca's key, the trading server also loads that vendor's bars for the markets
the vendor quotes, as [Market-data vendor keys](#market-data-vendor-keys) describes. A knock-out
market shows its underlying's history.

The trading server labels each seeded bar `seeded_from_provider` in the chart history that it
returns. Its log records each market's backfill as the backfill completes or fails. A chart opened
before its market's history has loaded shows that history once the page is reloaded.

The summary names the markets whose history is seeded, with each provider and its depths. The other
markets' charts start with the stack. With the two-engine and rotation options, every engine seeds
its own history, including a member that is following the operator.

### Binary bets

The trading server lists binary bets once the operator has set each underlying's volatility level.
The stack therefore runs the engine's volatility worker, `engine admin sync-binary-vol --watch`,
which reads Deribit's public 30-day volatility index and signs each level as the operator. The Bets
page then lists each underlying's daily and weekly questions. The worker runs whenever the genesis
names binary underlyings, as the development and launch geneses do.

With the rotation option, each turn and each promotion put another candidate's admin key pair in
effect. With the two-engine option, a handover moves trading to the second engine, and the first
candidate's key pair stays in effect.

The stack runs the worker against the serving engine, with the key pair that the engine has in
effect. It starts the worker again whenever the engine or the key pair changes. When the key pair
in effect changes, a level that the outgoing key pair has just signed is rejected. The worker under
the next key pair then sets the level again.

### The summary

The stack is up when the script prints `==> The local stack is up. Ctrl-C stops everything it
started.` followed by a summary. The summary gives these:

- the console's address;
- the settings that add the Anvil network to a browser wallet;
- the development wallet's key;
- the mock USDC token's address;
- the markets that are priced.

Press Ctrl-C to stop everything that the script started.

### When Anvil stops answering

Anvil 1.8.3 can deadlock under load, still running but answering nothing. Anvil saves its state,
including every block and transaction, to the work directory every ten seconds. The stack checks
that Anvil answers about every 20 seconds. After three checks without an answer, it restarts Anvil
from the last save. The chain then holds what the save holds: every wallet's balance and the
contracts' records as they were at that save.

Transactions mined after the save are lost, and must be sent again. The finalized block trails the
head by 16 blocks, and ten seconds usually mine about ten blocks. The save therefore usually holds
every block that a trading server has taken as final.

When the save may not hold every final block, the stack stops with a message. It stops because the
trading servers refuse a chain that replaces a final block. The stack also stops when no save
loads.

After a restart, the stack puts the chain's clock back where it would have been. The trading
servers and the console reconnect by themselves, and the stack prints a line for each restart.

Trading carries on across a restart. The trading server that serves at the time posts no further
checkpoint, so withdrawals and claims wait. That server reads the vault at blocks from before the
restart, and a save holds only the chain's latest state.

Anvil can save past states too, but each past state is a full copy of the state. The server reads
hundreds of past states, and a save of all of them would be too large to write every ten seconds.
Checkpoints resume once another trading server takes over, as at the next turn with the rotation
option, or once the stack starts again.

Each trading server reads Anvil through three provider addresses, because the engine requires at
least three providers for its custody reads in every build.

Open the console at `http://localhost:3000`, not at `127.0.0.1`, because the trading server accepts
browser requests from that origin only.

### Ports and settings

Each port can be moved with the variable beside it, and each must be free.

| Variable | Default | What it sets |
| --- | --- | --- |
| `ANVIL_PORT` | 8545 | The Anvil chain's RPC port |
| `API_PORT` | 8080 | The trading server's API |
| `METRICS_PORT` | 9464 | The trading server's metrics |
| `CONSOLE_PORT` | 3000 | The console |
| `ACCESS_SOURCE_PORT` | 18846 | The synthetic screening source |
| `TRUSTED_API_PORT` | 8480 | The trading server's API behind a locally trusted certificate |

Other variables change what the stack runs:

- `ENGINE_DIR` names the engine repository. By default it is `engine` beside this repository.
- `CARGO_CMD` is a prefix for every Cargo command, such as a wrapper that limits concurrent builds.
- `DEV_WALLET` funds an address of your own with mock USDC and ether, in place of Anvil account 1.
- `CONSOLE_BUILD=production` serves a production build of the console with `next start`, in place
  of the development server.
- `KEEP_WORK=1` keeps the stack's private work directory, with its configs and logs, after it stops.

The script's header lists every variable, including the ports of the second and third engines that
the options below start.

### Trading on the stack

1. Add the Anvil network to your browser wallet, and import the development wallet's key, using the
   settings the summary prints. Add the mock USDC token as a custom token with 6 decimals.
2. Connect the wallet in the console. The setup dialog offers the Anvil faucet, which tops up the
   wallet's ether and mock USDC. It then asks you to sign the eligibility declaration, asks the
   wallet to authorise this browser to place orders, and offers a first deposit.
3. Trade. Later deposits are made on the Funding page. The trading server credits a deposit about
   ten blocks, or ten seconds, after the chain mines it.
4. Place a bet on the Bets page, or open a sub-account on the Accounts page and move cash to it.

MONKEY is distributed every ten minutes among the traders who realised a loss in that period. Once
a losing trade has closed and its period has ended, you can claim the MONKEY on the MONKEY page and
stake it on the Staking page.

The staking period closes every five minutes. A staking period pays stakers only if both of these
hold when it closes:

- some MONKEY is staked;
- the house's net asset value is above the liquidity floor.

The stakers then receive the excess above the floor in USDC. The staking period, the unstake
cooldown and the floor are development values, and the summary prints them.

If any part of the stack exits, the script stops the rest and says which part exited.

## Locally trusted certificates

Each trading server serves a self-signed certificate, which a browser accepts only after you
confirm it by hand. With several engines, the console moves to another engine at each change of
operator, and the browser may not yet have accepted that engine's certificate.

To avoid accepting each engine's certificate by hand, install mkcert's local certificate authority
once. The installation asks once for your keychain password.

```shell
brew install mkcert && mkcert -install
```

When mkcert's root exists, the stack issues a certificate for `127.0.0.1` and `localhost`. It then
serves each engine's API again through a local proxy, `scripts/dev-tls-proxy.mjs`, under that
certificate, on ports 8480, 8481 and 8482.

The proxy forwards HTTP and WebSocket traffic unchanged to the engine's own TLS listener, so the
console still verifies the signature on every answer. The candidates register the proxied addresses
as their API hostnames, and the console's build names them. No certificate then needs to be
accepted by hand.

- `TRUSTED_CERTS=0` never uses the proxy.
- `TRUSTED_CERTS=1` stops the stack when mkcert's root is missing.
- Without either setting, the stack uses the proxy when the root exists. When the root is missing,
  the summary says how to install it.

The proxy is for development only. `scripts/check-tls-proxy.sh` checks it against a stand-in engine
with a throwaway root.

## The launch genesis

The genesis is the set of markets and trading rules that a trading server starts with. By default
the stack uses the development genesis in the engine's `config/dev.toml`, which lists a handful of
markets. To trade on the values the engine launches with instead, run:

```shell
GENESIS_FILE=config/production-genesis.toml ./scripts/dev-local-stack.sh
```

`GENESIS_FILE` takes any engine config file with a `[genesis]` table, as a path or relative to the
engine repository. The stack copies that table into the single config file it assembles, so the
server still loads one file and its attestation still covers that file's hash.

With the launch genesis, the trading server lists all 34 launch markets, with these values:

- their margin and spread bands;
- the house's exposure limits, per market and in total;
- the closing spread caps;
- the volume tiers, with their limits and fee discounts.

The house starts with no capital, so an opening order meets the exposure limits as it would at
launch. BTC-USD, ETH-USD and SOL-USD are priced from the live crypto venues. The foreign exchange,
index, commodity and share markets have no price, because their sources are market-data vendors
that need keys. The summary lists those markets as unpriced.

The stack refuses a genesis that lists `[genesis.staking]`, because it initialises staking itself.
A genesis with no crypto market starts, but only the markets that a vendor quotes have a price.

### Launch deployment values

A file named `production-genesis.toml` also takes the launch deployment's values from the engine's
`ops/runbooks/production-deployment.toml`. `LAUNCH_VALUES=1` takes them with any genesis, and
`LAUNCH_VALUES=0` keeps the development values. With the launch values, these are the launch
deployment's:

- the MONKEY period budget;
- the vault's exit period, its claim window and its deposit staleness limit;
- how far a checkpoint's time may lie from its block's time;
- how long the vault waits before it pays against a checkpoint, an interim value;
- the vault's daily limit on payments against recent checkpoints, an interim value.

The stack shortens the following values so that the stack can be watched, and the summary names
each one:

- the staking period and the unstake cooldown, to five minutes each;
- the liquidity floor, to 10,000 USDC, because the house starts empty;
- the timelock's delay, to one second;
- the start of emissions, to a whole minute about ten minutes after the contracts deploy;
- the start of staking, to the next whole minute after the stack initialises staking.

`./scripts/dev-local-stack-ctl.sh status` names the genesis that the stack runs.
`./scripts/dev-local-stack-ctl.sh fund-house` adds capital to the empty house, 100,000 mock USDC
unless you name another amount. `./scripts/check-local-stack-genesis.sh` starts the stack on the
launch genesis, and checks that the trading server lists the 34 markets with their launch exposure
limits.

## Market-data vendor keys

The foreign exchange, index, commodity and share markets take their prices from market-data
vendors, which need keys. The stack reads the keys from `~/.config/monkeytrading/vendor-keys.env`,
or from the file that `VENDOR_KEYS_FILE` names. Each line sets one key as `NAME=value`:

- `MASSIVE_API_KEY` opens Massive's foreign exchange, futures and stock feeds;
- `TRADERMADE_API_KEY` opens TraderMade's foreign exchange feed;
- `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY` together open Alpaca's consolidated stock feed. When the
  file sets only one of the two, the stack refuses to start and names the missing one. The engine
  repository must be recent enough for its trading server to read Alpaca's keys from the
  environment, and the stack refuses to start with an older one.

Alpaca's consolidated feed needs a paid market data plan. The free plan's IEX feed is not the feed
that the trading server reads.

The trading server opens a vendor's connections for each vendor whose key the file sets. They are
the connections that the engine's production node template gives the vendor, for the markets of the
genesis that the vendor quotes. A vendor whose key is missing opens no connection.

The stack passes the keys only into the environment of the trading server's process. The stack's
own shell, the console and every file the stack writes hold none of them, and the stack never
prints one.

The same keys seed the charts' history. Massive's aggregates seed the foreign exchange markets, the
index and commodity markets that its futures connection quotes, and the share markets that its
stock connection quotes. Alpaca's bars seed the share markets that its connection quotes. A share
market that both vendors quote takes Alpaca's bars.

Each vendor's bars are loaded at the depths and the request rate that the engine's production node
template sets for the vendor, and the summary prints the depths. A futures market's history starts
no earlier than the first contract that the genesis lists for it. TraderMade's key seeds no
history. With an engine repository whose template sets no vendor's bars, the vendors seed no
history, and the summary names only the markets that Coinbase seeds.

A market is priced once as many of its sources quote it as its price rules require:

| Genesis | Priced from the crypto venues | Priced with all three vendors' keys | Unpriced even with all three |
| --- | --- | --- | --- |
| Development (`config/dev.toml`) | BTC-USD, ETH-USD | EUR-USD, AAPL | US500, DE40, XAU-USD, WTI |
| Launch (`config/production-genesis.toml`) | BTC-USD, ETH-USD, SOL-USD | The foreign exchange, index, commodity and share markets | None |

The vendors' template quotes the index and commodity markets only through their futures contracts.
The development genesis lists no futures contracts, so no vendor connection quotes those markets,
and they stay unpriced. The summary names every market that is left unpriced.

### Fewer sources with MIN_SOURCES=1

Each vendor's feed has its own cost, so a local stack can price a market from fewer sources than
the genesis requires:

```shell
MIN_SOURCES=1 ./scripts/dev-local-stack.sh
```

The setting lowers the least number of sources to one for each market that the stack's feeds quote
from fewer sources than the genesis requires. It changes only the stack's copy of the genesis, and
the engine's genesis file stays as it is.

With the launch genesis, Alpaca's key pair alone then prices the 20 share markets. Massive's key
alone prices the foreign exchange, index, commodity and share markets. TraderMade's key alone prices
the foreign exchange markets. The crypto markets keep both venues, which need no key. The summary
says that the setting is on, and names each market that is priced from a single source.

## Delegation, an election and a handover

The stack can run two engines, so that a staker's vote changes the operator and the console follows
the change:

```shell
SECOND_ENGINE=1 ./scripts/dev-local-stack.sh
```

The first engine runs under sealed keys with operator rotation on, as the current operator. The
second engine is registered as a candidate with an approved release. The stack starts the second
engine once an election has made the vault name its release, and the second engine then takes the
first engine's keys and log. The registry's election period is one minute.

Each candidate's administrative key is a pair of keys: an Ethereum address and an ML-DSA-65
post-quantum key. Both keys sign the candidate's registration. The first engine's candidate uses
the operator key pair of the engine's development configuration. That pair's ML-DSA-65 key is the
published file `config/dev-operator-pq.json`.

For the second candidate, the stack writes a new ML-DSA-65 key into its work directory with
`engine admin pq-keygen`. Each engine's configuration names its own candidate's pair. The registry
checks each ML-DSA-65 signature through the vault's verifier, which reads the key from its key
store. The stack therefore stores each key there first. Storing a key takes about 19 million gas.

The vault also names its signer as a pair. Once the first engine has sealed its keys, the stack
stores the ML-DSA-65 key that the engine's attestation names. The timelock then installs the
engine's address and that key as the vault's signer.

A trading server with operator rotation on must post its log heads on the chain. The stack
therefore deploys the `LogHeads` contract from Anvil account 8, and funds a log-head relayer, Anvil
account 10, apart from the checkpoint relayer. Each engine posts its log head every ten seconds.
Two wallets, Anvil accounts 1 and 3, each hold 20,000 MONKEY and 100,000 mock USDC, and the summary
prints their public test keys.

In a second terminal, `scripts/dev-local-stack-ctl.sh` drives the rest:

1. On the Staking page, connect the first wallet, stake its MONKEY, and delegate an amount to
   `127.0.0.1:8081`, the second engine, with that row's Delegate button. Do the same from the
   second wallet.

   The operators table lists both candidates with their delegated stake, and whether each is
   eligible. The trading server reads the table from the chain at a final block every five seconds.
   A delegation can be moved to another candidate, or partly withdrawn, from its row. Unstaking
   takes the undelegated stake first, and then each delegation in proportion.
2. Run `./scripts/dev-local-stack-ctl.sh elect` to close the election period. The candidate with
   the most delegated stake wins if all of the following hold:
   - the candidate is eligible, which needs 5% of all stake;
   - at least 20% of all stake is delegated;
   - the candidate is not already the current operator.

   The Staking page then shows the pending election.
3. Claim any withdrawal that you want paid, and then run
   `./scripts/dev-local-stack-ctl.sh handover`. The command moves the chain's clock past the
   election's seven-day notice, so the vault names the second engine's release. The stack starts the
   second engine, which seals a standby key and asks the first engine for the keys.

   The first engine rejects that request until an admission names the standby key. The operator
   that the registry names signs an admission, and after the election that operator is the second
   candidate. The stack therefore signs the admission with both halves of the second candidate's
   administrative key pair, and starts the second engine again.

   The second engine then takes the keys and the log, and the first engine exits. The console moves
   to the second engine by itself, with balances and positions intact, and trading continues there.

   If the console does not move, the browser has not yet accepted the second engine's self-signed
   certificate. Open `https://127.0.0.1:8081/v1/health` once and accept it. A page loaded after the
   handover moves as soon as a wallet is connected.
4. Run `./scripts/dev-local-stack-ctl.sh fund-house 50000` to add 50,000 mock USDC to the house's
   capital. In this option the liquidity floor equals the house's starting capital. The next
   staking period that closes with stake therefore distributes the added amount.

   While operator rotation is on, a fifth of each distribution goes to the current operator, and the
   rest to stakers in proportion to their stake. Each wallet sees its share on the Staking page's
   Rewards tab, and claims it there. The House page shows the same total as "USDC distributed" and
   "Distributed". `STAKING_EPOCH_SECS` shortens the five-minute staking period.

`./scripts/dev-local-stack-ctl.sh status` prints the election, the vault's release, both engines and
the chain's clock. The stack writes its addresses to `monkey-local-stack.json` in the temporary
directory, or to the path in `STACK_INFO_FILE`, and the control script reads them from there.

### What a handover leaves behind

The election's notice can pass only on the chain's clock. Each engine's clock is signed time from
the internet, which a local stack cannot move. After `handover`, the chain is a week ahead of the
engines, with these consequences:

- Trading, quotes, session keys, positions, balances, deposits, staking, delegation, staking
  periods, distributions and their claims, checkpoints and exit proofs all work. Checkpoints land
  because, in the options with a second engine, the vault accepts a checkpoint whose time lies up to
  30 days from its block's time. The launch vault accepts 15 minutes.
- Withdrawals do not pay until real time has caught up, a week later. The vault accepts a
  withdrawal authorisation for 24 hours of the chain's clock from the time the engine signed it,
  which the engine states on its own clock. Every authorisation has therefore expired by the time it
  reaches the vault, and the vault rejects the claim. Claim what you want paid before you run
  `handover`.
- The engine still shows the previous administrative key as the operator's, with the elected key
  pending. The engine applies a new key only after seven days of its own time, so it does not accept
  administrative instructions signed by the elected key.
- A stack performs one handover. To run another, stop the stack and start it again on a fresh
  chain.

## Parameter votes

While operator rotation is on, the engine's trading settings change only by a vote of the members
of the rotation set, weighted by the stake that the set adopted. The two-engine stack can run
these votes:

```shell
GOVERNANCE=1 SECOND_ENGINE=1 ./scripts/dev-local-stack.sh
```

The stack deploys the operator schedule and the vote contract, which the trading server follows. It
registers a third candidate, with a new ML-DSA-65 key of its own, as it registers the second.

The schedule requires every member to hold a standby key, so the stack registers one for each
candidate. Each standby key is a pair of a stand-in address and a new ML-DSA-65 key, which the
stack stores in the verifier's key store. The vault's signer vouches for each standby key with both
of its keys.

Until the first engine starts, the vault's signer is the trading server's published development
key, so the stack signs each vouch itself. Cast signs the ECDSA half. The engine's `mock_pq_sign`
example, which the stack builds beside the trading server, signs the ML-DSA-65 half.

The three candidates hold 40,000, 24,000 and 35,000 MONKEY of delegated stake. The stack then moves
the chain's clock past the registry's one-day period, which adopts the three candidates as the
rotation set. It also moves the clock past the set's seven-day notice, so the set is in effect.

A vote counts the stake that the rotation set adopted, so the vote contract rejects a voting window
longer than the unstake cooldown. Otherwise a member could unstake and still vote with that stake.
The normal window is one day, so in this option the unstake cooldown is also one day, while the
staking period stays at five minutes.

To vote as a member, import the second engine's candidate, Anvil account 4, into a wallet. The
summary prints its public test key. That account delegates to itself and to the third candidate.

1. Propose a change as the first engine's candidate, which votes yes with its 40% of the stake:

   ```shell
   ./scripts/dev-local-stack-ctl.sh propose operator fast '{"action":"set_stress_floor","market":null,"level":1}'
   ```

   The command's last argument is the administrative instruction as JSON, in the form the engine
   serialises it. `fast` proposes a restriction that takes effect at once, and `normal` proposes a
   change that takes effect seven days after it passes.
2. The Governance tab of the Staking page lists the proposal, and its tally against the two-thirds
   threshold. It also shows how the members that the account delegates to have voted, and a Vote
   yes button. A vote moves the tally once the trading server reads the next final block.
3. Run `./scripts/dev-local-stack-ctl.sh vote third 1` to add the third candidate's vote, which
   passes the proposal.

The engine applies a passed change only while a drawn turn is in effect. This stack draws turns
only with `ROTATION=1`, described below, so with `GOVERNANCE=1` alone a passed proposal changes
nothing. With `ROTATION=1`, a passed fast-path change takes effect at once as a restriction, which
lapses after three minutes, or after `RESTRICTION_TTL`. A normal change waits seven days of the
engine's clock, which a local stack cannot move.

When this walkthrough runs without `ROTATION=1`, the chain's clock is eight days ahead of the
engines' clocks, as it is after a handover. Withdrawals therefore do not pay. Once a schedule
exists, closing a registry period adopts a rotation set rather than electing an operator, so `elect`
and `handover` do not apply.

A proposal's voting window runs on the chain's clock, while the Governance tab counts it down on
the engine's clock. The tab therefore shows about eight days more than remain, and the contract
closes voting while the tab is still counting.

## Operator rotation

While operator rotation is on, each turn of the operator schedule names one member of the rotation
set as the operator. At the turn's boundary, that member's engine takes the keys and the log from
the engine that held the previous turn.

The stack can run an engine for every member, so that you can watch the turns hand over. It runs
them on a development build of the engine whose turns last five minutes instead of a day:

```shell
ROTATION=1 ./scripts/dev-local-stack.sh
```

This option includes the two-engine option and the parameter votes, with the same three
candidates, wallets and vote contract. It builds the trading server with the engine's
`short-turns` feature, which a production build refuses, so the engine repository must include
that feature. The third engine's API, metrics and handover ports default to 8082, 9466 and 9445,
and `THIRD_API_PORT`, `THIRD_METRICS_PORT` and `THIRD_HANDOVER_PORT` move them.

Anvil starts nine days in the past. The registry's one-day period adopts the three candidates as
the rotation set, and the set's seven-day notice passes on the chain's clock, before any engine
starts. The stack then moves the chain to the present. From then on the chain runs on true time,
so the chain and the engines share one clock.

The first engine, at `https://127.0.0.1:8080`, seals new keys, and the timelock installs its enclave
as the vault's signer pair, as in the two-engine option. No turn is drawn yet. The first engine
holds those keys until the first turn that the stack draws begins.

The second engine, at `https://127.0.0.1:8081`, and the third, at `https://127.0.0.1:8082`, start
as members and follow the first engine. Each engine posts its checkpoints and log heads through
relayers of its own, and runs a liveness caller.

Each member loads the chart history that it lacks whenever it goes back to following. With
five-minute turns, the stack therefore requests its providers' bars every few minutes for as long as
it runs.

Each engine also seals a standby key pair. Once the vault's signer has vouched for that pair with
both of its keys, the engine writes the registration, and the stack sends it from the engine's
candidate. The registration stores the standby key's ML-DSA-65 key in the verifier's key store.

An engine accepts a turn only once its log has recorded the rotation set one turn earlier, so the
first handover comes within ten minutes of the stack coming up. The summary names the first turn
the stack draws and when it begins. From then on, the stack draws each turn at its draw deadline,
one turn before it begins.

The stack relays each turn's random seed itself, in place of the seed relay. It chooses seeds that
give the turns to the second, third and first engines in order. At each boundary:

1. The turn's member takes the keys and the end of the log from the engine that held the previous
   turn, and that engine goes back to following. The first engine, which started with new keys,
   exits once it has handed them over, and the stack starts it again as a member.
2. Once the engine that held the previous turn stops serving, the console pauses its trading view.
   A panel over the view shows each step as it completes. The console connects to the engine that
   holds the turn and verifies it, then moves to it, with balances, positions and working orders
   intact. It then restores live prices and resumes trading there, usually within seconds.

   If the console does not move, open that engine's `/v1/health` address once and accept its
   self-signed certificate.
3. `./scripts/dev-local-stack-ctl.sh status` shows the turns around the present one and the engine
   that each names. It also shows the current operator, the vault's signer, and whether each engine
   is serving, following or stopped.

### Stopping the operator

`./scripts/dev-local-stack-ctl.sh stop-operator` stops the current operator's engine. The other
members record each heartbeat that it misses. After five missed heartbeats in a row, which take
200 seconds, or about three and a half minutes, they promote the next member's standby key to the
vault's signer.

The promoted member's engine serves the rest of the turn from its own copy of the log, and the
console moves to it. The command then has the stack start the stopped engine again as a member. At
the next boundary, the turn's member takes the keys from the promoted engine as from any other.

A promotion needs those 200 seconds and two more heartbeat slots. Another member may hold the next
turn while less time than that remains in the current one. The command then says so, and waits for
the next turn to begin, which takes at most five minutes. It then stops that turn's operator once
its engine is serving, so that a stop never lands on an engine that has not yet taken the keys.

Before the first drawn turn begins, no turn names the operator. The first engine holds the keys
that the timelock installed, and the other members have no turn in which to promote a standby key.
The command then stops nothing. It says so, names the first turn that the stack draws and when that
turn begins, and waits for it.

The command also waits out the first drawn turn itself. At that turn's boundary, the first engine
hands the keys over and starts again as a member. Until that engine has followed an operator that
holds the keys, it has not checked the identity of the keys' signer. A promotion of its standby key
in that time would leave it unable to start.

From the second drawn turn on, the command stops the turn's operator as above. The command can
therefore be run at any time after the stack is up. It ends in a promotion, or it exits and says
why: no drawn turn began, the turn's engine did not serve, or no promotion followed the stop.

Because the chain runs on true time in this option, withdrawals pay. While the turns rotate, the
engine authorises a withdrawal only once the next turn's member has checked the log up to the
withdrawal's approval. A withdrawal can therefore be claimed from the next boundary, which is at
most five minutes away.
