import test from 'node:test';
import assert from 'node:assert/strict';
import { runAnalysisAgent } from '../src/analysis-agent.mjs';

test('Analysis Agent runs Signal and Summary without executing a trade', async () => {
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
        company: 'NVIDIA', ticker: 'NVDA', direction: 'bullish', strength: 4, confirmed: true,
        why: 'The order can increase accelerator revenue.'
      }],
      rationale: 'A public supplier is tied directly to new demand.'
    }),
    summaryJudgmentProvider: async context => ({
      ticker: context.ticker,
      company: context.company,
      exactNews: context.sourcePosts.map(post => ({
        postId: post.postId, sourceUrl: post.sourceUrl, detail: post.whatHappened
      })),
      disclosedInvestments: [],
      keyEvidence: [{
        postId: 'p1', sourceUrl: 'https://example.com/p1',
        detail: 'The confirmed order creates direct accelerator demand.'
      }],
      contradictionsRisksMissingInformation: [{
        kind: 'missing-information',
        detail: 'The order value and delivery schedule were not disclosed.',
        postIds: ['p1']
      }],
      evidenceAssessment: 'One confirmed order points to more accelerator demand; the order size and timing are unknown.'
    })
  });
  assert.deepEqual(result.stats, {
    input_items: 1,
    stock_impacts: 1,
    tickers_summarized: 1
  });
  assert.match(result.markdown, /# NVDA — NVIDIA/);
  assert.match(result.markdown, /## Exact news and what happened/);
  assert.match(result.markdown, /NVIDIA received a confirmed accelerator order\./);
  assert.match(result.markdown, /## What the evidence shows/);
  assert.doesNotMatch(result.markdown, /\b(BUY|SELL|NO_ACTION|Decision)\b/);
  assert.equal(result.summaries[0].decision, undefined);
  assert.match(result.markdown, /\*\*Confirmed:\*\* Yes/);
});
