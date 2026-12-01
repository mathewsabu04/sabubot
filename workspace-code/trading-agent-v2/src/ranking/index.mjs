const FACTOR_DEFINITIONS = Object.freeze({
  aiInfrastructureRelevance: Object.freeze({
    label: 'AI infrastructure relevance',
    weight: 20,
  }),
  potentialStockImpact: Object.freeze({
    label: 'Potential stock impact',
    weight: 30,
  }),
  evidenceSourceQuality: Object.freeze({
    label: 'Evidence/source quality',
    weight: 15,
  }),
  materiality: Object.freeze({
    label: 'Materiality',
    weight: 15,
  }),
  novelty: Object.freeze({
    label: 'Novelty',
    weight: 10,
  }),
  directnessToCompany: Object.freeze({
    label: 'Directness to company',
    weight: 10,
  }),
});

const PENALTY_DEFINITIONS = Object.freeze({
  genericCommentary: Object.freeze({
    label: 'Generic commentary with no concrete investment implication',
    points: -15,
  }),
  unsupportedRumor: Object.freeze({
    label: 'Unverified rumor with no supporting evidence',
    points: -10,
  }),
  duplicateOrSubstantiallyRepeated: Object.freeze({
    label: 'Duplicate or substantially repeated information',
    points: -10,
  }),
  noClearCompanyOrAiInfrastructureLink: Object.freeze({
    label: 'No clear connection to a company or AI infrastructure thesis',
    points: -5,
  }),
  oldWithoutNewDevelopment: Object.freeze({
    label: 'Old item with no newly relevant development',
    points: -5,
  }),
});

const BONUS_DEFINITIONS = Object.freeze({
  concreteNearTermAction: Object.freeze({
    label: 'Concrete actions that can be taken soon',
    points: 10,
  }),
  independentSupportAcrossTwoSourceGroups: Object.freeze({
    label: 'Independently supported across two source groups',
    points: 5,
  }),
});

export const RANKING_RUBRIC = Object.freeze({
  factors: FACTOR_DEFINITIONS,
  penalties: PENALTY_DEFINITIONS,
  bonuses: BONUS_DEFINITIONS,
});

const FACTOR_KEYS = Object.keys(FACTOR_DEFINITIONS);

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

function assertOnlyKnownKeys(value, definitions, path) {
  const knownKeys = new Set(Object.keys(definitions));
  for (const key of Object.keys(value)) {
    if (!knownKeys.has(key)) {
      throw new TypeError(`${path}.${key} is not a recognized field`);
    }
  }
}

function validateRatings(ratings) {
  assertPlainObject(ratings, 'ratings');
  assertOnlyKnownKeys(ratings, FACTOR_DEFINITIONS, 'ratings');

  for (const key of FACTOR_KEYS) {
    if (!Object.hasOwn(ratings, key)) {
      throw new TypeError(`ratings.${key} is required`);
    }

    const rating = ratings[key];
    if (typeof rating !== 'number' || !Number.isFinite(rating)) {
      throw new TypeError(`ratings.${key} must be a finite number`);
    }
    if (rating < 0 || rating > 5) {
      throw new RangeError(`ratings.${key} must be between 0 and 5`);
    }
  }
}

function validateFlags(flags, definitions, path) {
  assertPlainObject(flags, path);
  assertOnlyKnownKeys(flags, definitions, path);

  for (const [key, enabled] of Object.entries(flags)) {
    if (typeof enabled !== 'boolean') {
      throw new TypeError(`${path}.${key} must be a boolean`);
    }
  }
}

function roundScore(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function activeAdjustments(flags, definitions) {
  return Object.entries(definitions)
    .filter(([key]) => flags[key] === true)
    .map(([key, definition]) => ({
      key,
      label: definition.label,
      points: definition.points,
    }));
}

export function verdictForScore(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    throw new TypeError('score must be a finite number');
  }
  if (score < 0 || score > 100) {
    throw new RangeError('score must be between 0 and 100');
  }

  if (score >= 90) return 'extremely important';
  if (score >= 75) return 'high priority';
  if (score >= 60) return 'potentially useful';
  return 'probably filter out';
}

/**
 * Score one post using the Research Agent ranking rubric.
 *
 * Ratings may be whole or decimal numbers from 0 through 5. Penalty and bonus
 * flags are optional; omitted flags are treated as false.
 */
export function scorePost({ ratings, penalties = {}, bonuses = {} } = {}) {
  validateRatings(ratings);
  validateFlags(penalties, PENALTY_DEFINITIONS, 'penalties');
  validateFlags(bonuses, BONUS_DEFINITIONS, 'bonuses');

  const factors = FACTOR_KEYS.map((key) => {
    const { label, weight } = FACTOR_DEFINITIONS[key];
    const rating = ratings[key];
    return {
      key,
      label,
      rating,
      maximumRating: 5,
      weight,
      weightedScore: roundScore((rating / 5) * weight),
    };
  });

  const baseScore = roundScore(
    factors.reduce((total, factor) => total + factor.weightedScore, 0),
  );
  const appliedPenalties = activeAdjustments(penalties, PENALTY_DEFINITIONS);
  const appliedBonuses = activeAdjustments(bonuses, BONUS_DEFINITIONS);
  const penaltyScore = appliedPenalties.reduce(
    (total, penalty) => total + penalty.points,
    0,
  );
  const bonusScore = appliedBonuses.reduce(
    (total, bonus) => total + bonus.points,
    0,
  );
  const unclampedScore = roundScore(baseScore + penaltyScore + bonusScore);
  const finalScore = roundScore(Math.min(100, Math.max(0, unclampedScore)));

  return {
    factors,
    baseScore,
    penalties: appliedPenalties,
    penaltyScore,
    bonuses: appliedBonuses,
    bonusScore,
    unclampedScore,
    finalScore,
    verdict: verdictForScore(finalScore),
  };
}
