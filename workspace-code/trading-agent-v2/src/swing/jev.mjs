/**
 * Turn a Jev Label result into an option direction for the screen.
 *
 * Jev Label (grok-bot/jev.md) saves outputs/analysis-runs/<id>/jev/labels.json. A final
 * BUY becomes a call and a final SELL becomes a put. NO_ACTION, a missing ticker, or a
 * label that fails the 0.6 close-call check gives no direction, so nothing is screened.
 * Code never chooses a label itself and never overrides one.
 */

export const JEV_GATE = 0.6;
const DIRECTIONS = Object.freeze({ BUY: 'call', SELL: 'put' });

export function jevDirection(labels, analysisRunId, ticker) {
  if (!labels || typeof labels !== 'object' || !Array.isArray(labels.labels)) {
    throw new Error('Jev labels not found or malformed; run Jev Label first (grok-bot/jev.md)');
  }
  if (labels.analysisRunId !== analysisRunId) throw new Error('Jev labels belong to a different analysis run');
  const entry = labels.labels.find(item => item?.ticker === ticker);
  if (!entry) throw new Error(`Jev has no label for ${ticker} in this run`);
  const label = entry.finalLabel;
  if (label === 'NO_ACTION') return { ticker, label, direction: null, reason: 'Jev label is NO_ACTION' };
  const type = DIRECTIONS[label];
  if (!type) throw new Error(`Unknown Jev label for ${ticker}: ${label}`);
  const gate = Math.max(JEV_GATE, Number(labels.closeCallLine) || 0);
  const probability = Number(entry.probabilities?.[label]);
  const top = Math.max(...['BUY', 'SELL', 'NO_ACTION'].map(key => Number(entry.probabilities?.[key]) || 0));
  if (entry.closeCall === true || entry.jevChoice !== label || !(probability >= gate) || probability < top) {
    throw new Error(`Jev label for ${ticker} does not pass the ${gate} gate; do not screen it`);
  }
  return { ticker, label, direction: type, probability };
}
