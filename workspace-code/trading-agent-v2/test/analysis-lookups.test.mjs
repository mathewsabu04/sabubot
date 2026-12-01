import test from 'node:test';
import assert from 'node:assert/strict';
import { createTickerDecisionLookup } from '../src/analysis/lookups.mjs';

test('looks up summary judgments by ticker without case ambiguity', async () => {
  const decision = { ticker: 'NVDA' };
  const lookup = createTickerDecisionLookup([decision]);
  assert.equal(await lookup('nvda'), decision);
  assert.throws(() => createTickerDecisionLookup([decision, decision]), /Duplicate summary decision/);
});
