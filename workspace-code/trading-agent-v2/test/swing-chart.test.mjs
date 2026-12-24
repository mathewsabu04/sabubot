import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  CHART_VERSION, NUMBER_FIELDS, OUTDATED, chartFromCapture, chartWords, reviewChart, verifiedChartRead
} from '../src/swing/chart.mjs';
import { chartCheck, healthDir, latestChartRead } from '../src/swing/health.mjs';
import { buildJevRequests } from '../src/swing/jev-requests.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { weekdaysBefore, writeChartCapture } from './helpers/chart-capture.mjs';

const run = promisify(execFile);
const cli = resolve('src/swing-cli.mjs');
const TODAY = '2026-12-10';
const OPEN = '2026-12-10T17:00:00Z'; // noon Eastern, market open
// 250 falling days, then 50 rising ones: the daily 9 EMA has crossed back above the 20.
const closes = Array.from({ length: 300 }, (_, i) => (i < 250 ? 200 - i * 0.4 : 100 + (i - 250) * 0.6));
// Seven full sessions of hourly bars, then three so far today.
const hourly = [...weekdaysBefore(TODAY, 7), TODAY].flatMap((date, day) =>
  Array.from({ length: date === TODAY ? 3 : 7 }, (_, hour) => ({
    time: new Date(Date.parse(`${date}T14:30:00Z`) + hour * 3_600_000).toISOString(),
    close: 120 + day + hour * 0.1, volume: date === TODAY ? 400_000 : 150_000
  })));
const words = { lean: 'bullish', why: 'Daily and weekly 9 EMA above the 20.', pattern: 'none clear' };

/** Runs the swing CLI in `root`: its parsed output, or its error text. */
const swingIn = root => async (...args) => {
  try {
    return { out: JSON.parse((await run(process.execPath, [cli, ...args], { cwd: root })).stdout) };
  } catch (error) {
    return { error: error.stderr };
  }
};

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'swing-chart-read-'));
  await writeChartCapture(root, { captureId: 'XYZ-cap', ticker: 'XYZ', today: TODAY, closes, price: 130, asOf: OPEN, hourly });
  return root;
}

