import { randomUUID } from 'node:crypto';

const DAY = 86_400_000;
const QUOTE_AGE = 30 * 60_000;
// The Action agent's per-trade cap, the same $300 as SWING_MAX_DEBIT_USD in .env.
// One contract costs its planned limit (the ask, rounded to cents) times 100.
export const MAX_DEBIT_PER_TRADE = 300;
export const oneContractCost = ask => Math.round(Math.round(ask * 100) / 100 * 100);
export const NO_CONTRACT_UNDER_CAP = `No contract under the $${MAX_DEBIT_PER_TRADE} cap`;
// Entries need a bid-ask gap of at most 10% of the midpoint; closes still accept up to 20% so a
// trade can always be sold.
export const ENTRY_MAX_SPREAD = 0.10;
export const CLOSE_MAX_SPREAD = 0.20;
const cents = value => Number(value.toFixed(6));
/** Rounds up to the next cent. */
export const ceilCent = value => Math.ceil(cents(value * 100)) / 100;
/** Entry limit: the midpoint of bid and ask, rounded up to the cent, never above the ask. */
export const midLimit = (bid, ask) => Math.min(Math.round(ask * 100) / 100, ceilCent((bid + ask) / 2));
export const TRADIER_FEED = 'Tradier sandbox, 15-minute delay, Greeks unavailable';
export const robinhoodFeed = asOf => `Robinhood, quote as of ${asOf}`;
export const dateOnly = milliseconds => new Date(milliseconds).toISOString().slice(0, 10);

function requireCalendarDate(value) {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || value !== dateOnly(time)) throw new Error('Use a valid YYYY-MM-DD date');
  return time;
}

// The analysis report carries no BUY / SELL / NO ACTION label. The direction comes
// from the Jev Label result (src/swing/jev.mjs): BUY is a call, SELL is a put.
export const OPTION_TYPES = Object.freeze(['call', 'put']);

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

export function describeOptionQuote(option, now, maxSpread = ENTRY_MAX_SPREAD) {
  if (!option || !Number.isFinite(option.bid) || !Number.isFinite(option.ask) ||
      option.bid <= 0 || option.ask < option.bid) return { ok: false, issue: 'missing' };
  const asOfMs = Math.min(quoteTime(option.bid_date), quoteTime(option.ask_date));
  if (!Number.isFinite(asOfMs) || now - asOfMs > QUOTE_AGE || asOfMs > now + 60_000) {
    return { ok: false, issue: 'stale', asOf: Number.isFinite(asOfMs) ? new Date(asOfMs).toISOString() : null };
  }
  const spread = (option.ask - option.bid) / ((option.ask + option.bid) / 2);
  const asOf = new Date(asOfMs).toISOString();
  if (spread > maxSpread) return { ok: false, issue: 'spread', asOf, spread };
  return { ok: true, bid: option.bid, ask: option.ask, asOf, spread };
}

function toCandidate(option, expiration, quote) {
  return {
    contract: option.symbol, strike: option.strike, expiration, multiplier: 100, ...quote,
    openInterest: option.open_interest ?? null, volume: option.volume ?? null,
    ...(option.greeks ? { greeks: option.greeks } : {}),
    ...(option.robinhoodInstrumentId ? { instrumentId: option.robinhoodInstrumentId } : {})
  };
}

