/**
 * The trading day, one step at a time. `tick(now)` does everything that is due at that moment, so
 * the same code runs live, after a restart, and in the simulated day in the tests.
 */
import { MINUTE, OPEN_MINUTE, clockText, easternClock, session } from './clock.mjs';
import { MinuteBars, aggregate, endOf, finished } from './bars.mjs';
import { atrLines } from './indicators.mjs';
import { findLevels } from './levels.mjs';
import { findSetup, marketDirection, nextTarget, readChart, readTrend, roomProblem } from './setups.mjs';
import { describe } from './judge.mjs';
import { entryProblem, isClosed, openTrade, updateTrade, watchCandle, watchLevel, worstLoss } from './paper.mjs';
import { readProfile } from './profile.mjs';
import { SignInNeeded } from './robinhood.mjs';
import { newWatch, sawPrices } from './watch.mjs';

const DAY = 86_400_000;
const ANSWER_TOO_OLD = 90_000;
const TEN = 10 * 60; // 10:00 AM Eastern, in minutes since midnight
const FROZEN_AFTER = 90_000;
const CLOSE_GRACE = 5; // minutes after the close to keep looking for a last option price

export class Agent {
  #waiting = []; // Claude's answers, kept until the moment to buy or skip
  #asking = new Set(); // symbols with a question out
  #market = null; // prices loaded for today
  #watch = null; // how much of today had live prices
  #lastMinute = null;
  #lastTick = null;
  #said = new Map();

  constructor({ feed, judge, store, config, say = () => {}, notify = () => {}, clock = Date.now }) {
    Object.assign(this, { feed, judge, store, config, say, notify, clock });
    this.state = null;
    if (!config.symbols.includes(config.marketSymbol)) throw new Error(`symbols in config.json must include ${config.marketSymbol}, the market`);
  }

