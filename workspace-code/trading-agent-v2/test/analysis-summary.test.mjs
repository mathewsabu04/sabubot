import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSummarySubagent,
  renderSummaryMarkdown,
  SUMMARY_DECISIONS,
  validateSummaryJudgment,
} from '../src/analysis/summary.mjs';

function signalResult() {
  return {
    signals: [
      {
        postId: 'post-1',
        post: {
          post_id: 'post-1',
          text: 'CloudCo committed $2 billion to NVIDIA accelerator infrastructure.',
          url: 'https://example.com/posts/1',
        },
        stockRelevant: true,
        whatHappened: 'CloudCo disclosed a $2 billion NVIDIA infrastructure commitment.',
        stockImpacts: [
          {
            company: 'NVIDIA',
            ticker: 'NVDA',
            direction: 'bullish',
            strength: 5,
            why: 'The commitment creates direct accelerator demand.',
          },
        ],
        rationale: 'A named public supplier is directly affected.',
      },
      {
        postId: 'post-2',
        post: {
          post_id: 'post-2',
          text: 'A customer warned that near-term accelerator orders may slow.',
          url: 'https://example.com/posts/2',
        },
        stockRelevant: true,
        whatHappened: 'A customer warned that near-term accelerator orders may slow.',
        stockImpacts: [
          {
            company: 'NVIDIA',
            ticker: 'NVDA',
            direction: 'bearish',
            strength: 2,
            why: 'A slowdown could reduce near-term revenue expectations.',
          },
          {
            company: 'Advanced Micro Devices',
            ticker: 'AMD',
            direction: 'neutral',
            strength: 1,
            why: 'The evidence does not identify whether AMD gains or loses share.',
          },
        ],
        rationale: 'The demand warning can affect public accelerator suppliers.',
      },
    ],
    stats: {},
  };
}

function convictionResult() {
  const scores = {
    materialImpact: 5,
    truthConfidence: 4,
    meaningfulnessConfidence: 4,
    decisionEvidenceStrength: 4,
  };
  return {
    convictions: [
      {
        postId: 'post-1',
        stockRelevant: true,
        assessments: [
          {
            postId: 'post-1',
            company: 'NVIDIA',
            ticker: 'NVDA',
            signalDirection: 'bullish',
            signalStrength: 5,
            scores,
            evidenceConclusion: 'supports-buy',
            requiresConfirmation: false,
            rationale: 'A concrete disclosed commitment supports a bullish decision.',
          },
        ],
      },
      {
        postId: 'post-2',
        stockRelevant: true,
        assessments: [
          {
            postId: 'post-2',
            company: 'NVIDIA',
            ticker: 'NVDA',
            signalDirection: 'bearish',
            signalStrength: 2,
            scores: { ...scores, decisionEvidenceStrength: 2 },
            evidenceConclusion: 'insufficient-evidence',
            requiresConfirmation: true,
            rationale: 'The warning needs confirmation before supporting a sell decision.',
          },
          {
            postId: 'post-2',
            company: 'Advanced Micro Devices',
            ticker: 'AMD',
            signalDirection: 'neutral',
            signalStrength: 1,
            scores: { ...scores, materialImpact: 1, decisionEvidenceStrength: 0 },
            evidenceConclusion: 'insufficient-evidence',
            requiresConfirmation: true,
            rationale: 'There is no directional AMD evidence.',
          },
        ],
      },
    ],
    stats: {},
  };
}

function judgmentFor(context) {
  const exactNews = context.sourcePosts.map((source) => ({
    postId: source.postId,
    sourceUrl: source.sourceUrl,
    detail: source.whatHappened,
  }));
  if (context.ticker === 'NVDA') {
    return {
      ticker: 'NVDA',
      company: 'NVIDIA',
      exactNews,
      disclosedInvestments: [
        {
          postId: 'post-1',
          sourceUrl: 'https://example.com/posts/1',
          commitment: 'CloudCo disclosed a $2 billion infrastructure commitment.',
        },
      ],
      evidenceForDecision: [
        {
          postId: 'post-1',
          sourceUrl: 'https://example.com/posts/1',
          detail: 'The disclosed commitment creates direct demand.',
        },
      ],
      contradictionsRisksMissingInformation: [
        {
          kind: 'contradiction',
          detail: 'A separate customer warned that orders may slow.',
          postIds: ['post-2'],
        },
        {
          kind: 'missing-information',
          detail: 'The delivery schedule was not disclosed.',
          postIds: [],
        },
      ],
      decision: 'BUY',
      decisionRationale: 'The direct commitment outweighs the unconfirmed slowdown warning.',
    };
  }
  return {
    ticker: 'AMD',
    company: 'Advanced Micro Devices',
    exactNews,
    disclosedInvestments: [],
    evidenceForDecision: [
      {
        postId: 'post-2',
        sourceUrl: 'https://example.com/posts/2',
        detail: 'The post provides no directional evidence for AMD.',
      },
    ],
    contradictionsRisksMissingInformation: [
      {
        kind: 'missing-information',
        detail: 'No AMD-specific order or market-share data was disclosed.',
        postIds: ['post-2'],
      },
    ],
    decision: 'NO_ACTION',
    decisionRationale: 'The supplied evidence is neutral and insufficient.',
  };
}

