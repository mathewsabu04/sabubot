/**
 * Deterministic decision rule. The Signal sub-agent judges each stock impact
 * (direction, 0-5 strength, confirmed); this rule turns a ticker's impacts into
 * BUY / SELL / NO_ACTION so no model can veto or invent a label.
 *
 * BUY  — at least one confirmed bullish impact with strength >= QUALIFYING_STRENGTH,
 *        and no bearish impact with strength >= CONFLICT_STRENGTH.
 * SELL — the mirror image.
 * NO_ACTION — everything else.
 *
 * These are research decision-support labels, never orders.
 */
export const QUALIFYING_STRENGTH = 4;
export const CONFLICT_STRENGTH = 3;

const OPPOSITE = Object.freeze({ bullish: 'bearish', bearish: 'bullish' });
const LABEL = Object.freeze({ bullish: 'BUY', bearish: 'SELL' });

export function qualifies(signal) {
  return signal?.confirmed === true &&
    Number.isInteger(signal.strength) &&
    signal.strength >= QUALIFYING_STRENGTH;
}

/** signals: { bullish: [...], bearish: [...], neutral: [...] } of { strength, confirmed }. */
export function decideTicker(signals) {
  for (const direction of ['bullish', 'bearish']) {
    const supporting = (signals?.[direction] ?? []).filter(qualifies);
    const conflicting = (signals?.[OPPOSITE[direction]] ?? []).filter(
      (signal) => Number.isInteger(signal?.strength) && signal.strength >= CONFLICT_STRENGTH,
    );
    if (supporting.length && !conflicting.length) return LABEL[direction];
  }
  return 'NO_ACTION';
}

/** Plain-language statement of why the rule produced its label. */
export function explainDecision(signals) {
  const decision = decideTicker(signals);
  if (decision === 'BUY' || decision === 'SELL') {
    const direction = decision === 'BUY' ? 'bullish' : 'bearish';
    const count = signals[direction].filter(qualifies).length;
    return `${count} confirmed ${direction} impact(s) at strength ${QUALIFYING_STRENGTH}+ and no opposing impact at strength ${CONFLICT_STRENGTH}+.`;
  }
  const bull = (signals?.bullish ?? []).filter(qualifies).length;
  const bear = (signals?.bearish ?? []).filter(qualifies).length;
  if (bull || bear) return `A qualifying impact is offset by an opposing impact at strength ${CONFLICT_STRENGTH}+.`;
  return `No confirmed bullish or bearish impact at strength ${QUALIFYING_STRENGTH}+.`;
}
