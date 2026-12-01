import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSummarySubagent,
  renderSummaryMarkdown,
  renderTickerSummaryMarkdown,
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
          author_handle: '@cloudco',
          rank_score: 94,
          rank_verdict: 'extremely important',
        },
        stockRelevant: true,
        whatHappened: 'CloudCo disclosed a $2 billion NVIDIA infrastructure commitment.',
        stockImpacts: [
          {
            company: 'NVIDIA',
            ticker: 'NVDA',
            direction: 'bullish',
            strength: 5,
            confirmed: true,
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
          author_handle: '@customer',
          rank_score: 71,
          rank_verdict: 'high priority',
        },
        stockRelevant: true,
        whatHappened: 'A customer warned that near-term accelerator orders may slow.',
        stockImpacts: [
          {
            company: 'NVIDIA',
            ticker: 'NVDA',
            direction: 'bearish',
            strength: 2,
            confirmed: false,
            why: 'A slowdown could reduce near-term revenue expectations.',
          },
          {
            company: 'Advanced Micro Devices',
            ticker: 'AMD',
            direction: 'neutral',
            strength: 1,
            confirmed: false,
            why: 'The evidence does not identify whether AMD gains or loses share.',
          },
        ],
        rationale: 'The demand warning can affect public accelerator suppliers.',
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

  const result = await agent.summarize(signalResult());

  assert.deepEqual(result.summaries.map((summary) => summary.ticker), ['AMD', 'NVDA']);
  assert.deepEqual(providedContexts.map((context) => context.ticker), ['AMD', 'NVDA']);
  assert.deepEqual(result.stats, { tickersSummarized: 2, buy: 1, sell: 0, noAction: 1 });
  assert.equal(result.summaries[1].signals.bullish[0].postId, 'post-1');
  assert.equal(result.summaries[1].signals.bearish[0].postId, 'post-2');
  assert.equal(result.summaries[1].signals.bullish[0].confirmed, true);
  assert.equal(result.summaries[1].decision, 'BUY');
  assert.equal(result.summaries[0].decision, 'NO_ACTION');
  assert.equal(providedContexts[1].decision, 'BUY');
  assert.equal(Object.isFrozen(result.summaries[1].sourcePosts), true);
  assert.equal(Object.isFrozen(providedContexts[0]), true);
});

