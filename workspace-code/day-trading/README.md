# Day trading agent (paper only)

Watches SPY and QQQ from the open to the close, asks Claude about each chart setup, and tracks
paper calls and puts. **It cannot place a real order.** `src/robinhood.mjs` holds the only
connection to Robinhood and refuses every tool except five that read prices.

This is separate from `../trading-agent-v2`. Its swing-trade rules don't apply here, and nothing
here touches its trades.

## How a day runs

1. **Before the open** it loads past prices: 2-hour bars for support and resistance, and 1 and
   5-minute bars for the averages.
2. **Every 5 seconds** it reads the SPY and QQQ prices and builds its own 1 and 5-minute bars.
   Robinhood's finished bars replace them when they arrive. One outside test in August 2026 found
   Robinhood's 5-minute bars about five bars late, so waiting for them would be too slow.
3. **When a 1 or 5-minute bar closes**, code looks for a setup. RSI must be turning the same way,
   and the other reasons must add up to 3 points:

   | Reason | Points |
   | --- | --- |
   | 9 EMA crosses the 20 EMA | 2 |
   | Price breaks or bounces off a 2-hour support or resistance level | 2 |
   | Price breaks out of the last 20 bars' range | 2 |
   | Price breaks out of the first 15 minutes' range | 2 |
   | Price bounces off the 9, 20, 50 or 200 EMA | 1 |
   | Engulfing, hammer or shooting star candle | 1 |

4. **Claude answers call, put or skip.** It is asked only when a setup is found. No answer means skip.
5. **A call or put opens one paper contract**: the strike nearest the price, in the first expiration
   after today. It buys at the ask and sells at the bid.
6. **Each trade is followed three ways**, with a 10%, 15% and 20% stop. All three take profit at 20%.
   A new trade in the same stock waits until all three have ended.
7. **Five minutes before the close** anything still open is sold, and the day's recap prints.

## Setup

Needs Node 22 or newer.

```sh
npm install
npm run login    # opens Robinhood's own sign-in page; you sign in there
npm run check    # tests both connections and shows how old the prices are
npm start        # start before 9:30 AM ET; stops by itself after the close
npm run recap    # every day so far; add "-- today" for one day
```

**Robinhood.** The sign-in is saved in `~/.config/sabubot/day-trading/robinhood.json`, readable only
by your user. Robinhood has no read-only sign-in, so that file could be used to trade by
other software. Don't copy it anywhere you don't trust. To end it, delete the file and disconnect the agent
in Robinhood.

**Claude.** The default uses the `claude` command and its own sign-in (run `claude`, then `/login`).
To use the Claude API instead, set `"provider": "api"` in `config.json`, then
`ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`.
API use is billed separately. Claude Opus 5.6 keeps API data for 30 days. If its safety check
declines a request, the API may answer with another Claude model.

**Settings** are in `config.json`: stocks, take profit, stops, trading hours, the points needed for
a setup, and the daily limit on questions to Claude (40).

## Where it can run

- **Your Mac:** keep it awake from 9:30 AM to 4:00 PM ET, for example with `caffeinate -i npm start`.
- **Grok Bot's cloud computer:** not suitable yet. [xAI says](https://docs.grok.com/grok-bot/security)
  idle computers hibernate, and [one developer reports](https://github.com/realTaki/bot-keepalive)
  that this freezes background programs after about 5 minutes. A frozen program misses its stop.
- **A small always-on server:** the same commands work. Set `DAY_TRADING_HOME` for the sign-in folder
  and `DAY_TRADING_DATA` for the results folder. Use the `api` provider there.

If it stops or freezes, it picks up its open paper trades on restart. It marks any exit made right
after a pause, and it looks for no new setups until every missing minute is filled in. A trade that
never got a closing price is listed without a result.

## Reading the results

Paper results flatter real trading: real orders can miss the target or fill worse than the bid, and
fees aren't counted. The three stops are compared on the same entries, but a real 10% stop would also
free you sooner for the next trade. A few days of trades is too little to choose a stop.

`data/` holds the results and a log of every setup, answer and trade. It is not committed.
