/**
 * Turn a Jev Label result into an option direction for the screen.
 *
 * Jev Label (grok-bot/jev.md) saves outputs/analysis-runs/<id>/jev/labels.json. A final
 * BUY becomes a call and a final SELL becomes a put. NO_ACTION, a missing ticker, a label
 * that fails the 0.6 close-call check, or one with no confirmed news behind it gives no
 * direction, so nothing is screened. The confirmed news must also be new: older news can make a
 * label stronger or weaker, but it can't start a trade. Code never turns a label into BUY or SELL;
 * it only holds one back as NO_ACTION, and labels.json keeps Jev's own choice beside it.
 */
import { lastCloseBefore, sessionBefore, sinceOpenOf } from './robinhood-raw.mjs';

export const JEV_GATE = 0.6;
/**
 * News is new until the stock market has had this many full trading days to react to it
 * (Mathew's decision, 2026-12-28).
 */
export const NEW_NEWS_DAYS = 2;
const DIRECTIONS = Object.freeze({ BUY: 'call', SELL: 'put' });
const NEWS_DIRECTION = Object.freeze({ BUY: 'bullish', SELL: 'bearish' });

/**
 * Links to the posts that back a BUY or SELL: the Signal stage marked them confirmed (from a
 * primary source), pointing the label's way, with some effect (strength 1 or more). With none, the
 * label is held back as NO_ACTION (Mathew's decision, 2026-12-23).
 */
export function confirmingNews(signalNotes, label) {
  const wanted = NEWS_DIRECTION[label];
  if (!wanted) return [];
  return (signalNotes ?? []).filter(({ impact }) =>
    impact?.confirmed === true && impact.direction === wanted && impact.strength > 0).map(note => note.url);
}

/**
 * The trading day (YYYY-MM-DD) whose 9:30 AM Eastern open starts the new news at this moment: the
 * NEW_NEWS_DAYS-th trading day back that has already closed. On a Wednesday morning that is Monday.
 */
export function newNewsSince(milliseconds) {
  let day = lastCloseBefore(milliseconds);
  for (let count = 1; count < NEW_NEWS_DAYS; count += 1) day = sessionBefore(day);
  return day;
}

/** `new` or `older` for a post, at this moment. A post with no readable time is `older`. */
export const newsAge = (publishedAt, milliseconds) =>
  sinceOpenOf(newNewsSince(milliseconds), Date.parse(publishedAt)) ? 'new' : 'older';

/**
 * The confirmed news behind a label, read from the request Jev answered: every link in the 14-day
 * window, and the ones that are still new at this moment.
 */
export function labelBacking({ request, label, at }) {
  const publishedAt = new Map((request?.state?.approvedPosts ?? []).map(post => [post.url, post.publishedAt]));
  const confirmedNews = confirmingNews(request?.state?.signalNotes, label);
  return { confirmedNews, newConfirmedNews: confirmedNews.filter(url => newsAge(publishedAt.get(url), at) === 'new') };
}

export function jevDirection(labels, analysisRunId, ticker) {
  if (!labels || typeof labels !== 'object' || !Array.isArray(labels.labels)) {
    throw new Error('Jev labels not found or malformed; run Jev Label first (grok-bot/jev.md)');
  }
  if (labels.analysisRunId !== analysisRunId) throw new Error('Jev labels belong to a different analysis run');
  const entry = labels.labels.find(item => item?.ticker === ticker);
  if (!entry) throw new Error(`Jev has no label for ${ticker} in this run`);
  const label = entry.finalLabel;
  if (label === 'NO_ACTION') {
    return { ticker, label, direction: null, reason: entry.unconfirmed === true
      ? `Jev said ${entry.jevChoice}, but no confirmed news backs it`
      : entry.oldNewsOnly === true
        ? `Jev said ${entry.jevChoice}, but the confirmed news behind it is more than ${NEW_NEWS_DAYS} trading days old`
        : 'Jev label is NO_ACTION' };
  }
  const type = DIRECTIONS[label];
  if (!type) throw new Error(`Unknown Jev label for ${ticker}: ${label}`);
  const gate = Math.max(JEV_GATE, Number(labels.closeCallLine) || 0);
  const probability = Number(entry.probabilities?.[label]);
  const top = Math.max(...['BUY', 'SELL', 'NO_ACTION'].map(key => Number(entry.probabilities?.[key]) || 0));
  if (entry.closeCall === true || entry.jevChoice !== label || !(probability >= gate) || probability < top) {
    throw new Error(`Jev label for ${ticker} does not pass the ${gate} gate; do not screen it`);
  }
  if (!entry.newConfirmedNews?.length) {
    throw new Error(`Jev label for ${ticker} was saved without a check for new confirmed news; don't trade it, and start a new Research run instead`);
  }
  return { ticker, label, direction: type, probability };
}