test('creates exactly one summary per distinct ticker in deterministic ticker order', async () => {
  const providedContexts = [];
  const agent = createSummarySubagent({
    judgmentProvider: (context) => {
      providedContexts.push(context);
      return judgmentFor(context);
    },
  });

  const result = await agent.summarize(signalResult(), convictionResult());

  assert.deepEqual(result.summaries.map((summary) => summary.ticker), ['AMD', 'NVDA']);
  assert.deepEqual(providedContexts.map((context) => context.ticker), ['AMD', 'NVDA']);
  assert.deepEqual(result.stats, { tickersSummarized: 2, buy: 1, sell: 0, noAction: 1 });
  assert.equal(result.summaries[1].signals.bullish[0].postId, 'post-1');
  assert.equal(result.summaries[1].signals.bearish[0].postId, 'post-2');
  assert.equal(result.summaries[1].signals.bullish[0].evidenceConclusion, 'supports-buy');
  assert.equal(Object.isFrozen(result.summaries[1].sourcePosts), true);
  assert.equal(Object.isFrozen(providedContexts[0]), true);
});

test('renders detailed stable Markdown and explicitly says when no investment was disclosed', async () => {
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const result = await agent.summarize(signalResult(), convictionResult());

  assert.equal(result.markdown, renderSummaryMarkdown(result));
  assert.match(result.markdown, /^# Analysis Summary/u);
  assert.match(result.markdown, /## AMD — Advanced Micro Devices/u);
  assert.match(result.markdown, /None disclosed in the supplied evidence\./u);
  assert.match(result.markdown, /\$2 billion infrastructure commitment/u);
  assert.match(result.markdown, /\*\*Decision:\*\* BUY \(decision support only\)/u);
  assert.match(result.markdown, /\[post post-1\]\(https:\/\/example\.com\/posts\/1\)/u);
  assert.match(result.markdown, /No order was placed, sized, timed, or sent to a broker/u);
});

test('permits BUY or SELL only with a direction-matching conviction assessment', async () => {
  const noSupport = convictionResult();
  noSupport.convictions[0].assessments[0].evidenceConclusion = 'insufficient-evidence';
  const buyAgent = createSummarySubagent({ judgmentProvider: judgmentFor });
  await assert.rejects(
    () => buyAgent.summarize(signalResult(), noSupport),
    /BUY requires a supports-buy conviction assessment/u,
  );

  const sellSignals = signalResult();
  sellSignals.signals = [sellSignals.signals[1]];
  sellSignals.signals[0].stockImpacts = [sellSignals.signals[0].stockImpacts[0]];
  const sellConvictions = convictionResult();
  sellConvictions.convictions = [sellConvictions.convictions[1]];
  sellConvictions.convictions[0].assessments = [sellConvictions.convictions[0].assessments[0]];
  sellConvictions.convictions[0].assessments[0].evidenceConclusion = 'supports-sell';
  const sellAgent = createSummarySubagent({
    judgmentProvider: (context) => ({ ...judgmentFor({ ...context, ticker: 'NVDA' }),
      exactNews: context.sourcePosts.map((source) => ({
        postId: source.postId,
        sourceUrl: source.sourceUrl,
        detail: source.whatHappened,
      })),
      disclosedInvestments: [],
      evidenceForDecision: [{
        postId: 'post-2',
        sourceUrl: 'https://example.com/posts/2',
        detail: 'The demand warning supports the decision.',
      }],
      decision: 'SELL',
    }),
  });
  const sellResult = await sellAgent.summarize(sellSignals, sellConvictions);
  assert.equal(sellResult.summaries[0].decision, 'SELL');
});

test('rejects missing, extra, mistyped, and invalid-enum judgment fields', async () => {
  const baseAgent = (mutate) => createSummarySubagent({
    judgmentProvider: (context) => mutate(judgmentFor(context), context),
  });

  await assert.rejects(
    () => baseAgent((judgment) => {
      const { decisionRationale: _missing, ...rest } = judgment;
      return rest;
    }).summarize(signalResult(), convictionResult()),
    /decisionRationale is required/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, orderSize: 100 }))
      .summarize(signalResult(), convictionResult()),
    /orderSize is not a recognized field/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, decision: 'HOLD' }))
      .summarize(signalResult(), convictionResult()),
    /decision must be one of: BUY, SELL, NO_ACTION/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, exactNews: 'news' }))
      .summarize(signalResult(), convictionResult()),
    /exactNews must be an array/u,
  );
});

