/**
 * How the trades have done, by strategy and by the TA signals each one was opened on. Trades
 * the weekly limit or the put spread cap blocked are scored the same way, but always kept apart, and so are real-money trades.
 */
import { easternClock } from '../swing/robinhood-raw.mjs';

const round = value => Number(value.toFixed(2));
const money = value => `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2)}`;

// Under this many finished trades, a difference between groups is most likely luck.
export const ENOUGH = 20;

function score(trades) {
  const done = trades.filter(trade => trade.exit);
  const profits = done.map(trade => trade.exit.profit);
  const total = round(profits.reduce((sum, value) => sum + value, 0));
  const reasons = {};
  for (const trade of done) for (const { code } of trade.exit.reasons ?? []) reasons[code] = (reasons[code] ?? 0) + 1;
  return { finished: done.length, open: trades.length - done.length, wins: profits.filter(value => value > 0).length,
    total, average: done.length ? round(total / done.length) : null, exits: reasons };
}

const groupBy = (trades, keyOf) => {
  const groups = new Map();
  for (const trade of trades) groups.set(keyOf(trade), [...(groups.get(keyOf(trade)) ?? []), trade]);
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
};
const nameOf = trade => (trade.variant && trade.variant !== 'main' ? `${trade.strategy} ${trade.variant}` : trade.strategy);

/** Yes/no and word signals only. A number, such as an RSI reading, differs on every trade, so it can't be a group. */
function bySignal(trades) {
  const names = [...new Set(trades.flatMap(trade => Object.keys(trade.signals ?? {})))].sort();
  return Object.fromEntries(names.map(name => {
    const usable = trades.filter(trade => ['boolean', 'string'].includes(typeof trade.signals?.[name]));
    return [name, Object.fromEntries(groupBy(usable, trade => String(trade.signals[name])).map(([value, list]) => [value, score(list)]))];
  }).filter(([, values]) => Object.keys(values).length));
}

/** By when it opened, Eastern. Trades can open all morning, and later may do better or worse than early. */
function entryTime({ openedAt }) {
  const { minutes } = easternClock(Date.parse(openedAt));
  return minutes < 600 ? 'before 10:00' : minutes < 660 ? '10:00 to 11:00' : '11:00 or later';
}
const byEntryTime = trades => Object.fromEntries(['before 10:00', '10:00 to 11:00', '11:00 or later']
  .map(name => [name, trades.filter(trade => entryTime(trade) === name)]).filter(([, list]) => list.length).map(([name, list]) => [name, score(list)]));

/** `apart` lists the paper-only tickers. Each gets its own lines, so it can be judged before it uses real money. */
export function buildScorecard(trades, apart = []) {
  const titleOf = trade => (apart.includes(trade.symbol) ? `${trade.symbol} ${nameOf(trade)}` : nameOf(trade));
  const section = list => Object.fromEntries(groupBy(list, titleOf).map(([name, group]) => [name, { ...score(group), signals: bySignal(group), entryTimes: byEntryTime(group) }]));
  const real = section(trades.filter(trade => trade.real));
  const taken = section(trades.filter(trade => !trade.blocked && !trade.real));
  const blocked = section(trades.filter(trade => trade.blocked));
  const line = (name, item) => `${name}: ${item.finished} finished, ${item.wins} won, ${money(item.total)} in total${item.finished < ENOUGH ? ' (too few to judge)' : ''}.`;
  return {
    real, taken, blocked,
    lines: [
      ...Object.entries(real).map(([name, item]) => line(`REAL MONEY ${name}`, item)),
      ...Object.entries(taken).map(([name, item]) => line(name, item)),
      ...Object.entries(blocked).map(([name, item]) => line(`${name}, blocked by a limit`, item)),
      ...Object.entries(taken).flatMap(([name, item]) => Object.entries(item.signals).flatMap(([signal, values]) =>
        Object.entries(values).filter(([, value]) => value.finished >= ENOUGH).map(([value, result]) =>
          `${name} when ${signal} was ${value}: ${result.finished} finished, ${result.wins} won, ${money(result.average)} each on average.`))),
      ...Object.entries(taken).flatMap(([name, item]) => Object.entries(item.entryTimes).filter(([, value]) => value.finished >= ENOUGH).map(([time, result]) =>
        `${name} opened ${time} ET: ${result.finished} finished, ${result.wins} won, ${money(result.average)} each on average.`))
    ]
  };
}
