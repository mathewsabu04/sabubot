/** A made-up market: a repeatable random price path that all stocks share, late finished bars, and simple option prices. */
import { MINUTE, OPEN_MINUTE, closeMinute, easternClock, isSession } from '../../src/clock.mjs';

export const at = (date, clock) => {
  const guess = Date.parse(`${date}T${clock}:00Z`);
  const [h, m] = clock.split(':').map(Number);
  for (const hours of [4, 5]) {
    const ms = guess + hours * 3_600_000;
    const got = easternClock(ms);
    if (got.date === date && got.minutes === h * 60 + m) return ms;
  }
  throw new Error('bad time');
};

function randomizer(seed) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
}

export class FakeFeed {
  constructor({ symbols, date, lagMinutes = 25, seed = 12, shape = null }) {
    Object.assign(this, { symbols, date, lagMinutes, now: 0, calls: [], failing: new Set(), shape });
    this.minutes = new Map(symbols.map((symbol, i) => [symbol, this.#path(seed, 600 + i * 50)]));
  }

  #path(seed, start) {
    const random = randomizer(seed);
    const bars = [];
    let price = start;
    let drift = 0;
    for (let day = Date.parse(`${this.date}T12:00:00Z`) - 125 * 86_400_000; ; day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10);
      if (date > this.date) break;
      if (!isSession(date)) continue;
      const open = at(date, '09:30');
      for (let m = 0; m < closeMinute(date) - OPEN_MINUTE; m += 1) {
        if (m % 45 === 0) drift = (random() - 0.5) * 0.12;
        const o = price;
        const c = date === this.date && this.shape ? this.shape(m) : o + drift + (random() - 0.5) * 0.4;
        bars.push({ t: open + m * MINUTE, o, h: Math.max(o, c) + random() * 0.08, l: Math.min(o, c) - random() * 0.08, c, v: Math.round(1000 + random() * 1000) });
        price = c;
      }
    }
    return bars;
  }

  price(symbol, now = this.now) {
    const bar = this.minutes.get(symbol).findLast(item => item.t <= now);
    return bar.o + (bar.c - bar.o) * Math.min(1, (now - bar.t) / MINUTE);
  }

  #check(name) {
    this.calls.push(name);
    if (this.failing.has(name)) throw new Error(`${name} is down`);
  }

  async quotes(symbols) {
    this.#check('quotes');
    return symbols.map(symbol => ({ symbol, price: Number(this.price(symbol).toFixed(2)), at: this.now }));
  }

  async bars(symbols, interval, from, now) {
    this.#check('bars');
    const size = { minute: 1, '5minute': 5, '30minute': 30 }[interval];
    return new Map(symbols.map(symbol => {
      const bars = this.minutes.get(symbol).filter(bar => bar.t >= from && bar.t + MINUTE <= now - this.lagMinutes * MINUTE);
      const out = [];
      for (const bar of bars) {
        const t = Math.floor(bar.t / (size * MINUTE)) * size * MINUTE;
        if (out.at(-1)?.t === t) Object.assign(out.at(-1), { h: Math.max(out.at(-1).h, bar.h), l: Math.min(out.at(-1).l, bar.l), c: bar.c, v: out.at(-1).v + bar.v });
        else out.push({ ...bar, t });
      }
      return [symbol, out];
    }));
  }

  async contracts(symbol, type, price, daysOut) {
    this.#check('contracts');
    const expiration = daysOut === 0 ? this.date : '2027-01-06';
    return [1, 2, 3, 4].map(out => {
      const strike = type === 'call' ? Math.floor(price) + out : Math.ceil(price) - out;
      return { id: `${symbol}|${type}|${strike}|${expiration}`, symbol, type, expiration, strike };
    });
  }

  async optionQuotes(ids) {
    this.#check('options');
    return new Map(ids.map(id => {
      const [symbol, type, strike] = id.split('|');
      const move = (this.price(symbol) - Number(strike)) * (type === 'call' ? 1 : -1);
      const mid = Math.max(0.05, 1.6 + move * 0.35);
      return [id, { bid: Number((mid - 0.01).toFixed(2)), ask: Number((mid + 0.01).toFixed(2)), delta: type === 'call' ? 0.35 : -0.35,
        volatility: 0.2, volume: 5000, at: this.now }];
    }));
  }
}