test('requires exact news coverage and prevents invented post IDs or URLs', async () => {
  const badAgent = (mutate) => createSummarySubagent({
    judgmentProvider: (context) => mutate(judgmentFor(context)),
  });

  await assert.rejects(
    () => badAgent((judgment) => ({ ...judgment, exactNews: judgment.exactNews.slice(0, 1) }))
      .summarize(signalResult(), convictionResult()),
    /exactNews must cover every source post exactly once/u,
  );
  await assert.rejects(
    () => badAgent((judgment) => ({
      ...judgment,
      evidenceForDecision: [{
        postId: 'invented',
        sourceUrl: 'https://example.com/invented',
        detail: 'Invented evidence.',
      }],
    })).summarize(signalResult(), convictionResult()),
    /must exactly reference a source post and URL/u,
  );
  await assert.rejects(
    () => badAgent((judgment) => ({
      ...judgment,
      disclosedInvestments: [{
        postId: judgment.exactNews[0].postId,
        sourceUrl: 'https://wrong.example/post',
        commitment: '$10 billion',
      }],
    })).summarize(signalResult(), convictionResult()),
    /must exactly reference a source post and URL/u,
  );
});

test('requires conviction coverage to exactly match every signal impact', async () => {
  const missing = convictionResult();
  missing.convictions[1].assessments.pop();
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  await assert.rejects(
    () => agent.summarize(signalResult(), missing),
    /missing assessment for post-2\/AMD/u,
  );

  const extra = convictionResult();
  extra.convictions[0].assessments.push({
    ...extra.convictions[0].assessments[0],
    ticker: 'EXTRA',
    company: 'Extra Company',
  });
  await assert.rejects(
    () => agent.summarize(signalResult(), extra),
    /contains assessments with no matching signal impact/u,
  );
});

test('handles a fully reviewed batch with no public-stock signals', async () => {
  let providerCalls = 0;
  const agent = createSummarySubagent({ judgmentProvider: () => { providerCalls += 1; } });
  const result = await agent.summarize(
    {
      signals: [{
        postId: 'private',
        post: { text: 'Private lab update.', url: 'https://example.com/private' },
        stockRelevant: false,
        whatHappened: 'A private lab released a benchmark.',
        stockImpacts: [],
      }],
    },
    { convictions: [{ postId: 'private', stockRelevant: false, assessments: [] }] },
  );

  assert.equal(providerCalls, 0);
  assert.deepEqual(result.stats, { tickersSummarized: 0, buy: 0, sell: 0, noAction: 0 });
  assert.match(result.markdown, /No publicly traded stock signals were available/u);
});

test('exports the exact supported decision enum', () => {
  assert.deepEqual(SUMMARY_DECISIONS, ['BUY', 'SELL', 'NO_ACTION']);
});

test('validates issue source references and kinds directly', () => {
  const context = {
    ticker: 'NVDA',
    company: 'NVIDIA',
    sourcePosts: [{ postId: 'p', sourceUrl: 'https://example.com/p' }],
    convictionAssessments: [{ evidenceConclusion: 'supports-buy' }],
  };
  const judgment = {
    ticker: 'NVDA',
    company: 'NVIDIA',
    exactNews: [{ postId: 'p', sourceUrl: 'https://example.com/p', detail: 'News.' }],
    disclosedInvestments: [],
    evidenceForDecision: [{ postId: 'p', sourceUrl: 'https://example.com/p', detail: 'Evidence.' }],
    contradictionsRisksMissingInformation: [{ kind: 'unknown', detail: 'Issue.', postIds: [] }],
    decision: 'NO_ACTION',
    decisionRationale: 'Insufficient evidence.',
  };

  assert.throws(
    () => validateSummaryJudgment(judgment, context),
    /kind must be one of: contradiction, risk, missing-information/u,
  );
});
