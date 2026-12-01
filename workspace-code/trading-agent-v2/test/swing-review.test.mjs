import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planOption, screenOptions } from '../src/swing/plans.mjs';
import { approvePaper, previewPaper, submitPaper } from '../src/swing/paper.mjs';
import { buildJournal, exitCheck } from '../src/swing/review.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';

const start = Date.parse('2026-11-30T17:30:00Z');
const DAY = 86_400_000;
const contract = 'XYZ270115C00100000';

function fixture() {
  const market = { now: start, spot: 100, bid: 1.95, ask: 2.05 };
  const option = () => ({
    symbol: contract, underlying: 'XYZ', root_symbol: 'XYZ', expiration_date: '2027-01-15',
    contract_size: 100, option_type: 'call', strike: 100, open_interest: 385, volume: 3,
    bid: market.bid, ask: market.ask, bid_date: market.now - 60_000, ask_date: market.now - 60_000
  });
  const orders = [];
  const positions = [];
  const histories = {
    XYZ: [{ date: '2026-11-30', close: 100 }, { date: '2026-12-04', close: 106 }, { date: '2026-12-14', close: 110 }],
    [contract]: [{ date: '2026-11-30', close: 2 }, { date: '2026-12-04', close: 3.1 }]
  };
  const broker = {
    quotes: async input => [option(), { symbol: 'XYZ', last: market.spot, trade_date: market.now - 60_000 }]
      .filter(item => input.split(',').includes(item.symbol)),
    history: async symbol => histories[symbol] ?? [],
    expirations: async () => ['2027-01-15'], chain: async () => [option()],
    clock: async () => ({ state: 'open' }), positions: async () => positions, orders: async () => orders,
    optionBuyingPower: async () => 500, order: async id => orders.find(item => item.id === id),
    place: async (ticket, preview) => {
      if (preview) return { result: true, fees: 0, commission: 0 };
      if (ticket.side === 'buy_to_open') positions.push({ symbol: contract, quantity: 1 });
      else positions.length = 0;
      const order = { id: orders.length + 1, tag: ticket.id, status: 'filled', exec_quantity: 1,
        avg_fill_price: ticket.limit };
      orders.push(order);
      return order;
    }
  };
  return { market, broker };
}

async function enter(dir, { market, broker }) {
  const summary = { ticker: 'XYZ', decision: 'BUY', evidenceForDecision: [],
    signals: { bullish: [{ strength: 4, confirmed: true }] } };
  const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };
  const screen = await screenOptions({ broker, report, summary, now: market.now });
  await writeJsonAtomic(join(dir, 'screen-analysis-1-XYZ.json'), screen);
  const plan = planOption(screen, { contract, exitDate: '2026-12-04', invalidation: 96,
    earningsDate: 'none', earningsUrl: 'https://example.com/investors' }, market.now);
  await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
  const trade = async side => {
    const ticket = await previewPaper({ dir, broker, plan, side, maxDebit: 250, now: market.now });
    await approvePaper({ dir, ticket, now: market.now });
    return submitPaper({ dir, broker, ticket, plan, maxDebit: 250, clock: () => market.now });
  };
  await trade('buy_to_open');
  return { plan, trade };
}

test('exit check holds, flags invalidation and exit dates, and drops closed positions without placing orders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-exit-'));
  try {
    const setup = fixture();
    const { market, broker } = setup;
    assert.deepEqual((await exitCheck({ dir, broker, now: market.now })).positions, []);
    const { plan, trade } = await enter(dir, setup);
    const place = broker.place;
    broker.place = async () => assert.fail('exit check must never place orders');

    let [position] = (await exitCheck({ dir, broker, now: market.now })).positions;
    assert.equal(position.action, 'HOLD');

    market.spot = 95;
    [position] = (await exitCheck({ dir, broker, now: market.now })).positions;
    assert.equal(position.action, 'CLOSE');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED']);
    assert.equal(position.next, `npm run swing -- paper-preview ${plan.id} close`);

    market.spot = 104;
    market.now = Date.parse('2026-12-04T15:00:00Z');
    [position] = (await exitCheck({ dir, broker, now: market.now })).positions;
    assert.deepEqual(position.reasons, ['EXIT_DATE_REACHED']);

    market.now += 2 * DAY;
    market.spot = 104;
    [position] = (await exitCheck({ dir, broker, now: market.now - 2 * DAY + 3_600_000 })).positions;
    assert.equal(position.spot, null, 'stale quotes are reported, not treated as a breach');

    broker.place = place;
    market.now = Date.parse('2026-12-04T15:00:00Z');
    market.bid = 3.0;
    market.ask = 3.1;
    await trade('sell_to_close');
    assert.deepEqual((await exitCheck({ dir, broker, now: market.now })).positions, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('journal scores filled trades, open positions, and PASS screens against later prices', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-journal-'));
  try {
    const setup = fixture();
    const { market, broker } = setup;
    const { plan, trade } = await enter(dir, setup);
    await writeJsonAtomic(join(dir, 'screen-analysis-2-XYZ.json'), { analysisRunId: 'analysis-2',
      researchRunId: 'research-2', ticker: 'XYZ', decision: 'SELL', status: 'PASS',
      reason: 'No contract passed the expiration, liquidity, and quote checks', createdAt: '2026-11-30T18:00:00Z' });

    let journal = await buildJournal({ dir, broker, now: Date.parse('2026-12-02T15:00:00Z') });
    let proposal = journal.entries.find(entry => entry.kind === 'proposal');
    assert.equal(proposal.status, 'OPEN');
    assert.equal(proposal.option.basis, 'open paper position, marked at close');

    market.now = Date.parse('2026-12-04T15:00:00Z');
    market.bid = 3.0;
    market.ask = 3.1;
    await trade('sell_to_close');
    journal = await buildJournal({ dir, broker, now: Date.parse('2026-12-15T15:00:00Z') });
    proposal = journal.entries.find(entry => entry.kind === 'proposal');
    assert.equal(proposal.proposalId, plan.id);
    assert.equal(proposal.status, 'SCORED');
    assert.equal(proposal.thesisHeld, true);
    assert.equal(proposal.stock.changePct, 6);
    assert.deepEqual([proposal.option.basis, proposal.option.entry, proposal.option.exit, proposal.option.pnlPerContract],
      ['paper fills', 2.05, 3, 95]);

    const screens = journal.entries.filter(entry => entry.kind === 'screen');
    assert.equal(screens.find(entry => entry.analysisRunId === 'analysis-1').proposed, true);
    const pass = screens.find(entry => entry.status === 'PASS');
    assert.equal(pass.scoreStatus, 'SCORED');
    assert.equal(pass.labelHeld, false, 'the SELL label was wrong because the stock rose 10%');
    assert.deepEqual(journal.summary.proposalThesisHeld, { agreed: 1, of: 1, pct: 100 });
    assert.deepEqual(journal.summary.passedScreensLabelHeld, { agreed: 0, of: 1, pct: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