test('renders each ticker with exact news, post links, decision, and signals', async () => {
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const result = await agent.summarize(signalResult());

  assert.equal(result.markdown, renderSummaryMarkdown(result));
  assert.match(result.markdown, /^# AMD — Advanced Micro Devices/u);
  assert.match(result.markdown, /# NVDA — NVIDIA/u);
  assert.match(result.markdown, /## Exact news and what happened/u);
  assert.match(result.markdown, /CloudCo disclosed a \$2 billion NVIDIA infrastructure commitment\./u);
  assert.match(result.markdown, /\[Open the post\]\(<https:\/\/example\.com\/posts\/1>\)/u);
  assert.match(result.markdown, /## Decision/u);
  assert.match(result.markdown, /\*\*Decision:\*\* BUY/u);
  assert.match(result.markdown, /\*\*Rule:\*\* 1 confirmed bullish impact/u);
  assert.match(result.markdown, /## Signals/u);
  assert.match(result.markdown, /\*\*Direction:\*\* bullish · \*\*Strength:\*\* 5\/5 · \*\*Confirmed:\*\* Yes/u);
  assert.match(result.markdown, /The commitment creates direct accelerator demand\./u);
  assert.doesNotMatch(result.markdown, /## Related news/u);
  assert.doesNotMatch(result.markdown, /## Exact posts and rankings/u);
  assert.doesNotMatch(result.markdown, /\*\*Ranking:/u);
});

test('renderer rejects unsafe or incomplete direct input', async () => {
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const result = await agent.summarize(signalResult());
  const summary = structuredClone(result.summaries[1]);

  summary.exactNews[0].sourceUrl = 'javascript:alert(1)';
  assert.throws(() => renderTickerSummaryMarkdown(summary), /valid HTTP or HTTPS URL/u);

  summary.exactNews[0].sourceUrl = 'https://example.com/posts/1';
  delete summary.exactNews[0].detail;
  assert.throws(() => renderTickerSummaryMarkdown(summary), /exactNews\[0\]\.detail/u);
});

test('renderer preserves section structure and canonical clickable URLs', async () => {
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const result = await agent.summarize(signalResult());
  const summary = structuredClone(result.summaries[1]);
  const rawUrl = 'https://example.com/news item_(1)';

  summary.exactNews[0].detail = '# Fake heading\r---';
  summary.exactNews[0].sourceUrl = rawUrl;
  summary.signals.bullish[0].sourceUrl = rawUrl;
  summary.signals.bullish[0].why = 'Safe\r# Injected heading';

  const markdown = renderTickerSummaryMarkdown(summary);
  assert.match(markdown, /\\# Fake heading ---/u);
  assert.match(markdown, /Safe # Injected heading/u);
  assert.doesNotMatch(markdown, /\r/u);
  assert.match(markdown, /\[Open the post\]\(<https:\/\/example\.com\/news%20item_\(1\)>\)/u);
  assert.doesNotMatch(markdown, /\n# Fake heading/u);
  assert.doesNotMatch(markdown, /\n---\n/u);
});

test('renderer requires one-to-one news and signal coverage', async () => {
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const result = await agent.summarize(signalResult());

  const emptyNews = structuredClone(result.summaries[1]);
  emptyNews.exactNews = [];
  assert.throws(() => renderTickerSummaryMarkdown(emptyNews), /exactNews must not be empty/u);

  const emptySignals = structuredClone(result.summaries[1]);
  emptySignals.signals = { bullish: [], bearish: [], neutral: [] };
  assert.throws(() => renderTickerSummaryMarkdown(emptySignals), /signal item/u);

  const missingSignal = structuredClone(result.summaries[1]);
  missingSignal.signals.bearish = [];
  assert.throws(() => renderTickerSummaryMarkdown(missingSignal), /one-to-one/u);

  const duplicateSignal = structuredClone(result.summaries[1]);
  duplicateSignal.signals.neutral.push({ ...duplicateSignal.signals.bullish[0] });
  assert.throws(() => renderTickerSummaryMarkdown(duplicateSignal), /duplicate signal postId/u);
});

test('the decision rule, not the Summary sub-agent, sets BUY / SELL / NO_ACTION', async () => {
  const unconfirmed = signalResult();
  unconfirmed.signals[0].stockImpacts[0].confirmed = false;
  const agent = createSummarySubagent({ judgmentProvider: judgmentFor });
  const downgraded = await agent.summarize(unconfirmed);
  assert.equal(downgraded.summaries[1].decision, 'NO_ACTION');

  const conflicted = signalResult();
  conflicted.signals[1].stockImpacts[0].strength = 3;
  assert.equal((await agent.summarize(conflicted)).summaries[1].decision, 'NO_ACTION');

  const sellSignals = signalResult();
  sellSignals.signals = [sellSignals.signals[1]];
  sellSignals.signals[0].stockImpacts = [{
    ...sellSignals.signals[0].stockImpacts[0], strength: 4, confirmed: true,
  }];
  const sellResult = await createSummarySubagent({
    judgmentProvider: (context) => ({
      ...judgmentFor(context),
      exactNews: context.sourcePosts.map((source) => ({
        postId: source.postId, sourceUrl: source.sourceUrl, detail: source.whatHappened,
      })),
      disclosedInvestments: [],
      evidenceForDecision: [{
        postId: 'post-2', sourceUrl: 'https://example.com/posts/2', detail: 'The demand warning.',
      }],
      contradictionsRisksMissingInformation: [],
    }),
  }).summarize(sellSignals);
  assert.equal(sellResult.summaries[0].decision, 'SELL');
  assert.deepEqual(sellResult.stats, { tickersSummarized: 1, buy: 0, sell: 1, noAction: 0 });

  await assert.rejects(
    () => createSummarySubagent({
      judgmentProvider: (context) => ({ ...judgmentFor(context), decision: 'BUY' }),
    }).summarize(signalResult()),
    /decision is not a recognized field/u,
  );
});

test('rejects missing, extra, mistyped, and invalid-enum judgment fields', async () => {
  const baseAgent = (mutate) => createSummarySubagent({
    judgmentProvider: (context) => mutate(judgmentFor(context), context),
  });

  await assert.rejects(
    () => baseAgent((judgment) => {
      const { decisionRationale: _missing, ...rest } = judgment;
      return rest;
    }).summarize(signalResult()),
    /decisionRationale is required/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, orderSize: 100 }))
      .summarize(signalResult()),
    /orderSize is not a recognized field/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, decision: 'HOLD' }))
      .summarize(signalResult()),
    /decision is not a recognized field/u,
  );
  await assert.rejects(
    () => baseAgent((judgment) => ({ ...judgment, exactNews: 'news' }))
      .summarize(signalResult()),
    /exactNews must be an array/u,
  );
});

test('requires exact news coverage and prevents invented post IDs or URLs', async () => {
  const badAgent = (mutate) => createSummarySubagent({
    judgmentProvider: (context) => mutate(judgmentFor(context)),
  });

  await assert.rejects(
    () => badAgent((judgment) => ({ ...judgment, exactNews: judgment.exactNews.slice(0, 1) }))
      .summarize(signalResult()),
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
    })).summarize(signalResult()),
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
    })).summarize(signalResult()),
    /must exactly reference a source post and URL/u,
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
    decision: 'NO_ACTION',
  };
  const judgment = {
    ticker: 'NVDA',
    company: 'NVIDIA',
    exactNews: [{ postId: 'p', sourceUrl: 'https://example.com/p', detail: 'News.' }],
    disclosedInvestments: [],
    evidenceForDecision: [{ postId: 'p', sourceUrl: 'https://example.com/p', detail: 'Evidence.' }],
    contradictionsRisksMissingInformation: [{ kind: 'unknown', detail: 'Issue.', postIds: [] }],
    decisionRationale: 'Insufficient evidence.',
  };

  assert.throws(
    () => validateSummaryJudgment(judgment, context),
    /kind must be one of: contradiction, risk, missing-information/u,
  );
});
