import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildJournal, exitCheck } from '../src/swing/review.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';
import { enter, fill, marketBroker, setMark, spreadMarket } from './helpers/spread-market.mjs';

const DAY = 86_400_000;

// The stock rises from $100 to $106 by the Dec 4 exit and $110 by Dec 14. Each leg has daily closes,
// so the journal can mark the spread (long close minus short close).
function market() {
  const result = spreadMarket();
  result.history = {
    XYZ: [{ date: '2026-11-30', close: 100 }, { date: '2026-12-04', close: 106 }, { date: '2026-12-14', close: 110 }],
    [result.long]: [{ date: '2026-11-30', close: 5 }, { date: '2026-12-01', close: 5.4 }, { date: '2026-12-04', close: 7.5 }],
    [result.short]: [{ date: '2026-11-30', close: 3 }, { date: '2026-12-04', close: 4.3 }]
  };
  return result;
}

test('exit check holds, flags invalidation and exit dates, and drops closed spreads without placing orders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-exit-'));
  try {
    const live = market();
    const check = async (now = live.now) => (await exitCheck({ dir, broker: marketBroker(live), now })).positions;
    assert.deepEqual(await check(), []);
    const { plan } = await enter(dir, live, { exitDate: '2026-12-04', invalidation: 96 });

    let [position] = await check();
    assert.equal(position.action, 'HOLD');
    assert.equal(position.contracts.short, live.short);

    live.spot = 95;
    [position] = await check();
    assert.equal(position.action, 'CLOSE');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED']);
    assert.equal(position.next, `npm run swing -- ticket ${plan.id} close --snapshot <file>`);

    live.spot = 104;
    live.now = Date.parse('2026-12-04T15:00:00Z');
    [position] = await check();
    assert.deepEqual(position.reasons, ['EXIT_DATE_REACHED']);

    [position] = await check(live.now + 2 * DAY);
    assert.equal(position.spot, null, 'stale quotes are reported, not treated as a breach');

    setMark(live, 3.2);
    await fill(dir, live, plan, 'sell_to_close');
    assert.deepEqual(await check(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('journal scores filled spreads, open spreads, and PASS screens against later prices', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-journal-'));
  try {
    const live = market();
    const { plan } = await enter(dir, live, { exitDate: '2026-12-04', invalidation: 96, saveScreen: true });
    await writeJsonAtomic(join(dir, 'screen-analysis-2-XYZ.json'), { analysisRunId: 'analysis-2',
      researchRunId: 'research-2', ticker: 'XYZ', type: 'put', status: 'PASS',
      reason: 'No contracts passed the expiration, liquidity, and quote checks', createdAt: '2026-11-30T18:00:00Z' });
    // A single-option proposal saved before spreads is counted, not scored.
    await writeJsonAtomic(join(dir, 'proposal-old.json'), { id: 'old', ticker: 'ANT', type: 'call',
      contract: 'ANT270219C00100000', createdAt: '2026-11-29T18:00:00Z', exitDate: '2026-12-20' });

    let journal = await buildJournal({ dir, broker: marketBroker(live), now: Date.parse('2026-12-02T15:00:00Z') });
    let proposal = journal.entries.find(entry => entry.kind === 'proposal');
    assert.equal(proposal.status, 'OPEN');
    assert.deepEqual([proposal.spread.basis, proposal.spread.entry, proposal.spread.exit, proposal.spread.markDate],
      ['open position, marked at close', 2, 2, '2026-11-30'], 'marked on the last day both legs closed (Dec 1 has no short close)');
    assert.equal(journal.summary.singleOptionProposalsSkipped, 1);

    live.now = Date.parse('2026-12-04T15:00:00Z');
    setMark(live, 3.2); // the close fills at its midpoint limit of $3.20
    await fill(dir, live, plan, 'sell_to_close');
    journal = await buildJournal({ dir, broker: marketBroker(live), now: Date.parse('2026-12-15T15:00:00Z') });
    proposal = journal.entries.find(entry => entry.kind === 'proposal');
    assert.equal(proposal.proposalId, plan.id);
    assert.equal(proposal.strategy, 'bull_call_spread');
    assert.equal(proposal.status, 'SCORED');
    assert.equal(proposal.thesisHeld, true);
    assert.equal(proposal.stock.changePct, 6);
    assert.deepEqual([proposal.spread.basis, proposal.spread.entry, proposal.spread.exit, proposal.spread.pnlPerSpread, proposal.spread.returnPct],
      ['fills', 2, 3.2, 120, 60]);
    assert.deepEqual(journal.summary.spreadWins, { agreed: 1, of: 1, pct: 100 });

    const screens = journal.entries.filter(entry => entry.kind === 'screen');
    assert.equal(screens.find(entry => entry.analysisRunId === 'analysis-1').proposed, true);
    const pass = screens.find(entry => entry.status === 'PASS');
    assert.equal(pass.scoreStatus, 'SCORED');
    assert.equal(pass.directionHeld, false, 'the put direction was wrong because the stock rose 10%');
    assert.deepEqual(journal.summary.proposalThesisHeld, { agreed: 1, of: 1, pct: 100 });
    assert.deepEqual(journal.summary.passedScreensDirectionHeld, { agreed: 0, of: 1, pct: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
