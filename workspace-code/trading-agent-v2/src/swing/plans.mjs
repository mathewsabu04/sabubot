import { randomUUID } from 'node:crypto';

/**
 * Debit spreads only. A Jev BUY becomes a bull call spread (buy a call near the stock price, sell
 * a higher call, same expiration); a Jev SELL becomes a bear put spread (buy a put near the stock
 * price, sell a lower put). The spread's cost, paid up front, is the most it can lose.
 */

const DAY = 86_400_000;
const QUOTE_AGE = 30 * 60_000;
// The Action agent's per-trade cap, the same $300 as SWING_MAX_DEBIT_USD in .env. A spread costs
// its net price times 100. The cap is checked against the spread's natural ask (long ask minus
// short bid), the most any entry or step-up may pay.
export const MAX_DEBIT_PER_TRADE = 300;
export const spreadCost = price => Math.round(Math.round(price * 100) / 100 * 100);
export const NO_SPREAD_UNDER_CAP = `No spread under the $${MAX_DEBIT_PER_TRADE} cap whose top value is at least double its cost`;
export const NO_CONTRACTS = 'No contracts passed the expiration, liquidity, and quote checks';
// Each leg needs a bid-ask gap of at most 10% of its midpoint to enter; closes still accept up to
// 20% so a trade can always be sold.
export const ENTRY_MAX_GAP = 0.10;
export const CLOSE_MAX_GAP = 0.20;
// The long leg is one of the strikes nearest the stock price; the screen keeps the best pairs.
export const LONG_STRIKES = 3;
export const MAX_CANDIDATES = 8;
// How long a swing trade is meant to be held (Mathew's decision, 2026-12-15; it was 2 to 8 weeks).
// Jev's questions use the text; a proposal's exit date may be at most MAX_HOLD_DAYS away. A stock
// that can't be held MIN_HOLD_DAYS before its earnings gets no trade.
export const HOLDING_PERIOD = '2 to 4 weeks';
export const MIN_HOLD_DAYS = 14;
export const MAX_HOLD_DAYS = 28;
// The exit check sells a spread with this many days or fewer to expiration, so a proposal's exit
// date may be no later than this many days before expiration.
export const NEAR_EXPIRATION_DAYS = 7;
// Days to expiration the screen keeps (Mathew's decision, 2026-12-22; it was 35 to 60). 21 is the
// shortest hold (2 weeks) plus the 7 days above. A spread under 35 days can't be held the full 28.
export const MIN_EXPIRATION_DAYS = 21;
export const MAX_EXPIRATION_DAYS = 38;
export const STRATEGIES = Object.freeze({ call: 'bull_call_spread', put: 'bear_put_spread' });
export const STRATEGY_NAMES = Object.freeze({ call: 'bull call spread', put: 'bear put spread' });

const round2 = value => Math.round(value * 100) / 100;
const cents = value => Number(value.toFixed(6));
/** Rounds up to the next cent. */
export const ceilCent = value => Math.ceil(cents(value * 100)) / 100;
/** Rounds down to the cent. */
export const floorCent = value => Math.floor(cents(value * 100)) / 100;
/** Entry limit: the midpoint of bid and ask, rounded up to the cent, never above the ask. */
export const midLimit = (bid, ask) => Math.min(round2(ask), ceilCent((bid + ask) / 2));
/** First close limit: the midpoint of bid and ask, rounded down to the cent, never below the bid. */
export const closeMidLimit = (bid, ask) => Math.max(round2(bid), floorCent((bid + ask) / 2));
export const robinhoodFeed = asOf => `Robinhood, quote as of ${asOf}`;
export const dateOnly = milliseconds => new Date(milliseconds).toISOString().slice(0, 10);

function requireCalendarDate(value) {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || value !== dateOnly(time)) throw new Error('Use a valid YYYY-MM-DD date');
  return time;
}

// The analysis report carries no BUY / SELL / NO ACTION label. The direction comes from the Jev
// Label result (src/swing/jev.mjs): BUY is a call spread, SELL is a put spread.
export const OPTION_TYPES = Object.freeze(['call', 'put']);

/** True for a saved debit-spread proposal; older single-option proposals are not tradable. */
export const isSpreadPlan = plan => Boolean(plan && STRATEGIES[plan.type] === plan.strategy &&
  plan.legs?.long?.contract && plan.legs?.short?.contract);

/** Both contracts of a spread proposal, long first. */
export const legContracts = plan => [plan.legs.long.contract, plan.legs.short.contract];

function quoteTime(value) {
  if (!Number.isFinite(value) || value <= 0) return NaN;
  return value < 1e12 ? value * 1000 : value;
}

