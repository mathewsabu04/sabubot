import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { buildJevLabels, buildJevRequests, jevQuestions, tickerNews, topPicks } from '../src/swing/jev-requests.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { chartFromCapture, chartWords } from '../src/swing/chart.mjs';
import { writeChartCapture } from './helpers/chart-capture.mjs';

const run = promisify(execFile);
const cli = resolve('src/swing-cli.mjs');
const OLD = '2026-12-01T10-00-00-000Z-aaaa';
const NOW = '2026-12-10T10-00-00-000Z-bbbb';

const signal = (url, publishedAt, impacts, text = `post ${url}`) => ({
  postId: url, post: { url, published_at: publishedAt, text, source_name: '@wire' },
  whatHappened: `what ${url}`, stockImpacts: impacts
});
const impact = (ticker, direction = 'bullish', confirmed = true) => ({ company: ticker, ticker, direction, strength: 3, confirmed, why: 'x' });

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'jev-requests-'));
  const runs = join(root, 'outputs/analysis-runs');
  await writeJsonAtomic(join(runs, OLD, 'input.json'), { collected_at: '2026-12-01T10:00:00Z' });
  await writeJsonAtomic(join(runs, OLD, 'signal-results.json'), { signals: [
    signal('https://old-in-window', '2026-11-30T12:00:00Z', [impact('NVDA')], 'old copy'),
    signal('https://too-old', '2026-11-20T12:00:00Z', [impact('NVDA')])
  ] });
  await writeJsonAtomic(join(runs, NOW, 'input.json'), { collected_at: '2026-12-10T10:00:00Z' });
  await writeJsonAtomic(join(runs, NOW, 'signal-results.json'), { signals: [
    signal('https://old-in-window', '2026-11-30T12:00:00Z', [impact('NVDA')], 'newest copy'),
    signal('https://fresh', '2026-12-09T12:00:00Z', [impact('NVDA'), impact('AMD', 'bearish')]),
    signal('https://other', '2026-12-09T13:00:00Z', [impact('TSM')])
  ] });
  await writeJsonAtomic(join(runs, NOW, 'analysis-report.json'), { run_id: NOW,
    summaries: [{ ticker: 'NVDA', company: 'NVIDIA' }, { ticker: 'AMD', company: 'AMD' }] });
  // NVDA's chart read is built by code from a saved Robinhood capture; AMD has none.
  await writeChartCapture(root, { captureId: 'NVDA-cap', ticker: 'NVDA', today: '2026-12-10',
    closes: Array.from({ length: 60 }, (_, i) => 100 + i), price: 160, asOf: '2026-12-09T21:00:00Z' });
  await writeJsonAtomic(join(runs, NOW, 'chart-reads/NVDA.json'), { ...await chartFromCapture({ root, captureId: 'NVDA-cap', ticker: 'NVDA' }),
    ...chartWords({ lean: 'bullish', why: 'Uptrend.', pattern: 'none clear' }) });
  return { root, runDir: join(runs, NOW) };
}

const response = (choice, probabilities) => ({ model: 'jev-1.14.0', answers: { label: { type: 'choice', choice, confidence: 0.5, probabilities } } });

