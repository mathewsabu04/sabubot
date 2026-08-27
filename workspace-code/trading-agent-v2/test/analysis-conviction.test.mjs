import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EVIDENCE_CONCLUSIONS,
  createConvictionSubagent,
} from '../src/analysis/conviction.mjs';

function signalResult() {
  return {
    signals: [
      {
        postId: 'post-1',
        post: { post_id: 'post-1', text: 'Supplier confirms a major order.' },
        stockRelevant: true,
        whatHappened: 'A supplier confirmed a major accelerator order.',
        stockImpacts: [
          {
            company: 'NVIDIA',
            ticker: 'NVDA',
            direction: 'bullish',
            strength: 4,
            why: 'The order could increase accelerator revenue.',
          },
          {
            company: 'Advanced Micro Devices',
            ticker: 'AMD',
            direction: 'bearish',
            strength: 2,
            why: 'The order could imply share loss.',
          },
        ],
        rationale: 'The announcement directly concerns two public companies.',
      },
      {
        postId: 'post-2',
        post: { post_id: 'post-2', text: 'Private company update.' },
        stockRelevant: false,
        whatHappened: 'A private company launched a product.',
        stockImpacts: [],
        rationale: 'No public stock has a defensible direct impact.',
      },
    ],
    stats: { reviewed: 2 },
  };
}

function validJudgment(signal, impact, overrides = {}) {
  return {
    postId: signal.postId,
    company: impact.company,
    ticker: impact.ticker,
    scores: {
      materialImpact: 4,
      truthConfidence: 5,
      meaningfulnessConfidence: 4,
      decisionEvidenceStrength: 3,
      ...overrides.scores,
    },
    evidenceConclusion:
      impact.direction === 'bullish' ? 'supports-buy' : 'supports-sell',
    requiresConfirmation: false,
    rationale: 'The evidence supports the direction, but it is only one input.',
    ...Object.fromEntries(
      Object.entries(overrides).filter(([key]) => key !== 'scores'),
    ),
  };
}

test('assesses every stock impact while retaining stock-irrelevant posts', async () => {
  const calls = [];
  const conviction = createConvictionSubagent({
    judgmentProvider: (signal, impact, context) => {
      calls.push({ signal, impact, context });
      return validJudgment(signal, impact);
    },
  });

  const result = await conviction.assess(signalResult());

  assert.equal(calls.length, 2);
  assert.deepEqual(
    result.convictions.map(({ postId, assessments }) => [postId, assessments.length]),
    [['post-1', 2], ['post-2', 0]],
  );
  assert.deepEqual(result.stats, {
    postsReviewed: 2,
    stockRelevantPosts: 1,
    impactsAssessed: 2,
    supportsBuy: 1,
    supportsSell: 1,
    insufficientEvidence: 0,
    requiresConfirmation: 0,
  });
  assert.equal(calls[0].context.impactIndex, 0);
  assert.equal(Object.isFrozen(calls[0].signal), true);
  assert.equal(Object.isFrozen(calls[0].signal.post), true);
  assert.equal(Object.isFrozen(calls[0].impact), true);
});

test('accepts an explicit insufficient-evidence conclusion and confirmation need', async () => {
  const conviction = createConvictionSubagent({
    judgmentProvider: (signal, impact) => validJudgment(signal, impact, {
      scores: {
        materialImpact: 1,
        truthConfidence: 2,
        meaningfulnessConfidence: 1,
        decisionEvidenceStrength: 0,
      },
      evidenceConclusion: 'insufficient-evidence',
      requiresConfirmation: true,
      rationale: 'The source is unconfirmed and the economic consequence is unclear.',
    }),
  });

  const result = await conviction.assess({ signals: [signalResult().signals[0]] });

  assert.equal(result.stats.insufficientEvidence, 2);
  assert.equal(result.stats.requiresConfirmation, 2);
  assert.equal(
    result.convictions[0].assessments[0].scores.decisionEvidenceStrength,
    0,
  );
});

test('exposes only the three evidence conclusions', () => {
  assert.deepEqual(EVIDENCE_CONCLUSIONS, [
    'supports-buy',
    'supports-sell',
    'insufficient-evidence',
  ]);
});

test('requires exact post, company, and ticker identity parity', async () => {
  for (const identityOverride of [
    { postId: 'wrong-post' },
    { company: 'Nvidia' },
    { ticker: 'nvda' },
  ]) {
    const conviction = createConvictionSubagent({
      judgmentProvider: (signal, impact) =>
        validJudgment(signal, impact, identityOverride),
    });

    await assert.rejects(
      () => conviction.assess({ signals: [signalResult().signals[0]] }),
      /identity must exactly match/u,
    );
  }
});

test('rejects missing and unknown judgment fields', async () => {
  const missing = createConvictionSubagent({
    judgmentProvider: (signal, impact) => {
      const { rationale: _rationale, ...judgment } = validJudgment(signal, impact);
      return judgment;
    },
  });
  await assert.rejects(
    () => missing.assess({ signals: [signalResult().signals[0]] }),
    /\.rationale is required/u,
  );

  const unknown = createConvictionSubagent({
    judgmentProvider: (signal, impact) => ({
      ...validJudgment(signal, impact),
      targetPrice: 250,
    }),
  });
  await assert.rejects(
    () => unknown.assess({ signals: [signalResult().signals[0]] }),
    /\.targetPrice is not a recognized field/u,
  );
});

