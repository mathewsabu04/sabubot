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
folder. An agent with no rules file here has no written limits at all: give it one or
delete it. With Trade approvals off, nothing else stops an order it sends.

| Agent | Rules file | X | Robinhood tools its rules allow |
| --- | --- | --- | --- |
| Research Agent | `research.md` | yes | none |
| Analysis Agent (retired) | `analysis.md` | no | none |
| TA Agent | `technicals.md` | no | read tools only (`get_equity_quotes`, `get_equity_historicals`, `get_option_chains`, `get_option_instruments`, `get_option_quotes`) |
| JEV Label (retired) | `jev.md` | no | none |
| Action Agent | `action.md` | no | read tools only while the condors are on paper (`get_equity_quotes`, `get_equity_historicals`, `get_option_chains`, `get_option_instruments`, `get_option_quotes`) |
| Tracker Agent | `tracker.md` | no | read tools only (`get_equity_quotes`, `get_option_quotes`, `get_equity_historicals`) |
| Orchestra | `orchestra.md` | no | none |

Add Robinhood as a connector with the URL
`https://agent.robinhood.com/mcp/trading`, then complete Robinhood's sign-in and
Agentic account onboarding yourself. If Grok Bot ever lets you switch off single
tools, switch off the order, exercise, crypto, banking, watchlist, scan, and alert
write tools that nobody's rules allow (`place_equity_order`, `place_advanced_order`,
`place_crypto_order`, `exercise_option`, `cancel_option_exercise`,
`decline_trade_approval`).

> **No agent may place an order until you turn real money on.** Then only Trading Action may, and only
> orders that `npm run real` allows. The rest of this section is about the old automatic trading. Section 7 says what to switch
> off, and how real money works now.

**Trade approvals (your choice, 2026-12-16: off).** This Robinhood setting decides
whether you also confirm each order in the app. With it **off**, Action's order goes in
without a message from you when Jev picks a stock or one of your selling rules is hit (since
2026-12-28), and as soon as you type `place <TICKER>` or `close <TICKER>` for anything else.
With it on, every order waits for you in the app. That makes it the off switch for automatic
trading. Only you can change it; no
agent can, and no agent can approve a waiting order for you.

Know what you give up: with it on, Robinhood holds every order, whichever bot sent it.
With it off, the 15-minute tickets, the $900 daily limit, the $900 open-trades limit, the
$300 cap, and the checks on Jev's picks are only our own code and rules. A bot that makes a mistake or ignores its rules
could still place an order with any money in the Agentic account.

Do these in order:

1. Tell every agent to re-read its rules file (section 3).
2. Delete **Orchestra**, or send it: "Read grok-bot/orchestra.md in the trading-agent-v2
   folder. Those are your rules from now on. Tell me what you may not do."
3. Keep only money you can afford to lose in the Agentic account.
4. In the Robinhood app: MCP account tab → your agent → Safety Controls → turn **Trade
   approvals** off. Robinhood may still ask you to approve some trades.
5. Place one small trade first, and check it in the Robinhood app.

To go back, turn Trade approvals on again. Everything works the same, except that each
order also waits for you in the app.

**Grok's own check (Auto Review) can still hold an order.** It is on by default and looks at
each action a bot is about to take. When it wants your OK, the bot shows an approval card and
waits. If the work started from a schedule or from another bot, the card expires after 30
minutes and nothing is bought or sold. Only you can change this. If a card for an order shows
up, either press **Always allow**, or add these under Settings → General → Bot → Custom rules,
set to **Allow automatically**:

- Placing a two-leg option order through the Robinhood connector, right after
  `npm run swing -- approve-buy` or `npm run swing -- approve-sale` approved that ticket.
- Cancelling an unfilled option order that Trading Action placed itself.

Auto Review can still stop an order it doesn't like, even with these rules. Don't turn it off
completely: it also watches everything else the bots do.

## 3. Agent instructions

Grok Bot has no instructions box to paste into. Each agent reads its rules from the
matching file in this folder (see the table above), so a change to a file in the copy
it uses reaches the agent the next time it reads its rules. Nothing needs to be
re-pasted. If the agents run in the cloud, that copy has to be updated first (section 6). After a rules change, you can tell the agent to re-read its file, and ask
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

- **2026-12-15: the rules files no longer name the Mac folder.** Each agent works in the
  copy of the project its rules file is in, so the same rules work on the Mac and on Grok
  Bot's cloud computer. Jev Label takes the TypeSafe key from an environment variable if
  one is set, otherwise from `.env` as before. The move itself is section 6; it hasn't
  been done yet.

