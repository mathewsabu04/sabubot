/**
 * The fixed rules for both paper trades: which strikes, what they cost, and when they close. No
 * file or network access here. Prices are per share; dollars are times 100 per contract.
 *
 * - Condor: four options that expire today, sold strikes outside support, resistance, and the day's
 *   expected move.
 * - Put spread: sell a put about two weeks out, under 20 delta and below support, and buy one lower.
 *
 * Paper fills are the prices on offer (sell at the bid, buy at the ask), not the midpoint, so paper
 * results do not count on a fill that a real order might not get.
 */
import { closeMinute, easternClock, isSession, sessionBefore } from '../swing/robinhood-raw.mjs';
import { reason } from './action-gate.mjs';

const cents = value => Math.round(Number((value * 100).toFixed(6))) / 100;
const dollars = cents;
export const LEG_ROLES = ['shortPut', 'longPut', 'shortCall', 'longCall'];
export const STRATEGIES = Object.freeze(['put_spread', 'condor']);
const isShort = role => role.startsWith('short');
/** The legs this trade has: four for a condor, two for a put spread. */
export const rolesOf = legs => LEG_ROLES.filter(role => legs[role]);
/**
 * The tickers that may use real money. Any other ticker in config.symbols is paper only. IWM was added to both on 2026-12-30 (Mathew).
 * A settings file from before this list existed gets the first two he approved, so a ticker added to it stays on paper.
 */
export const realSymbols = config => config.real?.symbols ?? ['SPY', 'QQQ'];
export const isPaperOnly = (config, symbol) => !realSymbols(config).includes(symbol);
/** Tickers whose results are listed on their own, so a new one can be judged by itself. */
export const scoredApart = config => config.scoreApart ?? [];
export const rulesFor = (config, strategy) => (strategy === 'condor' ? config.condor : config.putSpread);