  /** Returns 'waiting', 'running' or 'done' for the day. */
  async tick(now) {
    const day = session(now);
    await this.#startDay(day, now);
    const holding = this.state.trades.length > 0;
    if (day.phase === 'closed') return 'done';
    if (day.phase === 'after' && !(holding && day.untilClose > -CLOSE_GRACE)) {
      if (holding) await this.#giveUpOnOpenTrades(now, 'no option price before the close');
      return 'done';
    }
    // Right after a start, how long prices went unwatched is unknown, so it counts as a pause.
    const paused = this.#lastTick === null || now - this.#lastTick > FROZEN_AFTER;
    if (day.phase === 'open' && paused && this.#lastTick !== null) {
      await this.#event(now, 'frozen', `Nothing ran for ${Math.round((now - this.#lastTick) / 1000)} seconds`);
    }
    this.#lastTick = now;
    // Exits come before anything else that could be slow or fail.
    if (day.phase !== 'before') await this.#watchTrades(day, now, paused);
    if (day.phase === 'after') return 'running';
    if (!this.#market) await this.#loadHistory(day, now);
    if (day.phase === 'before') return 'waiting';
    await this.#readQuotes(now);
    const { polling, symbols } = this.config;
    const needed = symbols.filter(symbol => symbol === this.config.marketSymbol || this.state.trades.some(trade => trade.symbol === symbol));
    if (needed.every(symbol => now - (this.#market.get(symbol).at ?? 0) <= polling.staleQuoteSeconds * 1000)) sawPrices(this.#watch, now);
    await this.#handleAnswers(day, now);
    const minute = Math.floor(now / MINUTE);
    if (minute !== this.#lastMinute) {
      this.#lastMinute = minute;
      await this.store.saveWatch(this.#watch);
      await this.#refreshBars(day, now);
      for (const symbol of this.config.symbols) await this.#checkCharts(symbol, day, now);
    } else {
      for (const symbol of this.config.symbols) await this.#lookForSetup(symbol, day, now);
    }
    return 'running';
  }

  /** Lets a question that is still out finish. Used when stopping and in tests. */
  async settle() {
    while (this.#asking.size) await new Promise(resolve => { setTimeout(resolve, 5); });
  }

  async #event(now, kind, text, extra = {}) {
    this.say(`${clockText(now)}  ${text}`);
    await this.store.addEvent(easternClock(now).date, { at: now, kind, text, ...extra });
  }

  /** Reports a repeating problem once every 10 minutes instead of every few seconds. */
  async #problem(now, key, text) {
    if (now - (this.#said.get(key) ?? -Infinity) < 10 * MINUTE) return;
    this.#said.set(key, now);
    await this.#event(now, 'problem', text);
  }

  async #startDay(day, now) {
    if (this.#watch?.date !== day.date) this.#watch = (await this.store.loadWatch(day.date)) ?? newWatch(day.date);
    if (!this.state) this.state = (await this.store.loadState()) ?? { date: day.date, trades: [], asked: {}, calls: 0, count: 0 };
    if (this.state.date === day.date) return;
    await this.#giveUpOnOpenTrades(now, `the agent wasn't running at the close on ${this.state.date}`);
    this.state = { date: day.date, trades: [], asked: {}, calls: 0, count: 0 };
    this.#market = null;
    await this.store.saveState(this.state);
  }

  /** A trade nobody priced has no honest result, so it is recorded without one. */
  async #giveUpOnOpenTrades(now, why) {
    for (const trade of this.state.trades) {
      for (const exit of trade.exits.filter(item => !item.closed)) {
        await this.store.addResult({
          tradeId: trade.id, symbol: trade.symbol, type: trade.contract.type, strike: trade.contract.strike,
          expiration: trade.contract.expiration, cap: exit.cap, entry: trade.entry, exit: null, why,
          percent: null, dollars: null, openedAt: trade.openedAt, closedAt: now, setup: trade.setup, priceAge: trade.priceAge
        });
      }
      await this.#event(now, 'no price', `${trade.symbol} ${trade.contract.type} has no final result: ${why}`);
    }
    this.state.trades = [];
    await this.store.saveState(this.state);
  }

  async #loadHistory(day, now) {
    const { symbols } = this.config;
    const half = await this.feed.bars(symbols, '30minute', now - 120 * DAY, now);
    const five = await this.feed.bars(symbols, '5minute', now - 14 * DAY, now);
    const one = await this.feed.bars(symbols, 'minute', now - 5 * DAY, now);
    const before = bars => (bars ?? []).filter(bar => easternClock(bar.t).date < day.date);
    const market = new Map();
    for (const symbol of symbols) {
      const past = { 5: before(five.get(symbol)), 30: before(half.get(symbol)), 120: aggregate(before(half.get(symbol)), 120) };
      const lines = atrLines(aggregate(before(half.get(symbol)), 390));
      if (past[5].length < 200 || past[120].length < 200 || !lines) {
        throw new Error(`Robinhood sent too little ${symbol} history for the 200 EMA (${past[5].length} and ${past[120].length} bars)`);
      }
      const today = new MinuteBars();
      today.addOfficial((one.get(symbol) ?? []).filter(bar => easternClock(bar.t).date === day.date));
      market.set(symbol, { past, lines, today, price: null, at: null, fetchedAt: null });
    }
    this.#market = market;
    await this.#event(now, 'ready', `Loaded price history for ${symbols.join(' and ')}`);
  }

  async #readQuotes(now) {
    let quotes;
    try {
      quotes = await this.feed.quotes(this.config.symbols);
    } catch (error) {
      if (error instanceof SignInNeeded) throw error;
      await this.#problem(now, 'quotes', `Couldn't read stock prices: ${error.message}`);
      return;
    }
    const fetchedAt = this.clock();
    for (const { symbol, price, at } of quotes) {
      const stock = this.#market.get(symbol);
      if (!stock) continue;
      if (now - at > this.config.polling.staleQuoteSeconds * 1000) {
        await this.#problem(now, `stale ${symbol}`, `${symbol}'s last price is ${Math.round((now - at) / 1000)} seconds old`);
        continue;
      }
      stock.price = price;
      stock.at = at;
      stock.fetchedAt = fetchedAt;
      stock.today.addQuote(price, at);
      for (const trade of this.state.trades) if (trade.symbol === symbol) watchLevel(trade, price);
    }
  }

  async #refreshBars(day, now) {
    try {
      const recent = await this.feed.bars(this.config.symbols, 'minute', now - 60 * MINUTE, now);
      for (const [symbol, bars] of recent) {
        this.#market.get(symbol)?.today.addOfficial(finished(bars, 1, now).filter(bar => easternClock(bar.t).date === day.date));
      }
    } catch (error) {
      if (error instanceof SignInNeeded) throw error;
      await this.#problem(now, 'bars', `Couldn't refresh price bars: ${error.message}`);
    }
  }

  /** The chart stop: a 5-minute candle that closes back past the trade's level. */
  async #checkChartStop(symbol, minutes, now) {
    const open = this.state.trades.filter(trade => trade.symbol === symbol);
    const bar = finished(aggregate(minutes, 5), 5, now).at(-1);
    if (!open.length || !bar) return;
    const end = endOf(bar.t, 5);
    if (minutes.findLast(minute => minute.t < end).t !== end - MINUTE) return; // its close isn't known yet
    for (const trade of open) watchCandle(trade, bar, end);
    await this.store.saveState(this.state);
  }

  async #checkCharts(symbol, day, now) {
    const { today } = this.#market.get(symbol);
    await this.#checkChartStop(symbol, today.closed(day.date, now), now);
    const missing = today.missing(day.date, now);
    if (missing > 0) await this.#problem(now, `missing ${symbol}`, `${symbol} has ${missing} minutes without a price today, so no new setups until Robinhood fills them in`);
    await this.#lookForSetup(symbol, day, now, day.sinceOpen % 5 === 0);
  }

