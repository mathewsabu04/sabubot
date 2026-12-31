/**
 * Paper trades. One entry is followed by one exit per stop size, all on the same contract, so the
 * stops can be compared on identical trades. Buys fill at the ask and sells at the bid.
 */
const cents = value => Math.round(value * 100) / 100;

export function openTrade({ id, symbol, contract, quote, setup, reason, stops, takeProfit, now }) {
  return {
    id, symbol, contract, entry: quote.ask, openedAt: now, target: cents(quote.ask * (1 + takeProfit)),
    setup, reason, last: quote.bid,
    exits: stops.map(stop => ({ stop, stopPrice: cents(quote.ask * (1 - stop)), closed: null }))
  };
}

/** Why a quote can't be bought, or null when it can. */
export function entryProblem(quote, { now, staleSeconds, maxSpreadPercent }) {
  if (!quote) return 'no option quote';
  if (now - quote.at > staleSeconds * 1000) return 'option quote is too old';
  if (!(quote.bid > 0) || !(quote.ask >= quote.bid)) return 'no real bid and ask';
  const spread = (quote.ask - quote.bid) / ((quote.ask + quote.bid) / 2) * 100;
  return spread > maxSpreadPercent ? `bid-ask gap is ${spread.toFixed(1)}%` : null;
}

/** Applies one fresh quote to an open trade and returns the results of any exits it caused. */
export function updateTrade(trade, quote, { now, endOfDay = false, late = false }) {
  trade.last = quote.bid;
  const results = [];
  for (const exit of trade.exits) {
    if (exit.closed) continue;
    let price = null;
    let why = null;
    // A resting sell order at the target fills at the target; a stop sells at whatever the bid is by then.
    if (quote.bid >= trade.target) [price, why] = [trade.target, 'target'];
    else if (quote.bid <= exit.stopPrice) [price, why] = [quote.bid, 'stop'];
    else if (endOfDay) [price, why] = [quote.bid, 'end of day'];
    if (why === null) continue;
    exit.closed = { price, why, at: now };
    results.push({
      tradeId: trade.id, symbol: trade.symbol, type: trade.contract.type, strike: trade.contract.strike,
      expiration: trade.contract.expiration, stop: exit.stop, entry: trade.entry, exit: price, why,
      percent: Number(((price / trade.entry - 1) * 100).toFixed(1)), dollars: cents((price - trade.entry) * 100),
      openedAt: trade.openedAt, closedAt: now, setup: trade.setup, ...(late ? { late: true } : {})
    });
  }
  return results;
}

export const isClosed = trade => trade.exits.every(exit => exit.closed);

/** Totals for each stop size. Results that never got a price are counted apart. */
export function summarize(results) {
  const stops = [...new Set(results.map(result => result.stop))].sort((a, b) => a - b);
  return stops.map(stop => {
    const all = results.filter(result => result.stop === stop);
    const priced = all.filter(result => result.exit !== null);
    const count = why => priced.filter(result => result.why === why).length;
    const dollars = cents(priced.reduce((sum, result) => sum + result.dollars, 0));
    return {
      stop, trades: priced.length, wins: priced.filter(result => result.dollars > 0).length,
      targets: count('target'), stopped: count('stop'), endOfDay: count('end of day'),
      averagePercent: priced.length ? Number((priced.reduce((sum, r) => sum + r.percent, 0) / priced.length).toFixed(1)) : null,
      dollars, noPrice: all.length - priced.length
    };
  });
}
