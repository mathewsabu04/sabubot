/**
 * The trading day, one step at a time. `tick(now)` does everything that is due at that moment, so
 * the same code runs live, after a restart, and in the simulated day in the tests.
 */
import { MINUTE, clockText, easternClock, session } from './clock.mjs';
import { MinuteBars, aggregate, finished } from './bars.mjs';
import { findLevels } from './levels.mjs';
import { findSetup, readChart } from './setups.mjs';
import { describe } from './judge.mjs';
import { entryProblem, isClosed, openTrade, updateTrade } from './paper.mjs';
import { SignInNeeded } from './robinhood.mjs';

const DAY = 86_400_000;
const ANSWER_TOO_OLD = 90_000;
const FROZEN_AFTER = 90_000;
const CLOSE_GRACE = 5; // minutes after the close to keep looking for a last option price

export class Agent {
  #waiting = []; // finished Claude answers, handled on the next tick
  #asking = new Set(); // symbols with a question out
  #market = null; // prices loaded for today
  #lastMinute = null;
  #lastTick = null;
  #said = new Map();

  constructor({ feed, judge, store, config, say = () => {}, notify = () => {} }) {
    Object.assign(this, { feed, judge, store, config, say, notify });
    this.state = null;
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
    await this.#handleAnswers(day, now);
    const minute = Math.floor(now / MINUTE);
    if (minute !== this.#lastMinute) {
      this.#lastMinute = minute;
      await this.#refreshBars(day, now);
      for (const symbol of this.config.symbols) await this.#checkCharts(symbol, day, now);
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
          expiration: trade.contract.expiration, stop: exit.stop, entry: trade.entry, exit: null, why,
          percent: null, dollars: null, openedAt: trade.openedAt, closedAt: now, setup: trade.setup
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
      const past = { 1: before(one.get(symbol)), 5: before(five.get(symbol)), 120: aggregate(before(half.get(symbol)), 120) };
      if (past[1].length < 200 || past[5].length < 200 || past[120].length < 200) {
        throw new Error(`Robinhood sent too little ${symbol} history for the 200 EMA (${past[1].length}, ${past[5].length} and ${past[120].length} bars)`);
      }
      const today = new MinuteBars();
      today.addOfficial((one.get(symbol) ?? []).filter(bar => easternClock(bar.t).date === day.date));
      market.set(symbol, { past, today, price: null, at: null });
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
    for (const { symbol, price, at } of quotes) {
      const stock = this.#market.get(symbol);
      if (!stock) continue;
      if (now - at > this.config.polling.staleQuoteSeconds * 1000) {
        await this.#problem(now, `stale ${symbol}`, `${symbol}'s last price is ${Math.round((now - at) / 1000)} seconds old`);
        continue;
      }
      stock.price = price;
      stock.at = at;
      stock.today.addQuote(price, at);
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

  async #checkCharts(symbol, day, now) {
    const { entries, setups, claude } = this.config;
    const stock = this.#market.get(symbol);
    const missing = stock.today.missing(day.date, now);
    if (missing > 0) {
      await this.#problem(now, `missing ${symbol}`, `${symbol} has ${missing} minutes without a price today, so no new setups until Robinhood fills them in`);
      return;
    }
    const minutes = stock.today.closed(day.date, now);
    const twoHour = finished([...stock.past[120], ...aggregate(minutes, 120)], 120, now);
    const levels = findLevels(twoHour);
    const all = [1, 5].map(interval => {
      const bars = [...stock.past[interval], ...finished(aggregate(minutes, interval), interval, now)];
      return { ...readChart(bars, interval, levels), bars };
    });
    if (day.sinceOpen < entries.startMinutesAfterOpen || day.untilClose <= entries.stopMinutesBeforeClose) return;
    if (this.#asking.has(symbol) || this.state.trades.some(trade => trade.symbol === symbol)) return;

    // A chart is only checked at the moment one of its bars closes.
    const setup = all.filter(chart => setups.intervals.includes(chart.interval) && day.sinceOpen % chart.interval === 0)
      .map(chart => ({ interval: chart.interval, ...findSetup(chart, setups.minScore) }))
      .filter(found => found.direction)
      .sort((a, b) => b.score - a.score || b.interval - a.interval)[0];
    if (!setup) return;
    const key = `${symbol} ${setup.direction}`;
    if (now - (this.state.asked[key] ?? -Infinity) < setups.cooldownMinutes * MINUTE) return;
    if (this.state.calls >= claude.maxCallsPerDay) {
      await this.#problem(now, 'limit', `Reached today's limit of ${claude.maxCallsPerDay} questions to Claude`);
      return;
    }
    this.state.asked[key] = now;
    this.state.calls += 1;
    await this.store.saveState(this.state);
    await this.#event(now, 'setup', `${symbol} ${setup.direction} setup on the ${setup.interval}-minute chart at ${stock.price}: ${setup.reasons.join('; ')}`);
    this.#ask({ symbol, now, price: stock.price, setup, levels, untilClose: day.untilClose,
      trend: readChart(twoHour, 120, []), charts: all.map(chart => ({ ...chart, bars: chart.bars.slice(chart.interval === 1 ? -30 : -40) })) });
  }

  /** Asks in the background, so exits keep being watched while Claude thinks. */
  #ask(question) {
    this.#asking.add(question.symbol);
    (async () => {
      const option = await this.#optionFor(question).catch(() => null);
      return this.judge(describe({ ...question, option }));
    })().then(answer => ({ answer }), error => ({ error })).then(result => {
      this.#waiting.push({ question, ...result });
      this.#asking.delete(question.symbol);
    });
  }

