import test from 'node:test';
import assert from 'node:assert/strict';
import { createImpactDecisionLookup, createTickerDecisionLookup } from '../src/analysis/lookups.mjs';

test('looks up conviction judgments by post and ticker', async () => {
  const decision = { postId: 'p1', ticker: 'NVDA' };
  const lookup = createImpactDecisionLookup([decision]);
  assert.equal(await lookup({ postId: 'p1' }, { ticker: 'NVDA' }), decision);
  await assert.rejects(() => lookup({ postId: 'p2' }, { ticker: 'NVDA' }), /Missing conviction decision/);
});

test('looks up summary judgments by ticker without case ambiguity', async () => {
  const decision = { ticker: 'NVDA' };
  const lookup = createTickerDecisionLookup([decision]);
  assert.equal(await lookup('nvda'), decision);
  assert.throws(() => createTickerDecisionLookup([decision, decision]), /Duplicate summary decision/);
});
