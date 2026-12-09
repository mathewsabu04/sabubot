# Grok Bot setup for the trading agents

Do these once in the Grok Bot app. Claude cannot click through Grok Bot for you.

## 1. Turn voice off on the four trading agents

Do this for **Trading Research**, **Trading Analysis**, **Trading Action**, and the
**technical analysis agent**:
open the agent → agent settings / info pane → Voice → off (end any open voice call
first). With voice on, Research was transcribing TV audio and acting on it.

## 2. Connectors

| Agent | X connector | Robinhood Trading MCP |
| --- | --- | --- |
| Trading Research | on | off |
| Trading Analysis | off | on, read tools only |
| Trading Action | off | on |
| technical analysis agent | off | on, read tools only |
| Jev Label | off | off |

Add Robinhood as a custom connector with the URL
`https://agent.robinhood.com/mcp/trading`, then complete Robinhood's sign-in and
Agentic account onboarding yourself.

Disable these Robinhood tools where Grok Bot lets you switch off individual tools:

- **Trading Analysis:** every `place_*`, `cancel_*`, `review_*_order`, `exercise_option`,
  `cancel_option_exercise`, `decline_trade_approval`, watchlist, scan, and alert write tools, and all crypto and banking tools.
- **Trading Action:** `place_equity_order`, `place_advanced_order`, `place_crypto_order`,
  `exercise_option`, all crypto and banking tools, and watchlist, scan, and alert write tools.
  Leave `review_option_order`, `place_option_order`, `cancel_option_order`, and the read tools on.
- **technical analysis agent:** the same tools as Trading Analysis, including the
  indicator-alert write tools. It needs only quotes, price history, and the technical indicators tool.

In the Robinhood app, turn **Trade approvals ON** for the agent
(MCP account tab → agent → Agent Settings → Safety Controls). Every order then waits for
your confirmation in the Robinhood app.

## 3. Replace each agent's instructions

Create a new agent named **Jev Label** (voice off, no connectors). Then paste `research.md`, `analysis.md`, `action.md`, `technicals.md`, and `jev.md` from this folder into
the matching agent's instructions.

On 2026-12-02 the BUY / SELL / NO ACTION label was removed from the analysis report
(the Jev Label agent now makes that call, see `jev.md` and `../docs/jev-plan.md`).
`analysis.md` now asks for a chart read on every ticker, saves each one as a file, and
hands the run to Jev Label; `action.md` accepts proposals from Analysis for review and ticket prep only. Re-paste
both.

On 2026-12-09 the options screen was switched on (Mathew's go-ahead). After Jev Label reports, `analysis.md` has Trading Analysis
screen only the BUY (call) and SELL (put) tickers, save proposals, and send them to Trading Action; `jev.md` now sends the labels to Analysis too. Re-paste `analysis.md`, `jev.md`, and `action.md`. The app descriptions of Trading Analysis and Trading
Action should also drop any mention of BUY / SELL labels (and of "Tradier" and "paper").

Proposal quotes come from a Robinhood snapshot, not the Tradier sandbox. When `SWING_BROKER=robinhood`, Analysis must pass `--snapshot` to both `screen` and `propose`. The snapshot file is `outputs/robinhood-snapshots/<TICKER>-<ISO time>.json`, filled from `get_option_chains`, `get_option_instruments`, `get_option_quotes`, `get_equity_quotes`, and `get_equity_historicals`. The proposal `feed` is `Robinhood, quote as of <quote timestamp>`. A missing or stale snapshot is `BLOCKED`; the CLI does not fall back to Tradier. Re-paste `analysis.md` and `action.md` after this change.

`technicals.md` was written on 2026-12-02 from the technical analysis agent's chat history
(the criteria Mathew gave it and what it confirmed it saved), because its in-app
instructions aren't stored on the Mac. Compare it with the agent's profile and memory in
Grok Bot before replacing them.

## 4. Schedule

Create recurring tasks in Grok Bot (the Mac must be awake, because the CLI runs locally):

| When (ET, market days) | Agent | Message |
| --- | --- | --- |
| 8:30 AM | Trading Research | `Scheduled run: collect, filter, rank, and finalize a dry run, then hand the run ID to Trading Analysis.` |
| 10:00 AM | Trading Action | `Scheduled check: capture a Robinhood snapshot, run exit-check, and tell Mathew about any CLOSE.` |
| 4:30 PM Friday | Trading Action | `Weekly journal: capture a snapshot with history and run the journal; send Mathew the summary.` |

Keep the Research schedule on dry-run finalization until you have reviewed a few
runs, then switch it to live finalization so watermarks advance.

## 5. Jev key

1. Get a TypeSafe API key (waitlist at https://typesafe.ai).
2. Add two lines to `workspace-code/trading-agent-v2/.env` yourself:
   `TYPESAFE_API_KEY=...` and `TYPESAFE_MODEL=...`.
3. Pick the pinned model name from the list of models your key can use
   (`curl -s https://api.typesafe.ai/v1/models -H "Authorization: Bearer <key>"`). Use a
   versioned name, not `jev-latest`.
