# Plan: Jev sets the BUY / SELL / NO ACTION label

Status (updated 2026-12-03): **first version written as a Grok Bot agent, not yet
running.** The **Jev Label** agent (`grok-bot/jev.md`) asks Jev for each ticker's
label with one `curl` call and saves the request, the response and `labels.json`
in the analysis run folder. It runs once Mathew creates the agent in Grok Bot and
adds a TypeSafe API key (waitlist) to `.env` (`grok-bot/SETUP.md`, steps 3 and 5).
The analysis CLI doesn't call Jev, and the report still carries no label. Update
2026-12-17: code now writes and checks every chart read (`src/swing/chart.mjs`). Update 2026-12-09: the options screen is **on** (Mathew's go-ahead): the swing CLI reads `jev/labels.json` (`src/swing/jev.mjs`), so BUY screens calls, SELL screens puts, and NO_ACTION gets nothing.

## Goal

Let Jev, TypeSafe AI's decision model, choose each ticker's BUY / SELL / NO ACTION
label from two kinds of evidence: the news (approved posts plus Signal notes) and
the chart read from the existing **technical analysis agent** in Grok Bot.

The label stays decision-support. Jev never picks the contract, exit date,
invalidation price, size or timing, and never touches Robinhood. Since
2026-12-28 (Mathew's decision) Trading Action buys Jev's top picks, and sells on his selling
rules, without a message from him, after code checks each order. Before that every buy needed
his typed `place <TICKER>`.

## Today (updated 2026-12-03)

> Research → Analysis (Signal, Summary; **no label**) → chart read for **every
> ticker**, saved to `chart-reads/<TICKER>.json` → report to Mathew → **Jev Label**
> agent sends Mathew and Analysis the labels → Analysis screens the top three picks (a BUY as a
> bull call spread, a SELL as a bear put spread) from a Robinhood snapshot (`--snapshot outputs/robinhood-snapshots/<TICKER>-<ISO time>.json`),
> saves proposals whose `feed` names Robinhood and the quote time, and sends them to **Action**, which
> buys them. NO_ACTION tickers get no proposal. Snapshots are built by code from raw Robinhood replies.

The labels live in `outputs/analysis-runs/<run-id>/jev/labels.json`, next to the
report, not inside it. `npm run swing -- screen` and `directions` read them: a final
BUY screens a bull call spread, a final SELL a bear put spread, and NO_ACTION, a missing label, a label from
another run, one under the 0.6 gate, or one with no new confirmed news behind it is refused. Analysis (which already holds the
read-only Robinhood connector) runs the screen after Jev Label reports, not Jev Label.
It writes the chain snapshot from `get_option_chains`, `get_option_instruments`, and `get_option_quotes`, then passes that file to `screen` and `propose`.
Action buys the top picks once `npm run swing -- approve-buy` agrees.

The old news-only rule (`src/analysis/decision.mjs`) has been **removed**, not kept
for comparison. Reports carry no BUY / SELL / NO ACTION label, nothing
reached Action while the screen was off; since 2026-12-09 it takes its direction
from Jev's label. Step 9 below (recording the old rule's label next to Jev's) therefore no
longer applies; shadow mode would compare Jev against later price moves only.

## With Jev

> Research → Analysis (Signal) → **chart read for every ticker** → **Jev sets the
> label** → Summary → options screen → proposal → Action

### Trading Research (no change)
1. Collect from X and the official sites, filter, rank, approve posts scoring 70+.
2. Hand the run ID to Trading Analysis.

### Trading Analysis
3. `collect` the approved posts, grouped by ticker.
4. Signal sub-agent scores each post (direction, strength, confirmed), as now.
5. **Done in `grok-bot/analysis.md`:** send **every** candidate ticker to the
   technical analysis agent, not just BUY/SELL ones.
6. **Done in code (2026-12-17):** the technical analysis agent saves each read with
   `npm run swing -- chart ... --for analysis:<run-id>`, which computes every number
   from Robinhood's raw replies and writes the file (below) under the analysis run
   folder. Until then Trading Analysis copied the numbers by hand.
7. **Done in `grok-bot/jev.md`, by the Jev Label agent rather than code:** send Jev, per ticker, the posts and links, the Signal notes and
   the chart-read file, and asks one Choice question: "BUY, SELL, or NO_ACTION?",
   with each option described as a situation (see "The Jev question" below). Jev
   returns a probability for each of the three. Code applies the close-call rule
   and, since 2026-12-23, the confirmed-news rule (since 2026-12-28 that news must also be
   new) to get the final label. All three probabilities, the final label, the Jev
   version (pinned, for example `jev-1.13.0`, never `jev-latest`) and the exact
   request payload are saved in the run folder, so any answer can be rerun.
8. **Done in `grok-bot/jev.md`:** if Jev fails or returns anything malformed, the run stops. No fallback
   guess. If a ticker's chart read is missing, it is sent as "no chart data", and
   Jev's question says to lean NO_ACTION without it.
9. ~~The old news-only rule still runs for comparison.~~ Dropped: the rule was
   removed on 2026-12-02.
10. **Not built:** Summary sub-agent writes the report showing the news, the chart
    read and Jev's label with all three probabilities, and says when the label is
    NO_ACTION only because of the close-call rule. For now Jev Label sends the
    labels to Mathew on its own, after the report is finished.
11. **Not built:** a Jev label becomes the call or put direction the options
    screen needs; then proposal and hand-off to Action, unchanged.

### Trading Action (no change)
12. Ticket → Robinhood review → `approve-buy` agrees → the order goes in →
    exit checks → weekly journal.
13. **Not built:** the weekly journal adds Jev's label, all three probabilities, whether
    the close-call rule applied, and the chart lean, so it shows over time whether
    Jev's calls hold up.

## The Jev question

**Swing horizon (2026-12-05, Mathew's decision):** Mathew holds swing trades for
weeks to a month or two. On 2026-12-03 Jev labeled AMZN BUY (0.86); on 2026-12-04
the same two posts got NO_ACTION (0.93) only because the 1h, 2h and daily 9/20 EMAs
crossed bearish, the daily by one cent on 0.8x volume. So, in `grok-bot/jev.md`:
the question asks about a new swing trade held about 2 to 8 weeks; the chart is
judged on the daily and weekly trend; posts from the last 14 days are included;
and a label is about opening a trade, never an exit signal. In
`grok-bot/technicals.md`: the swing lean comes from weekly and daily only, 1h/2h
are a separate timing note, and a daily or weekly cross with a gap under 0.5% of
price on below-average volume counts as "no clear trend change". The criteria
drafts below are the original wording; `grok-bot/jev.md` holds the current one.

**Shorter hold (2026-12-15, Mathew's decision):** the holding period is now about 2
to 4 weeks, so trades turn over faster. The question, the chart read's swing lean, and
the exit-date cap (28 days, was 60) all use it. The screen now keeps expirations 45–80
days out (was 60–120), so a spread's price responds sooner within the shorter hold. The
14-day news window and the daily-and-weekly chart rule did not change.

**Nearer expirations (2026-12-17, Mathew's decision):** the screen now keeps expirations
35–60 days out (was 45–80), so a spread reacts faster to the stock, in both directions.
35 is the floor because a trade can be held 28 days and the Tracker sells at 7 days left.

**Shorter expirations (2026-12-22, Mathew's decision):** the screen now keeps expirations
21–38 days out (was 35–60), so a spread reacts faster still, in both directions. 21 is the
floor because the shortest hold is 2 weeks and the Tracker sells at 7 days left. `propose`
now refuses an exit date less than 7 days before expiration, so a spread under 35 days out
is held for less than the full 28 days. Stocks with only monthly expirations will more often
have no date in the window, and the screen then returns PASS.

**New news starts a trade (2026-12-28, Mathew's decision):** the 14-day window stays, but a
BUY or SELL needs confirmed news the market has had fewer than 2 full trading days to react
to. Code marks each post `new` or `older`, since TypeSafe says Jev reads dates as text
(https://docs.typesafe.ai/model-jaggedness.md). The question now says older posts weigh less
and only make the label stronger or weaker. The three options are worded as before. Jev is
also asked about the new posts alone, to record what the older ones added. Reviews of open
trades keep the earlier question. README.md has the details.

**Earnings practice (2026-12-23, Mathew's decision):** Jev also predicts whether a stock
goes up or down after its earnings report, as practice only. The question and settings live
in `src/swing/earnings-practice.mjs`, the answers are scored by code, and nothing that trades
reads them. Review after 50 scored up-or-down calls. The label question did not change.

Jev decides the label. These details follow TypeSafe's guidance for Choice
questions; adjust the exact wording once the live docs are available.

- **Each option is described as a situation, not one word.** Draft criteria:
  - `BUY`: the approved posts report confirmed news that is good for the
    company's business, and the chart read is not leaning bearish.
  - `SELL`: the approved posts report confirmed news that is bad for the
    company's business, and the chart read is not leaning bullish.
  - `NO_ACTION`: the news is unconfirmed, mixed or minor, or the news and the
    chart point in opposite directions.
  Option names are descriptive (`BUY`, `SELL`, `NO_ACTION`), never `A`/`B`/`C`.
- **All three probabilities are kept**, not just the top pick. A close call
  (for example BUY 0.45, NO_ACTION 0.40) shows in the report and the journal.
- **Close-call rule, in code.** If the top option's probability is below a set
  line, the label becomes `NO_ACTION`. Starting line: **0.6** (Mathew's call to
  change). Review it after shadow mode against the journal, not against a few
  hand-picked cases. Jev's `confidence` field is recorded but is not the gate;
  the rule reads the probabilities.
- **The state is what a person would look at:** per ticker, the approved posts
  (author, time, full text, link), the Signal notes, and the chart-read file.
  No other tickers' posts, no empty fields. A missing chart read is sent as a
  stated fact (`"chartRead": "no chart data"`), and the `NO_ACTION` criterion
  covers it.
- **Question wording lives in one place.** Today that is the request template in
  `grok-bot/jev.md`; if the Jev call moves into code, it becomes one module in
  `src/analysis/`. Each change gets a new version note in the run output.
- **Testing with the live API needs Mathew's OK first**: a spending budget, a
  note of what data is sent (public posts and chart numbers only), and his
  `TYPESAFE_API_KEY`.

## Chart-read file (written by code)

Since 2026-12-17 code writes every chart read: the technical analysis agent saves
Robinhood's raw replies and runs `npm run swing -- chart <capture-id> <TICKER> --for
analysis:<run-id> --lean ... --why ... --pattern ... --short-term ...`. Code computes
every number; the agent adds only the words. README.md "Chart reads" lists every field.

```json
{
  "ticker": "NVDA",
  "asOf": "2026-12-15T20:59:59Z",
  "capturedAt": "2026-12-15T21:04:58.000Z",
  "rawCapture": "chart-NVDA-2026-12-15T21-05-00Z",
  "computedBy": "code",
  "chartVersion": 2,
  "price": 119.13, "priorClose": 123.62, "changePct": -3.63,
  "ema9vs20": {
    "weekly": { "state": "below", "ema9": 150.2, "ema20": 168.4, "gapPct": -15.28, "lastCross": "2026-11-02", "barsSinceCross": 6, "narrowing": false, "tinyCross": false },
    "daily":  { "state": "below", "ema9": 130.59, "ema20": 143.41, "gapPct": -10.76, "lastCross": "2026-10-15", "barsSinceCross": 43, "narrowing": false, "tinyCross": false },
    "2h":     { "state": "below", "...": "..." },
    "1h":     { "state": "below", "...": "..." }
  },
  "rsi": { "weekly": { "value": 29.6, "direction": "down" }, "daily": { "value": 29.39, "direction": "down" }, "2h": null, "1h": null },
  "volume": { "session": "2026-12-15", "volume": 296374692, "average20": 334775904, "vsAverage": 0.89, "aboveAverage": false, "partial": false, "from": "hourly bars" },
  "support": [],
  "resistance": [132.82, 156.67, 165.05],
  "swings": { "highs": [{ "date": "2026-11-23", "price": 171.5 }], "lows": [{ "date": "2026-11-20", "price": 124.5 }] },
  "history": { "dailyBars": 276, "firstDay": "2025-11-12", "hourlyBars": 147, "weeks": 58 },
  "dataNotes": [],
  "lean": "bearish",
  "why": "Weekly and daily 9 EMA below the 20 with widening gaps.",
  "pattern": "none clear; lower highs 171.5, 159.98, 134.39",
  "shortTermNote": "1h and 2h below: timing detail only",
  "notes": []
}
```

(Numbers above are illustrative.) `jev-request` rebuilds the numbers from the raw
replies and refuses a read whose numbers differ, so Jev never sees a retyped number.

## Rollout

1. **Shadow mode (a few weeks).** The Jev Label agent runs and its labels are only
   recorded. (Superseded 2026-12-09: Mathew switched the options screen on, so BUY and SELL labels now become proposals for Action to review.)
2. **Review.** Compare Jev's labels against how the tickers moved.
   Check whether Jev's confidence numbers match how often it is right.
3. **Switch, if Mathew decides.** Jev's label drives the options screen (step 11).

## What has to change

| Where | Change | Status |
| --- | --- | --- |
| `.env` | `TYPESAFE_API_KEY`, `TYPESAFE_MODEL` (pinned) | Mathew adds them (`grok-bot/SETUP.md` step 5) |
| `grok-bot/analysis.md` | chart read on every ticker, saved as a file; hand the run to Jev Label | written |
| `grok-bot/jev.md` | Jev Label agent: Jev call, close-call rule, `labels.json` | written; agent created in Grok Bot as JEV Label |
| `grok-bot/SETUP.md` | create Jev Label, connectors off, add the key | written |
| `README.md`, `analysis-agent/SKILL.md`, repo `CLAUDE.md` | describe the Jev Label agent | updated 2026-12-03 |
| `src/swing/chart.mjs`, `src/swing-cli.mjs` (`chart`) | chart reads computed from raw Robinhood replies and checked by every reader | built 2026-12-17 (`test/swing-chart.test.mjs`) |
| Analysis CLI | optional: move the Jev call into a stage between `signals` and Summary | not built |
| Summary sub-agent | show Jev's label and probabilities in the report | not built |
| `src/swing/jev.mjs`, `src/swing-cli.mjs` | turn a Jev label into a call/put direction for the spread screen | built 2026-12-09; spreads 2026-12-13 (`test/swing-jev.test.mjs`) |
| `src/swing/label-scores.mjs` | weekly score for every label, held-back ones apart | built 2026-12-23 (`test/swing-label-scores.test.mjs`) |
| `src/swing/review.mjs` (journal) | Jev label, probabilities, close call, chart lean | not built |
| `test/` | any code-side Jev stage | not built |

## Open questions

- **Jev's API format.** Read TypeSafe's docs once access arrives
  (https://docs.typesafe.ai/llms.txt), especially the Choice question type and
  how option criteria and probabilities come back.
- **Robinhood load.** A chart read on every ticker means three price calls per ticker
  (daily bars, hourly bars, quote). Robinhood's indicator tool is no longer used.
- **Hand-off timing.** Trading Analysis doesn't wait forever for a chart read; a
  missing one has no file, and Jev Label sends it as "no chart data".
  `analysis.md` sets no exact time limit yet.
- **Grok Bot descriptions.** `grok-bot/SETUP.md` found the agents' app descriptions
  empty. If Trading Analysis or Trading Action ever shows one that mentions "Tradier"
  or "paper", clear it in the app: Tradier and paper trading were removed on
  2026-12-13.
