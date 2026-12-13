import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_DEBIT_PER_TRADE, NO_CONTRACT_UNDER_CAP, oneContractCost, planOption, screenOptions } from '../src/swing/plans.mjs';
import { createSnapshotBroker, occSymbol } from '../src/swing/snapshot.mjs';

const now = Date.parse('2026-12-01T16:00:00Z');
const asOf = new Date(now - 60_000).toISOString();
const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };
const summary = { ticker: 'XYZ', keyEvidence: [], signals: { bullish: [{ strength: 4, confirmed: true }] } };

const option = (strike, bid, ask) => ({ underlying: 'XYZ', expiration: '2027-02-19', type: 'call', strike, bid, ask,
  asOf, openInterest: 400, volume: 20 });
const brokerWith = options => createSnapshotBroker({
  source: 'robinhood-mcp', capturedAt: asOf, marketOpen: true, buyingPower: 1000,
  quotes: [{ symbol: 'XYZ', last: 100, asOf }], options,
  history: { XYZ: [] }, positions: [], orders: []
}, now);
const symbol = strike => occSymbol('XYZ', '2027-02-19', 'call', strike);
const planArgs = contract => ({ contract, exitDate: '2026-12-10', invalidation: 96,
  earningsDate: 'none', earningsUrl: 'https://example.com/ir' });

// Near the money ($500 per contract) and further out of the money ($250 per contract).
const nearMoney = option(100, 4.9, 5);
const cheap = option(130, 2.4, 2.5);

test('the per-trade cap is $300 and one contract costs the rounded ask times 100', () => {
  assert.equal(MAX_DEBIT_PER_TRADE, 300);
  assert.equal(oneContractCost(3), 300);
  assert.equal(oneContractCost(3.01), 301);
  assert.equal(oneContractCost(15.3), 1530);
});

test('the screen drops contracts over the $300 cap and keeps ones at or under it', async () => {
  const atCap = option(140, 2.9, 3);
  const screen = await screenOptions({ broker: brokerWith([nearMoney, cheap, atCap]), report, summary, type: 'call', now });
  assert.equal(screen.status, 'CANDIDATES');
  const contracts = screen.candidates.map(item => item.contract);
  assert.ok(!contracts.includes(symbol(100)), 'over-cap contract is filtered out');
  assert.ok(contracts.includes(symbol(130)), 'under-cap contract is kept');
  assert.ok(contracts.includes(symbol(140)), 'contract at exactly $300 is kept');
});

test('the screen reports no contract under the $300 cap instead of an over-cap one', async () => {
  const screen = await screenOptions({ broker: brokerWith([nearMoney, option(105, 4.6, 4.8)]), report, summary, type: 'call', now });
  assert.equal(screen.status, 'PASS');
  assert.equal(screen.reason, 'No contract under the $300 cap');
  assert.equal(screen.reason, NO_CONTRACT_UNDER_CAP);
  assert.equal(screen.candidates, undefined);
});

test('propose refuses a limit whose one-contract cost is over $300', async () => {
  const screen = await screenOptions({ broker: brokerWith([cheap]), report, summary, type: 'call', now });
  // An older saved screen (or a Robinhood reprice) can still list an over-cap contract.
  const staleScreen = { ...screen, candidates: [{ ...screen.candidates[0], contract: symbol(100), strike: 100, bid: 4.9, ask: 5 }] };
  assert.throws(() => planOption(staleScreen, planArgs(symbol(100)), now),
    /PASS: XYZ270219C00100000 costs \$500 for one contract, over the \$300 per-trade cap/);
  const plan = planOption(screen, planArgs(symbol(130)), now);
  // The order goes in at the midpoint ($2.45); the ask ($2.50) is the most a step-up may pay.
  assert.equal(plan.plannedLimit, 2.45);
  assert.equal(plan.maxLimit, 2.5);
  assert.equal(plan.maxLossBeforeFees, 245);
});
