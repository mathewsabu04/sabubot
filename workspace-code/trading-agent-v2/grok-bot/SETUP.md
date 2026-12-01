# Grok Bot setup for the trading agents

Do these once in the Grok Bot app. Claude cannot click through Grok Bot for you.

## 1. Turn voice off on the three trading agents

Do this for **Trading Research**, **Trading Analysis**, and **Trading Action**:
open the agent → agent settings / info pane → Voice → off (end any open voice call
first). With voice on, Research was transcribing TV audio and acting on it.

## 2. Connectors

| Agent | X connector | Robinhood Trading MCP |
| --- | --- | --- |
| Trading Research | on | off |
| Trading Analysis | off | on, read tools only |
| Trading Action | off | on |

Add Robinhood as a custom connector with the URL
`https://agent.robinhood.com/mcp/trading`, then complete Robinhood's sign-in and
Agentic account onboarding yourself.

Disable these Robinhood tools where Grok Bot lets you switch off individual tools:

- **Trading Analysis:** every `place_*`, `cancel_*`, `review_*_order`, `exercise_option`,
  `cancel_option_exercise`, `decline_trade_approval`, watchlist, scan, and alert write tools, and all crypto and banking tools.
- **Trading Action:** `place_equity_order`, `place_advanced_order`, `place_crypto_order`,
  `exercise_option`, all crypto and banking tools, and watchlist, scan, and alert write tools.
  Leave `review_option_order`, `place_option_order`, `cancel_option_order`, and the read tools on.

In the Robinhood app, turn **Trade approvals ON** for the agent
(MCP account tab → agent → Agent Settings → Safety Controls). Every order then waits for
your confirmation in the Robinhood app.

## 3. Replace each agent's instructions

Paste `research.md`, `analysis.md`, and `action.md` from this folder into the matching
agent's instructions.

## 4. Schedule

Create recurring tasks in Grok Bot (the Mac must be awake, because the CLI runs locally):

| When (ET, market days) | Agent | Message |
| --- | --- | --- |
| 8:30 AM | Trading Research | `Scheduled run: collect, filter, rank, and finalize a dry run, then hand the run ID to Trading Analysis.` |
| 10:00 AM | Trading Action | `Scheduled check: capture a Robinhood snapshot, run exit-check, and tell Mathew about any CLOSE.` |
| 4:30 PM Friday | Trading Action | `Weekly journal: capture a snapshot with history and run the journal; send Mathew the summary.` |

Keep the Research schedule on dry-run finalization until you have reviewed a few
runs, then switch it to live finalization so watermarks advance.
