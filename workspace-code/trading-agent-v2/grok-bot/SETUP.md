# Grok Bot setup for the trading agents

Do these once in the Grok Bot app. Claude can look at Grok Bot only with your
permission, and it never changes Grok Bot settings for you.

The app shows the agents as **Research Agent**, **Analysis Agent**, **TA Agent** (the
technical analysis agent), **JEV Label**, **Action Agent**, and **Tracker Agent**.

## 1. Turn voice off on the trading agents

Do this for Research Agent, Analysis Agent, Action Agent, TA Agent, and Tracker Agent:
open the agent → agent settings / info pane → Voice → off (end any open voice call
first). With voice on, Research was transcribing TV audio and acting on it.

## 2. Connectors

Checked on 2026-12-09: an agent's settings page in Grok Bot has a name, a one-line
description, and a "Bot's connectors" list that says **"Your own connectors are also
used by this Bot"**. There is no way to give one agent a connector and keep it from
another. Every agent can reach every connector you have connected, including
Robinhood.

So the Robinhood limits for each agent are set **only by its rules file** in this
folder. An agent with no rules file here (such as **Orchestra**) has no written
limits at all: give it a read-only rules file or delete it. Trade approvals still
stop any order it sends until you confirm it.

| Agent | Rules file | X | Robinhood tools its rules allow |
| --- | --- | --- | --- |
| Research Agent | `research.md` | yes | none |
| Analysis Agent | `analysis.md` | no | read tools only |
| TA Agent | `technicals.md` | no | read tools only (quotes, price history, technical indicators) |
| JEV Label | `jev.md` | no | none |
| Action Agent | `action.md` | no | read tools, `review_option_order`, `place_option_order`, `cancel_option_order` |
| Tracker Agent | `tracker.md` | no | read tools only (positions, orders, quotes) |

Add Robinhood as a connector with the URL
`https://agent.robinhood.com/mcp/trading`, then complete Robinhood's sign-in and
Agentic account onboarding yourself. If Grok Bot ever lets you switch off single
tools, switch off the order, exercise, crypto, banking, watchlist, scan, and alert
write tools that nobody's rules allow (`place_equity_order`, `place_advanced_order`,
`place_crypto_order`, `exercise_option`, `cancel_option_exercise`,
`decline_trade_approval`).

**The hard backstop is Robinhood's Trade approvals.** In the Robinhood app, turn
**Trade approvals ON** for the agent (MCP account tab → agent → Agent Settings →
Safety Controls). Every order then waits for your confirmation in the Robinhood app,
whichever agent sent it. Keep it on.

## 3. Agent instructions

Grok Bot has no instructions box to paste into. Each agent reads its rules from the
matching file in this folder on your Mac (see the table above), so a change to a
file here reaches the agent the next time it reads its rules. Nothing needs to be
re-pasted. After a rules change, you can tell the agent to re-read its file, and ask
it to say what changed.

The agents' descriptions in Grok Bot are empty, so there is nothing there to update.

Change history:

- **2026-12-02:** the BUY / SELL / NO ACTION label was removed from the analysis
  report (JEV Label now makes that call, see `jev.md` and `../docs/jev-plan.md`).
  `analysis.md` asks for a chart read on every ticker, saves each one as a file, and
  hands the run to JEV Label; `action.md` accepts proposals from Analysis for review
  and ticket prep only.
