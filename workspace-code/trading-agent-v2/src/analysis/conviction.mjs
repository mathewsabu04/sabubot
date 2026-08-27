const SCORE_FIELDS = Object.freeze([
  'materialImpact',
  'truthConfidence',
  'meaningfulnessConfidence',
  'decisionEvidenceStrength',
]);

export const EVIDENCE_CONCLUSIONS = Object.freeze([
  'supports-buy',
  'supports-sell',
  'insufficient-evidence',
]);

const SIGNAL_DIRECTIONS = new Set(['bullish', 'bearish', 'neutral']);
const CONCLUSION_SET = new Set(EVIDENCE_CONCLUSIONS);
const JUDGMENT_FIELDS = Object.freeze([
  'postId',
  'company',
  'ticker',
  'scores',
  'evidenceConclusion',
  'requiresConfirmation',
  'rationale',
]);

function assertPlainObject(value, path) {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${path} must be a plain object`);
  }
}

function assertExactKeys(value, expectedKeys, path) {
  const expected = new Set(expectedKeys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) {
      throw new TypeError(`${path}.${key} is not a recognized field`);
    }
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(value, key)) {
      throw new TypeError(`${path}.${key} is required`);
    }
  }
}

function nonEmptyString(value, path) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${path} must be a non-empty string`);
  }
  return value.trim();
}

function validateScore(value, path) {
  if (!Number.isInteger(value)) {
    throw new TypeError(`${path} must be an integer from 0 to 5`);
  }
  if (value < 0 || value > 5) {
    throw new RangeError(`${path} must be an integer from 0 to 5`);
  }
  return value;
}

function copyAndFreeze(value) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(copyAndFreeze));
  }
  if (value !== null && typeof value === 'object') {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, copyAndFreeze(child)]),
      ),
    );
  }
  return value;
}

function validateSignalImpact(rawImpact, signalPath, index) {
  const path = `${signalPath}.stockImpacts[${index}]`;
  assertPlainObject(rawImpact, path);

  const company = nonEmptyString(rawImpact.company, `${path}.company`);
  const ticker = nonEmptyString(rawImpact.ticker, `${path}.ticker`);
  const direction = nonEmptyString(rawImpact.direction, `${path}.direction`);
  if (!SIGNAL_DIRECTIONS.has(direction)) {
    throw new RangeError(
      `${path}.direction must be bullish, bearish, or neutral`,
    );
  }
  const strength = validateScore(rawImpact.strength, `${path}.strength`);
  const why = nonEmptyString(rawImpact.why, `${path}.why`);

  return copyAndFreeze({
    ...rawImpact,
    company,
    ticker,
    direction,
    strength,
    why,
  });
}

function validateSignals(signalResult) {
  assertPlainObject(signalResult, 'signalResult');
  if (!Array.isArray(signalResult.signals)) {
    throw new TypeError('signalResult.signals must be an array');
  }

  const seenPosts = new Set();
  const signals = signalResult.signals.map((rawSignal, signalIndex) => {
    const path = `signalResult.signals[${signalIndex}]`;
    assertPlainObject(rawSignal, path);
    const postId = nonEmptyString(rawSignal.postId, `${path}.postId`);
    if (seenPosts.has(postId)) {
      throw new Error(`signalResult has duplicate postId ${postId}`);
    }
    seenPosts.add(postId);

    if (typeof rawSignal.stockRelevant !== 'boolean') {
      throw new TypeError(`${path}.stockRelevant must be a boolean`);
    }
    if (!Array.isArray(rawSignal.stockImpacts)) {
      throw new TypeError(`${path}.stockImpacts must be an array`);
    }

    const stockImpacts = rawSignal.stockImpacts.map((impact, impactIndex) =>
      validateSignalImpact(impact, path, impactIndex),
    );
    if (rawSignal.stockRelevant && stockImpacts.length === 0) {
      throw new RangeError(`${path}.stockImpacts must not be empty when stockRelevant is true`);
    }
    if (!rawSignal.stockRelevant && stockImpacts.length !== 0) {
      throw new RangeError(`${path}.stockImpacts must be empty when stockRelevant is false`);
    }

    const seenTickers = new Set();
    for (const impact of stockImpacts) {
      if (seenTickers.has(impact.ticker)) {
        throw new Error(`${path} has duplicate stock impact for ticker ${impact.ticker}`);
      }
      seenTickers.add(impact.ticker);
    }

    return copyAndFreeze({ ...rawSignal, postId, stockImpacts });
  });

  return Object.freeze(signals);
}