export function underlyingPrice(quote, now) {
  const asOf = quoteTime(quote?.trade_date);
  if (!Number.isFinite(asOf) || now - asOf > QUOTE_AGE || asOf > now + 60_000 ||
      !Number.isFinite(quote.last) || quote.last <= 0) return null;
  return quote.last;
}

/** One leg's quote: fresh, with a bid, and a bid-ask gap within maxGap of its midpoint. */
export function describeOptionQuote(option, now, maxGap = ENTRY_MAX_GAP) {
  if (!option || !Number.isFinite(option.bid) || !Number.isFinite(option.ask) ||
      option.bid <= 0 || option.ask < option.bid) return { ok: false, issue: 'missing' };
  const asOfMs = Math.min(quoteTime(option.bid_date), quoteTime(option.ask_date));
  if (!Number.isFinite(asOfMs) || now - asOfMs > QUOTE_AGE || asOfMs > now + 60_000) {
    return { ok: false, issue: 'stale', asOf: Number.isFinite(asOfMs) ? new Date(asOfMs).toISOString() : null };
  }
  const gap = (option.ask - option.bid) / ((option.ask + option.bid) / 2);
  const asOf = new Date(asOfMs).toISOString();
  if (gap > maxGap) return { ok: false, issue: 'gap', asOf, gap };
  return { ok: true, bid: option.bid, ask: option.ask, asOf, gap };
}

/**
 * Net prices of a debit spread from its legs' quotes: the natural bid (long bid minus short ask,
 * what closing pays now), the natural ask (long ask minus short bid, what opening costs now), and
 * the midpoint (Robinhood's mark).
 */
export function spreadQuote(long, short) {
  return {
    bid: round2(long.bid - short.ask),
    ask: round2(long.ask - short.bid),
    mid: Number((((long.bid + long.ask) - (short.bid + short.ask)) / 2).toFixed(4))
  };
}

const liquid = option => option.open_interest >= 100 || option.volume >= 10;

function matchesContract(option, ticker, type, expiration) {
  const occDate = expiration.replaceAll('-', '').slice(2);
  const occType = type === 'call' ? 'C' : 'P';
  return option.underlying === ticker && option.root_symbol === ticker && option.option_type === type &&
    option.expiration_date === expiration && option.contract_size === 100 && Number.isFinite(option.strike) &&
    option.symbol === `${ticker}${occDate}${occType}${String(Math.round(option.strike * 1000)).padStart(8, '0')}`;
}

function toLeg(option, quote) {
  return {
    contract: option.symbol, strike: option.strike, bid: quote.bid, ask: quote.ask, asOf: quote.asOf, gap: quote.gap,
    openInterest: option.open_interest ?? null, volume: option.volume ?? null,
    ...(option.robinhoodInstrumentId ? { instrumentId: option.robinhoodInstrumentId } : {}),
    ...(option.greeks ? { greeks: option.greeks } : {})
  };
}

/**
 * Prices one long/short pair. It fits when it costs money to open, its natural ask is within the
 * $300 cap, and its top value (the strike width) is at least double that natural ask, so the most
 * it can make is at least the most it can lose at any entry price we would pay.
 */
export function priceSpread({ type, expiration, long, short }) {
  const quote = spreadQuote(long, short);
  const width = round2(Math.abs(short.strike - long.strike));
  if (!(quote.mid > 0) || !(quote.ask > 0)) return { ok: false, reason: 'The spread has no positive price' };
  const maxLimit = quote.ask;
  if (spreadCost(maxLimit) > MAX_DEBIT_PER_TRADE) {
    return { ok: false, reason: `The spread costs up to $${spreadCost(maxLimit)}, over the $${MAX_DEBIT_PER_TRADE} per-trade cap` };
  }
  if (Math.round(maxLimit * 100) * 2 > Math.round(width * 100)) {
    return { ok: false, reason: `The spread costs up to $${spreadCost(maxLimit)} but is worth at most $${Math.round(width * 100)}; its top value must be at least double its cost` };
  }
  const plannedLimit = midLimit(quote.bid, quote.ask);
  return {
    ok: true, expiration, width, long, short, bid: quote.bid, ask: quote.ask, mid: quote.mid,
    asOf: [long.asOf, short.asOf].sort()[0],
    plannedLimit, maxLimit, cost: spreadCost(plannedLimit), maxCost: spreadCost(maxLimit),
    maxValue: Math.round(width * 100), maxGain: Math.round((width - plannedLimit) * 100),
    rewardToRisk: round2((width - plannedLimit) / plannedLimit),
    breakeven: round2(type === 'call' ? long.strike + plannedLimit : long.strike - plannedLimit)
  };
}

