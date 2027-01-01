# Day trading agent (paper only)

Follows the chart method of the YouTube trader [FitToFlourish](https://www.youtube.com/@FitToFlourish/videos)
on IWM, SPY, QQQ, NVDA, TSLA, AAPL and AMZN from the open to the close, asks Claude about each setup,
and tracks paper calls and puts. **It cannot place a real order.** `src/robinhood.mjs` holds the only
connection to Robinhood and refuses every tool except five that read prices.

This is separate from `../trading-agent-v2`. Its swing-trade rules don't apply here, and nothing
here touches its trades.

## How a day runs

1. **Before the open** it loads past prices. From the 2-hour chart it works out the key levels and
   the trend. From daily prices it works out the day's ATR lines.
2. **Every 5 seconds** it reads every stock's price and builds its own bars. Robinhood's finished
   bars replace them when they arrive. One outside test in August 2026 found Robinhood's 5-minute bars
   about five bars late, so waiting for them would be too slow.
3. **In the last minute of each 5-minute candle**, code looks for one of his setups as if the candle
   closed at the current price. It looks once more at the close (calls shown; puts mirror them):

   | Setup | What has to happen |
   | --- | --- |
   | Opening range breakout | A strong candle is above the first 15 minutes' candle bodies |
   | Double bottom | A strong candle is above the push between two matching lows |
   | Key level break | A strong candle is above a 2-hour key level |
   | 9/20 EMA cross | The 9 crosses above the 20 and a strong candle is above the last 10 |
   | Key level hold | A candle dips to a key level and comes back up off it |
   | Gap at the open | It opens well above yesterday's close, 9 above 20, Volume RSI above 70 |

4. **Trades only follow the market.** Calls are allowed only when the market is up, puts only when it
   is down. Up means SPY and the stock being traded are both above yesterday's close and today's
   open, and the 2-hour trend isn't down. Down is the reverse. Anything else is mixed, and nothing is
   bought. A bounce on a down day isn't a call until price is back above both. On a day that falls
   while the 2-hour trend is still up, it waits. This is checked again just before buying.
5. **At least 2 reasons must agree.** The setup counts as one. The others are: 9 EMA above the 20,
   price above the 200 EMA, Volume RSI above 50, price above the upper ATR trigger, the 2-hour trend,
   price above the busiest price, and a reversal candle.
6. **There must be room.** The next key level or ATR line has to be at least twice as far away as the stop.
7. **Claude answers call, put or skip.** It is asked only when a setup passes. It can take the setup
   or skip it, not trade the other way. No answer means skip.
8. **It buys in the last 15 seconds before the candle closes**, if the setup is still there. If price has
   slipped back it keeps checking until the close, then gives up. An answer that comes after the close,
   or a setup that only appears in the final seconds, can still be bought just after it. If the candle
   closes back past the level right after the buy, the trade is sold at once.
9. **It buys 2 paper contracts, or 1 before 10:00 AM ET**, 2 strikes out of the money, or 3 when the
   second fails a check. They expire the same day when possible. IWM, SPY and QQQ have same-day
   contracts every day; NVDA, TSLA, AAPL and AMZN only on
   [Mondays, Wednesdays and Fridays](https://www.cboe.com/notices/content/?id=60869), and the exchange leaves
   out days they report earnings after the close. On other days, in the last 2 hours before the close, or
   when no same-day contract passes, it uses the next expiration. A $1 move must gain at least 20%, and at
   least 500 contracts must have traded that day. Stocks that swing more than SPY get a bigger move than
   $1, in proportion to their daily range.
10. **It sells everything** at the first of these: a 20% gain, the next level, a 5-minute candle that
   closes back past the setup's level (a wick doesn't count), the hard loss cap, or 5 minutes before the close.
11. **The hard loss cap is followed three ways**, at 20%, 30% and 50%, to help choose one. A new trade
   in the same stock waits until all three have ended.
12. **At most 3 trades are open at once**, because these stocks mostly move together.
13. **After losing $75 in a day**, on any of the three, it opens nothing new.

## Recorded, but not used yet

FitToFlourish's **anchored volume profile** shows how much volume traded at each price since a swing high
or low. Mathew chose on 2026-12-31 to record it first. Each paper trade saves the profile as it was at the buy,
and the recap compares results by three answers: was price on the right side of the busiest price, was
there little volume on the way to the next busy price, and was that next busy price too close to leave
twice as much room as the stop. It changes no trade, and Claude isn't shown it.

He picks the swing by eye. Ours is the last 2-hour high or low that price then moved at least two average
days away from. A busy price has at least half the volume of the busiest one, and a thin stretch averages
under a quarter of it. Those numbers are ours. Until Robinhood's finished bars arrive, the newest minutes are missing from it.

**How old prices are at each buy** is saved too, for the stock and the option. One number uses Robinhood's own time
for the price, the other counts from when the agent received it. The recap shows both, and compares results for stock
prices up to 5 seconds old with older ones. Mathew chose to check this before paying for a live price feed.

## What is his and what is ours

Mathew chose to trade only with the market. FitToFlourish sometimes trades against the trend. Mathew
also set the minimum at 2 agreeing reasons; FitToFlourish wants 3 to 4. The recap compares results by
number of reasons.

He teaches the setups, the closing-price stop, reward of at least twice the
risk (3 times by late 2025), the 20% gain, the contract checks and a daily loss limit. He does these
by eye, so the numbers below are ours:

- **Key levels:** prices where 2-hour candle bodies turned, or long wicks ended, on at least two visits.
- **Market up or down:** the SPY, open and yesterday's close test above.
- **2-hour trend:** up when the 9 EMA is above the 20 and price is above the 20.
- **Strong candle:** a body 1 to 2.5 times the recent average. He also skips oversized ones.
- **Matching lows:** within a quarter of a normal candle, at least 3 candles apart.
- **Gap:** at least one normal candle. It waits for the end of the first candle.
- **Buying early:** he often buys before the candle closes but gives no number of seconds. Ours are 60 to
  ask Claude and 15 to buy, in `config.json`. It sometimes buys a breakout that fails at the close.
- **Hard loss cap:** he names none. Without one, a closing-price stop can sell very late.
- **3 open trades, and the bigger move for stocks that swing more than SPY:** he gives neither.
- **$75 a day:** he suggests $50 to $75 for a $500 account.

Left out: news, Nvidia and Bitcoin checks, and adding to a trade.

**Same-day contracts are Mathew's choice.** FitToFlourish teaches next-day ones as the default and
same-day only for fast moves, though he often trades same-day himself. They swing much more, so the
20% and 30% caps will often sell before the chart stop gets a chance. Half size before 10:00 is his
advice without a number; 2 contracts and 1 are ours.

**QQQ and the four stocks are Mathew's choice.** FitToFlourish mostly trades IWM and SPY, and big tech
when there is news. The agent doesn't see news or earnings dates.

**Volume arrives late.** Live prices carry no volume, so Volume RSI and the busiest price use
Robinhood's finished bars. They are ignored once they are more than 30 minutes behind.

## Setup

Needs Node 22.9 or newer.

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

**Settings** are in `config.json`: stocks, take profit, loss caps, the daily loss limit,
trading hours, contract checks, the reasons needed for a setup, and the daily limit on questions to Claude (40).

## Where it can run

- **Your Mac:** keep it awake from 9:30 AM to 4:00 PM ET, for example with `caffeinate -i npm start`.
- **Grok Bot's cloud computer** (Mathew's choice, 2026-12-31): it freezes programs when no bot is
  working, so a bot waits on `npm run shift` all day to keep it awake. Run the awake test there before
  trusting it. Steps are in [grok-bot/SETUP.md](grok-bot/SETUP.md), the bot's rules in
  [grok-bot/rules.md](grok-bot/rules.md).
- **A small always-on server:** the same commands work. Set `DAY_TRADING_HOME` for the sign-in folder
  and `DAY_TRADING_DATA` for the results folder. Use the `api` provider there.

If it stops or freezes, it picks up its open paper trades on restart. It marks any exit made right
after a pause, and it looks for no new setups until every missing minute is filled in. A trade that
never got a closing price is listed without a result. A day's recap also says whether prices were
watched the whole time, or which minutes were missed.

## Reading the results

Paper results flatter real trading: real orders can miss the target or fill worse than the bid, and
fees aren't counted. The three caps are compared on the same entries, but a real 20% cap would also
free you sooner for the next trade. A few days of trades is too little to choose a cap, or to say
whether the method works. He shows no win rate, and this version has not been tested on past prices.

Trades from before these rules are left out of the recap.

`data/` holds the results and a log of every setup, answer and trade. It is not committed.
