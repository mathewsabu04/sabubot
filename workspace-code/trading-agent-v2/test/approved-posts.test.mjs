import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedPostRow } from '../src/export/approved-posts.mjs';

const item = {
  post: {
    post_id: '1234567890123456789', author_handle: '@example', posted_at: '2026-08-23T12:00:00Z',
    collected_at: '2026-08-23T12:01:00Z', text: 'AI data center order', url: 'https://x.com/example/status/1234567890123456789'
  },
  filter: { category: 'servers-and-data-center-hardware', companies: ['NVDA'], rationale: 'Concrete AI server order' },
  rank: {
    ratings: { aiInfrastructureRelevance: 5, potentialStockImpact: 4, evidenceSourceQuality: 4, materiality: 4, novelty: 3, directnessToCompany: 5 },
    baseScore: 86, penalties: [], bonuses: [{ label: 'Concrete actions that can be taken soon', points: 10 }], finalScore: 96, verdict: 'extremely important'
  }
};

test('approved rows preserve long post IDs as text', () => {
  const row = approvedPostRow(item, 'run-1');
  assert.equal(row.length, 24);
  assert.equal(row[3], "'1234567890123456789");
});