const candidateOf = ({ ok, ...rest }) => rest;
const blocked = message => new Error(`BLOCKED: ${message}`);

export async function screenSpreads({ broker, report, summary, type, now = Date.now() }) {
  if (!OPTION_TYPES.includes(type)) throw new Error('Screen needs a call or put direction');
  if (broker?.venue !== 'robinhood') throw blocked('Robinhood quote data is required');
  const ticker = summary.ticker;
  const base = { analysisRunId: report.run_id, researchRunId: report.source.run_id, ticker,
    type, strategy: STRATEGIES[type], createdAt: new Date(now).toISOString() };

  const [quotes, expirations, history] = await Promise.all([
    broker.quotes(ticker), broker.expirations(ticker), broker.history(ticker, dateOnly(now - 45 * DAY))
  ]);
  const spot = underlyingPrice(quotes.find(quote => quote.symbol === ticker), now);
  if (spot === null) throw blocked(`Robinhood stock quote for ${ticker} is missing or stale`);
  const today = requireCalendarDate(dateOnly(now));
  const allExpirations = [...new Set(expirations)];
  const dates = allExpirations.filter(date => {
    const days = (Date.parse(`${date}T00:00:00Z`) - today) / DAY;
    return days >= MIN_EXPIRATION_DAYS && days <= MAX_EXPIRATION_DAYS;
  }).sort().slice(0, 5);
  if (!dates.length) {
    if (allExpirations.length === 0) throw blocked(`Robinhood option chain for ${ticker} is missing from the snapshot`);
    return { ...base, status: 'PASS', reason: NO_CONTRACTS };
  }
  const chains = await Promise.all(dates.map(date => broker.chain(ticker, date)));
  let sawFresh = false;
  let pairsTried = 0;
  const spreads = [];
  chains.forEach((chain, index) => {
    const expiration = dates[index];
    const legs = chain.flatMap(option => {
      if (!matchesContract(option, ticker, type, expiration)) return [];
      const described = describeOptionQuote(option, now, ENTRY_MAX_GAP);
      if (!described.ok) {
        if (described.issue === 'gap') sawFresh = true;
        return [];
      }
      sawFresh = true;
      return liquid(option) ? [toLeg(option, described)] : [];
    });
    const longs = [...legs].sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot)).slice(0, LONG_STRIKES);
    for (const long of longs) {
      for (const short of legs) {
        if (type === 'call' ? short.strike <= long.strike : short.strike >= long.strike) continue;
        pairsTried += 1;
        const priced = priceSpread({ type, expiration, long, short });
        if (priced.ok) spreads.push(candidateOf(priced));
      }
    }
  });
  const candidates = spreads.sort((a, b) =>
    Math.abs(a.long.strike - spot) - Math.abs(b.long.strike - spot) || b.rewardToRisk - a.rewardToRisk ||
    a.expiration.localeCompare(b.expiration) || a.width - b.width).slice(0, MAX_CANDIDATES);
  if (!candidates.length) {
    if (!sawFresh) throw blocked(`Robinhood option quotes for ${ticker} are missing or stale`);
    return { ...base, status: 'PASS', reason: pairsTried ? NO_SPREAD_UNDER_CAP : NO_CONTRACTS };
  }
  const oldest = candidates.map(option => option.asOf).sort()[0];
  return { ...base, status: 'CANDIDATES', spot, venue: 'robinhood', feed: robinhoodFeed(oldest),
    stockBars: history.slice(-20), evidence: summary.keyEvidence, rationale: summary.evidenceAssessment, candidates };
}

function selectedSpread(screen, long, short) {
  const selected = screen.candidates?.find(item => item.long?.contract === long && item.short?.contract === short);
  if (screen.status !== 'CANDIDATES' || !selected) {
    throw new Error('Select a spread from the saved screen: its long contract, then its short contract');
  }
  return selected;
}

/**
 * Re-read both legs from a fresh Robinhood snapshot so a proposal is priced from the latest
 * quotes, not the screen's.
 */
