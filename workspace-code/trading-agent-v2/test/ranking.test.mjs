import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RANKING_RUBRIC,
  scorePost,
  verdictForScore,
} from '../src/ranking/index.mjs';

const perfectRatings = {
  aiInfrastructureRelevance: 5,
  potentialStockImpact: 5,
  evidenceSourceQuality: 5,
  materiality: 5,
  novelty: 5,
  directnessToCompany: 5,
};

test('rubric weights total 100 points', () => {
  const totalWeight = Object.values(RANKING_RUBRIC.factors).reduce(
    (total, factor) => total + factor.weight,
    0,
  );

  assert.equal(totalWeight, 100);
});

test('normalizes each 0-5 rating and applies its exact weight', () => {
  const result = scorePost({
    ratings: {
      aiInfrastructureRelevance: 4,
      potentialStockImpact: 3,
      evidenceSourceQuality: 2,
      materiality: 5,
      novelty: 1,
      directnessToCompany: 4.5,
    },
  });

  assert.deepEqual(
    result.factors.map(({ key, weightedScore }) => [key, weightedScore]),
    [
      ['aiInfrastructureRelevance', 16],
      ['potentialStockImpact', 18],
      ['evidenceSourceQuality', 6],
      ['materiality', 15],
      ['novelty', 2],
      ['directnessToCompany', 9],
    ],
  );
  assert.equal(result.baseScore, 66);
  assert.equal(result.finalScore, 66);
  assert.equal(result.verdict, 'potentially useful');
});

test('applies every requested penalty and bonus', () => {
  const result = scorePost({
    ratings: perfectRatings,
    penalties: {
      genericCommentary: true,
      unsupportedRumor: true,
      duplicateOrSubstantiallyRepeated: true,
      noClearCompanyOrAiInfrastructureLink: true,
      oldWithoutNewDevelopment: true,
    },
    bonuses: {
      concreteNearTermAction: true,
      independentSupportAcrossTwoSourceGroups: true,
    },
  });

  assert.equal(result.baseScore, 100);
  assert.equal(result.penaltyScore, -45);
  assert.equal(result.bonusScore, 15);
  assert.equal(result.unclampedScore, 70);
  assert.equal(result.finalScore, 70);
  assert.equal(result.penalties.length, 5);
  assert.equal(result.bonuses.length, 2);
});

test('clamps final scores to the inclusive 0-100 range', () => {
  const aboveMaximum = scorePost({
    ratings: perfectRatings,
    bonuses: {
      concreteNearTermAction: true,
      independentSupportAcrossTwoSourceGroups: true,
    },
  });
  const belowMinimum = scorePost({
    ratings: Object.fromEntries(
      Object.keys(perfectRatings).map((key) => [key, 0]),
    ),
    penalties: {
      genericCommentary: true,
      unsupportedRumor: true,
      duplicateOrSubstantiallyRepeated: true,
      noClearCompanyOrAiInfrastructureLink: true,
      oldWithoutNewDevelopment: true,
    },
  });

  assert.equal(aboveMaximum.unclampedScore, 115);
  assert.equal(aboveMaximum.finalScore, 100);
  assert.equal(belowMinimum.unclampedScore, -45);
  assert.equal(belowMinimum.finalScore, 0);
});

test('assigns verdicts at the exact requested thresholds', () => {
  assert.equal(verdictForScore(100), 'extremely important');
  assert.equal(verdictForScore(90), 'extremely important');
  assert.equal(verdictForScore(89.99), 'high priority');
  assert.equal(verdictForScore(75), 'high priority');
  assert.equal(verdictForScore(74.99), 'potentially useful');
  assert.equal(verdictForScore(60), 'potentially useful');
  assert.equal(verdictForScore(59.99), 'probably filter out');
  assert.equal(verdictForScore(0), 'probably filter out');
});

test('requires every rating and rejects unknown fields', () => {
  const { novelty: _omitted, ...missingRating } = perfectRatings;

  assert.throws(
    () => scorePost({ ratings: missingRating }),
    /ratings\.novelty is required/,
  );
  assert.throws(
    () => scorePost({ ratings: { ...perfectRatings, popularity: 5 } }),
    /ratings\.popularity is not a recognized field/,
  );
  assert.throws(
    () => scorePost({ ratings: perfectRatings, penalties: { stale: true } }),
    /penalties\.stale is not a recognized field/,
  );
});

test('rejects ratings outside 0-5 and non-boolean adjustment flags', () => {
  assert.throws(
    () =>
      scorePost({
        ratings: { ...perfectRatings, potentialStockImpact: 5.1 },
      }),
    /must be between 0 and 5/,
  );
  assert.throws(
    () =>
      scorePost({
        ratings: perfectRatings,
        bonuses: { concreteNearTermAction: 1 },
      }),
    /must be a boolean/,
  );
});
