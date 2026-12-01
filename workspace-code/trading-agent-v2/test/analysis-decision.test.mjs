import test from 'node:test';
import assert from 'node:assert/strict';
import { decideTicker, explainDecision } from '../src/analysis/decision.mjs';

const s = (strength, confirmed = true) => ({ strength, confirmed });
const signals = ({ bullish = [], bearish = [], neutral = [] } = {}) => ({ bullish, bearish, neutral });

test('confirmed bullish impact at strength 4+ with no strong bearish impact is BUY', () => {
  assert.equal(decideTicker(signals({ bullish: [s(4)] })), 'BUY');
  assert.equal(decideTicker(signals({ bullish: [s(3)] })), 'NO_ACTION');
  assert.equal(decideTicker(signals({ bullish: [s(5)], bearish: [s(2)] })), 'BUY');
  assert.match(explainDecision(signals({ bullish: [s(4)] })), /1 confirmed bullish/);
});

test('confirmed bearish impact at strength 4+ with no strong bullish impact is SELL', () => {
  assert.equal(decideTicker(signals({ bearish: [s(4)] })), 'SELL');
  assert.equal(decideTicker(signals({ bearish: [s(3)] })), 'NO_ACTION');
  assert.equal(decideTicker(signals({ bearish: [s(4)], bullish: [s(2, false)], neutral: [s(5)] })), 'SELL');
});

test('weak, unconfirmed, neutral, or conflicting evidence is NO_ACTION', () => {
  assert.equal(decideTicker(signals()), 'NO_ACTION');
  assert.equal(decideTicker(signals({ bullish: [s(2)] })), 'NO_ACTION');
  assert.equal(decideTicker(signals({ bullish: [s(5, false)] })), 'NO_ACTION');
  assert.equal(decideTicker(signals({ neutral: [s(5)] })), 'NO_ACTION');
  // An unconfirmed but strong opposing impact still blocks the label.
  assert.equal(decideTicker(signals({ bullish: [s(5)], bearish: [s(3, false)] })), 'NO_ACTION');
  assert.equal(decideTicker(signals({ bullish: [s(4)], bearish: [s(4)] })), 'NO_ACTION');
  assert.match(explainDecision(signals({ bullish: [s(4)], bearish: [s(4)] })), /offset/);
  assert.match(explainDecision(signals({ bullish: [s(2)] })), /No confirmed/);
});
