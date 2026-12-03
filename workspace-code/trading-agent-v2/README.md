# Trading Agent v2 — Research and Analysis

The implementation has two separate pipelines:

`official websites first → configured X accounts → Filtering Sub-agent → Ranker Sub-agent → approved Google Sheet rows`

`approved Google Sheet rows → Signal Sub-agent → Summary Sub-agent → JSON and Markdown analysis report`

The analysis report sets **no BUY / SELL / NO ACTION label**. Jev will make that
call later (`docs/jev-plan.md`, not built yet). The options swing workflow below
needs a call or put direction, so it is **paused** until Jev supplies one. When
it runs, it trades through the Robinhood Trading MCP, with every order confirmed
by Mathew in the Robinhood app.

## Personal Discord workflow

This project owns the personal research and analysis agents used through Discord.
Run `npm run trading-agents` for the existing combined workflow described below.

## Setup

1. Copy `config/accounts.example.json` to the ignored `config/accounts.json` and add X handles.
2. Log into X once in the dedicated research Chrome profile used by the shared Hermes scraper.
3. Create an `Approved Posts` tab in the destination Google Sheet.
4. Share the Sheet with a Google service-account email, then set:

```text
GOOGLE_SHEETS_ID=<spreadsheet id>
GOOGLE_SERVICE_ACCOUNT_JSON=<absolute path to service-account JSON>
```

`GOOGLE_ACCESS_TOKEN` can be used instead of a service-account file for a short-lived session.

The research and analysis npm commands load these settings from the ignored `.env`
file when present. A Sheet ID alone does not provide API authentication; browser
handoffs still require verification in the signed-in Sheet.

## One-command workflow

Run both agents end to end with:

```text
npm run trading-agents
```

This launches Hermes to execute the required Research filtering/ranking and Analysis
Signal and Summary sub-agents in sequence. The command uses safe Research
Agent dry-run finalization, passes that local research run directly to the Analysis
Agent, and posts the finalized summary to a new daily Discord thread. It never
executes trades.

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

For a Sheet append completed and verified through Chrome, commit the successful
handoff with `npm run research -- finalize --run <run-id> --browser-confirmed
--spreadsheet-id <id>`. Run the ordinary `--dry-run` finalization first to
produce the exact rows; never use `--browser-confirmed` before verifying them in
the destination Sheet.

The two judgment files are produced by the separate sub-agents described in `research-agent/SKILL.md`. Use `--dry-run` on `finalize` to write local JSON/TSV instead of calling Google Sheets. Dry runs do not update reviewed-post history or advance X watermarks.

On an account or website's first collection, the system establishes its watermark and exports no historical posts. Later runs collect only newer items. Website and X watermarks advance only after a successful finalization. If the same announcement appears on a website and X, the earliest publication is kept and the other source is recorded as supporting distribution.

## Analysis workflow

The Analysis Agent reads the configured `Approved Posts` Google Sheet by default:

```text
npm run analysis -- collect
npm run analysis -- signals --run <analysis-run-id>
npm run analysis -- finalize --run <analysis-run-id> --discord
```

To replay one local Research Agent run instead of reading the Sheet:

```text
npm run analysis -- collect --research-run <research-run-id>
```

Every non-empty run uses the two separate sub-agents defined in
`analysis-agent/SKILL.md`. They write `signal-judgments.json` and
`summary-judgments.json` in that order.

Signal scores each stock impact's direction, 0–5 strength, and whether a primary
source confirms it. The Summary Sub-agent then writes, per ticker, the exact news,
the key evidence, the risks and gaps, and a plain-words assessment of what the
evidence shows. The report sets no BUY / SELL / NO ACTION label and no call/put
direction; Jev will make that call later.

The final artifacts are:

```text
outputs/analysis-runs/<run-id>/analysis-report.json
outputs/analysis-runs/<run-id>/analysis-report.md
```

Passing `--discord` creates one new daily thread in Hermes' configured Discord
home channel. The thread name uses `Daily Trading Summary — <date>`, and all
tickers for the run are grouped inside it. Every ticker section shows the
exact news and what happened, a canonical link to each source post, each
signal's direction, strength, and confirmed flag, and the evidence assessment.
Report generation still succeeds
locally first; if thread creation or delivery fails, finalization exits with an
error instead of claiming the summary was sent. Omit `--discord` for local
validation or replay runs that should not post externally.

Reports organize evidence for decision support. They never say buy, sell, or hold.

## Options swing workflow (Grok Bot agents + Robinhood)

> **Paused.** Screening needs a call or put direction, and that will come from
> Jev, which is not built yet. Until then `npm run swing -- screen` and
> `directions` refuse to run, so no proposal reaches Action. Exit checks and the
> journal still work for anything already open.

Four Grok Bot agents run this workflow on the Mac that hosts this checkout:
Trading Research, Trading Analysis, Trading Action, and a read-only technical
analysis agent that Trading Analysis asks for a chart read on every ticker in
each run. They pass run, proposal, and ticket IDs to each other in
private handoff messages. Agent instructions to paste into Grok Bot are in
`grok-bot/`.

The Robinhood Trading MCP (`https://agent.robinhood.com/mcp/trading`) is
connected to the Grok Bot agents, not to this CLI. Whenever a step needs
Robinhood data, the agent calls the MCP read tools and saves what it saw as a
**snapshot file** (format below), then passes the file with `--snapshot`. The
CLI applies the same deterministic freshness, spread, liquidity, earnings,
budget, and one-position-per-underlying rules to that snapshot. The CLI cannot
place orders.