- **2026-12-09:** the options screen was switched on (Mathew's go-ahead). After JEV
  Label reports, `analysis.md` has Analysis screen only the BUY (call) and SELL (put)
  tickers, save proposals, and send them to Action; `jev.md` sends the labels to
  Analysis too.
- **2026-12-09:** proposal quotes come from a Robinhood snapshot, not the Tradier
  sandbox. When `SWING_BROKER=robinhood`, Analysis must pass `--snapshot` to both
  `screen` and `propose`. The snapshot file is
  `outputs/robinhood-snapshots/<TICKER>-<ISO time>.json`, filled from
  `get_option_chains`, `get_option_instruments`, `get_option_quotes`,
  `get_equity_quotes`, and `get_equity_historicals`. The proposal `feed` is
  `Robinhood, quote as of <quote timestamp>`. A missing or stale snapshot is
  `BLOCKED`; the CLI does not fall back to Tradier.

- **2026-12-09:** the Tracker Agent (`tracker.md`) took over the daily exit check and the
  weekly journal from Action. Mathew's rules: sell at +50% on the option, sell at -60%,
  and at -40% run one stop review where the agent makes the call. The review holds
  only if the recovery math, a fresh Jev run (same label at 0.6 or higher, no new bad
  news), and TA's chart read all pass. Action now closes trades only when the Tracker
  sends a close, and still needs Mathew's `place <ticket-id>`. `technicals.md` and
  `jev.md` accept stop-review requests from the Tracker.

- **2026-12-10:** the Tracker runs a daily health check (green, yellow, red) on every
  trade the exit check holds, from news since entry (every filtered post, not only
  approved ones), Jev label flips, the daily and weekly 9/20 EMA and 20-session support,
  the loss, and the recovery math. Red sells even a winning trade; yellow is reported
  only (Mathew's picks). Jev Label sends the Tracker's ready-made health requests; TA
  Agent reads yellow and red tickers. The weekly journal scores each early exit against
  holding to the planned exit date.
- **2026-12-10:** the health check's chart part reuses TA Agent's newest saved read when
  it's from today or the last trading day, and only computes the chart itself when there
  isn't one. It now also checks support and resistance lines (the key level) and RSI.
  The Tracker saves TA's yellow and red reads so the next day's check can reuse them.

- **2026-12-10:** to save tokens, code now builds Jev's requests (`jev-request`) and
  labels file (`jev-labels`), and fills the stop-review request; Jev Label only sends
  them. Analysis screens **only Jev's top pick** (highest BUY or SELL probability;
  ties allowed), and quotes only strikes within 10% of the stock price (Mathew's call).

  The Tracker's daily check is meant for about 3:00 PM Eastern, but nothing is
  scheduled yet (see section 4).

- **2026-12-12:** agents no longer type Robinhood numbers. Analysis, Action, and the
  Tracker save each Robinhood read tool's reply exactly as it came back in
  `outputs/robinhood-raw/<capture-id>/` and run `npm run swing -- snapshot <capture-id>`;
  code builds the snapshot and sets `marketOpen` from the NYSE calendar. With
  `SWING_BROKER=robinhood`, the swing commands refuse a snapshot that wasn't built
  from raw replies or doesn't match them (Mathew's call).

- **2026-12-12:** entries go in at the midpoint of bid and ask (rounded up to the cent)
  instead of the ask, and need a bid-ask gap of 10% or less (was 20%). If an entry is
  still unfilled about 20 minutes after Mathew confirms it, Action cancels it and makes
  one step-up ticket (`ticket <proposal-id> entry-retry`), halfway to the ask, never
  above the proposal's ask; it still needs Mathew's `place` and app confirmation.
  Closes are unchanged (Mathew's call).

- **2026-12-13:** tickets now use the Robinhood order tools' real field names (copied
  from Action's tool list): `legs` with `option_id`, `side`, `position_effect` and
  `ratio_quantity`, then `type`, `quantity`, `price`, `time_in_force` and `market_hours`.
  The old names (`symbol`, `strike`, `limitPrice`, ...) would have been refused. Action
  reviews with `robinhoodOrder` and places with `robinhoodPlace`, which adds `ref_id` so
  the same ticket can't be placed twice.

- **2026-12-13: debit spreads only** (Mathew's call). A Jev BUY is a bull call spread
  and a Jev SELL a bear put spread: one two-leg limit order (`direction` debit to open,
  credit to close), never a single call or put, and never one leg on its own. The
  screen pairs a long leg near the stock price with a short leg further out and keeps
  spreads that cost at most $300 at the natural ask and can at least double. Entries
  go in at the spread's midpoint with the same one step-up. The Tracker measures gains
  and losses on the spread's mark (midpoint) against the net entry fill; the 50%, 40%
  and -60% lines are unchanged. A spread missing one leg (`LEG_MISSING`, such as an
  early assignment) goes to Mathew with nothing placed. Robinhood needs Level 3 and a
  margin account for two-leg orders; Mathew confirmed both. The Tradier paper path is
  gone: every market command needs a snapshot built from raw Robinhood replies, and
  `SWING_BROKER` no longer matters. Analysis, Action and Tracker each capture quotes
  for both legs. Re-read your rules file before the next run.

- **2026-12-13: closes start at the midpoint** (Mathew's call). A close ticket now
  sells at the spread's midpoint, so a +50% take profit keeps about +50%. If it hasn't
  filled about 10 minutes after Mathew confirms it, Action cancels it and runs
  `ticket <proposal-id> close-retry`, which sells at the natural bid (one step-down,
  again with Mathew's `place <ticket-id>`). A close that ends unfilled no longer
  blocks the trade: the exit check shows CLOSE again and a new close can be made.

- **2026-12-14: a news-only Research run and a news-date check** (Mathew's call). For
  days spent only checking open trades: `News only: …` makes Research collect and save
  news without handing off to Analysis, so no new trade is screened. The Tracker's
  health check now shows when Research last ran and turns a trade YELLOW
  (`NEWS_STALE`) if it didn't run today or on the last trading day, instead of
  treating "nothing collected" as "no news". Yellow never sells.

`technicals.md` was written on 2026-12-02 from TA Agent's chat history (the criteria
Mathew gave it and what it confirmed it saved). Check with TA Agent that it reads
this file and that it agrees with what it saved in its memory.

## 4. Schedule

**No scheduled tasks for now (Mathew's call, 2026-12-12).** Every agent runs only
when Mathew messages it. Remove any recurring tasks the agents have in Grok Bot.

To run the chain by hand (the Mac must be awake, because the CLI runs locally):

| Agent | Message to send | When it makes sense |
| --- | --- | --- |
| Research Agent | `Run: collect, filter, rank, and finalize live, then hand the run ID to Trading Analysis.` | Days you want a new trade; morning, before the open |
| Research Agent | `News only: collect, filter, rank, and finalize live. Do not hand off to Analysis.` | Days you only check open trades, before the Tracker's daily check |
| Tracker Agent | `Daily check: capture a Robinhood snapshot, run exit-check and the health checks, send any CLOSE to Trading Action, and tell Mathew.` | About 2:30 to 3:00 PM ET, when trades are open |
| Tracker Agent | `Run the weekly journal with a snapshot that has history; send Mathew the summary.` | Friday, after the daily check |

Research finalizes live, so watermarks move forward and the next run starts where
this one ended (`research.md`). Use a dry run only when you ask for a test run.

Trading Action never runs on a schedule. It acts only on proposals from Trading
Analysis, closes from the Tracker Agent, and your `place <ticket-id>` messages.

## 5. Jev key

1. Get a TypeSafe API key (waitlist at https://typesafe.ai).
2. Add two lines to `workspace-code/trading-agent-v2/.env` yourself:
   `TYPESAFE_API_KEY=...` and `TYPESAFE_MODEL=...`.
3. Pick the pinned model name from the list of models your key can use
   (`curl -s https://api.typesafe.ai/v1/models -H "Authorization: Bearer <key>"`). Use a
   versioned name, not `jev-latest`.
