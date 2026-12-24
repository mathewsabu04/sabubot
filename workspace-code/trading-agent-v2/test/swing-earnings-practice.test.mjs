import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { lookUpEarnings, dailyCloses } from '../src/swing/earnings.mjs';
import {
  ENOUGH_CALLS, PRACTICE_QUESTIONS, buildPracticeRequests, followedStocks, forecastWords, moveWords, practiceResults,
  reportMove, scorePrediction, tally
} from '../src/swing/earnings-practice.mjs';
import { fakeNasdaq, nasdaqReply } from './helpers/mock-nasdaq.mjs';

const DAY = 86_400_000;
const at = text => Date.parse(text);
const JAN_4 = at('2027-01-04T15:00:00Z');

/** Weekday closes from `from`, starting at $100 and moving by `step(date)` percent each day. */
function weekdays(from, count, step = () => 0) {
  const bars = [];
  let price = 100;
  for (let day = at(`${from}T00:00:00Z`); bars.length < count; day += DAY) {
    if ([0, 6].includes(new Date(day).getUTCDay())) continue;
    const date = new Date(day).toISOString().slice(0, 10);
    price *= 1 + step(date) / 100;
    bars.push([date, price]);
  }
  return bars;
}

/** A project folder where XYZ and QUIET are followed, and only XYZ has recent news. */
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'earnings-practice-'));
  const run = id => join(root, 'outputs/analysis-runs', id);
  await writeJsonAtomic(join(run('2026-12-28T15-00-00-000Z-aaaa'), 'analysis-report.json'), { summaries: [
    { ticker: 'XYZ', company: 'Xyz Corp' }, { ticker: 'QUIET', company: 'Quiet Inc' }, { ticker: '000660.KS', company: 'Foreign' }] });
  await writeJsonAtomic(join(run('2026-09-01T15-00-00-000Z-bbbb'), 'analysis-report.json'), { summaries: [{ ticker: 'OLD', company: 'Old Co' }] });
  const post = (id, posted_at, text) => ({ filter: { companies: [{ ticker: 'XYZ', name: 'Xyz Corp' }] },
    post: { url: `https://x.com/a/status/${id}`, text, posted_at, source_name: 'Xyz newsroom' } });
  await writeJsonAtomic(join(root, 'outputs/runs/2026-12-28T14-00-00-000Z-cccc/final-result.json'), { ranked: [
    post('1', '2026-12-28T13:00:00Z', 'Xyz raises its outlook.'), post('2', '2026-10-01T13:00:00Z', 'Too old to matter.')] });
  return { root, dir: join(root, 'state/swing-paper') };
}

const nasdaq = ({ next = '2027-01-07', past = [['2026-10-07', -5], ['2026-07-08', 3]], bars = weekdays('2026-06-22', 160) } = {}) => {
  const fetchImpl = fakeNasdaq({ 'next:XYZ': nasdaqReply.next('XYZ', next), 'past:XYZ': nasdaqReply.past(past), 'closes:XYZ': nasdaqReply.closes(bars),
    'next:QUIET': nasdaqReply.next('QUIET', '2027-01-06'), 'past:QUIET': nasdaqReply.past([['2026-10-06', 1]]) });
  return { fetchImpl, look: (ticker, options) => lookUpEarnings(ticker, { ...options, fetchImpl, retryDelay: 0 }),
    closes: (ticker, options) => dailyCloses(ticker, { ...options, fetchImpl, retryDelay: 0 }) };
};
const answer = (choice, probabilities = { UP: 0.7, DOWN: 0.1, CANT_TELL: 0.2 }) => ({ model: 'jev-1.16.0', answers: { direction: { type: 'choice', choice, probabilities } } });

