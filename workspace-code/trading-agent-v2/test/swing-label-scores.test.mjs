import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { addDays, dailyCloses } from '../src/swing/earnings.mjs';
import { CHECKPOINTS, scoreLabels, scoresPath, startDay, tallyAt } from '../src/swing/label-scores.mjs';
import { fakeNasdaq, nasdaqReply } from './helpers/mock-nasdaq.mjs';

const RUN_1 = '2026-11-02T15-00-00-000Z-aaaa'; // Monday, 10:00 AM in New York
const RUN_2 = '2026-11-03T15-00-00-000Z-bbbb';
const AFTER_2_WEEKS = Date.parse('2026-11-18T15:00:00Z');
const AFTER_4_WEEKS = Date.parse('2026-12-03T15:00:00Z');

/** A daily close for every calendar day from Nov 1, moving by `step` dollars a day from $100. */
const line = step => Array.from({ length: 40 }, (_, index) => ({ date: addDays('2026-11-01', index), close: 100 + step * index }));
const label = (ticker, jevChoice, extra = {}) => ({ ticker, jevChoice, closeCall: false, probabilities: { [jevChoice]: 0.8 }, confirmedNews: ['https://news'], newConfirmedNews: ['https://news'], ...extra });

async function workspace(runs) {
  const root = await mkdtemp(join(tmpdir(), 'label-scores-'));
  for (const [runId, saved] of Object.entries(runs)) await writeJsonAtomic(join(root, 'outputs/analysis-runs', runId, 'jev/labels.json'), saved);
  return { root, dir: join(root, 'state/swing-paper') };
}
const pricesFrom = table => Object.assign(async ticker => {
  pricesFrom.asked.push(ticker);
  if (table[ticker] instanceof Error) throw table[ticker];
  return table[ticker] ?? [];
}, {});
pricesFrom.asked = [];

test('the score starts at the first market close after the label, never before it', () => {
  assert.equal(startDay('2026-11-02T15:00:00Z', RUN_1), '2026-11-02', '10 AM: that day\'s close');
  assert.equal(startDay('2026-11-02T21:30:00Z', RUN_1), '2026-11-03', 'after the 4 PM close: the next day');
  assert.equal(startDay('2026-11-25T22:00:00Z', RUN_1), '2026-11-27', 'over Thanksgiving');
  assert.equal(startDay('2026-11-06T22:00:00Z', RUN_1), '2026-11-09', 'over a weekend');
  assert.equal(startDay(null, RUN_1), '2026-11-03', 'an older label with no saved time starts the day after its run');
});

