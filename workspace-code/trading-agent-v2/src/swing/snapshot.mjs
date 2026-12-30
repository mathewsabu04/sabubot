/**
 * Robinhood market and account snapshots.
 *
 * The Robinhood Trading MCP is reachable only from the Grok Bot agents, not from this
 * CLI. An agent calls the MCP read tools, writes what it saw into one snapshot file,
 * and passes that file here. This adapter exposes the snapshot through the same broker
 * interface the deterministic swing checks already use, so every freshness, bid-ask gap,
 * liquidity, position, and budget rule applies unchanged. It cannot place orders.
 *
 * Positions are per contract, with short legs as negative quantities. Orders may have several
 * legs (a spread is one two-leg order); their fill price is the net price per spread.
 */

const OPEN_STATUSES = new Map([
  ['queued', 'open'], ['unconfirmed', 'open'], ['confirmed', 'open'], ['open', 'open'], ['pending', 'pending'],
  ['partially_filled', 'partially_filled'], ['filled', 'filled'], ['cancelled', 'canceled'], ['canceled', 'canceled'],
  ['pending_cancelled', 'pending'], ['rejected', 'rejected'], ['voided', 'rejected'], ['failed', 'rejected'], ['expired', 'expired']
]);

const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const time = value => {
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Snapshot time is invalid: ${value}`);
  return parsed;
};
const number = (value, label) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Snapshot ${label} must be a number`);
  return parsed;
};

/** The underlying ticker of an OCC option symbol. */
export const optionRoot = symbol => String(symbol || '').replace(/\d{6}[CP]\d{8}$/, '');

export function occSymbol(ticker, expiration, type, strike) {
  const occType = type === 'call' ? 'C' : type === 'put' ? 'P' : null;
  if (!occType || !isDate(expiration)) throw new Error('Option needs a call/put type and a YYYY-MM-DD expiration');
  return `${ticker}${expiration.replaceAll('-', '').slice(2)}${occType}${String(Math.round(strike * 1000)).padStart(8, '0')}`;
}

function normalizeGreeks(greeks) {
  if (!greeks || typeof greeks !== 'object') return null;
  const out = {};
  for (const [key, label] of [
    ['delta', 'delta'], ['gamma', 'gamma'], ['theta', 'theta'], ['vega', 'vega'], ['rho', 'rho'],
    ['impliedVolatility', 'implied volatility']
  ]) {
    if (greeks[key] == null || greeks[key] === '') continue;
    out[key] = number(greeks[key], label);
  }
  return Object.keys(out).length ? out : null;
}

function normalizeOption(option) {
  const ticker = String(option.underlying ?? '').toUpperCase();
  const type = String(option.type ?? '').toLowerCase();
  const strike = number(option.strike, 'option strike');
  const symbol = occSymbol(ticker, option.expiration, type, strike);
  const greeks = normalizeGreeks(option.greeks);
  return {
    symbol, underlying: ticker, root_symbol: ticker, expiration_date: option.expiration, option_type: type,
    strike, contract_size: 100, bid: number(option.bid, 'option bid'), ask: number(option.ask, 'option ask'),
    bid_date: time(option.asOf), ask_date: time(option.asOf),
    open_interest: option.openInterest == null ? null : number(option.openInterest, 'open interest'),
    volume: option.volume == null ? null : number(option.volume, 'volume'),
    robinhoodInstrumentId: option.instrumentId ?? null,
    ...(greeks ? { greeks } : {})
  };
}

export function validateSnapshot(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.source !== 'robinhood-mcp') {
    throw new Error('Snapshot must be an object with source "robinhood-mcp"');
  }
  const capturedAt = time(snapshot.capturedAt);
  if (capturedAt > now + 60_000) throw new Error('Snapshot capturedAt is in the future');
  for (const key of ['quotes', 'options', 'positions', 'orders']) {
    if (snapshot[key] != null && !Array.isArray(snapshot[key])) throw new Error(`Snapshot ${key} must be an array`);
  }
  return capturedAt;
}

export function createSnapshotBroker(snapshot, now = Date.now()) {
  const capturedAt = validateSnapshot(snapshot, now);
  const quotes = (snapshot.quotes ?? []).map(quote => ({
    symbol: String(quote.symbol).toUpperCase(), last: number(quote.last, 'stock last price'), trade_date: time(quote.asOf)
  }));
  const options = (snapshot.options ?? []).map(normalizeOption);
  const optionQuotes = options.map(({ symbol, bid, ask, bid_date, ask_date }) => ({ symbol, bid, ask, bid_date, ask_date }));
  const positions = (snapshot.positions ?? []).map(position => {
    const symbol = position.contract ?? occSymbol(String(position.underlying).toUpperCase(), position.expiration,
      String(position.type).toLowerCase(), number(position.strike, 'position strike'));
    return { symbol, underlying: optionRoot(symbol), quantity: number(position.quantity, 'position quantity') };
  });
  const orders = (snapshot.orders ?? []).map(order => {
    const status = OPEN_STATUSES.get(String(order.status ?? '').toLowerCase());
    if (!status) throw new Error(`Unknown Robinhood order status: ${order.status}`);
    const legs = Array.isArray(order.legs) ? order.legs : [{ contract: order.contract }];
    const contracts = legs.map(leg => String(leg.contract ?? ''));
    if (!contracts.length || contracts.some(contract => !optionRoot(contract) || optionRoot(contract) === contract)) {
      throw new Error(`Snapshot order ${order.id} needs an OCC contract for every leg`);
    }
    return { id: String(order.id), status, underlying: optionRoot(contracts[0]), contracts, legs,
      direction: order.direction ?? null,
      avg_fill_price: order.filledPrice ?? null, exec_quantity: order.filledQuantity ?? null,
      created_at: order.createdAt ?? null, type: order.type ?? null, limit_price: order.limitPrice ?? null, quantity: order.quantity ?? null };
  });
  const expirations = snapshot.expirations ?? {};
  const history = snapshot.history ?? {};

  return {
    venue: 'robinhood',
    capturedAt,
    // Which Robinhood tools' replies the snapshot was built from: an empty list of positions means
    // "none held" only when the positions reply was really saved.
    replies: snapshot.rawFiles?.map(file => file.name.replace(/(-\d+)?\.json$/, '')) ?? null,
    // Lists Robinhood has more of than the capture saved.
    morePages: snapshot.morePages ?? [],
    clock: async () => ({ state: snapshot.marketOpen === true ? 'open' : 'closed' }),
    quotes: async symbols => {
      const wanted = new Set(String(symbols).split(','));
      return [...quotes, ...optionQuotes].filter(item => wanted.has(item.symbol));
    },
    history: async (symbol, start) => (history[symbol] ?? [])
      .filter(bar => isDate(bar.date) && bar.date >= start)
      .map(bar => ({ date: bar.date, close: number(bar.close, 'history close') })),
    expirations: async symbol => expirations[symbol] ?? [...new Set(options
      .filter(option => option.underlying === symbol).map(option => option.expiration_date))],
    chain: async (symbol, expiration) => options.filter(option =>
      option.underlying === symbol && option.expiration_date === expiration),
    optionBuyingPower: async () => snapshot.buyingPower == null ? NaN : number(snapshot.buyingPower, 'buying power'),
    positions: async () => positions,
    orders: async () => orders,
    order: async id => orders.find(order => order.id === String(id))
  };
}
