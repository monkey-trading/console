---
name: readme-writing
description: >
  Use before writing, rewriting, or editing any README.md or any other page a person outside the
  project reads: the root README, a directory's README, and the pages under docs/. Holds every such
  page to the standard that interface-copy sets for the console's help text: complete, formal
  sentences that a native speaker understands on one reading, in the industry's terms. Covers the
  standard with the owner's examples, the words to use, who each page is for, the order of a
  README's sections, what never goes in a page, the guide pattern, where moved text goes, the
  command rules, the prose check in CI, and the check before a page lands. Modelled on
  go-ethereum's README. Overrides any older README template in another skill.
---

# Writing a README and other public pages

Every page that a person outside the project reads is held to one standard. Such pages are the
README, any directory's README and the pages under `docs/`. The standard is the one that
[interface-copy](../../rules/interface-copy.md) sets for the console's help text, which the owner
has called the best written English in the project.

Interface-copy stays the rule for the text a trader reads in the app. This skill takes
interface-copy's voice and sentence rules for the pages. Its own sections decide which internals,
field names and terms a page may name.

A README is also the front door. A stranger who has just found the repository wants to know what it
is, how to get it and what it provides. They then want to know how to run it, how to talk to it, how
to help, and under what licence. A README answers those questions in that order, for the code as it
is today, and links out for everything else.

## The standard

Write as an experienced engineer or a broker's documentation team writes. Use complete, formal
sentences that flow, one idea each, in the standard terms of the field. A native English speaker who
reads the page once, from top to bottom, must understand every sentence. The owner's example, from
the engine's API reference:

> **Before:** The server handles every instruction it accepts as a command. It records its commands
> in its public log in the order in which it processes them, and a command's seq is its sequence
> number in that order, starting from 0.
>
> **After:** The server handles every valid instruction it receives. It records the processed
> commands in a public log in the order that they are processed. Each command carries a `seq`
> identifier, which represents the order of processing and starts at 0.

The Before text is short, yet the reader cannot tell what each "its" refers to. Short sentences are
necessary but not enough. Each sentence must also name its subject, use the words a reader already
knows, and say one thing.

### Sentences

- **Context first, then what happens, then its consequence for the reader.** Put each in its own
  clause, and usually in its own sentence.
- **At most 30 words a sentence.** Most sentences hold 15 to 20 words. A sentence that needs more
  holds two ideas, and becomes two sentences.
- **One condition per clause.** Never stack conditions in one sentence, as in
  `while … while … or while …` or `once … then … unless …`. Two conditions take two sentences, or a
  short list.
- **Name every subject.** Never use "this", "it", "its" or "that" for something the sentence, or the
  one before it, has not named. When two things could be meant, repeat the noun.
- **No compressed asides.** Write `, spread included,` as "including the spread", and write a
  parenthesis that defines a term as a sentence of its own.
