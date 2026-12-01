import test from 'node:test';
import assert from 'node:assert/strict';
import { runResearchAgent } from '../src/research-agent.mjs';

const posts = [
  {
    schema_version: 1,
    post_id: '101',
    author_handle: '@source',
    posted_at: '2026-08-23T12:00:00Z',
    collected_at: '2026-08-23T12:01:00Z',
    text: 'A supplier announced a large AI accelerator order.',
    url: 'https://x.com/source/status/101',
    is_repost: false,
    is_pinned: false
  },
  {
    schema_version: 1,
    post_id: '102',
    author_handle: '@source',
    posted_at: '2026-08-23T12:00:00Z',
    collected_at: '2026-08-23T12:01:00Z',
    text: 'AI is the future!',
    url: 'https://x.com/source/status/102',
    is_repost: false,
    is_pinned: false
  }
];

test('research pipeline exports only posts approved by both filter and rank threshold', async () => {
  const exported = [];
  const result = await runResearchAgent({
    runId: 'run-1',
    posts,
    filteringJudgmentProvider: async post => ({
      category: post.post_id === '101' ? 'accelerators-and-compute-silicon' : null,
      companies: post.post_id === '101' ? [{ name: 'NVIDIA', ticker: 'NVDA' }] : [],
      scores: post.post_id === '101'
        ? { relevance: 5, novelty: 4, credibility: 4, materiality: 4 }
        : { relevance: 1, novelty: 1, credibility: 1, materiality: 1 },
      flags: {
        genericCommentary: post.post_id === '102',
        marketing: false,
        lowQualitySpeculation: false,
        unlikelyToAffectInvestmentExpectations: post.post_id === '102'
      },
      semanticDuplicateOf: null,
      rationale: post.post_id === '101' ? 'Concrete AI accelerator order.' : 'Generic statement.'
    }),
    rankingJudgmentProvider: async () => ({
      ratings: {
        aiInfrastructureRelevance: 5,
        potentialStockImpact: 4,
        evidenceSourceQuality: 4,
        materiality: 4,
        novelty: 4,
        directnessToCompany: 5
      },
      bonuses: { concreteNearTermAction: true },
      penalties: {}
    }),
    minimumExportScore: 60,
    exporter: {
      async exportApproved(items) {
        exported.push(...items);
        return { appendedRows: items.length };
      }
    }
  });

  assert.deepEqual(result.stats, {
    collected: 2,
    filter_approved: 1,
    filter_rejected: 1,
    exported: 1,
    below_rank_threshold: 0
  });
  assert.equal(exported[0].post.post_id, '101');
  assert.equal(exported[0].rank.finalScore, 96);
});

test('keeps an earlier website article and records a duplicate X post as supporting distribution', async () => {
  const articleText = 'Example AI announces a new infrastructure cluster.';
  const website = {
    ...posts[0], post_id: 'web-article', source_type: 'website', source_name: 'Example AI',
    author_handle: null, text: articleText, posted_at: '2026-08-23T10:00:00Z',
    url: 'https://example.com/news/cluster'
  };
  const xPost = {
    ...posts[0], post_id: 'x-post', source_type: 'x', source_name: '@exampleai',
    author_handle: '@exampleai', text: articleText, posted_at: '2026-08-23T10:05:00Z',
    url: 'https://x.com/exampleai/status/123'
  };
  let exported;
  const result = await runResearchAgent({
    runId: 'run-sources', posts: [website, xPost],
    filteringJudgmentProvider: async () => ({
      category: 'servers-and-data-center-hardware',
      companies: [{ name: 'Example AI', ticker: 'EXAI' }],
      scores: { relevance: 5, novelty: 4, credibility: 5, materiality: 4 },
      flags: {
        genericCommentary: false, marketing: false, lowQualitySpeculation: false,
        unlikelyToAffectInvestmentExpectations: false
      },
      semanticDuplicateOf: null,
      rationale: 'Official infrastructure announcement.'
    }),
    rankingJudgmentProvider: async () => ({
      ratings: {
        aiInfrastructureRelevance: 5, potentialStockImpact: 4, evidenceSourceQuality: 5,
        materiality: 4, novelty: 4, directnessToCompany: 5
      }
    }),
    exporter: {
      async exportApproved(items) {
        exported = items;
        return { appendedRows: items.length };
      }
    }
  });

  assert.equal(result.stats.exported, 1);
  assert.equal(exported[0].post.source_type, 'website');
  assert.deepEqual(exported[0].post.supporting_sources, [{
    source_type: 'x', source_name: '@exampleai', author_handle: '@exampleai',
    url: 'https://x.com/exampleai/status/123', posted_at: '2026-08-23T10:05:00Z'
  }]);
});