test('code computes every chart number from the raw Robinhood replies, matching the health check', async () => {
  const root = await workspace();
  try {
    const numbers = await chartFromCapture({ root, captureId: 'XYZ-cap', ticker: 'XYZ' });
    assert.deepEqual([numbers.price, numbers.priorClose, numbers.changePct, numbers.computedBy, numbers.rawCapture],
      [130, 129.4, 0.46, 'code', 'XYZ-cap'], 'the regular-session price, not the after-hours one');
    const daily = numbers.ema9vs20.daily;
    assert.equal(daily.state, 'above');
    assert.ok(daily.lastCross > weekdaysBefore(TODAY, 300)[250], 'the cross is after the turn');
    assert.equal(daily.narrowing, false);
    assert.equal(daily.tinyCross, false);
    for (const frame of ['weekly', '2h', '1h']) assert.notEqual(numbers.ema9vs20[frame].state, null, `${frame} has enough bars`);
    assert.deepEqual(numbers.volume, { session: TODAY, volume: 1_200_000, average20: 1_000_000, vsAverage: 1.2,
      aboveAverage: true, partial: true, from: 'hourly bars' });
    assert.deepEqual(numbers.history, { dailyBars: 300, firstDay: weekdaysBefore(TODAY, 300)[0], hourlyBars: 52, weeks: 61 });
    assert.deepEqual(numbers.dataNotes, [`Volume for ${TODAY} is so far today; the session is still open`]);
    assert.deepEqual(numbers.swings, { highs: [], lows: [{ date: weekdaysBefore(TODAY, 300)[250], price: 99 }] }, 'the turn is the one swing low');

    // The same closes through the health check's own code give the same EMA, RSI, and lines.
    const dates = weekdaysBefore(TODAY, closes.length);
    const health = chartCheck({ type: 'call', bars: dates.map((date, i) => ({ date, close: closes[i] })), spot: 130, today: TODAY });
    assert.deepEqual([daily.ema9, daily.ema20], [health.daily.ema9, health.daily.ema20]);
    assert.deepEqual([numbers.ema9vs20.weekly.ema9, numbers.ema9vs20.weekly.ema20], [health.weekly.ema9, health.weekly.ema20]);
    assert.deepEqual([numbers.rsi.daily, numbers.rsi.weekly], [health.rsi.daily, health.rsi.weekly]);
    assert.deepEqual([numbers.support, numbers.resistance], [health.levels.support, health.levels.resistance]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a tiny cross on low volume is flagged, and missing hourly bars are noted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swing-chart-tiny-'));
  try {
    await writeChartCapture(root, { captureId: 'flat', ticker: 'XYZ', today: TODAY, closes: Array(40).fill(100), price: 100.2,
      asOf: '2026-12-10T21:30:00Z', volume: i => (i === 39 ? 500_000 : 1_000_000) });
    const numbers = await chartFromCapture({ root, captureId: 'flat', ticker: 'XYZ' });
    assert.deepEqual([numbers.ema9vs20.daily.state, numbers.ema9vs20.daily.lastCross, numbers.ema9vs20.daily.tinyCross],
      ['above', TODAY, true]);
    assert.deepEqual([numbers.volume.session, numbers.volume.vsAverage, numbers.volume.partial], ['2026-12-09', 0.5, false]);
    assert.equal(numbers.ema9vs20['1h'].state, null);
    assert.deepEqual(numbers.dataNotes, [
      'Only 40 daily bars: the weekly EMA and RSI are less settled than with a year of history',
      'No hourly bars saved: 1-hour and 2-hour readings are missing',
      'Under 21 weeks of history: no weekly 9/20 EMA',
      `No volume for ${TODAY} yet; volume is for 2026-12-09`
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a chart read is refused when a number was changed, when code did not build it, or for another ticker', async () => {
  const root = await workspace();
  try {
    const read = { ...await chartFromCapture({ root, captureId: 'XYZ-cap', ticker: 'XYZ' }), ...chartWords(words) };
    assert.equal(await verifiedChartRead({ root, read }), read);

    const typo = structuredClone(read);
    typo.rsi.daily.value = 58;
    await assert.rejects(verifiedChartRead({ root, read: typo }), /numbers don't match the Robinhood replies in outputs\/robinhood-raw\/XYZ-cap/);
    const old = { ticker: 'XYZ', asOf: OPEN, lean: 'bullish', rsi: { daily: { value: 38, direction: 'down' } } };
    await assert.rejects(verifiedChartRead({ root, read: old }), /not built by code/);
    await assert.rejects(verifiedChartRead({ root, read, ticker: 'ABC' }), /for XYZ, not ABC/);
    await assert.rejects(verifiedChartRead({ root, read: { ...read, lean: 'maybe' } }), /no valid swing lean/);

    assert.throws(() => chartWords({ ...words, lean: 'up' }), /--lean bullish, bearish, neutral/);
    assert.throws(() => chartWords({ ...words, why: ' ' }), /--why/);
    assert.throws(() => chartWords({ ...words, pattern: undefined }), /--pattern/);

    // The health check takes the newest read that still matches its replies.
    const plan = { id: 'p1', ticker: 'XYZ' };
    const dir = join(root, 'state/swing-paper');
    await writeJsonAtomic(join(root, 'outputs/analysis-runs/run-a/chart-reads/XYZ.json'), read);
    await writeJsonAtomic(join(healthDir(dir, plan.id), `${TODAY}-chart-read.json`), { ...typo, asOf: '2026-12-10T18:00:00Z' });
    const accept = candidate => verifiedChartRead({ root, read: candidate }).then(() => true, () => false);
    assert.equal((await latestChartRead({ root, dir, plan })).asOf, '2026-12-10T18:00:00Z', 'without a check, the newest wins');
    assert.equal((await latestChartRead({ root, dir, plan, accept })).asOf, OPEN, 'with the check, the edited one is skipped');

    await writeJsonAtomic(join(root, 'outputs/robinhood-raw/bad/get_equity_historicals.json'),
      { data: { results: [{ symbol: 'XYZ', interval: 'hour', bounds: 'extended', bars: [] }] } });
    await assert.rejects(chartFromCapture({ root, captureId: 'bad', ticker: 'XYZ' }), /bounds regular/);
    await writeJsonAtomic(join(root, 'outputs/robinhood-raw/bad/get_equity_historicals.json'),
      { data: { results: [{ symbol: 'XYZ', interval: 'week', bars: [] }] } });
    await assert.rejects(chartFromCapture({ root, captureId: 'bad', ticker: 'XYZ' }), /daily \(day\) and hourly \(hour\) bars only/);
    await assert.rejects(chartFromCapture({ root, captureId: 'XYZ-cap', ticker: 'ABC' }), /No daily get_equity_historicals bars for ABC/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the chart command prints the numbers, saves them with TA words, and Jev only gets a read that checks out', async () => {
  const root = await workspace();
  const RUN = '2026-12-10T16-00-00-000Z-cccc';
  const runDir = join(root, 'outputs/analysis-runs', RUN);
  const path = join(runDir, 'chart-reads/XYZ.json');
  const swing = async (...args) => {
    try {
      return { out: JSON.parse((await run(process.execPath, [cli, ...args], { cwd: root })).stdout) };
    } catch (error) {
      return { error: error.stderr };
    }
  };
  const save = ['--for', `analysis:${RUN}`, '--lean', 'bullish', '--why', words.why, '--pattern', 'none clear', '--short-term', '1h above the 20'];
  try {
    await writeJsonAtomic(join(runDir, 'analysis-report.json'), { run_id: RUN, summaries: [{ ticker: 'XYZ', company: 'XYZ Corp' }] });
    await writeJsonAtomic(join(runDir, 'input.json'), { collected_at: OPEN });
    await writeJsonAtomic(join(root, 'state/swing-paper/proposal-p1.json'), { id: 'p1', ticker: 'ABC' });

    const preview = await swing('chart', 'XYZ-cap', 'XYZ');
    assert.equal(preview.out.ema9vs20.daily.state, 'above');
    assert.match(preview.out.next, /--for <where> --lean/);
    await assert.rejects(access(path), 'a preview writes nothing');

    assert.match((await swing('chart', 'XYZ-cap', 'XYZ', '--for', `analysis:${RUN}`, '--lean', 'bullish', '--pattern', 'none clear')).error, /--why/);
    assert.match((await swing('chart', 'XYZ-cap', 'XYZ', '--lean', 'bullish')).error, /Add --for/);
    assert.match((await swing('chart', 'XYZ-cap', 'XYZ', ...save.slice(2), '--for', 'health:p1')).error, /is for ABC, not XYZ/);
    assert.match((await swing('chart', 'XYZ-cap', 'XYZ', ...save.slice(2), '--for', 'somewhere')).error, /Use --for analysis/);

    const saved = await swing('chart', 'XYZ-cap', 'XYZ', ...save, '--note', 'first note', '--note', 'second note');
    assert.equal(saved.out.written, `outputs/analysis-runs/${RUN}/chart-reads/XYZ.json`);
    const read = await readJson(path);
    assert.deepEqual([read.lean, read.why, read.pattern, read.shortTermNote, read.notes, read.for],
      ['bullish', words.why, 'none clear', '1h above the 20', ['first note', 'second note'], `analysis:${RUN}`]);
    assert.deepEqual(read.rsi, preview.out.rsi);

    // An edited number stops Jev's request; a fresh save fixes it.
    await writeJsonAtomic(path, { ...read, support: [129] });
    await assert.rejects(buildJevRequests({ root, runId: RUN, model: 'jev-1.14.0' }), /XYZ: .*don't match.*delete chart-reads\/XYZ.json/);
    await swing('chart', 'XYZ-cap', 'XYZ', ...save);
    const requests = await buildJevRequests({ root, runId: RUN, model: 'jev-1.14.0' });
    assert.equal(requests.requests[0].chartRead, 'present');
    assert.match((await swing('chart', 'XYZ-cap', 'XYZ', ...save)).error, /already holds this run's chart read/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The chart numbers each CHART_VERSION gives for the two captures above. If a change to the chart
// code moves any number or note, this fails: bump CHART_VERSION in src/swing/chart.mjs (so saved
// reads are refused as outdated, never as edited) and pin the new fingerprint here.
const PINNED = { 2: '5528fe95a2eb406a-e7041d1aebf3adf8' };
const fingerprint = numbers => createHash('sha256').update(JSON.stringify(NUMBER_FIELDS.map(key => numbers[key] ?? null))).digest('hex').slice(0, 16);

test('the chart numbers are pinned for this CHART_VERSION', async () => {
  const root = await workspace();
  try {
    await writeChartCapture(root, { captureId: 'flat', ticker: 'XYZ', today: TODAY, closes: Array(40).fill(100), price: 100.2,
      asOf: '2026-12-10T21:30:00Z', volume: i => (i === 39 ? 500_000 : 1_000_000) });
    const prints = [];
    for (const captureId of ['XYZ-cap', 'flat']) prints.push(fingerprint(await chartFromCapture({ root, captureId, ticker: 'XYZ' })));
    assert.equal(prints.join('-'), PINNED[CHART_VERSION],
      'Chart numbers changed: bump CHART_VERSION in src/swing/chart.mjs and pin the new fingerprint in this test');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a chart read records when it was made and which chart code built it; older code is refused as outdated', async () => {
  const root = await workspace();
  try {
    const numbers = await chartFromCapture({ root, captureId: 'XYZ-cap', ticker: 'XYZ' });
    assert.equal(numbers.asOf, OPEN, 'asOf is the last regular-session trade');
    assert.equal(numbers.capturedAt, '2026-12-10T18:00:00.000Z', 'capturedAt is the latest time in the quote, here its after-hours trade');
    assert.equal(numbers.chartVersion, CHART_VERSION);
    const read = { ...numbers, ...chartWords(words) };
    for (const old of [{ ...read, chartVersion: 1 }, { ...read, chartVersion: undefined }]) {
      await assert.rejects(verifiedChartRead({ root, read: old }),
        error => error.code === OUTDATED && error.message.includes(`older chart code (version 1, now ${CHART_VERSION})`));
    }
    await assert.rejects(verifiedChartRead({ root, read: { ...read, capturedAt: '2026-12-11T15:00:00.000Z' } }), /numbers don't match/,
      'capturedAt is checked like every other number');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a stop review decides only with the chart read Jev saw, and stops without a decision for older chart code', async () => {
  const root = await workspace();
  try {
    const read = JSON.parse(JSON.stringify({ ...await chartFromCapture({ root, captureId: 'XYZ-cap', ticker: 'XYZ' }), ...chartWords(words) }));
    const request = chartRead => ({ state: { ticker: 'XYZ', asOf: OPEN, chartRead } });
    const names = { request: 'stop-request', review: 'stop-review' };
    const review = (saved, sent) => reviewChart({ root, saved, request: sent, ticker: 'XYZ', names });

    assert.equal(await review(null, request('no chart data')), null, 'no read: the chart check fails as missing');
    assert.deepEqual(await review(read, request(structuredClone(read))), read);
    assert.deepEqual(await review(read, null), read, 'no Jev request: the Jev check fails on its own');
    const edited = structuredClone(read);
    edited.support = [129];
    assert.match((await review(edited, request(read))).rejected, /don't match/, 'an edited number still fails the chart check (SELL)');

    await assert.rejects(review(read, request('no chart data')), /not the one in Jev's stop-review request.*No decision was written/,
      'a read saved after Jev was asked');
    await assert.rejects(review({ ...read, lean: 'bearish' }, request(read)), /not the one in Jev's/, 'a read swapped after Jev saw another');
    await assert.rejects(review({ ...read, chartVersion: 1 }, request({ ...read, chartVersion: 1 })),
      /older chart code.*run stop-request again.*No decision was written/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stop-review chart read is locked once Jev's current request holds it", async () => {
  const root = await workspace();
  const swing = swingIn(root);
  const folder = join(root, 'state/swing-paper/stop-reviews/p2');
  const save = ['chart', 'XYZ-cap', 'XYZ', '--for', 'stop-review:p2', '--lean', 'bullish', '--why', words.why, '--pattern', 'none clear'];
  const requestWith = (chartRead, asOf = new Date().toISOString()) =>
    writeJsonAtomic(join(folder, 'jev-request.json'), { state: { ticker: 'XYZ', asOf, chartRead } });
  try {
    await writeJsonAtomic(join(root, 'state/swing-paper/proposal-p2.json'), { id: 'p2', ticker: 'XYZ' });
    assert.equal((await swing(...save)).out.written, 'state/swing-paper/stop-reviews/p2/chart-read.json');
    const current = await readJson(join(folder, 'chart-read.json'));
    assert.equal(current.for, 'stop-review:p2');

    await requestWith('no chart data');
    assert.ok((await swing(...save)).out, 'Jev saw no chart yet: a read can still be saved');
    await requestWith(current);
    assert.match((await swing(...save)).error, /already holds this trade's chart read/);
    await requestWith(current, new Date(Date.now() - 2 * 86_400_000).toISOString());
    assert.ok((await swing(...save)).out, 'a request over a day old can be redone');
    await requestWith({ ...current, chartVersion: 1 });
    assert.ok((await swing(...save)).out, 'a read from older chart code can be replaced');
    await writeJsonAtomic(join(folder, 'decision.json'), { decision: 'SELL' });
    assert.match((await swing(...save)).error, /already had its one stop review/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a take-profit chart read is saved for this check only, and is locked once Jev's request holds it", async () => {
  const root = await workspace();
  const swing = swingIn(root);
  const save = ['chart', 'XYZ-cap', 'XYZ', '--for', 'take-profit:p3', '--lean', 'bullish', '--why', words.why, '--pattern', 'none clear'];
  try {
    await writeJsonAtomic(join(root, 'state/swing-paper/proposal-p3.json'), { id: 'p3', ticker: 'XYZ' });
    const { written } = (await swing(...save)).out;
    assert.match(written, /^state\/swing-paper\/take-profit\/p3\/\d{4}-\d{2}-\d{2}-(open|close)\/chart-read\.json$/);
    const folder = join(root, written, '..');
    await writeJsonAtomic(join(folder, 'jev-request.json'), { state: { ticker: 'XYZ', asOf: new Date().toISOString(),
      chartRead: await readJson(join(root, written)) } });
    assert.match((await swing(...save)).error, /Jev's take-profit request already holds this trade's chart read/);
    await writeJsonAtomic(join(folder, 'decision.json'), { decision: 'HOLD' });
    assert.match((await swing(...save)).error, /already made its take-profit decision/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
