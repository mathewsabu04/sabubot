/**
 * How far a pick's stock has already moved since the news behind its label, and how far it still
 * has to go for the spread to reach the take-profit line. It answers "am I late to this news?" so
 * Mathew can judge. It is information only: it never blocks, ranks, or changes a pick.
 */
import { dateOnly } from './plans.mjs';
import { lastCloseBefore } from './robinhood-raw.mjs';
import { TAKE_PROFIT_PCT, recoveryCheck } from './tracker.mjs';

const round = (value, places) => Number(value.toFixed(places));
const easternDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
const calendarDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const newsDay = iso => easternDay.format(new Date(iso));

/** One post's starting price: the last regular close before it was published. */
function startOf({ post, impact }, history) {
  const closeDate = lastCloseBefore(Date.parse(post.publishedAt));
  const close = history.find(bar => bar.date === closeDate)?.close;
  if (!(close > 0)) return null;
  return { publishedAt: post.publishedAt, url: post.url, strength: impact.strength, closeDate, close };
}

/**
 * The news to measure from, read from the request Jev answered (approvedPosts and signalNotes, up
 * to 14 days old). Only news pointing the label's way counts: bullish for a call spread, bearish
 * for a put spread. `main` is the strongest such post (the earliest if tied), `first` the earliest.
 */
export function newsMove({ ticker, request, type, history, spot }) {
  const wanted = type === 'call' ? 'bullish' : 'bearish';
  const posts = new Map((request?.state?.approvedPosts ?? []).map(post => [post.url, post]));
  const matching = (request?.state?.signalNotes ?? [])
    .map(note => ({ post: posts.get(note.url), impact: note.impact }))
    .filter(({ post, impact }) => impact?.direction === wanted && Number.isFinite(Date.parse(post?.publishedAt)))
    .sort((a, b) => Date.parse(a.post.publishedAt) - Date.parse(b.post.publishedAt));
  const base = { ticker, type, main: null, first: null };
  if (!matching.length) return withLine({ ...base, note: `no ${wanted} news to measure from` }, spot);
  const strongest = matching.reduce((best, item) => (item.impact.strength > best.impact.strength ? item : best));
  const main = startOf(strongest, history);
  const first = startOf(matching[0], history);
  if (main) return withLine({ ...base, main, first }, spot);
  return withLine({ ...base, first, note: `no closing price from just before the news on ${newsDay(strongest.post.publishedAt)}` }, spot);
}

/** The stock move this spread needs by its exit date to be worth the take-profit price. */
function targetMove({ plan, limit, mids, spot, now }) {
  const check = recoveryCheck({ plan, entry: limit * (1 + TAKE_PROFIT_PCT / 100), spot, mids, today: dateOnly(now) });
  if (!Number.isFinite(check.requiredMovePct)) return null;
  return { gainPct: TAKE_PROFIT_PCT, exitDate: plan.exitDate, stockPrice: check.breakEvenStockPrice,
    requiredMovePct: check.requiredMovePct, typicalMovePct: check.expectedMovePct };
}

const moved = pct => (pct === 0 ? 'unchanged' : `${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}%`);

/** Measures the saved starting prices against this stock price and writes the sentence to show. */
function withLine({ ticker, type, main, first, note, target = null }, spot) {
  const measure = start => start && { ...start, changePct: round((spot / start.close - 1) * 100, 1) };
  const result = { ticker, type, spot, main: measure(main), first: measure(first), target, ...(note ? { note } : {}) };
  const parts = [];
  if (result.main) {
    const kind = type === 'call' ? 'good' : 'bad';
    const earlier = result.first && result.first.closeDate !== result.main.closeDate
      ? `, and ${moved(result.first.changePct)} since the first ${kind} news in the last 14 days (${newsDay(result.first.publishedAt)})` : '';
    parts.push(`${ticker} is ${moved(result.main.changePct)} since its main news (${newsDay(result.main.publishedAt)})${earlier}.`);
  } else {
    parts.push(`${ticker}'s move since the news is unknown: ${note}.`);
  }
  if (target) {
    const by = calendarDay.format(new Date(`${target.exitDate}T00:00:00Z`));
    const needed = type === 'call' ? target.requiredMovePct : -target.requiredMovePct;
    parts.push(needed > 0
      ? `From here it needs to ${type === 'call' ? 'rise' : 'fall'} ${needed}%, to $${target.stockPrice.toFixed(2)}, by ${by} for the spread to be up ${target.gainPct}%; a typical move by then is about ${target.typicalMovePct}% either way.`
      : `The spread can be up ${target.gainPct}% by ${by} even if the stock stays where it is.`);
  }
  return { ...result, line: parts.join(' ') };
}

/**
 * The same measurement for a proposal or ticket, at its own stock price and entry limit. Returns
 * null for a proposal saved before this existed.
 */
export function priceMoveFor({ priceMove, plan, limit, mids, spot, now }) {
  if (!priceMove) return null;
  return withLine({ ...priceMove, target: targetMove({ plan, limit, mids, spot, now }) }, spot);
}