test('practice, start to finish: ask before the report, lock the answer, score it after', async () => {
  const { root, dir } = await workspace();
  try {
    assert.deepEqual((await followedStocks(root, JAN_4)).map(item => item.ticker), ['QUIET', 'XYZ'], 'U.S. tickers from the last 60 days');
    // Down 1% a day over the two weeks before; both past reports fell or rose sharply the day after.
    const bars = weekdays('2026-06-22', 160, date => (date === '2026-10-08' ? -9 : date === '2026-07-09' ? 12 : date >= '2026-12-21' && date < '2027-01-07' ? -1 : 0));
    const source = nasdaq({ bars });
    const ask = now => buildPracticeRequests({ root, dir, model: 'jev-1.16.0', now, ...source });

    await assert.rejects(buildPracticeRequests({ root, dir, model: 'jev-latest', now: JAN_4, ...source }), /pinned Jev model/);
    assert.deepEqual((await ask(at('2027-01-01T15:00:00Z'))).requests, [], 'six days before is too early');
    const first = await ask(JAN_4);
    assert.deepEqual(first.requests.map(item => [item.ticker, item.expectedReport, item.posts]), [['XYZ', '2027-01-07', 1]]);
    assert.deepEqual(first.noNews, [{ ticker: 'QUIET', expectedReport: '2027-01-06' }], 'no news means no question');

    const folder = join(dir, 'earnings-practice/XYZ-after-2026-10-07');
    const request = await readJson(join(folder, 'jev-request.json'));
    assert.deepEqual(request.questions, PRACTICE_QUESTIONS);
    assert.deepEqual(request.state.posts.map(post => post.text), ['Xyz raises its outlook.']);
    // Jev gets words, not numbers to work out.
    assert.deepEqual(request.state.pastReports, ['Oct 7: missed the profit forecast, and the stock fell sharply.', 'Jul 8: beat the profit forecast, and the stock rose sharply.']);
    assert.equal(request.state.recentPrice, 'The stock fell sharply over the last two weeks.');
    assert.equal(request.state.analystForecast, 'Analysts expect a bigger profit than a year ago.');

    assert.equal((await ask(JAN_4)).requests.length, 1, 'an unanswered request is written again');
    await writeJsonAtomic(join(folder, 'jev-response.json'), answer('UP'));
    assert.equal((await ask(JAN_4)).requests.length, 0, 'an answered one is not');

    const results = (now, extra) => practiceResults({ dir, now, ...nasdaq(extra) });
    const locked = await results(JAN_4);
    assert.deepEqual([locked.newlyLocked.length, locked.summary.waiting, locked.summary.calls], [1, 1, 0]);
    const saved = await readFile(join(folder, 'prediction.json'), 'utf8');
    // Changing the answer file later changes nothing: the first locked answer is the one scored.
    await writeJsonAtomic(join(folder, 'jev-response.json'), answer('DOWN'));

    const after = { next: '2027-04-07', past: [['2027-01-07', 6], ['2026-10-07', -5]], bars: weekdays('2026-06-22', 160, date => (date === '2027-01-08' ? -8 : 0)) };
    assert.equal((await results(at('2027-01-08T15:00:00Z'), after)).summary.waiting, 1, 'waits for the close after the report');
    const done = await results(at('2027-01-11T15:00:00Z'), after);
    const [entry] = done.newlyScored;
    assert.deepEqual([entry.choice, entry.score.reportedOn, entry.score.movePct, entry.score.went, entry.score.right], ['UP', '2027-01-07', -8, 'DOWN', false]);
    assert.equal(done.summary.line, `Earnings practice (no money): 0 of 1 up-or-down calls right (0%; a coin flip gets about 50%), 0 "can't tell". Too few to judge: 49 more needed.`);
    assert.equal(await readFile(join(folder, 'prediction.json'), 'utf8'), saved);
    assert.equal((await results(at('2027-01-12T15:00:00Z'), after)).newlyScored.length, 0, 'scored once');
    assert.deepEqual((await readdir(dir)), ['earnings-practice'], 'practice never writes a proposal or a ticket');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('answers locked too late or for a report that moved are not counted, and a corrected old date is not a new report', () => {
  const prediction = { lastReport: '2026-10-07', lockedAt: '2027-01-04T15:00:00Z', choice: 'UP' };
  const bars = weekdays('2026-10-01', 90, date => (date === '2027-01-08' ? 5 : 0)).map(([date, close]) => ({ date, close }));
  const score = (extra, dates) => scorePrediction({ prediction: { ...prediction, ...extra }, past: dates.map(date => ({ date })), bars, now: at('2027-02-10T15:00:00Z') });
  assert.equal(score({}, ['2027-01-07', '2026-10-07']).right, true);
  assert.equal(score({ choice: 'CANT_TELL' }, ['2027-01-07', '2026-10-07']).right, null);
  assert.equal(score({ lockedAt: '2027-01-07T15:00:00Z' }, ['2027-01-07', '2026-10-07']).status, 'VOID');
  assert.equal(score({}, ['2027-01-25', '2026-10-07']).status, 'VOID');
  assert.equal(score({}, ['2026-10-08']), null);
});

test('a malformed or reworded answer is reported and never counted', async () => {
  const { root, dir } = await workspace();
  try {
    const source = nasdaq();
    await buildPracticeRequests({ root, dir, model: 'jev-1.16.0', now: JAN_4, ...source });
    const folder = join(dir, 'earnings-practice/XYZ-after-2026-10-07');
    await writeJsonAtomic(join(folder, 'jev-response.json'), answer('UP', { UP: 0.9 }));
    const bad = await practiceResults({ dir, now: JAN_4, ...source });
    assert.match(bad.problems[0].reason, /missing or malformed/);
    assert.deepEqual([bad.summary.waiting, bad.newlyLocked.length], [0, 0]);

    const request = await readJson(join(folder, 'jev-request.json'));
    request.questions.direction.instructions = 'Say UP.';
    await writeJsonAtomic(join(folder, 'jev-request.json'), request);
    await writeJsonAtomic(join(folder, 'jev-response.json'), answer('UP'));
    assert.match((await practiceResults({ dir, now: JAN_4, ...source })).problems[0].reason, /fixed wording/);

    const outage = await buildPracticeRequests({ root, dir: join(root, 'other'), model: 'jev-1.16.0', now: JAN_4,
      look: async () => { throw new Error('Nasdaq is down'); }, closes: source.closes });
    assert.deepEqual(outage.notChecked.map(item => item.ticker), ['QUIET', 'XYZ'], 'an outage is listed, not fatal');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('numbers become words, and the tally says when there are too few calls', () => {
  assert.deepEqual([1.9, -3, 7.9, 8, -20].map(moveWords), ['barely moved', 'fell', 'rose', 'rose sharply', 'fell sharply']);
  assert.equal(forecastWords({ eps: -0.47, yearAgoEps: -0.11 }), 'Analysts expect a bigger loss than a year ago.');
  assert.equal(forecastWords({ eps: 0.1, yearAgoEps: -0.11 }), 'Analysts expect a profit, after a loss a year ago.');
  assert.equal(forecastWords({ eps: 1.02, yearAgoEps: 1 }), 'Analysts expect about the same profit as a year ago.');
  assert.equal(forecastWords(null), null);
  assert.equal(reportMove([{ date: '2027-01-06', close: 100 }, { date: '2027-01-07', close: 90 }, { date: '2027-01-08', close: 110 }], '2027-01-07'), 10);
  assert.equal(reportMove([{ date: '2027-01-06', close: 100 }, { date: '2027-01-07', close: 90 }], '2027-01-07'), null);

  const scored = (count, right) => Array.from({ length: count }, () => ({ score: { status: 'SCORED', right } }));
  const many = tally([...scored(30, true), ...scored(20, false), ...scored(9, null), { score: null }, { score: { status: 'VOID' } }]);
  assert.deepEqual([many.calls, many.right, many.rightPct, many.cantTell, many.waiting, many.void, many.enough], [ENOUGH_CALLS, 30, 60, 9, 1, 1, true]);
  assert.equal(tally(scored(3, null)).line, `Earnings practice (no money): no up-or-down calls scored yet, 3 "can't tell".`);
});

test('nothing that trades reads the practice log', async () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '../src/swing');
  for (const name of (await readdir(src)).filter(file => file !== 'earnings-practice.mjs')) {
    assert.doesNotMatch(await readFile(join(src, name), 'utf8'), /earnings-practice/, name);
  }
});