- **No colon chains.** A colon introduces a list or a table, never the second half of a sentence.
- **No chains of facts.** Three facts joined by "and … so …" are three sentences.
- **No engine shorthand as nouns.** Write "closing a position", not "a close", and use the standard
  term from [Words to use](#words-to-use).
- **Formal register.** Write "does not", "cannot" and "you would", never a contraction. Never write
  "we" or "I".
- **Introduce each code identifier in a full sentence.** Keep the identifier a reader meets in
  commands or output, and say what it is the first time: "Each command carries a sequence number,
  `seq`, which starts at 0."
- **Read it aloud.** Rewrite any sentence that you would not say to a colleague, or would have to
  say twice.

### Before and after

The owner's example above comes first. These pairs are adapted from this repository's own rewrites.

| Before | After |
|---|---|
| A build can instead talk to a real engine node: it checks the node's attestation, shows only answers the attested enclave signed for the request, and follows the node's signed stream, which starts at the live end of the log and reconnects there, marking the feed stale (and disabling order entry) when it stops. | A build configured for a live trading server talks to that server instead. The console reads the server's REST API, and follows its WebSocket stream from the live end of the log. When the stream stops, the console marks the prices as stale and disables order entry until the stream resumes. |
| Orders, cancels and the two batches sign with an in-browser session key the wallet authorizes with one signature, straight after a connect for a wallet that has declared and in the setup popup for one that has not, kept in the browser's storage until it expires; deposits, withdrawals and claims always use the wallet. | Deposits, withdrawals and MONKEY claims are always signed by the wallet. Orders, cancellations, Cancel all and Close all are signed by a session key, which is a key held in this browser that places orders without a wallet prompt. The wallet authorises the session key with one signature. |
| The block follows the visitor's IP address, so a VPN or proxy evades it, and it is not a compliance control on its own: enforcement belongs to the engine node, not to this block. | Because the block follows the IP address, a VPN or proxy bypasses it. The engine requires each account to sign an eligibility declaration before it credits a deposit or accepts an order. |
| A promotion needs those 200 seconds and two heartbeat slots more (the schedule's heartbeat interval, tolerance and misses set both), so when less than that is left of the turn and another member holds the next one, the command says so and waits for the next turn to begin, at most five minutes, then stops that turn's operator once its engine serves, so a stop never lands on an engine that has yet to take the keys. | A promotion needs those 200 seconds and two more heartbeat slots. The schedule's heartbeat interval, tolerance and number of misses set both values. Another member may hold the next turn while less time than that remains in the current one. The command then says so, and waits for the next turn to begin, which takes at most five minutes. The command stops that turn's operator once its engine is serving, so that a stop never lands on an engine that has not yet taken the keys. |

An After that leaves out a fact of its Before keeps that fact in another section of the same page.

### Words to use

The engine's code and the agent index use a shorthand that no reader outside the project knows. A
public page uses the plain or industry term instead. Where a reader meets the code's name in a
command, a config key or output, the page keeps that name and defines it once in a full sentence.

| Instead of | Write |
|---|---|
| the node, a node, in prose | the trading server; a page showing commands or config says once that a node is a running trading server |
| a command, for what a client sends | an instruction or a request; a command is what the trading server records in its log |
| seq, stamp | the sequence number and the timestamp, naming `seq` once where output shows it |
| a close, an add, a reversal | closing a position, adding to a position, reversing a position |
| a fill opens, a close pays | the part of the trade that opens a position; the trader pays |
| realised gain or loss | realised profit or loss; a winning or losing trade |
| resting orders | working orders, for traders; developers meet `resting` in the API, defined once |
| refused, takes an order | rejected, accepts an order |
| in force, bound | current or that applies; limit or maximum |
| the house, NAV | the house, defined once as the account that takes the other side of every trade; net asset value (NAV) |
| epoch, period | staking period, reward period; `epoch` kept where output shows it, defined once |
| signer | signing key |
| the account read | the account endpoint, `GET /v1/accounts/{address}` |
| bps | basis points (bps), hundredths of a percent, defined once |
| `from V59`, `since V90` | the rule as it is today; see [What never goes in a page](#what-never-goes-in-a-page) |

Product names stay as they are: MONKEY, USDC, Monkey Trading. A term the reader meets in commands or
their output, such as enclave, attestation or checkpoint, is defined once and then used. It is not
replaced with a friendlier word.

## Who reads it

Write for two readers, in this order:

1. **Someone deciding whether this is for them.** They read the title line and the first paragraph,
   and perhaps the status. Everything they need in order to decide is there.
2. **Someone trying to use it.** They skim the headings to find their case, copy a command and run
   it. Everything they need for their case is under one heading, in the order they will do it.

A maintainer who already knows the code is not the audience. Their reference is the code, its TSDoc comments
and `agents/AGENTS.md`. The comments and the index follow [plain-writing](../../rules/plain-writing.md). An index entry or comment
not yet rewritten to plain-writing is still compressed, so read such text for facts, never for voice.

## The model: go-ethereum's README

Read [go-ethereum's README](https://github.com/ethereum/go-ethereum#readme) before writing one. Note
what it does:

- **One line of identity** sits under the title: "Golang execution layer implementation of the
  Ethereum protocol." It has no adjectives and no pitch.
- **Building** names the prerequisites with their versions, then gives the one command.
- **Executables** is one table of each binary, what it is for, and an example invocation.
- **Running** opens with concrete hardware requirements. It then walks the common cases in order of
  how many people have them, from a full node on mainnet to a private network.
- **Each case** states the reader's goal and gives the exact command. It then says what the command
  does and which defaults it sets.
- **Warnings** appear once, in bold, where the reader could hurt themselves, and say what the danger
  is.
- **Depth is linked, not copied.** The full flag list and the developer guide live on their own
  pages.
- **Contribution** is short. It names the steps of a pull request, the formatting conventions and
  the commit prefix, with an example.
- **License** says which code is under which licence, and which file holds each licence's text.

## What goes in a root README

Use these sections in this order, and leave out any that has nothing true to say:

1. **Title and one line.** Give the project's name and one sentence that says what it is, in the
   reader's terms. A short paragraph may follow on what makes it different, stated as facts the code
   makes true.
2. **Status.** Give one short paragraph or a small table. Say what runs for real, what runs against
   local stand-ins, what is not built yet, and whether it holds real funds. Use the present tense,
   with no dates of past work and no list of everything that has landed.
3. **How it works.** Give the model a user needs to predict the console's behaviour. Say what it
   shows, what it verifies before it shows it, what it signs and with which key, what leaves the
   browser, and what is simulated. Use a table where the reader compares values, such as pages or
   build variables, and link the engine's documentation or the code for the detail.
4. **Getting it.** List the prerequisites with exact versions, then give the install command.
5. **What you get.** Give a table of the `npm` scripts and the scripts in `scripts/` that a reader
   runs, one line each, as go-ethereum's Executables table does.
6. **Running it.** Walk the common cases, most common first, each under its own heading. Each case
   gives the reader's goal and the exact command, in a fenced `shell` block. It then says what the
   command does, its defaults (ports, data directory, which parts are mocked) and how to tell it
   worked.
7. **Talking to it.** Describe the interfaces a program uses, such as an API, a stream or a CLI.
   Give the options that turn them on and their defaults, and link the full reference.
8. **Verifying it**, where the project makes trust claims. Give the exact commands a reader runs to
   check each claim, and say what each check proves.
9. **Contributing.** Say how to send a change, give the coding conventions in a few bullets, and
   give the commit and title format with an example. Say what CI checks, that a maintainer approves
   each pull request, and where to ask first about a large change.
10. **Security.** Give one line that points to `SECURITY.md` and says how to report privately, once
    the repository has one.
11. **License.** Say which code is under which licence, and name the file that holds each licence.

A root README usually runs to 150 to 300 lines. A README past 400 lines is carrying something that
belongs in a linked page.

When a topic needs more than about 100 lines, as the local stack's walkthroughs do, the README
section that holds it keeps only the model. That section gives a few paragraphs and the one or two
tables a newcomer needs. The rest goes in a linked page under `docs/`, written to this skill's
standard. Formal sentences run longer than compressed ones, so a README a little over 300 lines is
better than a shorter one in shorthand.

## What goes in a directory README

A README in a subdirectory tells someone who opens the directory what it holds, and how to use and
test it. It uses these sections, in this order:

1. **Title and one line:** the directory's name and what it holds.
2. **What it is for:** a short paragraph on its job and what depends on it. It also names the one or
   two properties that the directory guarantees, such as pure TypeScript with no React or DOM.
3. **Using it:** the entry points a caller uses, such as modules, functions or components, with a
   short example.
4. **Layout:** at most a table of its subdirectories or modules, one line each, saying what each is
   responsible for. Never one row per file.
5. **Configuration:** the environment variables it reads, with defaults. Leave the section out if
   there are none.
6. **Testing:** the commands that test it.
7. **License:** one sentence.

A directory README runs to 40 to 150 lines. A directory that needs more is documenting its
internals, which belong in TSDoc comments next to the code they describe.

## What never goes in a page

- **History.** A page states the console as it is. It never narrates a change, with phrases such as
  `from V59`, `now`, `no longer`, `previously`, `was changed to` or `since #123`. History lives in
  git.
- **Versions a rule applies to**, except where a reader must know them, such as the engine release
  that a feature needs. One sentence then names the versions as a plain fact, such as
  `protocol version V98 and later`.
- **Accretion.** A change never appends a sentence that describes itself. It rewrites the passage it
  affects so that the passage reads as if written today, and deletes what is no longer true.
- **Inventories.** Never list every file, test, script, alert or config key. Name the few the reader
  needs, and link the directory or reference that holds the rest.
- **Internal references.** Never give an issue number, a decision id, a pull request, a branch, a
  review round, a finding id or an audit label. If a fact matters, state the fact.
- **How the project is run.** Never describe waves, milestones, agent workflow, review loops or
  session notes. The rules a contributor meets go in the contribution section, one sentence each,
  and everything else stays in `agents/`.
- **Unbacked claims.** Never write "fast", "secure", "robust", "seamless", "battle-tested",
  "production-grade", "comprehensive", "powerful" or "simply". State the number or the mechanism.
- **Other organisations' names**, competitors and reference products. Name a vendor the code uses
  where the reader needs it.
- **Legal analysis** of any kind.
- **Decoration.** Use no emoji, and no badge unless it is true and useful, such as CI status, docs
  or chat. A short page has no table of contents, and no heading sits over a single sentence.

## Where moved text goes

A rewrite that takes text out of a page moves each true fact to where its reader looks for it:

- **TypeScript internals** go to the TSDoc comment of the module or function that implements them.
- **A procedure** that a developer follows, such as running the local stack, goes to a page under
  `docs/`.
- **The engine's rules** stay in the engine's documentation. A page links them, and never copies
  them in full.

Text that becomes a comment follows [code-comments](../../rules/code-comments.md). It is cut to the
sentences the code needs, not pasted whole.

A page longer than about 300 lines opens, after its first paragraph, with a list of links to its
`##` sections, for a reader to go straight to their case. A shorter page has no such list.

## Other public pages

A page that has grown by one paragraph per change is rewritten as a whole, as a README is, with
every true fact kept.

### A guide under `docs/`

A guide's reader is a developer setting something up or fixing it, such as the local stack. Each
guide, or each procedure within one, follows the same order:

1. **When to use it:** the goal, symptom or decision that brings the reader here, in one or two
   sentences.
2. **What it does:** what runs, what it sets up, and what is real or simulated.
3. **What to do:** numbered steps, one action each, with the exact command in a fenced block and the
   output that shows it worked.
4. **How to tell it worked,** and what to do when it did not.

Background that the reader does not need in order to act goes after the procedure, or in the code's
comments. A warning sits in bold at the step it applies to.

## Prose and layout

Follow [writing-style](../../rules/writing-style.md), and also:

- **Second person and present tense:** "You can run the console against a local chain." "The
  engine rejects an order when…"
- **Short paragraphs,** of at most five lines. A paragraph that lists more than three things is a
  list.
- **Lists** for flags, options, steps and requirements. **Tables** for anything the reader compares
  across rows. **Prose** for how things work and why.
- **Define a term once,** the first time it appears, in words that a trader or developer outside the
  project knows. A page that both traders and developers read defines each side's terms for the
  other.
- **For developers,** define basis point, mark price, notional and margin. **For traders,** define
  enclave, attestation and replay.
- **Values not yet confirmed** carry the word "proposed" next to the value. They are never left out,
  and never stated as settled.
- **Concrete over general:** give versions, sizes, ports, defaults, times and limits, with units.
- **One warning per hazard,** in bold, where the reader would act on it, saying what goes wrong.
  Never stack notes at the top.
- **Wrap prose at 100 columns,** with one space after a full stop, in the spelling the repository
  already uses. Never break a table, URL, code span or link text across lines. Break a long command
  with `\` at an argument boundary.

## Commands

- Every command block copies and runs as it is. It has no prompts, no elided output, and no
  placeholder the reader cannot fill.
- Use `<angle-brackets>` only for values the reader must supply, and say what they are right under
  the block.
- Run every command in a public page from a fresh clone, or a fresh worktree, at the commit that
  adds it. Observe its stated result. When it needs a tool, the prerequisites list the tool with a
  version.
- A command that needs hardware, accounts or hours the writer lacks still goes in the page. The page
  says what the command needs and what it produces.
- Show each command with its real defaults, such as ports and paths, and name the setting or
  variable that overrides each. Where a default is in use on your machine, verify the command with
  overrides. Never stop or disturb whatever holds the default.
- Put the expected result after the command: what prints, which port listens, or which file appears.
- Prefer the repository's `npm` scripts and the scripts in `scripts/` to long hand-written
  pipelines.
- A pull request that changes a public page lists each command that its author ran, with its result,
  after the bullets of its body and before the issue line. It then names each command that was not
  run, why, and what ran in its place.

That list in the body is the evidence that [Check before it lands](#check-before-it-lands) asks for.
It is the one exception to the rule in `agent-create-pr` against a test plan in the body.

## Status and limits

State status as a short present-tense table or paragraph:

| Part | State |
|---|---|
| Simulated trading server | The default build, in the browser |
| Live trading server | Runs against a local development server and a local chain |
| Hardware attestation | No engine release pinned yet |

Say plainly what holds no real funds, what is simulated and what is not built. Keep the limits that
a user must know in "How it works", such as order entry stopping while prices are stale, or a
session key being unable to move funds. Never put them in a disclaimer.

## When to update a page

- A change to a command, script, default, port, path, prerequisite, build variable or user-visible
  behaviour updates the passage that states it. The update goes in the same pull request, in the
  README or the `docs/` page.
- A new feature updates "How it works" only if it changes a user's prediction of the console's
  behaviour. It then rewrites that passage, rather than adding a paragraph.
- A change to internals updates the TSDoc comments, not the README.

## The prose check

`scripts/check-prose.py` checks the prose of every page that starts with the line
`<!-- prose-check -->`, a comment that a rendered page does not show. It reports each sentence of
more than 30 words, each paragraph or list item of more than five lines, and each contraction. It
also reports each commit hash that is not a link, and each protocol version told as history.

A commit hash is 7 to 40 hexadecimal digits after the word "commit". Outside code spans and links,
the check also reports any word of 7 to 40 such digits that mixes numbers and letters. Such a word
is reported when its letters are all lower case or all upper case. A digest, or a name such as
`ed25519`, therefore passes in a code span unless the word "commit" comes before it.

The check leaves out front matter, code blocks, tables, headings, HTML, comments, link definitions
and alert titles, and it reads the text of a footnote as prose. GitHub reads front matter only on a
page's first line, which the marker holds on a marked page. GitHub therefore shows any front matter
below the marker as page content, and the check reads that content the same way.

Write a phrase this skill forbids as a code span when a page must quote it. A commit hash after the
word "commit" is reported even in a code span, so link it instead. Run the check on any page:

```shell
python3 -I scripts/check-prose.py <page>
```

A page takes the marker as its first line in the pull request that rewrites it to this standard, and
the page keeps the marker. Because the marker sits in the page, the pull request that adds it needs
no list of pages elsewhere. `python3 -I scripts/check-prose.py --list` prints the marked pages. A
first line that tries to be the marker and is not, such as `<!--prose-check-->`, is reported, and
the check fails. Only `--list` and a run with no page named find the pages, so only they report it.

CI's `docs` job runs the check over the marked pages on every pull request, so a page without the
marker is not checked. Passing it does not make a page clear, so a reviewer still reads the page
against the list below. `scripts/check-prose-test.sh` tests the check on fixture pages.

## Check before it lands

A reviewer reads every passage that a change adds or edits on a public page against this list. A
passage that fails an item is at least a Medium finding, and keeps a higher grade when it also
breaks a public-copy rule. A dropped or changed fact, figure or limit is at least High
([severity](../agent-code-review/references/severity.md)). A page that a change rewrites whole is
read whole. The rest of a page that a change only touches is not a finding against it.

The prose check holds a marked page whole, and a page not yet rewritten waits for its own rewrite.

- [ ] The first line says what this is, in words a stranger understands.
- [ ] A reader can find their case from the headings alone.
- [ ] Every command was run from a fresh clone and its result is stated, or the pull request names
  why it was not run and what ran in its place.
- [ ] No sentence narrates history, a version transition, or how the project is run.
- [ ] No issue, pull request, decision or finding number appears.
- [ ] No list of every file, alert, key or test appears.
- [ ] Every number has a unit, and every claim is a mechanism or a measurement.
- [ ] Each warning is stated once, where it applies.
- [ ] The prose calls the engine's running service the trading server. "Node" appears only where
  commands, config keys or output use it, and is defined once.
- [ ] The length is within the target, or the excess has moved to a linked page.
- [ ] Every sentence names its subject, holds one idea and one condition, and uses the words in
  [Words to use](#words-to-use). No sentence compresses a condition into an aside.
- [ ] A rewritten page keeps every fact, figure and limit of the page it replaces.
- [ ] A page rewritten to this standard passes `python3 -I scripts/check-prose.py <page>` and starts
  with the line `<!-- prose-check -->`.
- [ ] No change removes the marker from a page that has it.
- [ ] A stranger who reads the page top to bottom understands every sentence on the first reading.
  Cut every sentence that reader would skip.