export async function repriceSpread({ broker, screen, long, short, now = Date.now() }) {
  if (broker?.venue !== 'robinhood') throw blocked('Robinhood quote data is required');
  const selected = selectedSpread(screen, long, short);
  const [stockQuotes, chain] = await Promise.all([
    broker.quotes(screen.ticker), broker.chain(screen.ticker, selected.expiration)
  ]);
  const spot = underlyingPrice(stockQuotes.find(quote => quote.symbol === screen.ticker), now);
  if (spot === null) throw blocked(`Robinhood stock quote for ${screen.ticker} is missing or stale`);
  const legs = {};
  for (const [role, contract] of [['long', long], ['short', short]]) {
    const option = chain.find(item => item.symbol === contract);
    if (!option) throw blocked(`Robinhood option quote for ${contract} is missing from the snapshot`);
    const described = describeOptionQuote(option, now, ENTRY_MAX_GAP);
    if (!described.ok && described.issue !== 'gap') {
      throw blocked(`Robinhood option quote for ${contract} is ${described.issue}`);
    }
    if (!described.ok) throw new Error(`The ${role} leg ${contract} has a bid-ask gap over ${ENTRY_MAX_GAP * 100}%`);
    if (!liquid(option)) throw new Error(`The ${role} leg ${contract} failed the open-interest or volume check`);
    legs[role] = toLeg(option, described);
  }
  const priced = priceSpread({ type: screen.type, expiration: selected.expiration, ...legs });
  if (!priced.ok) throw new Error(`PASS: ${priced.reason}`);
  return { ...screen, spot, venue: 'robinhood', feed: robinhoodFeed(priced.asOf), candidates: [candidateOf(priced)] };
}

/**
 * Why earnings rule out a new trade, or null. `earnings` is the window code looked up
 * (earnings.mjs); a missing one, or one for another stock, rules the trade out too. `from` checks
 * that the shortest hold fits before earnings, and `exitDate` that this exit date does.
 */
export function earningsConflict(earnings, { ticker, from, exitDate }) {
  if (!earnings || earnings.ticker !== ticker) return `the earnings date for ${ticker} was not checked`;
  const { latestExit, line } = earnings;
  if (!latestExit) return line;
  if (from && latestExit < dateOnly(requireCalendarDate(from) + MIN_HOLD_DAYS * DAY)) {
    return `${line} That leaves less than the ${MIN_HOLD_DAYS}-day shortest hold`;
  }
  if (exitDate && exitDate > latestExit) return `${line} The exit date ${exitDate} is too late`;
  return null;
}

export function planSpread(screen, { long, short, exitDate, invalidation, earnings }, now = Date.now()) {
  const selected = selectedSpread(screen, long, short);
  if (now - Date.parse(selected.asOf) > QUOTE_AGE) {
    throw blocked(`Robinhood quotes for this spread are stale (as of ${selected.asOf})`);
  }
  const today = requireCalendarDate(dateOnly(now));
  const exit = requireCalendarDate(exitDate);
  const latestExit = Math.min(today + MAX_HOLD_DAYS * DAY,
    requireCalendarDate(selected.expiration) - NEAR_EXPIRATION_DAYS * DAY);
  if (exit <= today || exit > latestExit) {
    throw new Error(`Choose an exit date after today and by ${dateOnly(latestExit)}: within ${MAX_HOLD_DAYS} calendar days ` +
      `and at least ${NEAR_EXPIRATION_DAYS} days before the ${selected.expiration} expiration`);
  }
  if (!Number.isFinite(invalidation) || invalidation <= 0 ||
      (screen.type === 'call' ? invalidation >= screen.spot : invalidation <= screen.spot)) {
    throw new Error('Choose an underlying invalidation price on the adverse side of the stock quote');
  }
  const conflict = earningsConflict(earnings, { ticker: screen.ticker, from: dateOnly(now), exitDate });
  if (conflict) throw new Error(`PASS: ${conflict}`);
  for (const leg of [selected.long, selected.short]) {
    if (!leg.instrumentId) throw blocked(`the screen has no Robinhood option id for ${leg.contract}`);
  }
  const priced = priceSpread({ type: screen.type, expiration: selected.expiration, long: selected.long, short: selected.short });
  if (!priced.ok) throw new Error(`PASS: ${priced.reason}`);
  return {
    id: randomUUID(), analysisRunId: screen.analysisRunId, researchRunId: screen.researchRunId,
    ticker: screen.ticker, type: screen.type, strategy: STRATEGIES[screen.type],
    evidence: screen.evidence, rationale: screen.rationale,
    expiration: priced.expiration, width: priced.width, legs: { long: priced.long, short: priced.short },
    bid: priced.bid, ask: priced.ask, mid: priced.mid, asOf: priced.asOf,
    spot: screen.spot, feed: robinhoodFeed(priced.asOf),
    // The order goes in at the midpoint. The natural ask is the most any step-up may pay.
    plannedLimit: priced.plannedLimit, maxLimit: priced.maxLimit,
    maxLossBeforeFees: priced.cost, maxValue: priced.maxValue, maxGainBeforeFees: priced.maxGain,
    breakeven: priced.breakeven,
    exitDate, invalidation, earnings, createdAt: new Date(now).toISOString()
  };
}