test('jev-request builds each ticker request from the 14-day window, exactly as Jev Label would', async () => {
  const { root, runDir } = await workspace();
  try {
    await assert.rejects(buildJevRequests({ root, runId: NOW, model: 'jev-latest' }), /pinned/);
    const result = await buildJevRequests({ root, runId: NOW, model: 'jev-1.14.0' });
    assert.deepEqual(result.requests.map(item => [item.ticker, item.posts, item.chartRead]), [['NVDA', 2, 'present'], ['AMD', 1, 'missing']]);

    const nvda = await readJson(join(runDir, 'jev/NVDA-request.json'));
    assert.equal(nvda.model, 'jev-1.14.0');
    assert.deepEqual(nvda.questions, jevQuestions());
    assert.equal(nvda.state.asOf, '2026-12-10T10:00:00Z');
    assert.equal(nvda.state.company, 'NVIDIA');
    assert.deepEqual(nvda.state.approvedPosts.map(post => [post.url, post.text]),
      [['https://old-in-window', 'newest copy'], ['https://fresh', 'post https://fresh']],
      'posts older than 14 days are dropped and the newest run wins a duplicate');
    assert.deepEqual(nvda.state.signalNotes[1], { url: 'https://fresh', whatHappened: 'what https://fresh', impact: impact('NVDA') });
    assert.equal(nvda.state.chartRead.lean, 'bullish');
    assert.equal(nvda.state.chartRead.rawCapture, 'NVDA-cap');

    const news = await tickerNews({ root, ticker: 'NVDA', asOf: '2026-12-10T10:00:00Z' });
    assert.deepEqual(news.approvedPosts, nvda.state.approvedPosts, 'stop reviews get the same news window from code');
    assert.deepEqual(news.signalNotes, nvda.state.signalNotes);

    const amd = await readJson(join(runDir, 'jev/AMD-request.json'));
    assert.equal(amd.state.chartRead, 'no chart data');
    assert.deepEqual(amd.state.signalNotes.map(note => note.impact.direction), ['bearish']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('jev-labels applies the 0.6 close-call rule, names the top picks, and refuses a missing response', async () => {
  const { root, runDir } = await workspace();
  try {
    await buildJevRequests({ root, runId: NOW, model: 'jev-1.14.0' });
    await writeJsonAtomic(join(runDir, 'jev/NVDA-response.json'), response('BUY', { BUY: 0.72, SELL: 0.08, NO_ACTION: 0.2 }));
    await assert.rejects(buildJevLabels({ root, runId: NOW }), /AMD: Jev response missing/);

    await writeJsonAtomic(join(runDir, 'jev/AMD-response.json'), response('SELL', { BUY: 0.05, SELL: 0.55, NO_ACTION: 0.4 }));
    const labels = await buildJevLabels({ root, runId: NOW });
    assert.deepEqual(labels.labels.map(item => [item.ticker, item.jevChoice, item.closeCall, item.finalLabel, item.postsUsed]),
      [['NVDA', 'BUY', false, 'BUY', 2], ['AMD', 'SELL', true, 'NO_ACTION', 1]]);
    assert.equal(labels.labels[0].oldestPostAt, '2026-11-30T12:00:00Z');
    assert.deepEqual(labels.topPicks, [{ ticker: 'NVDA', label: 'BUY', probability: 0.72 }]);
    assert.deepEqual(await readJson(join(runDir, 'jev/labels.json')), labels);
    await assert.rejects(buildJevRequests({ root, runId: NOW, model: 'jev-1.14.0' }), /already has Jev labels/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a BUY or SELL with no confirmed news its way is held back as NO_ACTION, and Jev\'s own choice is kept', async () => {
  const { root, runDir } = await workspace();
  const label = async (signals, nvda, now) => {
    await rm(join(runDir, 'jev'), { recursive: true, force: true });
    await writeJsonAtomic(join(runDir, 'signal-results.json'), { signals });
    await buildJevRequests({ root, runId: NOW, model: 'jev-1.14.0' });
    await writeJsonAtomic(join(runDir, 'jev/NVDA-response.json'), response(nvda, { BUY: 0.1, SELL: 0.1, NO_ACTION: 0.1, [nvda]: 0.8 }));
    await writeJsonAtomic(join(runDir, 'jev/AMD-response.json'), response('NO_ACTION', { BUY: 0.1, SELL: 0.1, NO_ACTION: 0.8 }));
    const result = await buildJevLabels({ root, runId: NOW, now });
    return { ...result.labels[0], picks: result.topPicks.length, labeledAt: result.labeledAt };
  };
  try {
    // The only news before this run is bullish, confirmed, and still inside the 14 days.
    const rumor = signal('https://rumor', '2026-12-09T12:00:00Z', [impact('NVDA', 'bearish', false)]);
    const held = await label([rumor], 'SELL', Date.parse('2026-12-10T15:00:00Z'));
    assert.deepEqual([held.jevChoice, held.finalLabel, held.unconfirmed, held.closeCall, held.confirmedNews, held.picks],
      ['SELL', 'NO_ACTION', true, false, [], 0], 'confirmed good news does not back a SELL');
    assert.equal(held.probabilities.SELL, 0.8);

    const fact = signal('https://fact', '2026-12-09T13:00:00Z', [impact('NVDA', 'bearish')]);
    const passed = await label([rumor, fact], 'SELL', Date.parse('2026-12-10T15:00:00Z'));
    assert.deepEqual([passed.finalLabel, passed.unconfirmed, passed.confirmedNews, passed.picks], ['SELL', false, ['https://fact'], 1]);
    assert.equal(passed.labeledAt, '2026-12-10T15:00:00.000Z');
    const again = await buildJevLabels({ root, runId: NOW, now: Date.parse('2026-12-20T15:00:00Z') });
    assert.equal(again.labeledAt, passed.labeledAt, 'running it again does not move the label time');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('top picks are the three highest BUY or SELL probabilities; a tie for third is kept; close calls never count', () => {
  const entry = (ticker, finalLabel, probabilities, closeCall = false) => ({ ticker, finalLabel, probabilities, closeCall, confirmedNews: ['https://news'] });
  const tickers = (...labels) => topPicks({ labels }).map(item => item.ticker);
  const four = [entry('ORCL', 'SELL', { SELL: 0.62 }), entry('NVDA', 'BUY', { BUY: 0.7 }), entry('AMD', 'SELL', { SELL: 0.81 }), entry('SNPS', 'BUY', { BUY: 0.68 })];
  assert.deepEqual(topPicks({ labels: [...four, entry('TSM', 'NO_ACTION', { NO_ACTION: 0.95 })] }), [
    { ticker: 'AMD', label: 'SELL', probability: 0.81 },
    { ticker: 'NVDA', label: 'BUY', probability: 0.7 },
    { ticker: 'SNPS', label: 'BUY', probability: 0.68 }
  ], 'best first, and the fourth is left out');
  assert.deepEqual(tickers(...four, entry('AVGO', 'BUY', { BUY: 0.68 })), ['AMD', 'NVDA', 'SNPS', 'AVGO'], 'a tie for third keeps both');
  assert.deepEqual(tickers(four[1], entry('TSM', 'NO_ACTION', { NO_ACTION: 0.95 })), ['NVDA'], 'fewer than three are never filled in');
  assert.deepEqual(topPicks({ labels: [entry('AMD', 'NO_ACTION', { SELL: 0.55 }, true)] }), []);
  assert.deepEqual(topPicks({ labels: [{ ...four[1], confirmedNews: undefined }, { ...four[2], confirmedNews: [] }] }), [], 'a label with no confirmed news is never a pick');
});

test('the swing screen takes each of Jev\'s top three picks and refuses the fourth', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jev-top-'));
  try {
    const runDir = join(root, 'outputs/analysis-runs', NOW);
    await writeJsonAtomic(join(runDir, 'analysis-report.json'), { run_id: NOW, source: { run_id: 'r' },
      summaries: ['NVDA', 'AMD', 'SNPS', 'ORCL'].map(ticker => ({ ticker })) });
    const label = (ticker, finalLabel, probability) => ({ ticker, jevChoice: finalLabel, finalLabel, closeCall: false, confirmedNews: ['https://news'],
      probabilities: { BUY: 0, SELL: 0, NO_ACTION: 1 - probability, [finalLabel]: probability } });
    await writeJsonAtomic(join(runDir, 'jev/labels.json'), { analysisRunId: NOW, closeCallLine: 0.6,
      labels: [label('NVDA', 'BUY', 0.72), label('AMD', 'SELL', 0.65), label('SNPS', 'BUY', 0.7), label('ORCL', 'SELL', 0.61)] });
    const screen = async ticker => (await run(process.execPath, [cli, 'screen', NOW, ticker], { cwd: root }).catch(error => error)).stderr;
    assert.match(await screen('ORCL'), /only Jev's top 3 picks are screened \(NVDA BUY 0.72, SNPS BUY 0.7, AMD SELL 0.65\)/);
    for (const ticker of ['NVDA', 'SNPS', 'AMD']) {
      assert.match(await screen(ticker), /^BLOCKED: Robinhood quote data is missing/, `${ticker} passes the top-three check and only needs a snapshot`);
    }
    const directions = JSON.parse((await run(process.execPath, [cli, 'directions', NOW], { cwd: root })).stdout);
    assert.deepEqual(directions.topPicks.map(pick => pick.ticker), ['NVDA', 'SNPS', 'AMD']);
    assert.deepEqual(directions.tickers.map(item => [item.ticker, item.top]), [['NVDA', true], ['AMD', true], ['SNPS', true], ['ORCL', false]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