export async function screenOptions({ broker, report, summary, type, now = Date.now() }) {
  if (!OPTION_TYPES.includes(type)) throw new Error('Screen needs a call or put direction');
  const base = { analysisRunId: report.run_id, researchRunId: report.source.run_id, ticker: summary.ticker,
    type, createdAt: new Date(now).toISOString() };

  const robinhood = broker.venue === 'robinhood';
  const ticker = summary.ticker;
  const [quotes, expirations, history] = await Promise.all([
    broker.quotes(ticker), broker.expirations(ticker), broker.history(ticker, dateOnly(now - 45 * DAY))
  ]);
  const spot = underlyingPrice(quotes.find(quote => quote.symbol === ticker), now);
  if (spot === null) {
    if (robinhood) throw new Error(`BLOCKED: Robinhood stock quote for ${ticker} is missing or stale. Refusing to use Tradier.`);
    return { ...base, status: 'PASS', reason: 'Fresh stock quote unavailable' };
  }
  const today = requireCalendarDate(dateOnly(now));
  const allExpirations = [...new Set(expirations)];
  const dates = allExpirations.filter(date => {
    const days = (Date.parse(`${date}T00:00:00Z`) - today) / DAY;
    return days >= 60 && days <= 120;
  }).sort().slice(0, 5);
  if (!dates.length) {
    if (robinhood && allExpirations.length === 0) {
      throw new Error(`BLOCKED: Robinhood option chain for ${ticker} is missing from the snapshot. Refusing to use Tradier.`);
    }
    return { ...base, status: 'PASS', reason: 'No contract passed the expiration, liquidity, and quote checks' };
  }
  const chains = await Promise.all(dates.map(date => broker.chain(ticker, date)));
  let sawFresh = false;
  const ranked = chains.flatMap((chain, index) => chain.flatMap(option => {
    const expiration = dates[index];
    const occDate = expiration.replaceAll('-', '').slice(2);
    const occType = type === 'call' ? 'C' : 'P';
    if (option.underlying !== ticker || option.root_symbol !== ticker || option.option_type !== type ||
        option.expiration_date !== expiration || option.contract_size !== 100 || !Number.isFinite(option.strike) ||
        option.symbol !== `${ticker}${occDate}${occType}${String(Math.round(option.strike * 1000)).padStart(8, '0')}`) return [];
    const described = describeOptionQuote(option, now);
    if (!described.ok) {
      if (described.issue === 'spread') sawFresh = true;
      return [];
    }
    sawFresh = true;
    if (!(option.open_interest >= 100 || option.volume >= 10)) return [];
    return [toCandidate(option, expiration, {
      bid: described.bid, ask: described.ask, asOf: described.asOf, spread: described.spread
    })];
  })).sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.spread - b.spread);
  const affordable = ranked.filter(option => oneContractCost(option.ask) <= MAX_DEBIT_PER_TRADE);
  const candidates = affordable.slice(0, 8);
  if (!candidates.length) {
    if (robinhood && !sawFresh) {
      throw new Error(`BLOCKED: Robinhood option quotes for ${ticker} are missing or stale. Refusing to use Tradier.`);
    }
    if (ranked.length) return { ...base, status: 'PASS', reason: NO_CONTRACT_UNDER_CAP };
    return { ...base, status: 'PASS', reason: 'No contract passed the expiration, liquidity, and quote checks' };
  }

  const oldest = candidates.map(option => option.asOf).sort()[0];
  return { ...base, status: 'CANDIDATES', spot, venue: robinhood ? 'robinhood' : 'tradier',
    feed: robinhood ? robinhoodFeed(oldest) : TRADIER_FEED,
    stockBars: history.slice(-20),
    evidence: summary.keyEvidence, rationale: summary.evidenceAssessment, candidates };
}

/**
 * Re-read the selected contract from a Robinhood snapshot so a proposal cannot keep
 * bid, ask, open interest, volume, or asOf that came from the Tradier sandbox.
 */