function validateJudgment(rawJudgment, signal, impact, impactIndex) {
  const path = `judgment for ${signal.postId}/${impact.ticker}`;
  assertPlainObject(rawJudgment, path);
  assertExactKeys(rawJudgment, JUDGMENT_FIELDS, path);

  const postId = nonEmptyString(rawJudgment.postId, `${path}.postId`);
  const company = nonEmptyString(rawJudgment.company, `${path}.company`);
  const ticker = nonEmptyString(rawJudgment.ticker, `${path}.ticker`);
  if (postId !== signal.postId || company !== impact.company || ticker !== impact.ticker) {
    throw new Error(
      `${path} identity must exactly match signalResult.signals stock impact ${impactIndex}`,
    );
  }

  assertPlainObject(rawJudgment.scores, `${path}.scores`);
  assertExactKeys(rawJudgment.scores, SCORE_FIELDS, `${path}.scores`);
  const scores = Object.fromEntries(
    SCORE_FIELDS.map((field) => [
      field,
      validateScore(rawJudgment.scores[field], `${path}.scores.${field}`),
    ]),
  );

  if (
    typeof rawJudgment.evidenceConclusion !== 'string' ||
    !CONCLUSION_SET.has(rawJudgment.evidenceConclusion)
  ) {
    throw new RangeError(
      `${path}.evidenceConclusion must be one of: ${EVIDENCE_CONCLUSIONS.join(', ')}`,
    );
  }
  if (
    rawJudgment.evidenceConclusion === 'supports-buy' &&
    impact.direction !== 'bullish'
  ) {
    throw new RangeError(`${path}.evidenceConclusion supports-buy requires a bullish signal`);
  }
  if (
    rawJudgment.evidenceConclusion === 'supports-sell' &&
    impact.direction !== 'bearish'
  ) {
    throw new RangeError(`${path}.evidenceConclusion supports-sell requires a bearish signal`);
  }

  if (typeof rawJudgment.requiresConfirmation !== 'boolean') {
    throw new TypeError(`${path}.requiresConfirmation must be a boolean`);
  }
  const rationale = nonEmptyString(rawJudgment.rationale, `${path}.rationale`);

  return Object.freeze({
    postId,
    company,
    ticker,
    signalDirection: impact.direction,
    signalStrength: impact.strength,
    scores: Object.freeze(scores),
    evidenceConclusion: rawJudgment.evidenceConclusion,
    requiresConfirmation: rawJudgment.requiresConfirmation,
    rationale,
  });
}

/**
 * Create the Conviction sub-agent stage.
 *
 * The stage consumes the already-validated result returned by the Signal sub-agent.
 * It emits decision support only and performs no trade execution or position sizing.
 */
export function createConvictionSubagent({ judgmentProvider } = {}) {
  if (typeof judgmentProvider !== 'function') {
    throw new TypeError('judgmentProvider must be an async or synchronous function');
  }

  return Object.freeze({
    async assess(signalResult) {
      const signals = validateSignals(signalResult);
      const convictions = [];

      for (const signal of signals) {
        const assessments = [];
        for (const [impactIndex, impact] of signal.stockImpacts.entries()) {
          const rawJudgment = await judgmentProvider(signal, impact, Object.freeze({
            impactIndex,
            totalImpactsForPost: signal.stockImpacts.length,
          }));
          assessments.push(
            validateJudgment(rawJudgment, signal, impact, impactIndex),
          );
        }

        convictions.push(Object.freeze({
          postId: signal.postId,
          stockRelevant: signal.stockRelevant,
          assessments: Object.freeze(assessments),
        }));
      }

      const allAssessments = convictions.flatMap((conviction) => conviction.assessments);
      return Object.freeze({
        convictions: Object.freeze(convictions),
        stats: Object.freeze({
          postsReviewed: convictions.length,
          stockRelevantPosts: convictions.filter((item) => item.stockRelevant).length,
          impactsAssessed: allAssessments.length,
          supportsBuy: allAssessments.filter(
            (item) => item.evidenceConclusion === 'supports-buy',
          ).length,
          supportsSell: allAssessments.filter(
            (item) => item.evidenceConclusion === 'supports-sell',
          ).length,
          insufficientEvidence: allAssessments.filter(
            (item) => item.evidenceConclusion === 'insufficient-evidence',
          ).length,
          requiresConfirmation: allAssessments.filter(
            (item) => item.requiresConfirmation,
          ).length,
        }),
      });
    },
  });
}