- **2026-12-16: the top three picks, not just one** (Mathew's call). Analysis now finds a
  spread for each of Jev's three highest BUY or SELL probabilities and sends Action up to
  three proposals (more only after a tie for third). The 0.6 line still applies, so a run
  can have fewer than three. A pick with no spread that passes is reported with its
  reason, never replaced by a fourth ticker. Each order still costs at most $300 and needs
  its own `place <ticket-id>`. `labels.json` now lists `topPicks` instead of `topPick`.
  Analysis, Jev Label and Action: re-read your rules file before the next run.

- **2026-12-16: one approval, in chat** (Mathew's call). Typing `place NVDA`,
  `place NVDA and SNPS`, `place all`, or `close NVDA` to Action is now the only approval
  an order needs; the Robinhood app confirmation is gone once Trade approvals is off
  (section 2). Action passes the words to a new command, `npm run swing -- approve`,
  which finds the matching tickets and is the only source of the fields for
  `place_option_order`. A ticket works once and for 15 minutes. New trades are limited to
  $900 a day. A step-up, a step-down, and a new price each need a new message. Action
  shows all its tickets in one message and reports each order right after placing it.
  `orchestra.md` gives Orchestra written limits. Every agent: re-read your rules file.

- **2026-12-17: nearer expirations** (Mathew's call). The screen keeps expirations 35 to 60
  days out (was 45 to 80), so a spread reacts faster to the stock, up or down. Analysis
  captures quotes for those dates only. Holds are still 2 to 4 weeks, and the Tracker
  still sells at 7 days left. Analysis: re-read your rules file before the next run.

- **2026-12-17: "am I late to this news?"** (Mathew's call). Every pick now comes with one
  line saying how far the stock has moved since the news behind its label, and how far it
  still has to go to be up 50% by the exit date. Code writes it (`priceMove.line`) on each
  screen, proposal, and entry ticket; Analysis and Action copy it. It is information for
  Mathew only and never blocks or reorders a pick. Analysis and Action: re-read your rules
  file before the next run.

- **2026-12-17: code calculates the chart numbers** (Mathew's call). TA Agent no longer
  copies EMA, RSI, volume or support and resistance from Robinhood's indicator tool. It
  saves Robinhood's price replies and runs `npm run swing -- chart`, which computes every
  number and saves the read with TA's words (pattern, swing lean, short-term note).
  Analysis and the Tracker no longer write chart-read files. Every reader rebuilds the
  numbers and refuses a read that doesn't match. TA Agent, Analysis and Tracker: re-read
  your rules file before the next run. Old chart reads (before today) are not used.

- **2026-12-17: stop-review chart fixes** (Mathew's call). The stop review checks the key
  level against today's price from the snapshot, judges a chart read's age by when it was
  made (`capturedAt`), uses only the chart read Jev saw (locked once `stop-request` puts it
  in Jev's request), and stops without a decision, instead of selling, when a chart read
  was built by older chart code. Tracker: re-read `tracker.md` before the next stop review.
- **2026-12-18: three closes past the invalidation line** (Mathew's call). One touch no
  longer sells a trade: the stock must finish past the proposal's invalidation price three
  market days in a row, and a day back on the right side restarts the count. While the
  market is open, today's price counts as today's close. The exit check shows the count in
  `invalidationLine`. Tracker: re-read `tracker.md` before the next daily check.
- **2026-12-18: Analysis runs without asking** (Mathew's call). A run ID from Research is
  Analysis's standing go-ahead: it no longer asks whether to run, and goes end to end
  through sending proposals to Action. Research hands the run on without asking either.
  Orders are unchanged: nothing is placed until you type `place <TICKER>` to Action.
  Analysis and Research: re-read your rules files.
- **2026-12-22: shorter expirations** (Mathew's call). The screen keeps expirations 21 to 38
  days out (was 35 to 60), so a spread reacts faster to the stock, up or down. Holds are
  still 2 to 4 weeks and the Tracker still sells at 7 days left, so `propose` now refuses an
  exit date less than 7 days before expiration. A stock with only monthly expirations may
  have no date in the window; that pick is a PASS. Analysis: re-read your rules file before
  the next run.
- **2026-12-23: three closes past support** (Mathew's call). The health check no longer sells
  the first day a stock slips below support. It sells after three market days in a row more
  than 0.5% past the entry-day level (support for a bull call spread, resistance for a bear put
  spread). That level is set at entry and doesn't move, and days before the entry don't count.
  One or two closes past it, or a dip through a newer level, is YELLOW (`PAST_KEY_LEVEL`). The
  count is in the health check's `entryLevel`. The stop review is unchanged. Tracker: re-read
  `tracker.md` before the next daily check.
- **2026-12-23: the invalidation line counts from the entry day** (Mathew's call). The three
  closes past the invalidation price could include days before the trade was entered, so a
  stock bought after a jump on news could be sold on its first dip. Those days no longer count.
  The price, the three closes and every other rule are unchanged. Tracker: re-read `tracker.md`
  before the next daily check.
- **2026-12-23: 17 company pages added** (Mathew approved the list). Research now also checks the
  official news of Nvidia, Amazon, CoreWeave, Alphabet, Meta, Oracle, Microsoft, Micron, Synopsys,
  AMD, Broadcom, Dell, Intel, Supermicro, Applied Digital, Nebius and Cloudflare, so their
  announcements can count as confirmed. No X account or website was removed. The first run with
  this code only records what those pages already list; new items appear from the next run. If a
  site refuses Grok's cloud computer, the run's collection errors name it.
- **2026-12-23: four AI-lab sites fixed** (Mathew approved the addresses). Claude, Google DeepMind,
  Google Gemini and Qwen returned no articles because their blogs moved or can't be read as a
  page, so Research now reads their official feeds. Claude's record starts fresh under a new ID
  (`claude-articles`), because all its article addresses changed and 30 old ones would have looked
  new. The first run with this code only records what the four already list.
- **2026-12-23: earnings dates are looked up by code** (Mathew's call). Trades must be out more
  than a week before the next report, or within 45 days of the last one when no date is listed
  yet; if code can't tell, there is no trade. `propose` no longer takes an earnings date or link,
  and refuses them. Entry tickets check again, and `exit-check` warns when a date moves too close
  to an open trade (a warning only, nothing sells because of it). Closes never wait on it. The
  code reads api.nasdaq.com, so if Grok's cloud computer can't reach that site, every new trade is
  refused with the reason. Test it once there: `npm run swing -- earnings MSFT`. Analysis and
  Tracker: re-read your rules files.
- **2026-12-23: earnings practice** (Mathew's call). Before a followed stock reports, Jev Label
  asks Jev whether it will go up or down, and code scores the answer afterwards. No money, and no
  other agent sees or uses it. Jev Label: re-read `jev.md`.
- **2026-12-23: BUY and SELL need confirmed news** (Mathew's call). `jev-labels` now turns a BUY
  or SELL into NO_ACTION when no confirmed signal points the same way, and keeps what Jev said
  beside it. The screen refuses a labels file made before this rule; run `jev-labels` again for
  that run. On open trades, an opposite label with no confirmed news now turns the health check
  yellow instead of selling. Jev Label, Analysis and Tracker: re-read your rules files.
- **2026-12-23: every label is scored weekly** (Mathew's call). After the weekly journal, Tracker
  runs `npm run swing -- label-scores` and sends Mathew its lines. It reads api.nasdaq.com, like
  the earnings check. No other agent sees or uses the scores.
- **2026-12-23: official bad-news sources** (Mathew approved the list). Research now also reads US
  export rules, US Justice Department news that names NVIDIA, EU digital rules, the FTC, and the
  SEC filings of 20 followed companies, so bad news can count as confirmed. SEC filings need one
  new line in the cloud `.env`, added by Mathew: `SEC_CONTACT_EMAIL=...`. The SEC asks automated
  readers for a contact email; it is sent only to sec.gov. Without it, SEC filings are skipped and
  the run's collection errors say so. The first run only records what is already listed. TSM,
  ASML, BABA, BCS, NBIS and SSNLF have no SEC coverage. Website requests also no longer carry this
  project's name. Research: re-read your rules file and `research-agent/SKILL.md`.

- **2026-12-24: take profit is automatic, and checked twice a day** (Mathew's call, after ANT
  passed +50% and nothing sold). The Tracker now checks at 9:45 AM Eastern and an hour before
  the close (3:00 PM, or 12:00 PM on a half day). At +50% with fewer than 7 days to the planned
  exit date, it takes profit. With 7 days or more, it runs a take-profit review and holds only if
  recent news (Jev) and the chart (TA) both still back the trade; anything missing means take
  profit. A held trade is looked at again at the next check, and has no give-back line. Trading
  Action places a take-profit sale without waiting for `close <TICKER>`, but only when the new
  `approve-profit` command agrees and the price is above what the trade cost. Every buy and every
  other sale still needs your message. News also now counts as fresh across a market holiday, not
  only a weekend. Set up the three scheduled runs in section 4. Tracker, Action, TA Agent, Jev
  Label and Orchestra: re-read your rules files.
- **2026-12-25: Supermicro's SEC filings are read** (Mathew's call). Its 8-Ks leave no space after
  the item number ("Item 5.02Departure of Directors"), so Research skipped every one without an
  error. Filings already listed before this code is loaded are not read again. No rules file
  changed, so no agent has to re-read anything.
- **2026-12-28: short Tracker updates** (Mathew's call). Each check now sends one line per trade:
  a color (red, yellow, or green), EXIT or STAY, and why in a sentence or two. The open check
  sends one line with gains and losses, since colors come from the close check's health check.
  The rules for selling did not change. Tracker: re-read `tracker.md`.
- **2026-12-28: the chart is shown on day 3** (Mathew's call). Three closes past the invalidation
  price still means EXIT, and the close still goes to Action. The Tracker now adds one sentence on
  whether the chart still backs the trade (9/20 EMA, RSI, key level, TA Agent's lean), from the new
  `day-three` command, so Mathew can decide. The weekly journal scores selling that day against
  keeping the trade. Tracker and TA Agent: re-read your rules files.

- **2026-12-28: every selling rule sells on its own** (Mathew's call). When the exit check says a
  trade should be sold, for any reason (take profit, the -60% floor, a failed stop review, three
  closes past the invalidation price, the exit date, 7 days to expiration, or a red health check),
  Trading Action sells it without waiting for `close <TICKER>`. The `approve-profit` command is
  now `approve-sale`. It checks the rules again on Action's own fresh prices and refuses anything
  no rule asks for. Before 11:00 AM Eastern only take profit sells on its own, because opening
  prices jump around. The day-3 chart read is still shown and scored, but the sale no longer waits
  for it. Buys still need `place <TICKER>`. The rules, the lines, and the check times did not
  change. Action, Tracker, TA Agent and Orchestra: re-read your rules files.

- **2026-12-28: Jev's top picks are bought on their own** (Mathew's call). Trading Action no
  longer waits for `place <TICKER>`. It buys each of Jev's top three picks, best first, when the
  new `approve-buy` command agrees: the label and the proposal are from today, the spread goes the
  label's way, the day's new trades stay within $900, and the stock wasn't already bought or sold
  today. The one step-up is automatic too. What Jev needs for a BUY or SELL (0.6 or higher,
  confirmed news), the $300 cap, and the earnings rule did not change. A buy that Robinhood's
  review warns about, or that code refuses, still needs `place <TICKER>`. Research's rules now
  name the 10 AM schedule, and a dry run is never handed to Analysis. Check Grok's Auto Review
  (section 2), or an approval card may hold up orders. Action, Analysis, Jev Label, Research and
  Orchestra: re-read your rules files.

- **2026-12-28: no more than $900 in open trades at once** (Mathew's call). That is about three
  trades. Code adds up what every trade still held cost, plus today's buys, and refuses a new buy
  that would go past $900, whether it comes from Jev's picks or from `place <TICKER>`. Selling a
  trade, by rule or by hand, makes room again. Sales are never blocked. An entry ticket now also
  needs the capture's `get_option_positions` and `get_option_orders` replies. Action and
  Analysis: re-read your rules files.

- **2026-12-28: news from a news-only run reaches the next picks** (Mathew's call). Before this, a
  news-only run marked its posts as read and the next full run never saw them. Now a full run also
  hands on approved posts from earlier live runs that no finished analysis has used. That makes a
  daily 2 PM news-only run safe to add (section 4). Runs saved before this change are not carried.
  Research and Analysis: re-read your rules files.

- **2026-12-28: the Tracker says so when it couldn't look.** Three changes. (1) `exit-check`
  refuses when the positions or orders reply is missing or a needed page wasn't saved, keeps a
  held trade whose entry order it can't find, and lists held contracts it doesn't know. A trade
  with no fresh price is NOT CHECKED, never green. (2) Every close
  check gets fresh news (Mathew's call): Tracker asks Research for a news-only run and waits up to
  20 minutes. A sale the exit check already asks for never waits. If Research doesn't finish, the
  trades are yellow (`NEWS_STALE`) and a take-profit review sells. The stop and take-profit
  reviews now also see approved posts that Analysis hasn't read yet. (3) Posts that name no company now reach the health check, with a third Jev question
  about the whole market. It can only turn a trade yellow. The gain and loss lines did not change.
  Tracker, Jev Label, Research and Action: re-read your rules files.

- **2026-12-28: only new news starts a trade** (Mathew's call). A BUY or SELL now needs confirmed
  news that the market has had fewer than 2 full trading days to react to. Jev still reads all 14
  days of posts, but older ones only make it more or less sure. A stock with both kinds is asked
  about twice, and Jev Label shows Mathew the score with and without the older posts, so expect a
  few more TypeSafe calls per run. Expect fewer trades too: of the four December 3 to 15 BUYs that
  passed the confirmed-news rule, one passes this one. The screen and `approve-buy` refuse a
  labels file made before this rule, so start a new Research run after updating. Open trades keep
  their rules. Update between checks, not during one. Jev Label, Analysis and Tracker: re-read
  your rules files.

- **2026-12-29: Research runs before the open, and Analysis and Jev are retired** (Mathew's call).
  For the switch to daily iron condors on SPY and QQQ, Research now runs at 8:45 AM Eastern and
  answers one question for each: trade or skip. It skips on Fed, inflation, and jobs days, half
  days, major news, a strongly one-sided mood, or a move of 1% or more before the open. The saved
  dates are in `config/premarket.json` and run through 2027-12-31; after that every day is a skip
  until new ones are added. Analysis and Jev Label have short "you are retired" rules, so a
  leftover schedule or message can't start them. Their old rules and code are in the branch
  `saved/spreads-with-analysis-and-jev-2026-12-29`. Section 7 has the steps in Grok Bot.
  Research, Analysis, Jev Label and Orchestra: re-read your rules files.

- **2026-12-29: TA Agent checks only SPY and QQQ** (Mathew's call), for the daily iron condors. At
  9:00 AM Eastern it saves the day's levels in `state/condor/<date>/levels.json`, and at 9:45 AM the
  calm check in `calm.json`. The limits are in `config/condor-ta.json`, and only Mathew changes
  them. It no longer makes chart reads for Analysis or the Tracker. TA Agent: re-read
  `technicals.md`.

- **2026-12-29: Action Agent opens and closes paper iron condors on SPY and QQQ** (Mathew's call).
  It no longer trades debit spreads and never places an order. The 10 and 25 delta versions run
  side by side and are counted separately. Settings are in `config/condor.json`, and only Mathew
  changes them. The daily loss limit is $600; the weekly one is empty until he sets it. Action:
  re-read `action.md`.

- **2026-12-30: Research answers for two strategies** (Mathew's call): same-day iron condors, and
  put credit spreads about 2 weeks out, on SPY and QQQ. Both skip on Fed, inflation, and jobs days
  and on major news. Condors also skip a strong mood or a 1% early move either way, and half days.
  Put spreads skip only a strongly down mood or a 1% early drop. Events later in a put spread's life
  are listed but never skip it. Research may now decide until 10:00 AM. Research: re-read
  `research.md`.

- **2026-12-30: Action Agent trades two strategies on paper** (Mathew's call). New: put credit
  spreads on SPY and QQQ, about 2 weeks out, under 20 delta and below support, closed at 50% profit,
  at a loss of twice the credit, or the day before they expire. At most three are open at once.
  Condors now open after 10:00 AM, outside the expected move, with a 25% and a 50% profit copy. The
  25 delta condor is gone, because its strikes sit inside the expected move. One limit of $600 a week
  covers both and replaces $600 a day. Trades it stops are saved, and the Tracker follows them.
  Action: re-read `action.md`.

- **2026-12-30: put spreads open earlier** (Mathew's call). TA checks at 9:45 AM and again at 10:00.
  Action opens put spreads from 9:50 AM and condors still after 10:00, with a second try at 10:20, on
  paper and with real money. If you already made Action's 10:05 and 10:25 tasks, replace them with the
  9:50, 10:05, and 10:20 ones in section 7. TA and Action: re-read your rules files.

- **2026-12-30: entries checked every 5 minutes, only from 9:50 AM to 12:00 PM** (Mathew's call). This
  replaces the times just above. TA checks both kinds on SPY and QQQ and tells Action at once when one is
  a go, so condors no longer wait until 10:00. Delete Action's 9:50, 10:05, and 10:20 tasks. TA and
  Action: re-read your rules files.

- **2026-12-30: IWM added, on paper and with real money** (Mathew's call). All agents now cover IWM for both
  put credit spreads and condors. `real.symbols` in `config/condor.json` lists the tickers that may use
  real money, and only Mathew changes it. IWM shares every limit with SPY and QQQ: $600 a week on paper,
  $600 a week real, and three open put spreads. Its results are listed apart (`scoreApart`).
  **Before this code reaches Grok Bot,** change the two order rules in section 7, step 3, to name IWM too.
  Otherwise Grok may hold an IWM order, also one that closes a trade. Research, TA and Action: re-read
  your rules files.

`technicals.md` was written on 2026-12-02 from TA Agent's chat history (the criteria
Mathew gave it and what it confirmed it saved). Check with TA Agent that it reads
this file and that it agrees with what it saved in its memory.

## 4. Schedule

Every schedule is in section 7, one list per agent. The old ones are retired (2026-12-29). Delete:

- **Research Agent:** the 10 AM run, and a 2 PM news-only run if you made one.
- **Tracker Agent:** the 9:45 AM, 12:00 PM, and 3:00 PM checks, and the Friday journal if you
  scheduled it.

## 5. Jev key

**Not needed since 2026-12-29:** Jev Label is retired. Skip this section, and every Jev step in
section 6.

1. Get a TypeSafe API key (waitlist at https://typesafe.ai).
2. Add two lines to `workspace-code/trading-agent-v2/.env` yourself:
   `TYPESAFE_API_KEY=...` and `TYPESAFE_MODEL=...`.
3. Pick the pinned model name from the list of models your key can use
   (`curl -s https://api.typesafe.ai/v1/models -H "Authorization: Bearer <key>"`). Use a
   versioned name, not `jev-latest`.

## 6. Moving to Grok Bot's cloud computer

**Status: prepared 2026-12-15, not moved yet.** Until you finish the switch below, the
agents keep running on the Mac.

Grok Bot has one cloud computer (Linux) that all your bots share, and it keeps working
when your laptop is off. The rules files no longer name a Mac folder: each agent works
in whichever copy of this project its rules file is in.

**One live copy.** After the switch, the cloud copy is the only one you use. Nothing
syncs the two. If the Mac also ran Research or the swing commands, the watermarks and
trade records would split.

Move when no trade is open, no order is waiting, and no agent is running.

### Step 1: make two files on the Mac

Run these in `workspace-code/trading-agent-v2`, on an up-to-date `main`:

```bash
mkdir -p outputs/cloud-move && git -C ../.. archive --format=tar.gz -o "$PWD/outputs/cloud-move/trading-code.tar.gz" main workspace-code/trading-agent-v2 hermes/bot/x-scrape.mjs
```

```bash
COPYFILE_DISABLE=1 tar --no-xattrs -czf outputs/cloud-move/trading-data.tar.gz -C ../.. workspace-code/trading-agent-v2/state workspace-code/trading-agent-v2/config/accounts.json workspace-code/trading-agent-v2/outputs/runs workspace-code/trading-agent-v2/outputs/analysis-runs
```

- `trading-code.tar.gz` is the code and rules. It leaves out the wiki and your other
  projects, and no bot needs access to your GitHub.
- `trading-data.tar.gz` is what GitHub doesn't have: the X account list, watermarks,
  reviewed posts, proposals, and past runs. It has no keys (`.env` is left out) and no
  saved Robinhood replies.

### Step 2: unpack them in the cloud

In Grok Bot, go to Settings → Computer → Your computer → **Execution on this computer**
and choose **Never allow**. Now no bot can run anything on the Mac by mistake.

Attach both files to Research Agent with this message:

> Work only on your cloud computer, never on my Mac. Make the folder /workspace/sabubot
> and unpack trading-code.tar.gz into it, then trading-data.tar.gz. Then go to
> /workspace/sabubot/workspace-code/trading-agent-v2, run `node -v` and `npm test`, and
> send me both results. Change no files. If Node is missing or older than version 22,
> stop and tell me before you install anything.

All tests should pass. Grok's docs don't list `.tar.gz` among the file types they
accept or say whether Node is installed, so this step is also the test of both.

### Step 3: settings and the Jev key

Ask Research Agent to create `.env` in that folder with two lines, copied from the
Mac's `.env`: `TYPESAFE_MODEL=...` and `SWING_MAX_DEBIT_USD=...`. Neither is secret.
Add a third line, `SEC_CONTACT_EMAIL=...`, with the email address the SEC may use to reach
you about automated reading. Without it, Research skips SEC filings.

The Jev key is secret, and every bot on the shared computer can read a file there.
Grok's docs say never to put an API key in chat, a shell command, or a file.

1. Make a separate TypeSafe key for the cloud, so you can cancel it without touching
   the Mac's.
2. Ask Jev Label: "I want to save a secret named TYPESAFE_API_KEY. Open the secure card
   for it." Enter the key in the card yourself, never in the chat.
3. Ask Jev Label: "Run `test -n "$TYPESAFE_API_KEY" && echo set || echo missing` and
   tell me the result. Do not print the key."

If it says `missing`, stop there: Grok's docs don't say how a saved secret reaches a
command. Putting the key in the cloud `.env` would work, but goes against Grok's
advice, so that's your call.

### Step 4: point each agent at the cloud copy

Send each agent this message, with its own file name from the table in section 2:

> Your rules file is now
> /workspace/sabubot/workspace-code/trading-agent-v2/grok-bot/<file>.md on your cloud
> computer. Read it now and replace any saved memory of a folder on my Mac. Never run
> anything on my Mac. Tell me the folder you will work in.

### Step 5: test with the laptop off

Shut the laptop and send these from your phone. None of them can place a trade:

| Agent | Message | Good result |
| --- | --- | --- |
| Research Agent | `Read-only test: run npm run premarket -- day and send me what it prints. Then open today's US economic calendar on the web and send me the link.` | Today's date, any Fed, inflation, or jobs news, and a link that opens. |
| TA Agent | `Read-only test: get the latest NVDA quote from Robinhood and tell me its time.` | A quote with a current time. |
| Jev Label | `Setup check only: are TYPESAFE_API_KEY and TYPESAFE_MODEL set? Do not print the key.` | Both set. |

If a test fails, you can go back: set **Execution on this computer** to **Ask every
time** and point the agents at the Mac's rules files again. A dry run doesn't move the
watermarks, so nothing is lost.

### Step 6: switch

From then on the cloud copy is the real
one, so don't run the trading commands on the Mac, including through
Claude. Change the status line at the top of this section.

### After the move

- **Orders work the same way.** Jev's top picks are bought and your selling rules sell on their
  own; anything else needs `place <TICKER>` or `close <TICKER>`. Grok Bot's own
  approval cards expire after about 30 minutes, so watch your phone during a run.
- **Rules and code changes don't reach the cloud by themselves.** After a change is
  merged, make a new `trading-code.tar.gz` (step 1) and ask one agent to unpack it over
  `/workspace/sabubot` and run `npm test`. **Never send `trading-data.tar.gz` again:**
  it would overwrite newer trade records with old ones.
- **Back up weekly.** Ask one agent to pack `state/`, `outputs/runs/`, and
  `outputs/analysis-runs/` into one file and send it to you.
- **Node may disappear.** A Grok computer update removes installed apps but keeps files
  in `/workspace`. If `npm` stops working, Node needs installing again.

Grok's docs: [computer and apps](https://docs.grok.com/grok-bot/computer-and-apps),
[bot computers](https://docs.grok.com/grok-bot/security/bot-computers),
[secrets](https://docs.grok.com/grok-bot/vault),
[files](https://docs.grok.com/grok-bot/files-and-results).

## 7. The paper iron condors and put credit spreads

Every agent writes its answer for the day in `state/condor/<date>/`, and Trading Action reads them.
A missing, old, or damaged answer counts as skip.

**Make these changes only after the Research, TA, Action, and Tracker pull requests are all merged**
and the copy your agents run from is updated.

### Research Agent

1. Delete the 10 AM weekday schedule. If you made a 2 PM news-only one, delete that too.
2. Add a weekday task for **8:45 AM Eastern**, Monday to Friday, with this message:

   > Pre-market check: re-read grok-bot/research.md, then do the steps for this morning and send me
   > the answers for SPY, QQQ, and IWM.

3. Delete **Analysis Agent** and **JEV Label**. If you'd rather keep them, tell each one to re-read
   its rules file, which now says it is retired.

To see Research's answer for today at any time: `npm run premarket -- show`.

**What makes it skip** is in `config/premarket.json`: the kinds of news (`skipKinds`) and the early
move (`maxPremarketMovePct`). `upcomingDays` is how far ahead it lists events. The 1% line is a starting guess to test on paper. The Fed's dates for
its meeting minutes are expected dates, because it doesn't publish them ahead. Each December, add
the next year's dates from the links beside each entry.

### TA Agent

Add two weekday tasks, Monday to Friday, in Eastern time:

| Time (Eastern) | Message |
| --- | --- |
| 9:00 AM | `Scheduled levels check: run npm run ta -- day first. If marketDay is false, stop and send nothing. Otherwise do the 9:00 AM levels check in technicals.md.` |
| Every 5 minutes, 9:50 to 11:55 AM | `Scheduled entry check: run npm run ta -- due first. If check is empty, stop and send nothing. Otherwise do the 5-minute check in technicals.md.` |

If you already added a 9:45 AM and a 10:00 AM task, delete both. The 5-minute task replaces them.

The old **Tracker Agent** also has a 9:45 AM task (section 4). Delete that one.

To see today's answers at any time: `npm run ta -- show`.

### Action Agent

1. Delete its 9:50, 10:05, 10:20, and 10:25 AM tasks if you made them. TA now wakes it when a trade may
   open. Keep one weekday task, Monday to Friday, in Eastern time:

   | Time (Eastern) | Message |
   | --- | --- |
   | 3:15 PM | `Scheduled close: do the 3:15 PM step in action.md. Leave put spreads open unless check says CLOSE. If no trade is open, send nothing.` |

2. Under Settings → General → Bot → Custom rules, remove the two rules from section 2 that allow
   option orders automatically. Paper trades don't need them.
3. Robinhood's **Trade approvals** stays off (your choice, 2026-12-30). So until you turn real money on, a
   bot that breaks its rules could still trade. Delete every old task (sections 2 and 4) to lower that risk.

To see the paper results at any time: `npm run condor -- results`.

### Tracker Agent

1. Delete its 9:45 AM, 12:00 PM, and 3:00 PM tasks from the old strategy.
2. Start a **new, empty chat** for it if you can. A bot rereads its chat on every run, so a long one
   uses much more of your Grok plan at about 70 runs a day. (Users report this; it isn't in Grok's docs.)
3. Add one weekday task, Monday to Friday, **every 5 minutes from 9:45 AM to 3:55 PM Eastern**, with
   this message:

   > Scheduled trade check: do "Every scheduled run" in tracker.md. If start says STOP, end the run
   > and send nothing.

   It starts before new trades open because put credit spreads stay open overnight. It runs past
   3:15 PM so that a late or skipped run still closes what has to close, and to send the day's report.
4. **Before real money is turned on,** tell it in its chat which account to look at: "Use my Agentic
   account, number ..., for get_option_positions." Robinhood asks for the number on every look. Don't
   put it in a file. Its rules let it read positions and never place an order.
5. On the first day, tell it your Grok usage number before the first check and after the last one,
   such as `usage 37`. Its report at the end of the day then shows what the day used.

**Real trades.** While one is open, each check also compares Robinhood's list of positions with our
records. When a real trade hits an exit, the Tracker tells Action to close it, and Action does that
without asking you. For a loss or time exit the Tracker also messages you once. If the trade is still
open, it messages again every 10 minutes, or every 5 on the day the trade expires. These times are the `real...` settings in `config/condor-tracker.json`.

**How often it checks.** Grok starts a schedule at most every 5 minutes, and a busy Grok can start
it late or skip it. When a trade gets close to its loss exit, one run keeps checking about every
minute, up to four times (`closeWatchChecksPerRun` in `config/condor-tracker.json`). To check about
every minute all day, set `checksPerRun` to 4. That uses far more of your plan, and is worth trying
only if the 1-minute timing test works.

To see how the checks are really running: `npm run condor-tracker -- report`. To see results by
strategy and by TA signal, with blocked trades apart: `npm run condor-tracker -- scorecard`.

### Turning on real money (your choices, 2026-12-30)

Each kind has its own switch in `config/condor.json`, and **both are on in this version**. Finish these steps
before the copy your agents run from gets it. While a kind is on, it **opens and closes by itself**, and nobody asks you first: not Grok, and not Robinhood, because
you keep Trade approvals off.

**Read this first:**

- **The code is the last check.** It allows $600 a week, one order at a time, only the exact options it
  checked, and limit prices only. It stops opening trades when something doesn't match. But it is only our
  own code. If a bot ignores its rules, nothing at Robinhood stops it, so keep only money you can afford
  to lose in the Agentic account.
- **Losses can still be the full amount,** about $265 a trade and $530 for two. Robinhood has no automatic
  stop for these trades. A late run, a fast drop, or an overnight drop can skip past the loss exit.
- Nothing here has traded real money before. The tests use made-up Robinhood answers.
- Your account may be too small. Margin accounts usually need $2,000, so Robinhood may refuse. The
  test in step 5 shows that without placing anything.

**Steps:**

1. **Delete the old 10 AM Research task and any other old task in Grok Bot** if they are still there. With Trade
   approvals off, the old system could still buy by itself.
2. Merge the Action and Tracker pull requests for real money, update the copy your agents run from,
   and tell both agents to re-read their rules files. Code refuses real trades without the Tracker part.
3. Under Settings → General → Bot → Custom rules, add these, set to **Allow automatically**. Delete any
   "Ask first" rule about orders, because "Ask first" wins. Add nothing broader.
   - `Trading Action may place one two-leg or four-leg SPY, QQQ, or IWM option limit order through the Robinhood connector, with exactly the fields that npm run real -- auto or npm run real -- approve just printed.`
   - `Trading Action may preview an option order with review_option_order, which places nothing.`
   - `Trading Action may cancel an unfilled SPY, QQQ, or IWM option order that it placed itself.`
4. Add these weekday tasks for Action, Monday to Friday:

   | Time (Eastern) | Message |
   | --- | --- |
   | Every 15 minutes from 9:52 AM to 3:52 PM | `Scheduled real check: do "The real check" in action.md. If no real trade or ticket is open, stop and send nothing.` |
   | 3:00 PM, 3:10 PM, and 3:20 PM | `Scheduled real close: do "The real check" in action.md. A real condor must close now.` |

5. Between 9:35 AM and 3:30 PM Eastern, type `test real preview` to Action. It should say Robinhood accepted both kinds.
   If it shows an alert or an error, stop there and leave real money off.
6. Let the paper trades open and close at least once with live prices, so a mistake shows up there first.
7. Check that `npm run real -- status` shows `realMoney` as true for both kinds. To turn a kind off, set its
   `realMoney` to `false` in `config/condor.json`. Do it yourself; no agent may.
8. Watch the first real trade open and close in the Robinhood app.

**Grok can still hold an order.** Its Auto Review reads your rules as plain text, not as a strict permission,
so it may show a card anyway. On a scheduled run the card expires after 30 minutes and the order isn't
placed. If you see one, press **Always allow**. Robinhood also says some trades may need your approval even
with Trade approvals off. The Tracker keeps telling you while a trade that should close is still open.

**What you can type to Action:**

| You type | What happens |
| --- | --- |
| `stop real` | No new real trades of either kind. Open ones still close by their rules |
| `resume real trades` | Starts again. Only you can do this |
| `close real SPY` | Closes that trade now |

**If it stops by itself,** Action tells you why. Look in the Robinhood app before you type `resume real trades`.

**When it still asks you:** if Robinhood raises an alert on a close, Action shows you the alert and the words
to type. To be asked every time, set `openApproval` or `closeApproval` to `"ask"` in `config/condor.json`.

To see your real trades and the room left this week: `npm run real -- status`.