export async function repriceFromRobinhood({ broker, screen, contract, now = Date.now() }) {
  if (broker?.venue !== 'robinhood') {
    throw new Error('BLOCKED: Robinhood quote data is required. Refusing to use Tradier.');
  }
  const selected = screen.candidates?.find(option => option.contract === contract);
  if (screen.status !== 'CANDIDATES' || !selected) throw new Error('Select a contract from the saved chain screen');
  const [stockQuotes, chain] = await Promise.all([
    broker.quotes(screen.ticker), broker.chain(screen.ticker, selected.expiration)
  ]);
  const spot = underlyingPrice(stockQuotes.find(quote => quote.symbol === screen.ticker), now);
  if (spot === null) {
    throw new Error(`BLOCKED: Robinhood stock quote for ${screen.ticker} is missing or stale. Refusing to use Tradier.`);
  }
  const option = chain.find(item => item.symbol === contract);
  if (!option) {
    throw new Error(`BLOCKED: Robinhood option quote for ${contract} is missing from the snapshot. Refusing to use Tradier.`);
  }
  const described = describeOptionQuote(option, now);
  if (!described.ok && described.issue !== 'spread') {
    throw new Error(`BLOCKED: Robinhood option quote for ${contract} is ${described.issue}. Refusing to use Tradier.`);
  }
  if (!described.ok) throw new Error('Contract quote failed the spread or freshness check');
  if (!(option.open_interest >= 100 || option.volume >= 10)) {
    throw new Error('Contract failed the open-interest or volume check');
  }
  const quote = { bid: described.bid, ask: described.ask, asOf: described.asOf, spread: described.spread };
  return {
    ...screen, spot, venue: 'robinhood', feed: robinhoodFeed(described.asOf),
    candidates: [toCandidate(option, selected.expiration, quote)]
  };
}

export function planOption(screen, { contract, exitDate, invalidation, earningsDate, earningsUrl }, now = Date.now()) {
  const selected = screen.candidates?.find(option => option.contract === contract);
  if (screen.status !== 'CANDIDATES' || !selected) throw new Error('Select a contract from the saved chain screen');
  if (now - Date.parse(selected.asOf) > QUOTE_AGE) {
    throw new Error(screen.venue === 'robinhood'
      ? `BLOCKED: Robinhood option quote for ${selected.contract} is stale (as of ${selected.asOf}). Refusing to use Tradier.`
      : 'Run a new screen before proposing a trade');
  }
  const today = requireCalendarDate(dateOnly(now));
  const exit = requireCalendarDate(exitDate);
  if (exit <= today || exit > today + 60 * DAY || exitDate >= selected.expiration) {
    throw new Error('Choose an exit date within 60 calendar days and before expiration');
  }
  if (!Number.isFinite(invalidation) || invalidation <= 0 ||
      (screen.type === 'call' ? invalidation >= screen.spot : invalidation <= screen.spot)) {
    throw new Error('Choose an underlying invalidation price on the adverse side of the stock quote');
  }
  if (new URL(earningsUrl).protocol !== 'https:') throw new Error('Use an HTTPS issuer calendar source');
  if (earningsDate !== 'none') {
    const earnings = requireCalendarDate(earningsDate);
    if (earnings >= today && earnings <= exit) throw new Error('PASS: earnings fall within the holding period');
  }
  // The order goes in at the midpoint. The ask is the most any later step-up may pay, so the
  // $300 cap is checked against the ask.
  const limit = midLimit(selected.bid, selected.ask);
  const maxLimit = Math.round(selected.ask * 100) / 100;
  if (oneContractCost(selected.ask) > MAX_DEBIT_PER_TRADE) {
    throw new Error(`PASS: ${selected.contract} costs $${oneContractCost(selected.ask)} for one contract, over the $${MAX_DEBIT_PER_TRADE} per-trade cap`);
  }
  return {
    id: randomUUID(), analysisRunId: screen.analysisRunId, researchRunId: screen.researchRunId,
    ticker: screen.ticker, type: screen.type, evidence: screen.evidence, rationale: screen.rationale,
    ...selected, spot: screen.spot, feed: screen.venue === 'robinhood' ? robinhoodFeed(selected.asOf) : screen.feed,
    plannedLimit: limit, maxLimit, maxLossBeforeFees: Math.round(limit * 100),
    exitDate, invalidation, earningsDate, earningsUrl, createdAt: new Date(now).toISOString()
  };
}