/** A saved time such as "10:00" as minutes after midnight. */
export const minutesOf = text => {
  const match = /^(\d{2}):(\d{2})$/.exec(text ?? '');
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`config/condor.json has a bad time: ${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
};

export function validateConfig(config) {
  const fail = text => { throw new Error(`config/condor.json: ${text}`); };
  const above0 = (from, where, keys) => {
    for (const key of keys) if (!(Number.isFinite(from?.[key]) && from[key] > 0)) fail(`${where}${key} must be a number above 0`);
  };
  if (![config?.condor?.realMoney, config?.putSpread?.realMoney].every(value => typeof value === 'boolean')) fail('condor and putSpread each need realMoney true or false');
  above0(config, '', ['contracts', 'width', 'maxBidAskCost', 'maxQuoteAgeMinutes', 'maxTaAgeMinutes', 'timeExitMinutesBeforeClose', 'weeklyLossLimit']);
  if (!Number.isInteger(config.contracts)) fail('contracts must be a whole number');
  if (!(Number.isFinite(config.feePerContract) && config.feePerContract >= 0)) fail('feePerContract must be 0 or more');
  if (!Array.isArray(config.symbols) || !config.symbols.length || config.symbols.some(symbol => !/^[A-Z]{1,6}$/.test(symbol))) fail('symbols must be a list of tickers');
  for (const [name, { entryWindow }] of [['condor', config.condor], ['putSpread', config.putSpread]]) {
    if (minutesOf(entryWindow?.from) >= minutesOf(entryWindow?.to)) fail(`${name}.entryWindow must start before it ends`);
  }
  above0(config.real, 'real.', ['weeklyLossLimit']);
  const real = realSymbols(config);
  if (!Array.isArray(real) || !real.length || real.some(symbol => !config.symbols.includes(symbol))) fail('real.symbols must list tickers that are also in symbols');
  if (!Array.isArray(scoredApart(config)) || scoredApart(config).some(symbol => !config.symbols.includes(symbol))) fail('scoreApart must list tickers that are also in symbols');
  for (const key of ['openApproval', 'closeApproval']) if (!['ask', 'auto'].includes(config.real[key])) fail(`real.${key} must be "ask" or "auto"`);
  if ((config.condor.realMoney || config.putSpread.realMoney) && config.contracts !== 1) fail('contracts must be 1 while real money is on');
  above0(config.condor, 'condor.', ['minCredit', 'realTimeExitMinutesBeforeClose']);
  above0(config.putSpread, 'putSpread.', ['minDays', 'targetDays', 'maxDays', 'maxDelta', 'minCreditToRisk', 'maxOpen']);
  const { minDays, targetDays, maxDays, maxDelta } = config.putSpread;
  if (!(minDays <= targetDays && targetDays <= maxDays) || maxDelta >= 0.5) fail('putSpread needs minDays, targetDays, maxDays in order and maxDelta below 0.5');
  for (const [name, rules] of [['condor', config.condor], ['putSpread', config.putSpread]]) {
    const ids = new Set();
    for (const variant of Array.isArray(rules.variants) ? rules.variants : []) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(variant.id ?? '') || ids.has(variant.id)) fail(`each ${name} variant needs its own short id`);
      ids.add(variant.id);
      if (!(variant.takeProfitFraction > 0 && variant.takeProfitFraction < 1)) fail(`${variant.id} needs a takeProfitFraction between 0 and 1`);
      if (!(variant.stopMultiple > 1)) fail(`${variant.id} needs a stopMultiple above 1`);
      if (name === 'condor' && !(variant.targetDelta > 0 && variant.targetDelta < 0.5 && variant.deltaTolerance > 0)) {
        fail(`${variant.id} needs a targetDelta below 0.5 and a deltaTolerance`);
      }
    }
    if (!ids.size) fail(`${name}.variants must list at least one version`);
  }
  if (!config.condor.variants.some(variant => variant.id === config.condor.realVariant)) fail('condor.realVariant must name one of the condor versions');
  return config;
}

const fresh = (at, now, config) => Number.isFinite(at) && now - at <= config.maxQuoteAgeMinutes * 60_000 && at <= now + 60_000;
const usable = (option, now, config) => Boolean(option) && option.bid >= 0 && option.ask > 0 && option.ask >= option.bid &&
  fresh(option.ask_date, now, config);
const deltaOf = option => Math.abs(option.greeks?.delta ?? NaN);

/** What the trade pays to open and costs to close at the prices on offer, and its midpoint. */
export function tradePrices(legs) {
  const total = pick => rolesOf(legs).reduce((sum, role) => sum + pick(legs[role], isShort(role)), 0);
  return {
    credit: cents(total((leg, short) => (short ? leg.bid : -leg.ask))),
    buyback: cents(total((leg, short) => (short ? leg.ask : -leg.bid))),
    mid: Number(total((leg, short) => (short ? 1 : -1) * (leg.bid + leg.ask) / 2).toFixed(4))
  };
}

const skip = (code, text) => ({ ok: false, reasons: [reason(code, text)] });
const priceProblem = ({ symbol, quote, config, now }) => (!quote || !(quote.last > 0) || !fresh(quote.trade_date, now, config)
  ? skip('PRICE_NOT_FRESH', `No ${symbol} price from the last ${config.maxQuoteAgeMinutes} minutes`) : null);

/** The bought option that protects a sold one, `width` further from the price. */
function wingFor(options, sold, side, config) {
  const strike = sold.strike + side * config.width;
  const wing = options.find(option => option.option_type === sold.option_type && Math.abs(option.strike - strike) < 1e-9);
  return wing ? { wing } : { problem: skip('NO_WING', `No fresh quote for the $${strike} ${sold.option_type} that protects the $${sold.strike} ${sold.option_type}`) };
}

/** The buyback prices that close a trade: the one that keeps its profit share, and its stop. */
export function exitPrices(credit, { takeProfitFraction, stopMultiple }) {
  const keep = Number((credit * (1 - takeProfitFraction) * 100).toFixed(6));
  return { takeProfit: Math.max(0.01, Math.floor(keep) / 100), stop: cents(credit * stopMultiple) };
}

/** Credit, take profit, and stop for picked legs, or why the prices don't work. */
function priced({ legs, price, variant, config, minCredit, tooLittle }) {
  const prices = tradePrices(legs);
  if (prices.credit >= config.width) return skip('BAD_PRICES', 'The quotes pay more than the trade can lose, so they are wrong');
  if (!(prices.credit > 0) || !(prices.credit >= minCredit)) return skip('TOO_LITTLE_CREDIT', `It pays only $${dollars(prices.credit * 100)}. ${tooLittle}`);
  if (prices.mid - prices.credit > config.maxBidAskCost + 1e-9) {
    return skip('GAP_TOO_WIDE', `The bid-ask gap would cost $${dollars((prices.mid - prices.credit) * 100)} to get in, over the $${dollars(config.maxBidAskCost * 100)} limit`);
  }
  const { takeProfit, stop } = exitPrices(prices.credit, variant);
  if (stop >= config.width) {
    return skip('STOP_CANNOT_WORK', `The stop would be $${dollars(stop * 100)}, but this trade can never cost more than $${config.width * 100}, so the stop would never trigger`);
  }
  return { ok: true, price, legs, prices, takeProfit, stop };
}

/**
 * One version's condor from today's options: on each side the strike closest to the target delta,
 * which must also sit outside TA's level and the expected move. It never moves a strike to make it
 * fit; that is a skip (Mathew's plan, 2026-12-29 and 2026-12-30).
 */
export function pickCondor({ symbol, date, options, quote, support, resistance, expectedMove, variant, config, now }) {
  const stale = priceProblem({ symbol, quote, config, now });
  if (stale) return stale;
  const price = quote.last;
  const lines = {
    put: { at: Math.min(support, expectedMove.low), name: support <= expectedMove.low ? 'support' : 'the expected move' },
    call: { at: Math.max(resistance, expectedMove.high), name: resistance >= expectedMove.high ? 'resistance' : 'the expected move' }
  };
  if (!(price > support && price < resistance)) {
    return skip('PRICE_OUTSIDE_LEVELS', `${symbol} at $${price} has already left the $${support} to $${resistance} range`);
  }
  const today = options.filter(option => option.underlying === symbol && option.expiration_date === date && usable(option, now, config));
  if (!today.length) return skip('NO_SAME_DAY_QUOTES', `No fresh quotes for ${symbol} options that expire today`);

  const legs = {};
  for (const [type, short, long, side] of [['put', 'shortPut', 'longPut', -1], ['call', 'shortCall', 'longCall', 1]]) {
    const away = option => Math.abs(deltaOf(option) - variant.targetDelta);
    const [sold] = today.filter(option => option.option_type === type && option.bid > 0 && Number.isFinite(deltaOf(option)) &&
      (option.strike - price) * side > 0).sort((a, b) => away(a) - away(b) || (b.strike - a.strike) * side);
    if (!sold || away(sold) > variant.deltaTolerance + 1e-9) {
      return skip('NO_STRIKE_AT_DELTA', `No quoted ${symbol} ${type} is near ${Math.round(variant.targetDelta * 100)} delta${sold ? ` (closest is $${sold.strike} at ${Math.round(deltaOf(sold) * 100)})` : ''}`);
    }
    if ((sold.strike - lines[type].at) * side <= 0) {
      return skip(`${type.toUpperCase()}_TOO_CLOSE`,
        `The $${sold.strike} ${type} at ${Math.round(deltaOf(sold) * 100)} delta is not ${type === 'put' ? 'below' : 'above'} ${lines[type].name} at $${lines[type].at}`);
    }
    const { wing, problem } = wingFor(today, sold, side, config);
    if (problem) return problem;
    legs[short] = sold;
    legs[long] = wing;
  }
  const { minCredit } = config.condor;
  return priced({ legs, price, variant, config, minCredit, tooLittle: `The minimum is $${dollars(minCredit * 100)}` });
}

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The date nearest two weeks out, for the agent to look for. Code checks what was really quoted. */
export function expirationRange(date, config) {
  const plus = days => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const { minDays, targetDays, maxDays } = config.putSpread;
  return { from: plus(minDays), target: plus(targetDays), to: plus(maxDays) };
}

/**
 * The put credit spread: the quoted expiration closest to two weeks out, and in it the highest put
 * that is both under the delta limit and below support, which is the one that pays the most.
 */
export function pickPutSpread({ symbol, date, options, quote, support, variant, config, now }) {
  const stale = priceProblem({ symbol, quote, config, now });
  if (stale) return stale;
  const price = quote.last;
  if (!(price > support)) return skip('PRICE_OUTSIDE_LEVELS', `${symbol} at $${price} is already at or below support at $${support}`);
  const { minDays, targetDays, maxDays, maxDelta, minCreditToRisk } = config.putSpread;
  const puts = options.filter(option => option.underlying === symbol && option.option_type === 'put' && usable(option, now, config));
  const expirations = [...new Set(puts.map(option => option.expiration_date))].filter(expiration =>
    isSession(expiration) && daysBetween(date, expiration) >= minDays && daysBetween(date, expiration) <= maxDays);
  const off = expiration => Math.abs(daysBetween(date, expiration) - targetDays);
  const [expiration] = expirations.sort((a, b) => off(a) - off(b) || b.localeCompare(a));
  if (!expiration) return skip('NO_EXPIRATION', `No fresh ${symbol} put quotes that expire in ${minDays} to ${maxDays} days`);
  const chain = puts.filter(option => option.expiration_date === expiration);
  const [sold] = chain.filter(option => option.bid > 0 && deltaOf(option) < maxDelta && option.strike < Math.min(support, price))
    .sort((a, b) => b.strike - a.strike);
  if (!sold) return skip('NO_STRIKE_AT_DELTA', `No quoted ${symbol} put for ${expiration} is under ${Math.round(maxDelta * 100)} delta and below support at $${support}`);
  // A higher put that wasn't quoted could have fit, so the one just above must be there to rule it out.
  const next = chain.filter(option => option.strike > sold.strike).sort((a, b) => a.strike - b.strike)[0];
  if (!next) return skip('NOT_ENOUGH_STRIKES', `The $${sold.strike} put is the highest one quoted, so a better one may be missing`);
  const { wing, problem } = wingFor(chain, sold, -1, config);
  if (problem) return problem;
  // credit / (width - credit) must be above the limit.
  const least = config.width * minCreditToRisk / (1 + minCreditToRisk);
  const result = priced({ legs: { shortPut: sold, longPut: wing }, price, variant, config, minCredit: Math.floor(least * 100 + 1) / 100,
    tooLittle: `It must pay more than ${Math.round(minCreditToRisk * 100)}% of what it can lose` });
  return result.ok ? { ...result, expiration } : result;
}

/** The moment that is `minutes` after midnight Eastern on a date, in milliseconds. */
function easternTime(date, minutes) {
  const guess = Date.parse(`${date}T00:00:00Z`) + (minutes + 300) * 60_000;
  return guess + (minutes - easternClock(guess).minutes) * 60_000;
}

/** When a trade must be closed: a condor the same day, a put spread the last session before it expires. */
export function closeByFor({ strategy, expiration, config }) {
  const day = strategy === 'condor' ? expiration : sessionBefore(expiration);
  return new Date(easternTime(day, closeMinute(day) - config.timeExitMinutesBeforeClose)).toISOString();
}

export const feesFor = (config, legsTraded) => dollars(config.feePerContract * legsTraded * config.contracts);

/** The most a trade can lose, with fees to open and to close. */
export const maxLoss = trade => dollars((trade.width - trade.credit) * 100 * trade.quantity + trade.fees.open + trade.fees.close);

/** The result in dollars after fees. */
export const profit = (trade, debit, closeFees) => dollars((trade.credit - debit) * 100 * trade.quantity - trade.fees.open - closeFees);

/**
 * What to do with an open trade at this moment. The Tracker and Action's close both use this, so
 * they can't disagree. The trade itself says its take profit, its stop, and when it must close.
 *
 * Profit counts only when the price on offer reaches it. The stop goes by the midpoint, so a wide
 * quote alone can't trigger it. Take profit fills at its own price, because that buyback is an order
 * already waiting. A stop or a time exit fills at the price on offer, which can be worse than the stop.
 */
export function exitSignal({ trade, options, quote, config, now }) {
  const roles = rolesOf(trade.legs);
  const found = Object.fromEntries(roles.map(role => [role, options.find(option => option.symbol === trade.legs[role].contract)]));
  const timeUp = !(now < Date.parse(trade.closeBy));
  const unpriced = roles.filter(role => !usable(found[role], now, config)).map(role => trade.legs[role].contract);
  if (unpriced.length) {
    return { action: 'NOT_CHECKED', reasons: [reason('NO_FRESH_QUOTE', `No fresh quote for ${unpriced.join(', ')}`)], timeUp };
  }
  const prices = tradePrices(found);
  // Closing can't be worth more than the distance between the strikes.
  const buyback = Math.min(trade.width, Math.max(0, prices.buyback));
  const spot = quote && fresh(quote.trade_date, now, config) ? quote.last : null;
  const { shortPut, shortCall } = trade.legs;
  const base = {
    buyback, mid: prices.mid, profitNow: profit(trade, buyback, trade.fees.close), timeUp,
    ...(spot === null ? {} : { price: spot, roomBelow: cents(spot - shortPut.strike), ...(shortCall ? { roomAbove: cents(shortCall.strike - spot) } : {}) })
  };
  if (buyback <= trade.takeProfit) return { ...base, action: 'CLOSE', fill: trade.takeProfit, reasons: [reason('TAKE_PROFIT', `It costs $${dollars(buyback * 100)} to buy back`)] };
  if (prices.mid >= trade.stop) return { ...base, action: 'CLOSE', fill: buyback, reasons: [reason('STOP_LOSS', `It is priced at $${dollars(prices.mid * 100)}, at or over the $${dollars(trade.stop * 100)} stop`)] };
  if (timeUp) return { ...base, action: 'CLOSE', fill: buyback, reasons: [reason('TIME', trade.strategy === 'condor' ? 'It is time to close for the day' : 'It is the day before it expires')] };
  return { ...base, action: 'HOLD', fill: buyback, reasons: [] };
}

/** What a trade is worth at expiration for a closing price of the ETF. */
export function valueAtExpiration(trade, close) {
  const { shortPut, shortCall } = trade.legs;
  const past = Math.max(shortPut.strike - close, shortCall ? close - shortCall.strike : 0, 0);
  return cents(Math.min(trade.width, past));
}