test('requires every score as a strict integer from 0 through 5', async () => {
  const cases = [
    ['missing', undefined, /scores\.materialImpact is required/u],
    ['decimal', 4.5, /scores\.materialImpact must be an integer from 0 to 5/u],
    ['string', '4', /scores\.materialImpact must be an integer from 0 to 5/u],
    ['below', -1, /scores\.materialImpact must be an integer from 0 to 5/u],
    ['above', 6, /scores\.materialImpact must be an integer from 0 to 5/u],
  ];

  for (const [name, score, pattern] of cases) {
    const conviction = createConvictionSubagent({
      judgmentProvider: (signal, impact) => {
        const judgment = validJudgment(signal, impact);
        if (name === 'missing') delete judgment.scores.materialImpact;
        else judgment.scores.materialImpact = score;
        return judgment;
      },
    });
    await assert.rejects(
      () => conviction.assess({ signals: [signalResult().signals[0]] }),
      pattern,
    );
  }
});

test('rejects unknown score fields instead of silently ignoring them', async () => {
  const conviction = createConvictionSubagent({
    judgmentProvider: (signal, impact) => {
      const judgment = validJudgment(signal, impact);
      judgment.scores.popularity = 5;
      return judgment;
    },
  });

  await assert.rejects(
    () => conviction.assess({ signals: [signalResult().signals[0]] }),
    /scores\.popularity is not a recognized field/u,
  );
});

test('rejects invalid conclusion, confirmation, and rationale types', async () => {
  const invalidCases = [
    [{ evidenceConclusion: 'buy' }, /evidenceConclusion must be one of/u],
    [{ requiresConfirmation: 'yes' }, /requiresConfirmation must be a boolean/u],
    [{ rationale: '   ' }, /rationale must be a non-empty string/u],
  ];

  for (const [override, pattern] of invalidCases) {
    const conviction = createConvictionSubagent({
      judgmentProvider: (signal, impact) => validJudgment(signal, impact, override),
    });
    await assert.rejects(
      () => conviction.assess({ signals: [signalResult().signals[0]] }),
      pattern,
    );
  }
});

test('prevents evidence conclusions that contradict the Signal direction', async () => {
  const bullishSell = createConvictionSubagent({
    judgmentProvider: (signal, impact) => validJudgment(signal, impact, {
      evidenceConclusion: 'supports-sell',
    }),
  });
  await assert.rejects(
    () => bullishSell.assess({ signals: [signalResult().signals[0]] }),
    /supports-sell requires a bearish signal/u,
  );

  const neutralSignal = {
    ...signalResult().signals[0],
    stockImpacts: [{
      company: 'Intel',
      ticker: 'INTC',
      direction: 'neutral',
      strength: 1,
      why: 'The implications are mixed.',
    }],
  };
  const neutralBuy = createConvictionSubagent({
    judgmentProvider: (signal, impact) => validJudgment(signal, impact, {
      evidenceConclusion: 'supports-buy',
    }),
  });
  await assert.rejects(
    () => neutralBuy.assess({ signals: [neutralSignal] }),
    /supports-buy requires a bullish signal/u,
  );
});

test('rejects malformed Signal result structure before calling the provider', async () => {
  let calls = 0;
  const conviction = createConvictionSubagent({
    judgmentProvider: () => {
      calls += 1;
      return {};
    },
  });

  await assert.rejects(() => conviction.assess([]), /signalResult must be a plain object/u);
  await assert.rejects(
    () => conviction.assess({ signals: [{ ...signalResult().signals[0], stockRelevant: 'yes' }] }),
    /stockRelevant must be a boolean/u,
  );
  await assert.rejects(
    () => conviction.assess({
      signals: [{ ...signalResult().signals[1], stockRelevant: true }],
    }),
    /stockImpacts must not be empty/u,
  );
  await assert.rejects(
    () => conviction.assess({
      signals: [{ ...signalResult().signals[1], stockImpacts: [{
        company: 'NVIDIA', ticker: 'NVDA', direction: 'bullish', strength: 6, why: 'x',
      }] }],
    }),
    /strength must be an integer from 0 to 5/u,
  );
  await assert.rejects(
    () => conviction.assess({ signals: [signalResult().signals[0], signalResult().signals[0]] }),
    /duplicate postId/u,
  );
  assert.equal(calls, 0);
});

test('rejects duplicate ticker impacts within a post', async () => {
  const first = signalResult().signals[0];
  const duplicate = {
    ...first,
    stockImpacts: [first.stockImpacts[0], { ...first.stockImpacts[0], company: 'NVIDIA Corp.' }],
  };
  const conviction = createConvictionSubagent({ judgmentProvider: () => ({}) });

  await assert.rejects(
    () => conviction.assess({ signals: [duplicate] }),
    /duplicate stock impact for ticker NVDA/u,
  );
});

test('handles an empty validated Signal batch without provider calls', async () => {
  let calls = 0;
  const conviction = createConvictionSubagent({
    judgmentProvider: () => {
      calls += 1;
      return {};
    },
  });

  const result = await conviction.assess({ signals: [], stats: { analyzed: 0 } });

  assert.equal(calls, 0);
  assert.deepEqual(result.convictions, []);
  assert.deepEqual(result.stats, {
    postsReviewed: 0,
    stockRelevantPosts: 0,
    impactsAssessed: 0,
    supportsBuy: 0,
    supportsSell: 0,
    insufficientEvidence: 0,
    requiresConfirmation: 0,
  });
});