test('every label is scored after 2 and 4 weeks, with held-back labels and NO_ACTION kept apart', async () => {
  const labels = [
    label('UPP', 'BUY'), label('DWN', 'SELL'), label('BAD', 'SELL'),
    label('HLD', 'SELL', { confirmedNews: [], newConfirmedNews: [] }), label('OLD', 'BUY', { newConfirmedNews: [] }),
    label('CLS', 'BUY', { closeCall: true }), label('WAI', 'NO_ACTION', { confirmedNews: [], newConfirmedNews: [] })
  ];
  const { root, dir } = await workspace({ [RUN_1]: { labeledAt: '2026-11-02T15:00:00Z', labels } });
  const closes = pricesFrom({ UPP: line(1), DWN: line(-1), BAD: line(1), HLD: line(-1), OLD: line(1), CLS: line(1), WAI: line(-1) });
  try {
    const early = await scoreLabels({ root, dir, closes, now: Date.parse('2026-11-16T20:00:00Z') });
    assert.equal(early.newlyScored, 0, 'the 2-week day itself is not finished yet');
    assert.match(early.summary.lines[0], /no labels are old enough to score yet/);

    const two = await scoreLabels({ root, dir, closes, now: AFTER_2_WEEKS });
    const at = two.summary.afterDays[14];
    assert.deepEqual([at.passed.BUY.calls, at.passed.BUY.right], [1, 1]);
    assert.deepEqual([at.passed.SELL.calls, at.passed.SELL.right, at.passed.SELL.rightPct], [2, 1, 50]);
    assert.deepEqual([at.heldBack.SELL.calls, at.heldBack.SELL.right, at.heldBack.BUY.calls], [1, 1, 0]);
    assert.deepEqual([at.oldNews.BUY.calls, at.oldNews.BUY.right, at.oldNews.SELL.calls], [1, 1, 0], 'old confirmed news is scored on its own');
    assert.deepEqual([at.noAction.labels, at.noAction.rose, at.noAction.fell], [2, 1, 1], 'a close call is a NO_ACTION');
    assert.deepEqual(at.allLabels, { labels: 7, rose: 4, rosePct: 57 });
    assert.equal(two.summary.afterDays[28].allLabels.labels, 0);
    const saved = await readJson(scoresPath(dir));
    assert.deepEqual(saved.labels[0].moves, { 14: { to: '2026-11-16', movePct: 13.9 } }, '$101 on Nov 2 to $115 on Nov 16');
    assert.match(two.summary.lines.join('\n'), /After 2 weeks, with new confirmed news: BUY 1 of 1 right \(average move \+13\.9%\), SELL 1 of 2 right.*\nAfter 2 weeks, held back because the confirmed news was old: BUY 1 of 1 right/);
    assert.match(two.summary.lines.at(-1), /^Too few to judge: 3 of about 50 confirmed BUY or SELL calls/);

    const four = await scoreLabels({ root, dir, closes, now: AFTER_4_WEEKS });
    assert.deepEqual([four.newlyScored, four.summary.afterDays[28].allLabels.labels], [7, 7]);

    // Finished scores are kept: an outage can't erase them, and no price is asked for again.
    pricesFrom.asked.length = 0;
    const later = await scoreLabels({ root, dir, now: AFTER_4_WEEKS, closes: async () => { throw new Error('down'); } });
    assert.deepEqual([later.newlyScored, later.problems, later.summary], [0, [], four.summary]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the same label on the same stock counts once per window, so daily runs do not swamp the score', () => {
  const entry = (start, call = 'BUY', group = 'PASSED', ticker = 'UPP') => ({ ticker, call, group, start, moves: { 14: { movePct: 5 } } });
  const daily = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-13'].map(day => entry(day));
  assert.equal(tallyAt(daily, 14).passed.BUY.calls, 1);
  assert.equal(tallyAt([...daily, entry('2026-11-16')], 14).passed.BUY.calls, 2, 'two weeks on, it is a new call');
  const mixed = tallyAt([entry('2026-11-02'), entry('2026-11-03', 'SELL'), entry('2026-11-03', 'BUY', 'HELD_BACK'), entry('2026-11-03', 'BUY', 'PASSED', 'OTH')], 14);
  assert.deepEqual([mixed.passed.BUY.calls, mixed.passed.SELL.calls, mixed.passed.SELL.right, mixed.heldBack.BUY.calls], [2, 1, 0, 1]);
});

test('older labels use their request to tell confirmed from held back; gaps are reported, never guessed', async () => {
  const old = (ticker, jevChoice) => label(ticker, jevChoice, { confirmedNews: undefined, newConfirmedNews: undefined });
  const { root, dir } = await workspace({
    [RUN_1]: { labels: [old('UPP', 'BUY'), old('HLD', 'BUY'), label('OLD', 'BUY', { newConfirmedNews: undefined }), label('005930.KS', 'BUY'), label('GAP', 'BUY'), label('OUT', 'SELL')] },
    [RUN_2]: { labels: 'broken' }
  });
  const request = (ticker, confirmed, publishedAt = '2026-11-01T15:00:00Z') => writeJsonAtomic(join(root, 'outputs/analysis-runs', RUN_1, `jev/${ticker}-request.json`),
    { state: { approvedPosts: [{ url: 'https://news', publishedAt }], signalNotes: [{ url: 'https://news', impact: { direction: 'bullish', strength: 3, confirmed } }] } });
  try {
    await request('UPP', true);
    await request('HLD', false);
    await request('OLD', true, '2026-10-26T15:00:00Z');
    const closes = pricesFrom({ UPP: line(1), HLD: line(1), OLD: line(1), GAP: line(1).filter(bar => bar.date !== '2026-11-17'), OUT: new Error('Nasdaq is down') });
    pricesFrom.asked.length = 0;
    const result = await scoreLabels({ root, dir, closes, now: AFTER_2_WEEKS });
    const at = result.summary.afterDays[14];
    assert.deepEqual([at.passed.BUY.calls, at.oldNews.BUY.calls, at.heldBack.BUY.calls, at.allLabels.labels], [1, 1, 1, 3]);
    assert.deepEqual(result.noPrices, ['005930.KS']);
    assert.ok(!pricesFrom.asked.includes('005930.KS'), 'only plain U.S. tickers go to Nasdaq');
    const reasons = result.problems.map(item => item.reason).join('\n');
    assert.match(reasons, /Nasdaq lists no close for 2026-11-17/);
    assert.match(reasons, /Nasdaq is down/);
    assert.ok(result.problems.some(item => item.analysisRunId === RUN_2), 'a labels file code cannot read is reported');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('prices come from Nasdaq by ticker alone, and an outage says it was the price history', async () => {
  const bars = line(1).slice(0, 5).map(bar => [bar.date, bar.close]);
  const fetchImpl = fakeNasdaq({ 'closes:UPP': nasdaqReply.closes(bars) });
  const options = { from: '2026-11-01', now: AFTER_2_WEEKS, retryDelay: 0, fetchImpl };
  assert.equal((await dailyCloses('UPP', options)).length, 5);
  assert.ok(fetchImpl.calls.every(call => /\/quote\/UPP\/historical\?/.test(call.url)));
  await assert.rejects(dailyCloses('OUT', options), /Nasdaq's price history could not be read/);
});

test('nothing that labels, screens, or trades reads the label scores', async () => {
  const files = (await readdir('src/swing')).filter(name => name !== 'label-scores.mjs');
  for (const name of files) assert.doesNotMatch(await readFile(join('src/swing', name), 'utf8'), /label-scores/, name);
  const uses = (await readFile('src/swing-cli.mjs', 'utf8')).split('\n').filter(text => /scoreLabels|label-scores/.test(text));
  assert.equal(uses.length, 4, 'the import, its own command, its call, and the command list');
  assert.deepEqual(CHECKPOINTS, [14, 28]);
});
