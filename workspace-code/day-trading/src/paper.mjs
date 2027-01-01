/**
 * Paper trades. Every trade leaves when a 5-minute candle closes back past its level. One entry is
 * followed once per hard loss cap, all on the same contract, so the caps can be compared on
 * identical trades. Buys fill at the ask and sells at the bid.
 */
const cents = value => Math.round(value * 100) / 100;

/**
 * `stopAt` and `nextLevel` are stock prices; `target` and the caps are option prices. `priceAge` is how many
 * seconds old the prices were at the buy: by Robinhood's own times, and since each was fetched.
 */
export function openTrade({ id, symbol, contract, quote, size, setup, reason, lossCaps, takeProfit, nextLevel, priceAge, now }) {
  return {
    id, symbol, contract, size, entry: quote.ask, openedAt: now, target: cents(quote.ask * (1 + takeProfit)),
    stopAt: setup.stopAt, nextLevel, leave: null, judgedTo: now, setup, priceAge, reason, last: quote.bid,
    exits: lossCaps.map(cap => ({ cap, capPrice: cents(quote.ask * (1 - cap)), closed: null }))
  };
}

/** Why a quote can't be bought, or null when it can. `dollar` is the stock move that has to gain `minGainPerDollar`. */
export function entryProblem(quote, { now, staleSeconds, maxSpreadPercent, minGainPerDollar, dollar = 1, minVolume }) {
  if (!quote) return 'no option quote';
  if (now - quote.at > staleSeconds * 1000) return 'option quote is too old';
  if (!(quote.bid > 0) || !(quote.ask >= quote.bid)) return 'no real bid and ask';
  const spread = (quote.ask - quote.bid) / ((quote.ask + quote.bid) / 2) * 100;
  if (spread > maxSpreadPercent) return `bid-ask gap is ${spread.toFixed(1)}%`;
  if (!quote.delta || quote.volume === null) return 'no delta or volume';
  const gain = Math.abs(quote.delta) * dollar / quote.ask;
  if (gain < minGainPerDollar) return `a $${dollar.toFixed(2)} move gains only ${(gain * 100).toFixed(0)}%`;
  return quote.volume < minVolume ? `only ${quote.volume} contracts traded today` : null;
}

/** Notes why a trade should leave because of the stock's price. The next option quote sells it. */
export function watchLevel(trade, price) {
  if (trade.leave || trade.nextLevel === null) return;
  const reached = trade.contract.type === 'call' ? price >= trade.nextLevel : price <= trade.nextLevel;
  if (reached) trade.leave = 'next level';
}

/** The same for a finished 5-minute candle that ended at `end`. Only its close counts, not its wicks. */
export function watchCandle(trade, bar, end) {
  if (trade.leave || end <= trade.judgedTo) return;
  trade.judgedTo = end;
  if (trade.contract.type === 'call' ? bar.c < trade.stopAt : bar.c > trade.stopAt) trade.leave = 'chart stop';
}

/** Applies one fresh quote to an open trade and returns the results of any exits it caused. */
export function updateTrade(trade, quote, { now, endOfDay = false, late = false }) {
  trade.last = quote.bid;
  const results = [];
  for (const exit of trade.exits) {
    if (exit.closed) continue;
    let price = null;
    let why = null;
    // A resting sell order at the target fills at the target; everything else sells at whatever the bid is by then.
    if (quote.bid >= trade.target) [price, why] = [trade.target, 'target'];
    else if (trade.leave) [price, why] = [quote.bid, trade.leave];
    else if (quote.bid <= exit.capPrice) [price, why] = [quote.bid, 'loss cap'];
    else if (endOfDay) [price, why] = [quote.bid, 'end of day'];
    if (why === null) continue;
    exit.closed = { price, why, at: now };
    results.push({
      tradeId: trade.id, symbol: trade.symbol, type: trade.contract.type, strike: trade.contract.strike,
      expiration: trade.contract.expiration, cap: exit.cap, entry: trade.entry, exit: price, why,
      percent: Number(((price / trade.entry - 1) * 100).toFixed(1)), size: trade.size, dollars: cents((price - trade.entry) * 100 * trade.size),
      openedAt: trade.openedAt, closedAt: now, setup: trade.setup, priceAge: trade.priceAge, ...(late ? { late: true } : {})
    });
  }
  return results;
}