### One-time Robinhood setup (Mathew)

1. Connect the Robinhood Trading MCP in Grok Bot and complete Robinhood's sign-in
   and Agentic account onboarding yourself.
2. Fund the Agentic account only with money you are prepared to lose. The agent
   can trade only that account's funds.
3. In the Robinhood app: MCP account tab → your agent → Agent Settings → Safety
   Controls → turn **Trade approvals ON**. With it on, the agent can only propose
   an order; you confirm each one in the Robinhood app.
4. Add `SWING_BROKER=robinhood` and `SWING_MAX_DEBIT_USD=<per-trade cap>` to the
   ignored `.env`.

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

2. **Analysis** runs `npm run analysis -- collect --research-run <id>` and the
   sub-agents in `analysis-agent/SKILL.md`, then asks the technical analysis
   agent for a chart read on every ticker and sends you the report with the
   reads. **It stops there until Jev exists.** Once Jev supplies a call or put
   direction, Analysis captures a Robinhood snapshot for that ticker and
   screens it:

   ```sh
   npm run swing -- screen <analysis-run-id> <ticker> --snapshot <snapshot.json>
   npm run swing -- propose <analysis-run-id> <ticker> <contract> <exit-date> <invalidation-price> <earnings-date-or-none> <issuer-calendar-url>
   ```

   Screening keeps standard contracts 30–60 days to expiration with a bid–ask
   spread at most 20% of midpoint and open interest ≥ 100 or volume ≥ 10, and
   requires quotes under 30 minutes old. `propose` refuses exits more than 14
   days out and holds that span earnings.

3. **Action** captures a fresh snapshot and builds the order ticket:

   ```sh
   npm run swing -- ticket <proposal-id> entry --snapshot <snapshot.json>
   ```

   The ticket re-checks market hours, the quote, the invalidation price, existing
   positions or working orders for the underlying, `SWING_MAX_DEBIT_USD`, and
   buying power. Its `robinhoodOrder` field holds the exact one-contract limit
   order. Action calls `review_option_order` with those arguments, sends you the
   review, then calls `place_option_order` with the same arguments. With Trade
   approvals on, the order waits until you confirm it in the Robinhood app.
   Action then records the Robinhood order ID:

   ```sh
   npm run swing -- record-order <ticket-id> <robinhood-order-id>
   npm run swing -- order-status <ticket-id> --snapshot <snapshot.json>
   ```

4. **Exit monitor.** Each market day Action captures a snapshot with positions,
   orders, and quotes and runs `npm run swing -- exit-check --snapshot <file>`.
   Each filled entry comes back as `HOLD`, `CLOSE` (exit date reached, thesis
   invalidated, or within seven days of expiration, with the command to run),
   `CLOSE_PENDING`, or `RECONCILE`. The check is read-only. A close uses
   `ticket <proposal-id> close --snapshot <file>` and the same review, place,
   confirm-in-app, and `record-order` path.

5. **Trade journal.** `npm run swing -- journal --snapshot <file>` rebuilds
   `state/swing-paper/journal.json` from every screen, proposal, and recorded
   order. Proposals are scored at their planned exit date (stock move, whether
   the thesis held, option P&L from fills, an open-position mark, or a
   hypothetical fill at the planned limit). Screens, including PASS results, are
   scored by the stock's move over the next 14 days against the screen's call or
   put direction.
   Include `history` for every ticker and contract in the journal snapshot.

### Robinhood snapshot format

```json
{ "source": "robinhood-mcp", "capturedAt": "<ISO time>", "marketOpen": true,
  "buyingPower": 500.00,
  "quotes":    [ { "symbol": "NVDA", "last": 181.2, "asOf": "<ISO time>" } ],
  "options":   [ { "underlying": "NVDA", "expiration": "2027-01-15", "type": "call", "strike": 180,
                   "bid": 9.1, "ask": 9.4, "asOf": "<ISO time>", "openInterest": 5120, "volume": 830,
                   "instrumentId": "<robinhood option instrument id>" } ],
  "expirations": { "NVDA": ["2027-01-08", "2027-01-15"] },
  "history":   { "NVDA": [ { "date": "2026-11-30", "close": 180.4 } ] },
  "positions": [ { "contract": "NVDA270115C00180000", "quantity": 1 } ],
  "orders":    [ { "id": "<robinhood order id>", "contract": "NVDA270115C00180000",
                   "status": "filled", "filledPrice": 9.35, "filledQuantity": 1 } ] }
```

Map fields from `get_equity_quotes`, `get_option_chains`/`get_option_instruments`,
`get_option_quotes`, `get_portfolio` (buying power for the Agentic account),
`get_option_positions`, `get_option_orders`, and `get_equity_historicals` /
`get_option_historicals`. Contracts use OCC symbols
(`<ticker><yymmdd><C|P><strike×1000, 8 digits>`). Every `asOf` must be the time
the agent read that quote; stale quotes fail the checks. Order statuses accepted:
queued, unconfirmed, confirmed, open, pending, partially_filled, filled,
cancelled, rejected, failed, expired.

### Tradier sandbox (optional, paper only)

Without `--snapshot` (and without `SWING_BROKER=robinhood`), the same commands
use the Tradier sandbox with `TRADIER_SANDBOX_TOKEN` and
`TRADIER_SANDBOX_ACCOUNT_ID`; paper tickets then use `paper-preview`, an
interactive `paper-approve`, and `paper-submit`.

## Verification

```text
npm test
```
