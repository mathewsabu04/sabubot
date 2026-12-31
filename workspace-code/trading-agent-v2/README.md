# Trading Agent v2 — Research and Analysis

The implementation has two separate pipelines:

`official websites first → configured X accounts → Filtering Sub-agent → Ranker Sub-agent → approved posts saved locally`

`approved posts from a local research run → Signal Sub-agent → Summary Sub-agent → JSON and Markdown analysis report`

The analysis report sets **no BUY / SELL / NO ACTION label**. That call belongs to
Jev (TypeSafe's decision model), run by the separate **Jev Label** Grok Bot agent
(`grok-bot/jev.md`, `docs/jev-plan.md`). It saves its labels next to the report in
`jev/labels.json` and needs a TypeSafe API key before it can run. The options swing
workflow below takes its direction from that file: a final BUY screens calls, a final
SELL screens puts, and NO_ACTION gets no screen and no proposal. It trades through the Robinhood Trading MCP. Since
2026-12-28 (Mathew's call) Jev's top picks are bought, and his selling rules sell, without a message from him.

Nothing in this project posts to Discord or uses the Hermes agent. Reports stay
in the run folders. The agents run through the Claude Code skills or
the Grok Bot agents in `grok-bot/`.

> **Changing to daily iron condors (Mathew's call, 2026-12-29).** Research now runs before the open
> and answers trade or skip for SPY and QQQ (next section), and since 2026-12-30 for IWM, on paper only. On 2026-12-30 he added put credit spreads,
> about 2 weeks out, beside the condors, so each symbol now gets two answers. Analysis and Jev Label are retired. The
> sections on the old Research collection, Analysis, and the options swing workflow describe the
> old debit-spread system. Its code is still here because the Tracker and Action code uses parts of
> it, and a full copy is in the branch `saved/spreads-with-analysis-and-jev-2026-12-29`.

## Pre-market research

```text
npm run premarket -- day      # is the market open, and is Fed, inflation, or jobs news due today?
npm run premarket -- decide   # reads outputs/premarket/<date>/findings.json and saves trade or skip
npm run premarket -- show     # today's saved answer
```

The Research Agent (`grok-bot/research.md`) reads the news and the mood and writes `findings.json`.
Code makes the decision (`src/condor/premarket.mjs`), from 8:30 to 10:00 AM Eastern only. Each symbol
gets one answer per strategy:

| Skips on | Iron condor | Put credit spread |
| --- | --- | --- |
| A Fed, inflation, or jobs report that day | yes | yes |
| Major news or a major event | yes | yes |
| Strongly down mood, or down 1% or more before the open | yes | yes |
| Strongly up mood, or up 1% or more before the open | yes | no |
| Half day | yes | no |

`upcoming` lists the saved events of the next 21 days, as information: a put spread nearly always
spans one, so they never skip it. Missing or
thin findings are refused, not read as calm. A later run can turn GO into SKIP, never the reverse.

**The TA checks** use `npm run ta`, from the TA pull request: `day`, `levels <capture-id>` (9:00 AM),
`due` and `calm <capture-id>` (every 5 minutes from 9:50 to 11:55 AM), and `show`. TA Agent's rules are in `grok-bot/technicals.md`.

**The paper trades** use `npm run condor` for put credit spreads and condors: `ready`,
`snapshot <capture-id>`, `open <put_spread|condor> <SYMBOL>`, `check`, `close <trade-id>`, `settle <trade-id>`, and
`results`. Trades are saved in `state/condor/<opening date>/trades/`, and ones Mathew's
limits stopped in `blocked/` beside it. The rules and limits are in `config/condor.json`, and
Action's own rules in `grok-bot/action.md`. No order is sent to Robinhood.

Trades open from 9:50 AM to 12:00 PM Eastern (`entryWindow`), when TA's latest check, at most 10 minutes
old, is a go. `src/condor/still-to-open.mjs` lists what may still open today, and TA stops at once when
it is empty. Each trade saves `openedAt` and `checksBefore`, the number of checks before it passed, so
results can be compared by entry time.

**Real trades** (Mathew's call, 2026-12-30) use `npm run real`: `status`, `test` and `open`
`<put_spread|condor> <SYMBOL>`, `close <trade-id>`, `previewed <ticket-id>`, `approve <Mathew's words>`,
`auto <ticket-id>`, `placed <ticket-id> <order-id>`, `sync`, `stop`, and `resume`. Each kind is off until Mathew sets its `realMoney` in
`config/condor.json`, only for the tickers in `real.symbols` (SPY and QQQ; IWM is paper only), and code refuses to open one unless `src/condor/tracker.mjs` exports `REAL_CHECKS`.
No command sends an order: `auto` prints the fields for one order, once, after Robinhood's saved preview
accepted that ticket and the account was read again. Action places it. Mathew chose automatic opens and
closes on 2026-12-30 (`real.openApproval`, `real.closeApproval`); set to `"ask"`, or when Robinhood raises
an alert on a close, only his typed `place real SPY` or `close real SPY` approves (`approve`). Deciding
steps run one at a time (`src/condor/lock.mjs`). `sync` stops new trades by itself when an order is
unclear or the account and the records differ; only `resume real trades` starts them again. Real trades
have their own $600 weekly limit (`real.weeklyLossLimit`), counted from real fills.
`src/condor/real-orders.mjs` keeps every step of a ticket as one file in `state/condor-real/`, and
`readReal(root)` gives the filled trades in the same shape as the paper ones. Setup is in
`grok-bot/SETUP.md` section 7.

**The Tracker's price checks** use `npm run condor-tracker`: `start` (what this run must fetch),
`check <capture-id>` (which trades to close, and whether to look again), `usage <number>`,
`report` (the day), and `scorecard` (results by strategy and TA signal, blocked trades apart). It
watches the day's condors, and put credit spreads until they close. `src/condor/price-check.mjs` checks one trade and knows nothing about files or schedules,
so an always-on server could call it too. It uses Action's `exitSignal`, so both agents share one
exit rule. `src/condor/tracker.mjs` keeps the records in `state/condor/<date>/tracker/`: `runs.jsonl`
and `checks.jsonl` (when each one really ran), `exits/<trade-id>.json` (written once, in the folder of the day the trade opened), and `report.json`. For real trades, `src/condor/real-check.mjs` compares Robinhood's positions with the records and words the alerts; `alerts.jsonl` keeps when each was given. Settings are in `config/condor-tracker.json`, and the agent's rules in `grok-bot/tracker.md`.

**The daily result.** Each check writes `state/condor/<Eastern date>/<check>.json`, where `<check>`
is `research`, `levels`, or `calm`. All hold `schemaVersion`, `check`, `date`, `createdAt`, and, for
SPY, QQQ, and IWM, `decision` (`GO` or `SKIP`) and `reasons` (`code` and `text`). `symbols` is the condor's
answer and `putSpread` the put spread's; read them with `answerFor(result, strategy, symbol)`.
`src/condor/daily-result.mjs` writes and reads them, and a missing, old, or damaged file reads as SKIP.

## Setup

1. Copy `config/accounts.example.json` to the ignored `config/accounts.json` and add X handles.
2. Log into X once in the dedicated research Chrome profile used by the shared X scraper
   (`hermes/bot/x-scrape.mjs`; the folder name is historical, it doesn't use Hermes).
There is no Google Sheet. Approved posts are saved locally in each run folder
(`outputs/runs/<run-id>/approved-posts.json` and `.tsv`), and the Analysis Agent
reads them from there. Removed on 2026-12-10 (Mathew's call).

## Research workflow

```text
npm run research -- collect
npm run research -- filter --run <run-id>
npm run research -- finalize --run <run-id>
```

When an authenticated scrape is captured from an already-open Chrome session,
pass it through the same deterministic collector with
`npm run research -- collect --x-input <scrape.json>`. This mode still checks
official websites first and does not advance watermarks until live finalization
succeeds.

The two judgment files are produced by the separate sub-agents described in `research-agent/SKILL.md`. `finalize` writes `approved-posts.json` and `approved-posts.tsv` in the run folder, records reviewed-post history, and advances the website and X watermarks. `--dry-run` writes the same files but changes no history or watermarks; use it only for testing.

Official websites are listed in `config/websites.json`: 11 AI labs, 17 public companies' investor or press pages, 4 government news feeds (US export rules, US Justice Department news naming NVIDIA, EU digital rules, and the FTC), and 20 companies' SEC filings. A site with a `feed_url` is read from its official RSS feed instead of its page, for sites that build the page with scripts or refuse automated readers. Feed items often carry only a headline; `read_articles` also opens each new article for its summary. A feed that stops returning items shows up in the run's collection errors.

A source with a `sec_cik` is read from that company's filings with the SEC (`src/collection/sec-filings.mjs`), where U.S. companies must report bad news. It reads 8-Ks (skipping votes, bylaws, dividends, and revolving credit lines), late-report notices, and, in 10-Qs and 10-Ks, only recent statements of legal or accounting trouble that the company's previous report didn't have. A filing that fails to load is tried again on the next run. The SEC asks automated readers to name a contact email, so add `SEC_CONTACT_EMAIL=<an email address>` to the ignored `.env`. It is sent only to sec.gov. Without it, SEC filings are skipped, one collection error says so, and everything else runs. TSM, ASML, BABA, BCS, NBIS and SSNLF have no SEC coverage: they don't file 8-Ks.

On an account or website's first collection, the system establishes its watermark and exports no historical posts. Later runs collect only newer items. Website and X watermarks advance only after a successful finalization. If the same announcement appears on a website and X, the earliest publication is kept and the other source is recorded as supporting distribution.

## Analysis workflow

The Analysis Agent reads one finalized local Research run:

```text
npm run analysis -- collect --research-run <research-run-id>
npm run analysis -- signals --run <analysis-run-id>
npm run analysis -- finalize --run <analysis-run-id>
```

Every non-empty run uses the two separate sub-agents defined in
`analysis-agent/SKILL.md`. They write `signal-judgments.json` and
`summary-judgments.json` in that order.

Signal scores each stock impact's direction, 0–5 strength, and whether a primary
source confirms it. The Summary Sub-agent then writes, per ticker, the exact news,
the key evidence, the risks and gaps, and a plain-words assessment of what the
evidence shows. The report sets no BUY / SELL / NO ACTION label and no call/put
direction; the Jev Label agent sets the label separately (see below).

The final artifacts are:

```text
outputs/analysis-runs/<run-id>/analysis-report.json
outputs/analysis-runs/<run-id>/analysis-report.md
```

Each ticker also gets its own file in `ticker-reports/`. Every ticker section
shows the exact news and what happened, a link to each source post, each signal's
direction, strength, and confirmed flag, and the evidence assessment.
`finalize` only writes these files; it doesn't send them anywhere.

Reports organize evidence for decision support. They never say buy, sell, or hold.

## Options swing workflow (Grok Bot agents + Robinhood)

> **On (since 2026-12-09).** `npm run swing -- screen <analysis-run-id> <ticker> --snapshot <file>`
> reads `jev/labels.json` for that run: BUY screens **bull call spreads**, SELL screens
> **bear put spreads** (debit spreads only since 2026-12-13; no single calls or puts),
> and it refuses NO_ACTION, a missing label, one under the 0.6 gate, one with no confirmed
> news behind it, or any ticker that
> is not one of Jev's **top three picks** (the BUY or SELL tickers with the highest
> probability for their label; a tie for third keeps both). Every command that reads market data needs a
> `--snapshot` built by code from raw Robinhood replies; there is no other data source.
> `npm run swing -- directions <analysis-run-id>` is read-only and lists each
> ticker's signals, the direction Jev's label gives, and the top picks. Proposals go to Action,
> which buys the ones `approve-buy` agrees to, without a message from Mathew.

Five Grok Bot agents run this workflow in this checkout, on the Mac for now (moving it to
Grok Bot's cloud computer is in `grok-bot/SETUP.md`, section 6):
Trading Research, Trading Analysis, Trading Action, a read-only technical
analysis agent that Trading Analysis asks for a chart read on every ticker in
each run, and Jev Label, which asks TypeSafe's Jev for each ticker's label (its
rules allow no Robinhood or X tools). They pass run, proposal, and ticket IDs to each
other in private handoff messages. Each agent reads its rules from its file in
`grok-bot/`; Grok Bot has no instructions box, and every agent shares your
connectors (see `grok-bot/SETUP.md`).

The Robinhood Trading MCP (`https://agent.robinhood.com/mcp/trading`) is
connected to the Grok Bot agents, not to this CLI. Whenever a step needs
Robinhood data, the agent calls the MCP read tools, saves each reply **exactly as
it came back** in `outputs/robinhood-raw/<capture-id>/`, and runs
`npm run swing -- snapshot <capture-id>`. Code reads the replies and writes the
**snapshot file** (see "Capturing Robinhood data" below); the agent never types a
number. The agent then passes that file with `--snapshot`. The CLI applies the same deterministic freshness, bid–ask gap, liquidity, earnings,
budget, and one-position-per-underlying rules to that snapshot. The CLI cannot
place orders.

### One-time Robinhood setup (Mathew)

1. Connect the Robinhood Trading MCP in Grok Bot and complete Robinhood's sign-in
   and Agentic account onboarding yourself.
2. Fund the Agentic account only with money you are prepared to lose. The agent
   can trade only that account's funds.
3. In the Robinhood app: MCP account tab → your agent → Agent Settings → Safety
   Controls → **Trade approvals**. With it **off**, a buy goes in as soon as Jev's pick passes
   the checks, and a sale as soon as a selling rule is hit. With it on, every order waits
   until you confirm it in the app.
   Read `grok-bot/SETUP.md` section 2 before turning it off: it is the only check a
   bot can't skip.
4. Add `SWING_MAX_DEBIT_USD=<per-trade cap>` to the ignored `.env`.
5. Spreads are two-leg orders: Robinhood allows them only with options **Level 3**
   and a **margin** account. Both are set for the Agentic account (confirmed
   2026-12-13).

### Steps

1. **Research** collects with its X connector, then follows
   `research-agent/SKILL.md`:

   ```sh
   npm run research -- collect --x-input <connector-scrape.json>
   ```

   The connector scrape lists every roster account in `config/accounts.json`:

   ```json
   { "source": "grok-x-connector", "scrapedAt": "<ISO time>",
     "accounts": [ { "handle": "OpenAI", "error": null,
       "posts": [ { "id": "<numeric status id>", "text": "...", "createdAt": "<ISO time>",
                    "url": "https://x.com/OpenAI/status/<id>", "pinned": false, "repost": false } ] } ] }
   ```

   Include each account's newest posts back past its last watermark. The CLI
   drops pinned posts and anything at or below the watermark, reports missing
   accounts as errors, and advances watermarks only on live finalization. After
   finalizing, `npm run swing -- evidence <research-run-id>` lists the approved
   posts to send to Analysis.

   **News-only runs aren't skipped** (2026-12-28). A run hands on its own approved posts plus
   those of earlier live runs, up to 14 days back, that no finished analysis has used yet.
   So news saved by a news-only run (the Tracker's at 3 PM) reaches the next morning's picks. `evidence` lists
   those runs as `carriedRuns`, and the analysis keeps them in its `source.carried_runs`. A dry
   run is never carried (`live` is false in its `final-result.json`).

2. **Analysis** runs `npm run analysis -- collect --research-run <id>` and the
   sub-agents in `analysis-agent/SKILL.md`, then asks the technical analysis
   agent for a chart read on every ticker, which it saves with
   `npm run swing -- chart ... --for analysis:<run-id>` as
   `outputs/analysis-runs/<run-id>/chart-reads/<TICKER>.json` (see "Chart reads"
   below: code computes every number), sends you the
   report with the reads, and hands the run ID to **Jev Label**. Code builds Jev's
   requests and labels file, so Jev Label only sends the requests:

   ```sh
   npm run swing -- jev-request <analysis-run-id>   # one or two requests per ticker: 14-day news, chart read, fixed question
   # Jev Label sends each jev/<name>-request.json and saves jev/<name>-response.json
   npm run swing -- jev-labels <analysis-run-id>    # 0.6 close-call, confirmed-news and new-news rules, labels.json, top picks
   ```

   **Confirmed news (since 2026-12-23).** A BUY stands only when at least one bullish
   signal from the 14-day window is marked confirmed, and a SELL needs a bearish one.
   Confirmed means the fact came from a primary source (see the confirmed rule in
   `analysis-agent/subagents/signal.md`), and the signal's strength must be at least 1.
   Otherwise the final label is NO_ACTION with `unconfirmed: true`, and `jevChoice`
   keeps what Jev said. `labels.json` lists the backing links in `confirmedNews`.
   Stop reviews on open trades still use Jev's answer as it is.

   **New news starts a trade, older news changes how sure Jev is (since 2026-12-28).**
   News is new until the stock market has had 2 full trading days to react to it
   (`NEW_NEWS_DAYS` in `src/swing/jev.mjs`; weekends and holidays don't count). On a
   Wednesday morning that means anything since Monday's 9:30 AM open. A BUY or SELL needs
   at least one confirmed signal its way on a new post (`newConfirmedNews`). If all of them
   are older, the final label is NO_ACTION with `oldNewsOnly: true`. News is judged when
   the labels are first saved, so a run labeled days late can't trade on it.

   Jev still sees all 14 days. Code marks each post `new` or `older`, because Jev is
   unreliable with dates, and the question asks it to give older posts less weight, to use
   them to judge how strong the label is, and to treat posts about one event as one piece of
   news. That last part relies on Jev; code only drops the same link.

   A ticker with both new and older posts is asked about twice: with all 14 days, which is
   the label, and with the new posts alone (`jev/<TICKER>-new-request.json`), which only
   shows what the older ones added. `conviction` in `labels.json` keeps both, with a
   sentence such as "BUY 60% on the 3 new posts alone; the 4 older posts raised it to 72%."
   A missing second answer is listed in `problems` and changes no label.

   A labels file from before this rule can't be screened or bought; start a new Research run.
   Open trades are not held to it: their reviews ask the earlier question, and the health
   check reads an `oldNewsOnly` label as what Jev said.

   Jev Label sends you and Analysis the labels and the top picks. Analysis captures
   a Robinhood snapshot for **each of the top three picks**, quoting only strikes
   within 10% of the stock price, and finds a spread for each (the direction comes
   from the label; other tickers are not screened). There can be fewer than three,
   because only BUY and SELL labels past the 0.6 line with new confirmed news behind them
   count.
   Both commands require that snapshot. The CLI prices each leg's bid, ask, open
   interest, volume, Greeks, and `asOf` from the file. A missing file, or a missing
   or stale quote, is a `BLOCKED` error.

   ```sh
   npm run swing -- earnings <ticker>               # the last day a trade may be held before earnings
   npm run swing -- screen <analysis-run-id> <ticker> --snapshot <snapshot.json>
   npm run swing -- propose <analysis-run-id> <ticker> <long-contract> <short-contract> <exit-date> <invalidation-price> --snapshot <snapshot.json>
   ```

   **What a spread is.** A Jev BUY becomes a bull call spread: buy a call near the
   stock price (the long leg) and sell a higher call (the short leg), same
   expiration. A Jev SELL becomes a bear put spread: buy a put near the stock price
   and sell a lower put. The spread's net price is long minus short: its **natural
   bid** is long bid minus short ask (what closing pays now), its **natural ask** is
   long ask minus short bid (what opening costs now), and its **mark** is the
   midpoint. One spread is worth at most the strike width times 100, and its cost,
   paid up front, is the most it can lose.

   Screening keeps standard contracts 21–38 days to expiration with a bid–ask gap
   at most **10%** of each leg's midpoint and open interest ≥ 100 or volume ≥ 10, and
   requires quotes under 30 minutes old. It pairs a long leg among the three strikes
   nearest the stock price with every short leg further out (higher for calls, lower
   for puts) in the same expiration, and keeps a spread only if its natural ask costs
   **$300 or less** (the most any entry may pay) and its top value is **at least
   double** that natural ask, so it can make at least what it can lose. Up to eight
   spreads are listed, long leg nearest the money first, then by reward to risk. Each
   lists both legs, the net `bid`/`ask`/`mid`, `plannedLimit` (the **midpoint**,
   rounded up to the cent), `maxLimit` (the natural ask, the ceiling for every later
   entry ticket), `cost`, `maxCost`, `maxValue`, `maxGain`, `rewardToRisk`, and
   `breakeven`.

   **Has the stock already moved?** Each screen, proposal, and entry ticket carries
   `priceMove` (`src/swing/price-move.mjs`), whose `line` answers that in a sentence:

   > ANT is up 2.1% since its main news (Dec 14), and up 11.1% since the first good news in
   > the last 14 days (Dec 2). From here it needs to rise 11.5%, to $138.36, by Jan 29 for
   > the spread to be up 50%; a typical move by then is about 25.6% either way.

   It reads the posts Jev judged and keeps those pointing the label's way. The main news is
   the strongest of them (the earliest if tied). The move runs from the last market close
   before that post to the current stock price, so news during market hours is measured
   from the day before. If that close is missing, the line says the move is unknown. The
   second sentence is on proposals and tickets only, and uses the same math as the stop
   review. The line is information for Mathew: it never blocks, ranks, or changes a pick, so a
   pick that already ran up is still bought.

   `propose` re-reads both legs from the snapshot and refuses a spread
   that no longer fits. The saved proposal holds `strategy`, `legs.long` and
   `legs.short` (each with its contract, strike, quote, and Robinhood `instrumentId`),
   the net prices, `plannedLimit`, `maxLimit`, `maxLossBeforeFees`, `maxValue`,
   `maxGainBeforeFees`, and `breakeven`. Its `feed` is
   `Robinhood, quote as of <ISO timestamp>`, using the older leg's quote time
   (`updated_at` on the Robinhood quote). It also records `spot` from
   the Robinhood stock quote used for the invalidation check. Trades are held about 2 to
   4 weeks: `propose` refuses exits more than 28 days out or less than 7 days before
   expiration (when the exit check would sell anyway), exits too close to earnings, and an
   invalidation on the wrong side of the stock quote. The ticket is one spread, capped by
   `SWING_MAX_DEBIT_USD`. Analysis then sends every saved proposal (ID, path,
   short summary) to Action, which buys them.

   **Earnings.** Code looks up every earnings date itself (`src/swing/earnings.mjs`), from
   Nasdaq's free calendar. No agent types one. The trade must be out:
   - **more than a week before** the next listed report (most listed dates are estimates), or
   - **within 45 days of the last report** when no next date is listed yet. The shortest gap
     between two reports in the year to 2026-12-23, across 22 followed stocks, was 50 days.

   If that leaves under 14 days, if Nasdaq has no dates for the stock, or if the lookup
   fails, there is no trade. A listed date that has passed, or that is over 120 days after
   the last report (one was probably skipped), counts as no date. Entry tickets look the
   date up again, because it can move. `exit-check` adds an `earnings` line to every open
   trade and sets `warning` when the date has moved too close to the exit date; it only
   warns, and Mathew decides. Closes never look at earnings, so a failed lookup can't hold
   up a sale. Nasdaq's calendar isn't an official data service: if it stops working, new
   trades are refused until it is fixed.

3. **Action** captures a fresh snapshot and builds the order ticket:

   ```sh
   npm run swing -- ticket <proposal-id> entry --snapshot <snapshot.json>
   ```

   The ticket re-checks market hours, both legs' quotes (a bid–ask gap of 10% or
   less each for an entry), the invalidation price, existing positions or working
   orders for the underlying, `SWING_MAX_DEBIT_USD`, and buying power. An entry's net
   price is the spread's **current midpoint**, rounded up to the cent; if that is
   above the proposal's `maxLimit` (the price moved up), the ticket refuses and
   Analysis must propose again. Its `robinhoodOrder` field holds the exact arguments
   for Robinhood's `review_option_order`, in the tool's own field names: two `legs`
   (each with `option_id` from the proposal's `instrumentId`, `side`,
   `position_effect`, `ratio_quantity: 1`; buy the long leg to open, sell the short
   leg to open), `direction: "debit"`, `type: "limit"`, `quantity: "1"`, `price`
   (the net price as text), `time_in_force: "gfd"` and
   `market_hours: "regular_hours"`.

   **Jev's top picks buy on their own** (2026-12-28). Action takes them best pick first:

   ```sh
   npm run swing -- approve-buy <ticket-id>
   ```

   It approves only a buy ticket for one of Jev's top picks, when the label and the proposal
   were both made today and the spread goes the label's way. The ticket must be under 15
   minutes old and unused, the day's new trades must stay within $900, and the stock must not
   have been bought or sold already today. The one step-up below counts as the same buy.
   All open trades together may have cost at most **$900** (2026-12-28), so a buy that would go
   past it is refused until a trade is sold. The entry ticket's `openTrades` lists what
   Robinhood shows is still held, at the price paid, plus buys still waiting to fill; a trade
   you sold by hand stops counting. Every buy approved today counts too, filled or not. If the
   account holds options that didn't come from our tickets, code can't tell their cost, so
   `approve-buy` stops and waits for your `place <TICKER>`.

   **Your message approves everything else:** a buy that `approve-buy` refused with "type
   place", and a sale no selling rule asks for (step 4). Type one of these to Action:

   | You type | What happens |
   | --- | --- |
   | `place NVDA` | Opens the NVDA trade it just showed you, when it did not buy on its own |
   | `place NVDA and SNPS` | Opens those two |
   | `place all` | Opens every trade it just showed you |
   | `close NVDA` | Sells the NVDA trade you hold, when no selling rule has |

   Action passes your words to `approve`, and code (`src/swing/approvals.mjs`) decides
   which tickets they mean. Each stock must match exactly one ticket that is under
   **15 minutes** old, not used yet, and not replaced by a newer one. New trades can
   cost at most **$900 a day** in total (an approved order that never fills still
   counts), and the $900 open-trades limit above applies to your message too. Closes are
   never blocked. The market must be open. If any check fails,
   nothing is approved. The result's `robinhoodPlace` is the reviewed order plus
   `ref_id` (the ticket ID), so Robinhood refuses a second order from the same ticket.
   Only `approve`, `approve-buy`, and `approve-sale` return those fields. Each approval is saved as
   `state/swing-paper/approval-<ticket-id>.json`. These limits are in our code and the
   agents' rules, not at Robinhood.

   Action then calls `place_option_order`, records the Robinhood order ID, and tells
   you whether it filled:

   ```sh
   npm run swing -- approve place NVDA and SNPS
   npm run swing -- record-order <ticket-id> <robinhood-order-id>
   npm run swing -- order-status <ticket-id> --snapshot <snapshot.json>
   ```

   **One step-up for an entry that doesn't fill.** If the entry is still unfilled
   about 20 minutes after it goes in, Action cancels it
   (`cancel_option_order`), captures a new snapshot that shows it cancelled, and
   runs:

   ```sh
   npm run swing -- ticket <proposal-id> entry-retry --snapshot <snapshot.json>
   ```

   The new net price is halfway from the last one to the current natural ask (at
   least a cent higher), never above it or the proposal's `maxLimit`. It refuses unless the
   earlier entry order shows cancelled, expired, or rejected with nothing filled,
   and an entry gets only one step-up. The step-up ticket goes through the same
   review, `approve-buy`, and `record-order` (which replaces the cancelled order).

   **Closes** are one two-leg order that closes both legs together (sell the long
   leg, buy back the short leg), `direction: "credit"`. It starts at the spread's
   **midpoint**, rounded down to the cent; the ticket also shows `naturalBid`. A
   close accepts a bid–ask gap of up to 20% on each leg so a trade can always be
   sold, and refuses unless both legs are held (long +1, short −1) and the natural
   bid is at least $0.01. Nothing ever closes one leg on its own.

   **One step-down for a close that doesn't fill.** About 10 minutes after a
   close goes in (right away after 3:45 PM Eastern), Action cancels it, captures a
   snapshot that shows it cancelled with nothing filled, and runs:

   ```sh
   npm run swing -- ticket <proposal-id> close-retry --snapshot <snapshot.json>
   ```

   The new price is the current natural bid. A close gets one step-down. If that
   doesn't fill either, `exit-check` shows the trade as `CLOSE` again (with a note
   naming the unfilled order) and `ticket <proposal-id> close` starts a new close at
   the midpoint. `record-order` replaces the unfilled close order and keeps the
   earlier ones under `previous`.

4. **Tracker (exit monitor; retired 2026-12-29, now the price checks above).** Twice each market day, at 9:45 AM Eastern (take profit only)
   and an hour before the close (3:00 PM, or 12:00 PM on a half day), the Tracker
   Agent (`grok-bot/tracker.md`) captures a snapshot with positions, orders (with
   net fill prices), stock quotes, and option quotes for both legs of each open
   spread, and runs `npm run swing -- exit-check --snapshot <file>`. Gains and losses
   are the spread's net entry fill against its current **mark** (the midpoint of its
   net bid and ask, as Robinhood shows the position); the natural bid would count
   both legs' bid–ask gaps against a trade on day one. Each filled entry comes back as:
   - `HOLD`
   - `CLOSE`, with reasons: `TAKE_PROFIT` (up 50% or more), `TAKE_PROFIT_REVIEW_SELL` (a
     take-profit review said sell earlier today), `HARD_FLOOR` (down 60% or
     more), `THESIS_INVALIDATED`, `EXIT_DATE_REACHED`, `NEAR_EXPIRATION` (seven days or
     fewer), or `STOP_REVIEW_SELL`. `THESIS_INVALIDATED` needs the stock to finish past the
     invalidation price (at or below it for a bull call spread, at or above it for a bear
     put spread) three market days in a row; a day back on the right side restarts the
     count, and days before the entry don't count. Finished days use the snapshot's daily
     closes; while the market is open, today's price stands in for today's close. Every
     position shows the count in `invalidationLine` (`closesPast`, `needed`, and the `days`
     checked). A missing daily close stops the count with a note in `quoteNote`, so the
     snapshot needs `get_equity_historicals` for each held ticker.
   - `TAKE_PROFIT_REVIEW` (up 50% or more with nothing else wrong and 7 days or more to the
     exit date, not yet reviewed at this check)
   - `STOP_REVIEW` (down 40% or more with nothing else wrong, and no review yet), with
     `recovery`: the stock move needed by the exit date to get the spread (long leg
     minus short leg, each at its own implied volatility) back to its entry price,
     against one standard deviation of the expected move from the long leg's implied
     volatility
   - `LEG_MISSING`: Robinhood shows one leg but not the other (`legsHeld`), usually an
     early assignment of the short leg. The Tracker tells Mathew; nothing is placed.
   - A held trade whose entry order isn't in the snapshot stays in the list with `entry`
     null and a note, and `untracked` lists held contracts that no recorded trade explains
   - `CLOSE_PENDING` (a close order is working; one that ended cancelled, expired, or
     rejected with nothing filled doesn't count) or `RECONCILE` (neither leg held)

   **Fresh news at every close check.** After sending any sale the exit check asks for, the
   Tracker asks Research for a news-only run and waits up to 20 minutes, then captures fresh
   prices and does the reviews and health checks. The reviews' news is the last 14 days of
   approved posts, including ones Analysis hasn't read yet.

   Every trade the exit check holds also gets a **daily health check**:

   ```sh
   npm run swing -- health-request <proposal-id>              # gathers news since entry, writes the Jev request
   # Jev Label sends it and saves <date>-jev-response.json (skipped when there is no news)
   npm run swing -- health <proposal-id> --snapshot <snapshot.json>
   ```

   News is every post that passed Research filtering about the stock since the entry
   (any rank score), plus last week's filtered posts that name no company (`marketPosts`).
   Jev answers up to three yes/no questions: does confirmed news undercut the
   trade's saved reason (`thesisBroken`), is there confirmed news that hurts a bull
   call spread (helps a bear put spread) (`badNews`), and is there confirmed news against
   the whole market (`marketNews`). For the chart it uses TA Agent's newest saved read of the
   ticker (`outputs/analysis-runs/*/chart-reads/<TICKER>.json` or
   `state/swing-paper/health/<id>/<date>-chart-read.json`) when its `asOf` is today or
   the last trading day and its numbers still match its raw Robinhood replies (an edited
   read is skipped and listed in `chart.rejectedReads`), and fills anything the read
   leaves out from code. Otherwise
   code works out the same from the snapshot's `history` (include 200 days): daily and
   weekly 9/20 EMA, daily and weekly 14-day RSI, support (pivot lows) and resistance
   (pivot highs) from the last 60 sessions plus the 20-session low and high, and the key
   level (nearest support below the price for a bull call spread, nearest resistance
   above for a bear put spread). It also reads the newest Jev label from a later analysis run, the loss, and the
   recovery math, and returns:
   - `RED` (sell, even a winner): `THESIS_BROKEN` (0.7 or higher), `JEV_FLIPPED`,
     `SUPPORT_BROKEN` or `RESISTANCE_BROKEN` (three market days in a row finished more
     than 0.5% past the entry-day level), or `WEAK_NO_RECOVERY` (yellow at the last check
     and now, losing, and the recovery math fails)
   - `YELLOW` (watch only): `NEWS_UNCLEAR` (0.3 to 0.7), `BAD_NEWS`, `JEV_NO_ACTION`,
     `DAILY_TREND_AGAINST`, `WEEKLY_TREND_AGAINST`, `PAST_KEY_LEVEL` (one or two closes
     past the entry-day level, or through today's key level), `NEAR_KEY_LEVEL` (within
     1.5% of today's key level),
     `RSI_AGAINST` (daily RSI under 40 and falling for a bull call spread, over 60 and
     rising for a bear put spread), `LOSS_OVER_20`, `RECOVERY_DOUBTFUL`,
     `NEWS_NOT_CHECKED`, `NEWS_STALE` (Research didn't run in the last 90 minutes, so the
     newest news wasn't looked at; before 11:00 AM Eastern the last trading day counts; the
     result's `news.researchLastRan` says when it last ran), `MARKET_NEWS_AGAINST` (`marketNews` 0.7
     or higher), or `CHART_NOT_CHECKED` (no price history for any of the chart). A day that
     was yellow only for the last three never counts toward `WEAK_NO_RECOVERY`
   - `NOT_CHECKED`: not red, but no fresh stock or spread price, or no entry price, so
     there is no color
   - `GREEN`

   The entry-day level is the nearest support below the stock price at entry for a bull
   call spread (resistance above it for a bear put spread), from the daily closes before
   the entry day. It never moves during the trade. Days before the entry don't count, one
   close back on the right side restarts the count, and today's price stands in for
   today's close while the market is open. The result's `entryLevel` shows the level and
   the count. The key level, which moves with the price, only warns.

   Results are saved to `state/swing-paper/health/<proposal-id>/<date>.json`. A red result
   makes `exit-check` return `CLOSE` with `HEALTH_RED`.

   **Earnings practice (no money).** A few days before a followed stock reports, Jev says
   whether the stock will go up or down. Code saves the answer and scores it after the
   report. Nothing that trades reads it (`src/swing/earnings-practice.mjs`).

   ```sh
   npm run swing -- earnings-request    # stocks from recent analysis reports that report within 5 days and have news
   # Jev Label sends each jev-request.json and saves jev-response.json
   npm run swing -- earnings-results    # locks new answers, scores finished ones, prints the tally
   ```

   Each stock gets one prediction per report, in
   `state/swing-paper/earnings-practice/<TICKER>-after-<last report date>/`. Jev sees up to 30
   filtered posts from the last 30 days, how the stock moved on past reports, its last two
   weeks, and what analysts expect, all in words because Jev is weak at numbers. It answers
   UP, DOWN, or CANT_TELL. An answer counts only if code locked it before the report day. The
   move is the last close before the report day to the first close after it. The tally says
   "too few to judge" until 50 up-or-down calls are scored. Over the year to 2026-12-23, 22
   followed stocks rose after 30 of 63 profit beats, so a good report alone predicts little.

   **Take profit at +50%** (2026-12-24). With fewer than 7 days to the planned exit date,
   `exit-check` says `CLOSE`. With 7 or more, the trade gets a review at that check:

   ```sh
   npm run swing -- check-time                     # which check is due now: open, close, or null (holidays, half days)
   # TA Agent saves its read first: npm run swing -- chart <capture-id> <TICKER> --for take-profit:<proposal-id> ...
   npm run swing -- profit-request <proposal-id>   # the same Jev questions, news and chart read as a stop review
   # Jev Label sends it unchanged and saves jev-response.json
   npm run swing -- profit-review <proposal-id> --snapshot <snapshot.json>
   ```

   It holds only if Research ran in the last 90 minutes (at the open check: today or on the
   last trading day), Jev's label still matches
   the trade at 0.6 or higher, Jev's new-bad-news answer is under 0.3, and the chart read's
   swing lean matches with the key level holding. Anything else, or anything missing, is SELL.
   A hold lasts for that check (before 11:00 AM Eastern is the open check, after it the close
   check); a sell stands for the rest of the day. A held trade that slips under +50% keeps
   going on its other exits: there is no give-back line. Files live in
   `state/swing-paper/take-profit/<proposal-id>/<date>-<open|close>/`.

   **Selling rules sell on their own** (take profit 2026-12-24, every rule 2026-12-28). When
   `exit-check` says `CLOSE`, for any reason, Action sells without a message from you:

   ```sh
   npm run swing -- ticket <proposal-id> close --snapshot <snapshot.json>
   npm run swing -- approve-sale <ticket-id> --snapshot <same snapshot.json>
   ```

   `approve-sale` runs the exit check again on the ticket's own snapshot, so the Tracker's
   prices and Action's newer ones must both say `CLOSE`. It also approves that sale's one
   step-down the same day. Two limits stand in for you looking at the price: a sale made only
   to take profit must be above the entry fill, and before 11:00 AM Eastern only take profit
   sells, because the exit check would count an opening price as that day's close. A losing
   sale has no lowest price beyond the 20% gap limit on each leg: its step-down takes what
   buyers pay. Anything refused needs your `close <TICKER>`.

   A stop review happens once per trade:

   ```sh
   # TA Agent saves its read first: npm run swing -- chart <capture-id> <TICKER> --for stop-review:<proposal-id> ...
   npm run swing -- stop-request <proposal-id>     # writes the complete Jev request: questions, 14-day news, chart read
   # Jev Label sends it unchanged and saves jev-response.json
   npm run swing -- stop-review <proposal-id> --snapshot <snapshot.json>
   ```

   The files live in `state/swing-paper/stop-reviews/<proposal-id>/`. `stop-review` holds
   only if the recovery move is within a typical move, Jev's label still matches the
   trade at 0.6 or higher, Jev's new-bad-news answer is under 0.3, and the chart read's
   swing lean matches with the key level holding (code finds the nearest support below
   the read's last close for a bull call spread, resistance above it for a bear put
   spread, and it holds unless **today's price from the snapshot** is more than 0.5%
   through it). A chart read whose numbers don't match its raw replies fails. Anything
   missing, failing, or more than a day old is SELL; a chart read's age is its
   `capturedAt` (when it was made), not its `asOf`. Two things stop the review without a
   decision, so it can be redone: a chart read from older chart code (ask TA Agent to
   save it again), or a chart read that isn't the one in `jev-request.json` (run
   `stop-request` again and have Jev Label resend it). Once Jev's request (under a day
   old) holds the chart read, `chart --for stop-review:<id>` refuses to replace it.
   After a hold, the 40% stop no longer applies to that trade;
   the hard floor and the other rules do. The checks are read-only. The Tracker sends
   each close to Action, which sells it with `ticket <proposal-id> close`, Robinhood's
   review, `approve-sale`, place, and `record-order`.

   **The day-3 chart read** (2026-12-28). `THESIS_INVALIDATED` still sells, without waiting for
   this. For a trade it flags, this adds what the chart says and keeps score:

   ```sh
   # TA Agent saves its read first: npm run swing -- chart <capture-id> <TICKER> --for health:<proposal-id> ...
   npm run swing -- day-three <proposal-id> --snapshot <snapshot.json>
   ```

   It uses TA Agent's read if it was made from today's prices and matches its raw replies;
   otherwise code reads the chart from the snapshot. `verdict` is `TURNED` when the daily 9/20
   EMA is against the trade. It is `AGREES` when that EMA, the weekly 9/20 EMA, daily RSI
   (under 50 for a bear put spread, over 50 for a bull call spread), the next key level, and
   TA's swing lean all back the trade. Anything between is `MIXED`. It never changes the exit
   check's action. Each day's record is saved in `state/swing-paper/day-three/<proposal-id>/`.

   The journal scores the first flagged day: the spread's return that day against keeping
   the trade until its stop (-40%, or -60% after a stop hold), +50%, or the planned exit
   date, on daily closes. Without option prices up to the exit date, it goes by the stock's
   move and says so. A day when another rule also said sell isn't scored.

5. **Trade journal.** `npm run swing -- journal --snapshot <file>` rebuilds
   `state/swing-paper/journal.json` from every screen, proposal, and recorded
   order. Proposals are scored at their planned exit date (stock move, whether
   the thesis held, spread P&L from net fills, an open-position mark, or a
   hypothetical fill at the planned limit), with any stop-review decision and whether
   a hold ended better than the loss at the review, whether holding past +50% ended better
   than the gain at the first hold, and for trades the health check sold,
   the spread's value at the planned exit date and whether selling early beat holding. `dayThree` compares selling on day 3 with keeping.
   A spread is marked as long close minus short close on the latest day both legs
   have a close. Screens, including PASS results, are scored by the stock's move over
   the next 14 days against the screen's direction (up for a bull call spread, down
   for a bear put spread). Single-option proposals from before spreads are counted
   (`singleOptionProposalsSkipped`), not scored.
   Include `history` for every ticker and both legs of every spread in the journal
   snapshot.
6. **Weekly label scores.** `npm run swing -- label-scores` (no snapshot needed) scores
   every label Jev gave, not just the ones that became trades, and rebuilds
   `state/swing-paper/label-scores.json`. It compares the first market close after the
   label with the close 2 and 4 weeks later, from Nasdaq's daily prices. BUY is right if
   the stock rose and SELL if it fell. Labels held back for no confirmed news, and for
   confirmed news that was old, are each scored separately, to show whether those rules
   help. Labels from before the new-news rule are sorted the same way. NO_ACTION labels
   show what the stock did and have no right or wrong. The same label on the same stock counts once per 2-week
   (or 4-week) window. Every tally also shows how often all labeled stocks rose, because
   a BUY is easy to get right in a rising market. It says "too few to judge" until 50 BUY
   or SELL calls with new confirmed news are scored. Nothing that trades reads these scores.

### Capturing Robinhood data (raw replies, then code builds the snapshot)

Agents never type Robinhood numbers into a file. For every capture:

1. Pick a capture ID made of letters, digits, and dashes, such as
   `NVDA-2026-12-10T15-02-11Z` or `tracker-2026-12-10T20-00-05Z`.
2. Save every Robinhood read tool's reply, **exactly as it came back** (the whole
   reply, unedited, untrimmed, not reformatted), as
   `outputs/robinhood-raw/<capture-id>/<tool name>.json`. When the same tool is
   called more than once, number the files: `get_option_quotes-1.json`,
   `get_option_quotes-2.json`. Allowed names start with `get_equity_quotes`,
   `get_equity_historicals`, `get_option_chains`, `get_option_instruments`,
   `get_option_quotes`, `get_option_historicals`, `get_option_positions`,
   `get_option_orders`, or `get_portfolio`. When a positions or orders reply has a `next`
   value, more pages exist: call the tool again with `cursor` set to it and save each page
   as the next number. `exit-check` refuses when a page of positions is missing, or when a
   held trade's order is missing and more order pages exist.
3. Run `npm run swing -- snapshot <capture-id>`. It writes
   `outputs/robinhood-snapshots/<capture-id>.json` and prints the counts, the
   buying power, `marketOpen`, and any warnings. Pass that path with `--snapshot`.
4. If it refuses (a missing field, an unknown file name, a reply that isn't JSON,
   an instrument it can't match), report the exact error and capture again. Never
   write or fix a snapshot by hand.

Every swing command rebuilds the snapshot from its raw replies and refuses
(`BLOCKED`) a snapshot that wasn't built this way or whose numbers differ from the
replies.

What each step captures:

| Step | Robinhood read tools to save |
| --- | --- |
| Analysis screen and propose | `get_equity_quotes`, `get_option_chains`, `get_option_instruments` (every page), `get_option_quotes` (near-the-money instrument IDs, 20 per call), `get_equity_historicals` (daily, 45 days) |
| Action entry or close ticket, order status | `get_portfolio` (Agentic account only), `get_equity_quotes`, `get_option_quotes` for both legs, `get_option_positions`, `get_option_orders` |
| Tracker checks, health check, stop review, take-profit review | `get_option_positions`, `get_option_orders`, `get_equity_quotes` and `get_equity_historicals` (daily, 200 days) for each held ticker, `get_option_quotes` for both legs of each open spread |
| TA chart read (`npm run swing -- chart`, no snapshot) | `get_equity_historicals` daily (`interval` `day`, 400 days) as `get_equity_historicals-1.json` and hourly (`interval` `hour`, `bounds` `regular`, 30 days) as `-2.json`, and `get_equity_quotes`, for one ticker |
| Weekly journal | the Tracker set, plus `get_equity_historicals` for every journaled ticker and, if the Robinhood MCP has an option price-history tool, its replies for both legs of each spread saved as `get_option_historicals-<n>.json` |

A quote that names only an instrument ID is matched to its contract through a
saved `get_option_instruments` reply in the same capture or a saved proposal's
`instrumentId` (both legs of a spread proposal); otherwise the build stops and asks for `get_option_instruments`.
`marketOpen` comes from the NYSE calendar in code (9:30 AM to 4:00 PM Eastern,
holidays and 1:00 PM early closes for 2026 and 2027), not from the agent.

How code reads the replies (`src/swing/robinhood-raw.mjs`):

- `get_option_chains`: `expiration_dates` gives `expirations` (the screen keeps
  21–38 days).
- `get_option_instruments`: `id`, `chain_symbol`, `expiration_date`, `type`,
  `strike_price` give each option's contract and `instrumentId`.
- `get_option_quotes`: `bid_price`, `ask_price`, `updated_at` (`asOf`),
  `open_interest`, `volume`, `delta`, `gamma`, `theta`, `vega`, `rho`, and
  `implied_volatility`, read from the record or its `quote`. A contract with no bid
  or ask is left out with a warning.
- `get_equity_quotes`: `last` is whichever of `last_trade_price` and
  `last_non_reg_trade_price` has the later venue time; `asOf` is that time.
- `get_equity_historicals`: `begins_at` and `close_price` of daily bars.
- `get_portfolio`: `option_buying_power` or `buying_power`, as a number, an
  `amount`, or the connector's nested `buying_power` object (the smaller of its
  `buying_power` and `unleveraged_buying_power`, since options can't use margin).
  A reply with more than one account is refused.
- `get_option_positions`: `quantity`, the contract (or its option ID), and `type`
  (`short` legs become negative quantities). A strategy-level position with several
  `legs` becomes one signed position per leg (`position_type`, `ratio_quantity`).
- `get_option_orders`: `id`, `state`, `direction`, and each leg's contract, `side`,
  and `position_effect`. The fill price is the **net price per spread**: the bought
  legs' execution prices minus the sold legs' (or `processed_premium` divided by
  quantity times 100 when executions are missing).

Numbers may arrive as strings; code converts them and refuses anything that isn't
a number.

### Chart reads (numbers by code, words by TA Agent)

The technical analysis agent never types a number. It saves its Robinhood replies (see
the table above) under a capture ID, then:

```sh
npm run swing -- chart <capture-id> <TICKER>        # prints the numbers; writes nothing
npm run swing -- chart <capture-id> <TICKER> --for analysis:<run-id> \
  --lean bullish --why "<one sentence>" --pattern "<pattern or none clear>" \
  --short-term "<1h/2h timing note>" [--note "<caveat>"]
```

`--for` is `analysis:<run-id>` (writes `chart-reads/<TICKER>.json`; refused once Jev's
request for that ticker exists), `health:<proposal-id>` (writes
`state/swing-paper/health/<id>/<date>-chart-read.json`), `stop-review:<proposal-id>`
(writes `state/swing-paper/stop-reviews/<id>/chart-read.json`; refused after the
decision), or `take-profit:<proposal-id>` (writes
`state/swing-paper/take-profit/<id>/<check>/chart-read.json`; refused after that check's
decision). The ticker must match the run or proposal.

Code (`src/swing/chart.mjs`, math in `src/swing/chart-math.mjs`, the same functions the
health check uses) computes, from the replies only:

- `price` (the regular-session last trade, never after-hours), `priorClose`, `changePct`.
- `asOf` (the time of that last regular-session trade) and `capturedAt` (the latest time
  anywhere in the quote: its bid, ask, or after-hours trade, which is about when TA saved
  the replies). A read saved Monday before the open has `asOf` Friday 4 PM and
  `capturedAt` Monday morning.
- `chartVersion`: the version of the chart code that built it (`CHART_VERSION` in
  `src/swing/chart.mjs`; reads without one are version 1). Bump it whenever a change can
  move any number or note; `test/swing-chart.test.mjs` pins the numbers per version and
  fails until you do. A read from older chart code is refused as outdated, never as
  edited.
- `ema9vs20` for `weekly` (built from daily bars), `daily`, `2h` (hourly bars paired from
  the open) and `1h`: `state` (`above`/`below`), `ema9`, `ema20`, `gapPct`, `lastCross`,
  `barsSinceCross`, `narrowing`; daily and weekly also `tinyCross` (a cross in the last
  3 bars with a gap under 0.5% of the price on below-average volume).
- `rsi` (Wilder's 14) for the same four timeframes, with `direction` (up, down or flat
  against five bars back).
- `volume`: the latest session (today's hourly bars when saved) against the 20 sessions
  before it.
- `support` and `resistance`: up to three pivot lows below and pivot highs above the last
  close, from the last 60 sessions, plus the 20-session low and high.
- `swings`: swing highs and lows (daily highs and lows) of the last 60 sessions, for
  describing patterns.
- `history` and `dataNotes`: bar counts and anything that weakens the read.

TA Agent's words are `lean` (bullish, bearish, neutral), `why`, `pattern`,
`shortTermNote`, and `notes`. Every reader (`jev-request`, `stop-request`,
`stop-review`, `profit-request`, `profit-review`, `health`) rebuilds the numbers from `outputs/robinhood-raw/<rawCapture>/`
and refuses a read whose numbers differ, that code didn't build, or that is for another
ticker.

### Robinhood snapshot format (written by code)

```json
{ "source": "robinhood-mcp", "capturedAt": "<ISO time>", "marketOpen": true,
  "rawCapture": "<capture id>", "rawFiles": [ { "name": "get_option_quotes-1.json", "sha256": "<hash>" } ],
  "buyingPower": 500.00,
  "quotes":    [ { "symbol": "NVDA", "last": 181.2, "asOf": "<ISO time>" } ],
  "options":   [ { "underlying": "NVDA", "expiration": "2027-01-15", "type": "call", "strike": 180,
                   "bid": 9.1, "ask": 9.4, "asOf": "<ISO time>", "openInterest": 5120, "volume": 830,
                   "instrumentId": "<robinhood option instrument id>",
                   "greeks": { "delta": 0.52, "gamma": 0.02, "theta": -0.05, "vega": 0.12, "rho": 0.03,
                               "impliedVolatility": 0.41 } } ],
  "expirations": { "NVDA": ["2027-01-08", "2027-01-15"] },
  "history":   { "NVDA": [ { "date": "2026-11-30", "close": 180.4 } ] },
  "positions": [ { "contract": "NVDA270115C00180000", "quantity": 1 },
                 { "contract": "NVDA270115C00190000", "quantity": -1 } ],
  "orders":    [ { "id": "<robinhood order id>", "underlying": "NVDA",
                   "legs": [ { "contract": "NVDA270115C00180000", "side": "buy", "positionEffect": "open" },
                             { "contract": "NVDA270115C00190000", "side": "sell", "positionEffect": "open" } ],
                   "direction": "debit", "status": "filled", "filledPrice": 2.45, "filledQuantity": 1 } ],
  "warnings":  [] }
```

Contracts use OCC symbols
(`<ticker><yymmdd><C|P><strike×1000, 8 digits>`). Every `asOf` is Robinhood's own
quote time, not the moment the file was written and not a 15-minute delay.
`capturedAt` is when code built the file. Quotes older than 30 minutes fail
the checks. A missing snapshot or a missing or stale quote fails with `BLOCKED`.
Order
statuses accepted: queued, unconfirmed, confirmed, open, pending,
partially_filled, filled, cancelled, rejected, failed, expired. Any other status
stops the command so it can be added on purpose.

## Verification

```text
npm test
```