  async #optionFor({ symbol, setup, price, now }) {
    const contract = await this.feed.contract(symbol, setup.direction, price, this.config.entries.minDaysToExpiration, now);
    const quote = (await this.feed.optionQuotes([contract.id])).get(contract.id);
    if (!quote) return null;
    return { bid: quote.bid, ask: quote.ask,
      moveForTarget: quote.delta ? quote.ask * this.config.takeProfit / Math.abs(quote.delta) : null };
  }

  async #handleAnswers(day, now) {
    for (const { question, answer, error } of this.#waiting.splice(0)) {
      const { symbol, setup } = question;
      if (error) {
        await this.#event(now, 'skip', `${symbol}: skipped, no answer from Claude (${error.message})`);
      } else if (answer.decision === 'skip') {
        await this.#event(now, 'skip', `${symbol}: Claude says skip. ${answer.reason}`);
      } else if (now - question.now > ANSWER_TOO_OLD) {
        await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but the answer came too late`);
      } else if (day.untilClose <= this.config.entries.stopMinutesBeforeClose) {
        await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but it's too close to the end of the day`);
      } else {
        try {
          await this.#enter(symbol, answer, setup, now);
        } catch (problem) {
          if (problem instanceof SignInNeeded) throw problem;
          await this.#event(now, 'skip', `${symbol}: Claude said ${answer.decision}, but the option couldn't be priced (${problem.message})`);
        }
      }
    }
  }

  async #enter(symbol, answer, setup, now) {
    const { entries, polling, stops, takeProfit } = this.config;
    const { price, at } = this.#market.get(symbol);
    if (now - at > polling.staleQuoteSeconds * 1000) throw new Error('the stock price is too old');
    const contract = await this.feed.contract(symbol, answer.decision, price, entries.minDaysToExpiration, now);
    const quote = (await this.feed.optionQuotes([contract.id])).get(contract.id);
    const problem = entryProblem(quote, { now, staleSeconds: polling.staleOptionSeconds, maxSpreadPercent: entries.maxSpreadPercent });
    if (problem) throw new Error(problem);
    this.state.count += 1;
    const trade = openTrade({ id: `${this.state.date}-${this.state.count}`, symbol, contract, quote, stops, takeProfit, now,
      setup: { direction: setup.direction, interval: setup.interval, reasons: setup.reasons }, reason: answer.reason });
    this.state.trades.push(trade);
    await this.store.saveState(this.state);
    const text = `Paper buy: ${symbol} $${contract.strike} ${contract.type}, expires ${contract.expiration}, at $${trade.entry.toFixed(2)}. Target $${trade.target.toFixed(2)}`;
    await this.#event(now, 'buy', `${text}. ${answer.reason}`, { trade: trade.id });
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
        const text = `Paper sell: ${trade.symbol} ${trade.contract.type}, ${Math.round(result.stop * 100)}% stop version, at $${result.exit.toFixed(2)} (${result.percent > 0 ? '+' : ''}${result.percent}%, ${result.why})`;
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
