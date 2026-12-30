/**
 * The condor's fixed rules: which four strikes, what it costs, and when it closes. No file or
 * network access here. Prices are per share; dollars are times 100 per contract.
 *
 * Paper fills are the prices on offer (sell at the bid, buy at the ask), not the midpoint, so paper
 * results do not count on a fill that a real order might not get.
 */
import { reason } from './action-gate.mjs';

const cents = value => Math.round(Number((value * 100).toFixed(6))) / 100;
const dollars = value => Math.round(Number((value * 100).toFixed(6))) / 100;
export const LEG_ROLES = ['shortPut', 'longPut', 'shortCall', 'longCall'];
const isShort = role => role.startsWith('short');

/** A saved time such as "09:45" as minutes after midnight. */
export const minutesOf = text => {
  const match = /^(\d{2}):(\d{2})$/.exec(text ?? '');
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`config/condor.json has a bad time: ${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
};

export function validateConfig(config) {
  const fail = text => { throw new Error(`config/condor.json: ${text}`); };
  if (config?.mode !== 'paper') fail('mode must be "paper". This code has no way to trade real money');
  const positive = ['contracts', 'width', 'minCredit', 'maxBidAskCost', 'maxQuoteAgeMinutes', 'timeExitMinutesBeforeClose', 'dailyLossLimit'];
  for (const key of positive) if (!(Number.isFinite(config[key]) && config[key] > 0)) fail(`${key} must be a number above 0`);
  if (!Number.isInteger(config.contracts)) fail('contracts must be a whole number');
  if (!(Number.isFinite(config.feePerContract) && config.feePerContract >= 0)) fail('feePerContract must be 0 or more');
  if (!(config.takeProfitFraction > 0 && config.takeProfitFraction < 1)) fail('takeProfitFraction must be between 0 and 1');
  if (config.weeklyLossLimit !== null && !(Number.isFinite(config.weeklyLossLimit) && config.weeklyLossLimit > 0)) {
    fail('weeklyLossLimit must be a number above 0, or null until Mathew sets it');
  }
  if (!Array.isArray(config.symbols) || !config.symbols.length || config.symbols.some(symbol => !/^[A-Z]{1,6}$/.test(symbol))) fail('symbols must be a list of tickers');
  if (minutesOf(config.entryWindow?.from) >= minutesOf(config.entryWindow?.to)) fail('entryWindow must start before it ends');
  const ids = new Set();
  for (const variant of Array.isArray(config.variants) ? config.variants : []) {
    if (!/^[a-z0-9]{1,12}$/.test(variant.id ?? '') || ids.has(variant.id)) fail('each variant needs its own short id');
    ids.add(variant.id);
    if (!(variant.targetDelta > 0 && variant.targetDelta < 0.5 && variant.deltaTolerance > 0)) fail(`${variant.id} needs a targetDelta below 0.5 and a deltaTolerance`);
    if (!(variant.stopMultiple > 1)) fail(`${variant.id} needs a stopMultiple above 1`);
  }
  if (!ids.size) fail('variants must list at least one version');
  return config;
}

const fresh = (at, now, config) => Number.isFinite(at) && now - at <= config.maxQuoteAgeMinutes * 60_000 && at <= now + 60_000;
const usable = (option, now, config) => Boolean(option) && option.bid >= 0 && option.ask > 0 && option.ask >= option.bid &&
  fresh(option.ask_date, now, config);

/** What the condor pays to open and costs to close at the prices on offer, and its midpoint. */
export function condorPrices(legs) {
  const total = pick => LEG_ROLES.reduce((sum, role) => sum + pick(legs[role], isShort(role)), 0);
  return {
    credit: cents(total((leg, short) => (short ? leg.bid : -leg.ask))),
    buyback: cents(total((leg, short) => (short ? leg.ask : -leg.bid))),
    mid: Number(total((leg, short) => (short ? 1 : -1) * (leg.bid + leg.ask) / 2).toFixed(4))
  };
}

const skip = (code, text) => ({ ok: false, reasons: [reason(code, text)] });

/**
 * Picks one version's condor from today's options: on each side the strike closest to the target
 * delta, which must also sit outside support or resistance. It never moves a strike to make a level
 * fit; that is a skip (Mathew's plan, 2026-12-29).
 */
export function pickCondor({ symbol, date, options, quote, support, resistance, variant, config, now }) {
  if (!quote || !(quote.last > 0) || !fresh(quote.trade_date, now, config)) return skip('PRICE_NOT_FRESH', `No ${symbol} price from the last ${config.maxQuoteAgeMinutes} minutes`);
  const price = quote.last;
  if (!(price > support && price < resistance)) {
    return skip('PRICE_OUTSIDE_LEVELS', `${symbol} at $${price} has already left the $${support} to $${resistance} range`);
  }
  const today = options.filter(option => option.underlying === symbol && option.expiration_date === date && usable(option, now, config));
  if (!today.length) return skip('NO_SAME_DAY_QUOTES', `No fresh quotes for ${symbol} options that expire today`);

  const legs = {};
  for (const [type, short, long, side] of [['put', 'shortPut', 'longPut', -1], ['call', 'shortCall', 'longCall', 1]]) {
    const away = option => Math.abs(Math.abs(option.greeks.delta) - variant.targetDelta);
    const [sold] = today.filter(option => option.option_type === type && option.bid > 0 && Number.isFinite(option.greeks?.delta) &&
      (option.strike - price) * side > 0).sort((a, b) => away(a) - away(b) || (b.strike - a.strike) * side);
    if (!sold || away(sold) > variant.deltaTolerance + 1e-9) {
      return skip('NO_STRIKE_AT_DELTA', `No quoted ${symbol} ${type} is near ${Math.round(variant.targetDelta * 100)} delta${sold ? ` (closest is $${sold.strike} at ${Math.round(Math.abs(sold.greeks.delta) * 100)})` : ''}`);
    }
    if (type === 'put' ? sold.strike >= support : sold.strike <= resistance) {
      return skip(type === 'put' ? 'PUT_INSIDE_SUPPORT' : 'CALL_INSIDE_RESISTANCE',
        `The $${sold.strike} ${type} at ${Math.round(Math.abs(sold.greeks.delta) * 100)} delta is not ${type === 'put' ? `below support at $${support}` : `above resistance at $${resistance}`}`);
    }
    const bought = today.find(option => option.option_type === type && Math.abs(option.strike - (sold.strike + side * config.width)) < 1e-9);
    if (!bought) return skip('NO_WING', `No fresh quote for the $${sold.strike + side * config.width} ${type} that protects the $${sold.strike} ${type}`);
    legs[short] = sold;
    legs[long] = bought;
  }

  const prices = condorPrices(legs);
  if (prices.credit < config.minCredit) return skip('TOO_LITTLE_CREDIT', `It pays only $${dollars(prices.credit * 100)}, under the $${dollars(config.minCredit * 100)} minimum`);
  if (prices.credit >= config.width) return skip('BAD_PRICES', 'The quotes pay more than the condor can lose, so they are wrong');
  if (prices.mid - prices.credit > config.maxBidAskCost + 1e-9) {
    return skip('GAP_TOO_WIDE', `The bid-ask gap would cost $${dollars((prices.mid - prices.credit) * 100)} to get in, over the $${dollars(config.maxBidAskCost * 100)} limit`);
  }
  const takeProfit = Math.max(0.01, Math.floor(Number((prices.credit * config.takeProfitFraction * 100).toFixed(6))) / 100);
  // The stop differs by version: at 3 times a 25 delta credit it would sit past the strikes' width.
  const stop = cents(prices.credit * variant.stopMultiple);
  if (stop >= config.width) {
    return skip('STOP_CANNOT_WORK', `The stop would be $${dollars(stop * 100)}, but this condor can never cost more than $${config.width * 100}, so the stop would never trigger`);
  }
  return { ok: true, price, legs, prices, takeProfit, stop };
}

export const feesFor = (config, legsTraded) => dollars(config.feePerContract * legsTraded * config.contracts);

/** The most a trade can lose, with fees to open and to close. */
export const maxLoss = trade => dollars((trade.width - trade.credit) * 100 * trade.quantity + trade.fees.open + trade.fees.close);

/** The result in dollars after fees. */
export const profit = (trade, debit, closeFees) => dollars((trade.credit - debit) * 100 * trade.quantity - trade.fees.open - closeFees);

/**
 * What to do with an open trade at this moment. The Tracker and Action's close both use this, so
 * they can't disagree. `minutesLeft` is the time until the market closes.
 *
 * Profit counts only when the price on offer reaches it. The stop goes by the midpoint, so a wide
 * quote alone can't trigger it. Take profit fills at its own price, because that buyback is an order
 * already waiting. A stop or a time exit fills at the price on offer, which can be worse than the stop.
 */
export function exitSignal({ trade, options, quote, minutesLeft, config, now }) {
  const found = Object.fromEntries(LEG_ROLES.map(role => [role, options.find(option => option.symbol === trade.legs[role].contract)]));
  const timeUp = minutesLeft <= config.timeExitMinutesBeforeClose;
  const unpriced = LEG_ROLES.filter(role => !usable(found[role], now, config)).map(role => trade.legs[role].contract);
  if (unpriced.length) {
    return { action: 'NOT_CHECKED', reasons: [reason('NO_FRESH_QUOTE', `No fresh quote for ${unpriced.join(', ')}`)], timeUp };
  }
  const prices = condorPrices(found);
  // Closing can't be worth more than the distance between the strikes.
  const buyback = Math.min(trade.width, Math.max(0, prices.buyback));
  const spot = quote && fresh(quote.trade_date, now, config) ? quote.last : null;
  const strike = role => trade.legs[role].strike;
  const base = {
    buyback, mid: prices.mid, profitNow: profit(trade, buyback, trade.fees.close), timeUp,
    ...(spot === null ? {} : { price: spot, roomBelow: cents(spot - strike('shortPut')), roomAbove: cents(strike('shortCall') - spot) })
  };
  if (buyback <= trade.takeProfit) return { ...base, action: 'CLOSE', fill: trade.takeProfit, reasons: [reason('TAKE_PROFIT', `It costs $${dollars(buyback * 100)} to buy back`)] };
  if (prices.mid >= trade.stop) return { ...base, action: 'CLOSE', fill: buyback, reasons: [reason('STOP_LOSS', `It is priced at $${dollars(prices.mid * 100)}, at or over the $${dollars(trade.stop * 100)} stop`)] };
  if (timeUp) return { ...base, action: 'CLOSE', fill: buyback, reasons: [reason('TIME', 'It is time to close for the day')] };
  return { ...base, action: 'HOLD', fill: buyback, reasons: [] };
}

/** What the condor is worth at expiration for a closing price of the ETF. */
export function valueAtExpiration(trade, close) {
  const strike = role => trade.legs[role].strike;
  const past = Math.max(strike('shortPut') - close, close - strike('shortCall'), 0);
  return cents(Math.min(trade.width, past));
}
