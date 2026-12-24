/**
 * Turn a Jev Label result into an option direction for the screen.
 *
 * Jev Label (grok-bot/jev.md) saves outputs/analysis-runs/<id>/jev/labels.json. A final
 * BUY becomes a call and a final SELL becomes a put. NO_ACTION, a missing ticker, a label
 * that fails the 0.6 close-call check, or one with no confirmed news behind it gives no
 * direction, so nothing is screened. Code never turns a label into BUY or SELL; it only
 * holds one back as NO_ACTION, and labels.json keeps Jev's own choice beside it.
 */

export const JEV_GATE = 0.6;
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
      ? `Jev said ${entry.jevChoice}, but no confirmed news backs it` : 'Jev label is NO_ACTION' };
  }
  const type = DIRECTIONS[label];
  if (!type) throw new Error(`Unknown Jev label for ${ticker}: ${label}`);
  const gate = Math.max(JEV_GATE, Number(labels.closeCallLine) || 0);
  const probability = Number(entry.probabilities?.[label]);
  const top = Math.max(...['BUY', 'SELL', 'NO_ACTION'].map(key => Number(entry.probabilities?.[key]) || 0));
  if (entry.closeCall === true || entry.jevChoice !== label || !(probability >= gate) || probability < top) {
    throw new Error(`Jev label for ${ticker} does not pass the ${gate} gate; do not screen it`);
  }
  if (!entry.confirmedNews?.length) {
    throw new Error(`Jev label for ${ticker} was saved without a confirmed-news check; run jev-labels ${analysisRunId} again before screening`);
  }
  return { ticker, label, direction: type, probability };
}