  /** The 5-minute bars up to the candle that ends at `candleEnd`, which may still be forming; null when it isn't there. */
  #barsTo(symbol, day, now, candleEnd) {
    const { past, today } = this.#market.get(symbol);
    const minutes = today.soFar(day.date, now).filter(bar => bar.t < candleEnd);
    const bars = [...past[5], ...aggregate(minutes, 5)];
    return minutes.length && endOf(bars.at(-1).t, 5) === candleEnd ? bars : null;
  }

  #twoHour(symbol, day, now) {
    const { past, today } = this.#market.get(symbol);
    return finished([...past[120], ...aggregate(today.closed(day.date, now), 120)], 120, now);
  }

  /** The anchored volume profile to save with a trade. It is only a record, so a failure here never stops the trade. */
  async #profile(symbol, setup, price, day, now) {
    const { past, today, lines } = this.#market.get(symbol);
    try {
      return readProfile({ twoHour: this.#twoHour(symbol, day, now), bars: [...past[30], ...today.closed(day.date, now)], dayMove: lines.atr,
        direction: setup.move, price, stopAt: setup.stopAt, minRewardToRisk: this.config.entries.minRewardToRisk });
    } catch (error) {
      await this.#problem(now, 'profile', `Couldn't record ${symbol}'s volume profile: ${error.message}`);
      return null;
    }
  }

  /**
   * Looks at the 5-minute candle that is about to close, all through its last minute, and once more
   * when it has just closed, for setups that only showed up in the final seconds.
   */
  async #lookForSetup(symbol, day, now, closed = false) {
    const { entries, setups, claude } = this.config;
    const minute = Math.floor(now / MINUTE) * MINUTE;
    if (closed !== (day.sinceOpen % 5 === 0)) return;
    const candleEnd = closed ? minute : minute + (5 - day.sinceOpen % 5) * MINUTE;
    if (candleEnd - now > entries.askSecondsBeforeClose * 1000) return;
    const left = Math.round((candleEnd - minute) / MINUTE);
    if (day.sinceOpen + left < entries.startMinutesAfterOpen || day.untilClose - left <= entries.stopMinutesBeforeClose) return;
    if (this.#asking.has(symbol) || this.#waiting.some(({ question }) => question.symbol === symbol)) return;
    if (this.state.trades.some(trade => trade.symbol === symbol)) return;
    // These stocks mostly move together, so trades at once are limited. Open questions hold a place.
    if (this.state.trades.length + this.#asking.size + this.#waiting.length >= this.config.maxOpenTrades) return;
    const stock = this.#market.get(symbol);
    if (stock.today.missing(day.date, now) > 0) return;
    if (stock.price === null || now - stock.at > this.config.polling.staleQuoteSeconds * 1000) return;
    const bars = this.#barsTo(symbol, day, now, candleEnd);
    if (!bars) return;

    const twoHour = this.#twoHour(symbol, day, now);
    const levels = findLevels(twoHour);
    const trend = readTrend(twoHour);
    const chart = readChart(bars, { levels, lines: stock.lines, trend });
    const market = this.#marketFor(symbol, trend, day, now);
    const setup = findSetup(chart, market, setups);
    if (!setup) {
      if (!closed) return;
      for (const move of ['up', 'down']) {
        const against = findSetup(chart, move, setups);
        if (against) await this.#event(now, 'pass', `${symbol} ${against.direction} setup (${against.name}) passed over: the market is ${market}`);
      }
      return;
    }
    const target = nextTarget(setup.move, stock.price, levels, stock.lines);
    const key = `${symbol} ${setup.direction}`;
    if (now - (this.state.asked[key] ?? -Infinity) < setups.cooldownMinutes * MINUTE) return;
    const room = roomProblem({ direction: setup.move, price: stock.price, stopAt: setup.stopAt, target, minRewardToRisk: entries.minRewardToRisk });
    if (room) {
      if (closed) await this.#event(now, 'pass', `${symbol} ${setup.direction} setup (${setup.name}) passed over: ${room}`);
      return;
    }
    if (await this.#doneForToday(day, now)) return;
    if (this.state.calls >= claude.maxCallsPerDay) {
      await this.#problem(now, 'limit', `Reached today's limit of ${claude.maxCallsPerDay} questions to Claude`);
      return;
    }
    this.state.asked[key] = now;
    this.state.calls += 1;
    await this.store.saveState(this.state);
    await this.#event(now, 'setup', `${symbol} ${setup.direction} setup (${setup.name}) at ${stock.price}, ${setup.score} reasons: ${setup.reasons.join('; ')}`);
    this.#ask({ symbol, now, price: stock.price, setup, target, levels, lines: stock.lines, trend, chart, bars: bars.slice(-40), untilClose: day.untilClose, candleEnd });
  }

  /** The market's direction right now for a trade in `symbol`; 'mixed' when a price is missing. */
  #marketFor(symbol, trend, day, now) {
    const days = [...new Set([this.config.marketSymbol, symbol])].map(name => {
      const { price, at, today, lines } = this.#market.get(name);
      const fresh = price !== null && now - at <= this.config.polling.staleQuoteSeconds * 1000;
      const [first] = today.closed(day.date, now);
      const opened = first && easternClock(first.t).minutes === OPEN_MINUTE;
      return fresh && opened ? { price, open: first.o, close: lines.close } : null;
    });
    return days.includes(null) ? 'mixed' : marketDirection(days, trend);
  }

  /** His daily loss limit: once any cap version has lost this much today, no new trades. */
  async #doneForToday(day, now) {
    const today = (await this.store.results()).filter(result => easternClock(result.openedAt).date === day.date);
    const loss = worstLoss(today);
    if (loss < this.config.dailyLossLimit) return false;
    await this.#problem(now, 'loss limit', `Down $${loss.toFixed(2)} today, past the $${this.config.dailyLossLimit} daily limit, so no new trades`);
    return true;
  }

  /** Asks in the background, so exits keep being watched while Claude thinks. */
  #ask(question) {
    this.#asking.add(question.symbol);
    (async () => {
      const { contract, quote } = await this.#pickOption(question.symbol, question.setup.direction, question.price, question.untilClose, question.now);
      return this.judge(describe({ ...question, option: { expires: contract.expiration, bid: quote.bid, ask: quote.ask,
        moveForTarget: quote.ask * this.config.takeProfit / Math.abs(quote.delta) } }));
    })().then(answer => ({ answer }), error => ({ error })).then(result => {
      this.#waiting.push({ question, ...result });
      this.#asking.delete(question.symbol);
    });
  }

  /**
   * The first contract 2 or 3 strikes out of the money that passes his checks. Same-day ones come
   * first; the next expiration is used in the last 2 hours, or when no same-day one passes.
   */
  async #pickOption(symbol, type, price, untilClose, now) {
    const { contracts, polling } = this.config;
    // His test is a $1 move. Stocks that swing more than SPY get a move that is as common for them.
    const dollar = Math.max(1, this.#market.get(symbol).lines.atr / this.#market.get(this.config.marketSymbol).lines.atr);
    const problems = [];
    let tried = null;
    for (const daysOut of untilClose > contracts.sameDayUntilMinutesBeforeClose ? [0, 1] : [1]) {
      const list = await this.feed.contracts(symbol, type, price, daysOut, now);
      if (list[0] && list[0].expiration === tried) break; // nothing expires today, so this is the same list
      tried = list[0]?.expiration;
      const picks = contracts.strikesOut.map(out => list[out - 1]).filter(Boolean);
      if (!picks.length) {
        problems.push('no strike far enough out');
        continue;
      }
      const quotes = await this.feed.optionQuotes(picks.map(pick => pick.id));
      const fetchedAt = this.clock();
      for (const contract of picks) {
        const quote = quotes.get(contract.id);
        const problem = entryProblem(quote, { now, staleSeconds: polling.staleOptionSeconds, ...contracts, dollar });
        if (!problem) return { contract, quote, fetchedAt };
        problems.push(`$${contract.strike} ${type} expiring ${contract.expiration}: ${problem}`);
      }
    }
    throw new Error(problems.join('; '));
  }

  async #handleAnswers(day, now) {
    for (const item of this.#waiting.splice(0)) {
      const { question, answer, error } = item;
      const { symbol, setup, candleEnd } = question;
      const nearClose = now >= candleEnd - this.config.entries.buySecondsBeforeClose * 1000;
      const current = nearClose && answer?.decision === setup.direction ? this.#stillThere(question, day, now) : null;
      if (error) {
        await this.#event(now, 'skip', `${symbol}: skipped, ${error.message}`);
      } else if (answer.decision === 'skip') {
        await this.#event(now, 'skip', `${symbol}: Claude says skip. ${answer.reason}`);
      } else if (answer.decision !== setup.direction) {
        await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision} on a ${setup.direction} setup, so no trade`);
      } else if (now - question.now > ANSWER_TOO_OLD) {
        await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but the answer came too late`);
      } else if (day.untilClose <= this.config.entries.stopMinutesBeforeClose) {
        await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but it's too close to the end of the day`);
      } else if (!nearClose) {
        this.#waiting.push(item);
      } else if (!current) {
        // Before the close the candle can still come back, so it keeps its chance until then.
        if (now < candleEnd) this.#waiting.push(item);
        else await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but the candle didn't finish as a ${setup.name}`);
      } else if (!await this.#doneForToday(day, now)) {
        try {
          await this.#enter({ ...question, setup: current }, answer, day, now);
        } catch (problem) {
          if (problem instanceof SignInNeeded) throw problem;
          await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but no trade: ${problem.message}`);
        }
      }
    }
  }

  /** The setup as its candle shows it now, or null when the candle has moved back. */
  #stillThere({ symbol, setup, levels, lines, trend, candleEnd }, day, now) {
    const bars = this.#barsTo(symbol, day, now, candleEnd);
    if (!bars) return null;
    const chart = readChart(bars, { levels, lines, trend });
    const found = findSetup(chart, setup.move, this.config.setups);
    const same = chart.sides[setup.move].setups.find(({ name }) => name === setup.name);
    return found && same ? { ...found, name: same.name, stopAt: same.stopAt } : null;
  }

  async #enter({ symbol, setup, target, trend, candleEnd }, answer, day, now) {
    const { entries, polling, contracts, lossCaps, takeProfit } = this.config;
    const { price, at, fetchedAt } = this.#market.get(symbol);
    if (now - at > polling.staleQuoteSeconds * 1000) throw new Error('the stock price is too old');
    const market = this.#marketFor(symbol, trend, day, now);
    if (market !== setup.move) throw new Error(`the market is now ${market}`);
    // Price moved while Claude was thinking, so the room is measured again.
    const room = roomProblem({ direction: setup.move, price, stopAt: setup.stopAt, target, minRewardToRisk: entries.minRewardToRisk });
    if (room) throw new Error(room);
    const { contract, quote, fetchedAt: optionFetchedAt } = await this.#pickOption(symbol, setup.direction, price, day.untilClose, now);
    // The real clock, not `now`: reading prices and contracts takes seconds of its own.
    const bought = this.clock();
    const seconds = since => Number(((bought - since) / 1000).toFixed(1));
    const priceAge = { stock: seconds(at), stockFetched: seconds(fetchedAt), option: seconds(quote.at), optionFetched: seconds(optionFetchedAt) };
    const size = day.minutes < TEN ? contracts.perTradeBeforeTen : contracts.perTrade;
    const profile = await this.#profile(symbol, setup, price, day, now);
    this.state.count += 1;
    const trade = openTrade({ id: `${this.state.date}-${this.state.count}`, symbol, contract, quote, size, lossCaps, takeProfit, now, nextLevel: target, priceAge,
      setup: { name: setup.name, score: setup.score, direction: setup.direction, stopAt: setup.stopAt, reasons: setup.reasons, profile }, reason: answer.reason });
    this.state.trades.push(trade);
    await this.store.saveState(this.state);
    const left = Math.ceil((candleEnd - now) / 1000);
    const text = `Paper buy${left > 0 ? `, ${left} seconds before the candle closes` : ''}: ${size} ${symbol} $${contract.strike} ${contract.type}, expires ${contract.expiration}, at $${trade.entry.toFixed(2)}. Target $${trade.target.toFixed(2)}${target === null ? '' : ` or ${symbol} at ${target.toFixed(2)}`}. Out if a 5-minute candle closes back past ${setup.stopAt.toFixed(2)}`;
    await this.#event(now, 'buy', `${text}. ${answer.reason}`, { trade: trade.id, priceAge });
    this.notify(text);
  }

  async #watchTrades(day, now, late) {
    const { trades } = this.state;
    if (!trades.length) return;
    let quotes;
    try {
      quotes = await this.feed.optionQuotes(trades.map(trade => trade.contract.id));
    } catch (error) {
      if (error instanceof SignInNeeded) throw error;
      await this.#problem(now, 'options', `Couldn't read option prices: ${error.message}`);
      return;
    }
    const endOfDay = day.untilClose <= this.config.entries.exitMinutesBeforeClose;
    let changed = false;
    for (const trade of trades) {
      const quote = quotes.get(trade.contract.id);
      if (!quote || now - quote.at > this.config.polling.staleOptionSeconds * 1000 || !(quote.bid > 0)) {
        await this.#problem(now, `option ${trade.id}`, `No fresh price for the ${trade.symbol} ${trade.contract.type}`);
        continue;
      }
      for (const result of updateTrade(trade, quote, { now, endOfDay, late })) {
        changed = true;
        await this.store.addResult(result);
        const text = `Paper sell: ${trade.symbol} ${trade.contract.type}, ${Math.round(result.cap * 100)}% cap version, at $${result.exit.toFixed(2)} (${result.percent > 0 ? '+' : ''}${result.percent}%, ${result.why})`;
        await this.#event(now, 'sell', text, { trade: trade.id });
        this.notify(text);
      }
    }
    if (changed) {
      this.state.trades = trades.filter(trade => !isClosed(trade));
      await this.store.saveState(this.state);
    }
  }
}
