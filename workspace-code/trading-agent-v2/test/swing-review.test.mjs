import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { INVALIDATION_CLOSES, buildJournal, exitCheck, invalidationLine } from '../src/swing/review.mjs';
import { sessionBefore } from '../src/swing/robinhood-raw.mjs';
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

test('invalidation line: three market days in a row past it, a day back on the right side restarts the count', () => {
  assert.equal(INVALIDATION_CLOSES, 3);
  assert.equal(sessionBefore('2026-11-30'), '2026-11-27', 'weekends are skipped');
  assert.equal(sessionBefore('2026-11-27'), '2026-11-25', 'Thanksgiving is skipped');

  // Entered before every close below, unless a case says otherwise.
  const line = options => invalidationLine({ enteredAt: '2026-11-25T15:00:00Z', ...options });

  // A bull call spread with the line at 96, checked Wednesday Dec 2 at noon Eastern (market open).
  const call = { type: 'call', invalidation: 96 };
  const wednesday = Date.parse('2026-12-02T17:00:00Z');
  const poke = line({ plan: call, spot: 95, now: wednesday, bars: [
    { date: '2026-11-27', close: 95 }, { date: '2026-11-30', close: 97 }, { date: '2026-12-01', close: 95.9 }
  ] });
  assert.deepEqual([poke.closesPast, poke.crossed], [2, false], 'Monday closed back above the line, so the count restarted');
  assert.deepEqual(poke.days.map(day => [day.date, day.past]), [['2026-12-02', true], ['2026-12-01', true], ['2026-11-30', false]]);

  // A bear put spread with the line at 138.42 (it loses when the stock rises).
  const put = { type: 'put', invalidation: 138.42 };
  const bars = [{ date: '2026-12-15', close: 119.22 }, { date: '2026-12-16', close: 138.42 },
    { date: '2026-12-17', close: 139.5 }, { date: '2026-12-18', close: 140.76 }];
  // Friday Dec 18 after the close: finished closes only; an after-hours price is never used.
  const afterClose = line({ plan: put, spot: 135, now: Date.parse('2026-12-18T21:30:00Z'), bars });
  assert.deepEqual([afterClose.closesPast, afterClose.crossed], [3, true]);
  assert.ok(afterClose.days.every(day => day.from === 'close'));
  const twoDays = line({ plan: put, spot: 135, now: Date.parse('2026-12-18T21:30:00Z'),
    bars: bars.map(bar => (bar.date === '2026-12-16' ? { ...bar, close: 138.4 } : bar)) });
  assert.deepEqual([twoDays.closesPast, twoDays.crossed], [2, false], 'just under the line does not count for a bear put spread');
  // Saturday: the last session is still Friday.
  assert.equal(line({ plan: put, spot: 135, now: Date.parse('2026-12-19T15:00:00Z'), bars }).closesPast, 3);

  // Friday Dec 18 at 3 PM: today's price stands in for today's close; today's partial daily bar is ignored.
  const atThree = Date.parse('2026-12-18T20:00:00Z');
  const fellBack = line({ plan: put, spot: 138, now: atThree, bars });
  assert.deepEqual([fellBack.closesPast, fellBack.days], [0, [{ date: '2026-12-18', price: 138, from: 'price now', past: false }]]);
  const stillAbove = line({ plan: put, spot: 141, now: atThree, bars });
  assert.deepEqual([stillAbove.closesPast, stillAbove.crossed], [3, true]);

  // No fresh price today: finished closes still count, and the note says today was left out.
  const noPrice = line({ plan: put, spot: null, now: atThree, bars: bars.slice(0, 3).concat({ date: '2026-12-14', close: 140 }) });
  assert.deepEqual([noPrice.closesPast, noPrice.crossed], [2, false]);
  assert.match(noPrice.notes[0], /Today isn't counted/);

  // A missing close stops the count with a note, never a guess.
  const gap = line({ plan: put, spot: 141, now: atThree, bars: bars.filter(bar => bar.date !== '2026-12-16') });
  assert.deepEqual([gap.closesPast, gap.crossed], [2, false]);
  assert.match(gap.notes[0], /No daily close for 2026-12-16/);

  // Days before the entry never count. The stock closed under 96 for two days, jumped on news and was
  // bought Wednesday Dec 2; a dip the same afternoon is one day past the line, not three.
  const slump = [{ date: '2026-11-30', close: 94.5 }, { date: '2026-12-01', close: 95 }];
  const boughtToday = { plan: call, enteredAt: '2026-12-02T15:00:00Z', spot: 95 };
  const dip = line({ ...boughtToday, now: wednesday, bars: slump });
  assert.deepEqual([dip.closesPast, dip.crossed, dip.days.length, dip.notes], [1, false, 1, []]);
  assert.equal(line({ ...boughtToday, now: wednesday, bars: slump, enteredAt: '2026-11-30T15:00:00Z' }).crossed, true,
    'the same prices sell a trade that was held through all three days');
  // Staying under it Thursday and Friday makes three days held, so it sells on Friday.
  const held = [...slump, { date: '2026-12-02', close: 95 }, { date: '2026-12-03', close: 95 }];
  const thursday = line({ ...boughtToday, now: wednesday + DAY, bars: held });
  assert.deepEqual([thursday.closesPast, thursday.crossed], [2, false]);
  const friday = line({ ...boughtToday, now: wednesday + 2 * DAY, bars: held });
  assert.deepEqual([friday.closesPast, friday.crossed], [3, true]);
  // Mirrored for a bear put spread, after the close on its second day.
  const latePut = line({ plan: put, enteredAt: '2026-12-17T15:00:00Z', spot: 135, now: Date.parse('2026-12-18T21:30:00Z'), bars });
  assert.deepEqual([latePut.closesPast, latePut.crossed], [2, false]);
});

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

    // Monday Nov 30, the day it was bought, market open. Today's price counts as today's close; the
    // two closes past the line from before the entry (Nov 25 and 27) don't.
    const later = live.history.XYZ;
    live.history.XYZ = [{ date: '2026-11-25', close: 95 }, { date: '2026-11-27', close: 95.5 }];
    live.spot = 95;
    [position] = await check();
    assert.equal(position.action, 'HOLD', 'days before the entry never sell the trade');
    assert.deepEqual(position.invalidationLine.days, [{ date: '2026-11-30', price: 95, from: 'price now', past: true }]);
    assert.equal(position.quoteNote, undefined);

    // Wednesday Dec 2, the third day held.
    live.now += 2 * DAY;
    [position] = await check();
    assert.equal(position.invalidationLine.closesPast, 1);
    assert.match(position.quoteNote, /No daily close for 2026-12-01/, 'a missing close is reported, not guessed');

    live.history.XYZ.push({ date: '2026-11-30', close: 99 }, { date: '2026-12-01', close: 95.5 });
    [position] = await check();
    assert.equal(position.action, 'HOLD', 'two closes past the line are not enough');
    assert.deepEqual(position.invalidationLine, { price: 96, closesPast: 2, needed: 3, days: [
      { date: '2026-12-02', price: 95, from: 'price now', past: true },
      { date: '2026-12-01', price: 95.5, from: 'close', past: true },
      { date: '2026-11-30', price: 99, from: 'close', past: false }
    ] });
    assert.equal(position.quoteNote, undefined);

    live.history.XYZ[2].close = 96;
    [position] = await check();
    assert.equal(position.action, 'CLOSE', 'three closes past the line sell; at the line counts as past');
    assert.deepEqual(position.reasons, ['THESIS_INVALIDATED']);
    assert.equal(position.invalidationLine.closesPast, 3);
    assert.equal(position.next, `npm run swing -- ticket ${plan.id} close --snapshot <file>`);
    live.history.XYZ = later;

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