export const isClosed = trade => trade.exits.every(exit => exit.closed);

/** The largest loss any cap version has taken in these results, in dollars; 0 when none lost. */
export function worstLoss(results) {
  return Math.max(0, ...summarize(results).map(row => -row.dollars));
}

/** How many trades these results come from, and their average result for each of `caps`. */
function averagesOf(results, caps) {
  return { trades: new Set(results.map(result => result.tradeId)).size, averages: caps.map(cap => {
    const list = results.filter(result => result.cap === cap);
    return { cap, percent: list.length ? Number((list.reduce((sum, result) => sum + result.percent, 0) / list.length).toFixed(1)) : null };
  }) };
}

const sorted = values => [...new Set(values)].sort((a, b) => a - b);

/** Average result for each number of agreeing reasons, per loss cap, to compare weak setups with strong ones. */
export function byReasons(results) {
  const priced = results.filter(result => result.exit !== null && result.setup?.score);
  const caps = sorted(priced.map(result => result.cap));
  return sorted(priced.map(result => result.setup.score))
    .map(score => ({ score, ...averagesOf(priced.filter(result => result.setup.score === score), caps) }));
}

/** The same for each yes-or-no answer of the recorded volume profile, to see whether it tells good trades from bad. */
export function byProfile(results) {
  const priced = results.filter(result => result.exit !== null && result.setup?.profile);
  const caps = sorted(priced.map(result => result.cap));
  return ['rightSide', 'thinAhead', 'tooClose'].flatMap(check => [true, false].map(answer =>
    ({ check, answer, ...averagesOf(priced.filter(result => result.setup.profile[check] === answer), caps) }))).filter(row => row.trades);
}

const OLD_PRICE = 5; // seconds, the time between two looks at the price

/** How old prices were at each buy, as [average, oldest] seconds, and results with fresher and older stock prices; null without any. */
export function byPriceAge(results) {
  const known = results.filter(result => result.priceAge);
  const trades = [...new Map(known.map(result => [result.tradeId, result.priceAge])).values()];
  if (!trades.length) return null;
  const ages = Object.fromEntries(['stock', 'stockFetched', 'option', 'optionFetched'].map(key => {
    const list = trades.map(age => age[key]);
    return [key, [Number((list.reduce((sum, age) => sum + age, 0) / list.length).toFixed(1)), Math.max(...list)]];
  }));
  const priced = known.filter(result => result.exit !== null);
  const caps = sorted(priced.map(result => result.cap));
  const groups = [false, true].map(old => ({ old, limit: OLD_PRICE, ...averagesOf(priced.filter(result => result.priceAge.stock > OLD_PRICE === old), caps) }));
  return { ages, groups: groups.filter(group => group.trades) };
}

/** Totals for each loss cap. Results that never got a price are counted apart. */
export function summarize(results) {
  const caps = [...new Set(results.map(result => result.cap))].sort((a, b) => a - b);
  return caps.map(cap => {
    const all = results.filter(result => result.cap === cap);
    const priced = all.filter(result => result.exit !== null);
    const count = why => priced.filter(result => result.why === why).length;
    const dollars = cents(priced.reduce((sum, result) => sum + result.dollars, 0));
    return {
      cap, trades: priced.length, wins: priced.filter(result => result.dollars > 0).length,
      targets: count('target'), levels: count('next level'), chartStops: count('chart stop'), capped: count('loss cap'), endOfDay: count('end of day'),
      averagePercent: priced.length ? Number((priced.reduce((sum, r) => sum + r.percent, 0) / priced.length).toFixed(1)) : null,
      dollars, noPrice: all.length - priced.length
    };
  });
}
