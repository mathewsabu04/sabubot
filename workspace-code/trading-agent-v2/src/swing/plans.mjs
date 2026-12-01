import { randomUUID } from 'node:crypto';
import { decideTicker } from '../analysis/decision.mjs';

const DAY = 86_400_000;
const QUOTE_AGE = 30 * 60_000; // The sandbox feed is delayed by 15 minutes.
export const dateOnly = milliseconds => new Date(milliseconds).toISOString().slice(0, 10);

function requireCalendarDate(value) {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || value !== dateOnly(time)) throw new Error('Use a valid YYYY-MM-DD date');
  return time;
}

// BUY -> buy a call, SELL -> buy a put. The label is re-derived from the signals
// so a report from before the decision rule (or a hand-edited one) cannot slip through.
export function tradeDirection(summary) {
  const decision = decideTicker(summary.signals);
  if (decision !== summary.decision) return null;
  if (decision === 'BUY') return 'call';
  if (decision === 'SELL') return 'put';
  return null;
}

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

export function optionQuote(option, now) {
  if (!option || !Number.isFinite(option.bid) || !Number.isFinite(option.ask) ||
      option.bid <= 0 || option.ask < option.bid) return null;
  const asOf = Math.min(quoteTime(option.bid_date), quoteTime(option.ask_date));
  if (!Number.isFinite(asOf) || now - asOf > QUOTE_AGE || asOf > now + 60_000) return null;
  const spread = (option.ask - option.bid) / ((option.ask + option.bid) / 2);
  if (spread > 0.20) return null;
  return { bid: option.bid, ask: option.ask, asOf: new Date(asOf).toISOString(), spread };
}

export async function screenOptions({ broker, report, summary, now = Date.now() }) {
  const type = tradeDirection(summary);
  const base = { analysisRunId: report.run_id, researchRunId: report.source.run_id, ticker: summary.ticker,
    decision: summary.decision ?? null, createdAt: new Date(now).toISOString() };
  if (!type) return { ...base, status: 'PASS', reason: 'No confirmed, unconflicted directional stock judgment' };

  const ticker = summary.ticker;
  const [quotes, expirations, history] = await Promise.all([
    broker.quotes(ticker), broker.expirations(ticker), broker.history(ticker, dateOnly(now - 45 * DAY))
  ]);
  const spot = underlyingPrice(quotes.find(quote => quote.symbol === ticker), now);
  if (spot === null) return { ...base, status: 'PASS', reason: 'Fresh stock quote unavailable' };
  const today = requireCalendarDate(dateOnly(now));
  const dates = [...new Set(expirations)].filter(date => {
    const days = (Date.parse(`${date}T00:00:00Z`) - today) / DAY;
    return days >= 30 && days <= 60;
  }).sort().slice(0, 5);
  const chains = await Promise.all(dates.map(date => broker.chain(ticker, date)));
  const candidates = chains.flatMap((chain, index) => chain.flatMap(option => {
    const expiration = dates[index];
    const occDate = expiration.replaceAll('-', '').slice(2);
    const occType = type === 'call' ? 'C' : 'P';
    if (option.underlying !== ticker || option.root_symbol !== ticker || option.option_type !== type ||
        option.expiration_date !== expiration || option.contract_size !== 100 || !Number.isFinite(option.strike) ||
        option.symbol !== `${ticker}${occDate}${occType}${String(Math.round(option.strike * 1000)).padStart(8, '0')}` ||
        !(option.open_interest >= 100 || option.volume >= 10)) return [];
    const quote = optionQuote(option, now);
    if (!quote) return [];
    return [{ contract: option.symbol, strike: option.strike, expiration, multiplier: 100,
      ...quote, openInterest: option.open_interest ?? null, volume: option.volume ?? null }];
  })).sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.spread - b.spread).slice(0, 8);
  if (!candidates.length) return { ...base, status: 'PASS', reason: 'No contract passed the expiration, liquidity, and quote checks' };

  return { ...base, status: 'CANDIDATES', type, spot, feed: 'Tradier sandbox, 15-minute delay, Greeks unavailable',
    stockBars: history.slice(-20),
    evidence: summary.evidenceForDecision, rationale: summary.decisionRationale, candidates };
}

export function planOption(screen, { contract, exitDate, invalidation, earningsDate, earningsUrl }, now = Date.now()) {
  const selected = screen.candidates?.find(option => option.contract === contract);
  if (screen.status !== 'CANDIDATES' || !selected) throw new Error('Select a contract from the saved chain screen');
  if (now - Date.parse(selected.asOf) > QUOTE_AGE) throw new Error('Run a new screen before proposing a trade');
  const today = requireCalendarDate(dateOnly(now));
  const exit = requireCalendarDate(exitDate);
  if (exit <= today || exit > today + 14 * DAY || exitDate >= selected.expiration) {
    throw new Error('Choose an exit date within 14 calendar days and before expiration');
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
  const limit = Math.round(selected.ask * 100) / 100;
  return {
    id: randomUUID(), analysisRunId: screen.analysisRunId, researchRunId: screen.researchRunId,
    ticker: screen.ticker, type: screen.type, evidence: screen.evidence, rationale: screen.rationale,
    ...selected, feed: screen.feed, plannedLimit: limit, maxLossBeforeFees: Math.round(limit * 100),
    exitDate, invalidation, earningsDate, earningsUrl, createdAt: new Date(now).toISOString()
  };
}
