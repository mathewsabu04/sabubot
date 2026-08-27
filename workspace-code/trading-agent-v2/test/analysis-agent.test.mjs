import test from 'node:test';
import assert from 'node:assert/strict';
import { runAnalysisAgent } from '../src/analysis-agent.mjs';

test('Analysis Agent runs Signal, Conviction, and Summary without executing a trade', async () => {
  const item = {
    schema_version: 1,
    post_id: 'p1',
    url: 'https://example.com/p1',
    text: 'NVIDIA received a confirmed accelerator order.',
    companies: [{ name: 'NVIDIA', ticker: 'NVDA' }]
  };
  const result = await runAnalysisAgent({
    runId: 'analysis-1',
    items: [item],
    signalJudgmentProvider: async () => ({
      stockRelevant: true,
      whatHappened: 'NVIDIA received a confirmed accelerator order.',
      stockImpacts: [{
        company: 'NVIDIA', ticker: 'NVDA', direction: 'bullish', strength: 4,
        why: 'The order can increase accelerator revenue.'
      }],
      rationale: 'A public supplier is tied directly to new demand.'
    }),
    convictionJudgmentProvider: async (signal, impact) => ({
      postId: signal.postId,
      company: impact.company,
      ticker: impact.ticker,
      scores: {
        materialImpact: 4,
        truthConfidence: 5,
        meaningfulnessConfidence: 4,
        decisionEvidenceStrength: 4
      },
      evidenceConclusion: 'supports-buy',
      requiresConfirmation: false,
      rationale: 'Confirmed demand is material enough to support a bullish decision input.'
    }),
    summaryJudgmentProvider: async context => ({
      ticker: context.ticker,
      company: context.company,
      exactNews: context.sourcePosts.map(post => ({
        postId: post.postId, sourceUrl: post.sourceUrl, detail: post.whatHappened
      })),
      disclosedInvestments: [],
      evidenceForDecision: [{
        postId: 'p1', sourceUrl: 'https://example.com/p1',
        detail: 'The confirmed order creates direct accelerator demand.'
      }],
      contradictionsRisksMissingInformation: [{
        kind: 'missing-information',
        detail: 'The order value and delivery schedule were not disclosed.',
        postIds: ['p1']
      }],
      decision: 'BUY',
      decisionRationale: 'The supplied evidence supports a bullish research decision, subject to missing order details.'
    })
  });
  assert.deepEqual(result.stats, {
    input_items: 1,
    stock_impacts: 1,
    conviction_assessments: 1,
    tickers_summarized: 1,
    buy: 1,
    sell: 0,
    no_action: 0
  });
  assert.match(result.markdown, /None disclosed in the supplied evidence/);
  assert.match(result.markdown, /No order was placed/);
});
