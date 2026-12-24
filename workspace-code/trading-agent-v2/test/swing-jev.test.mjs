import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { spreadReplies, writeCapture } from './helpers/raw-replies.mjs';
import { confirmingNews, jevDirection } from '../src/swing/jev.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/swing-cli.mjs');
const RUN = 'analysis-1';

const entry = (ticker, finalLabel, probabilities, extra = {}) => ({
  ticker, jevChoice: finalLabel, probabilities, closeCall: false, unconfirmed: false, confirmedNews: ['https://news'], finalLabel, ...extra
});
const labels = {
  analysisRunId: RUN, closeCallLine: 0.6,
  labels: [
    entry('BUYX', 'BUY', { BUY: 0.75, SELL: 0, NO_ACTION: 0.25 }),
    entry('SELLX', 'SELL', { BUY: 0, SELL: 0.6, NO_ACTION: 0.4 }),
    entry('NONEX', 'NO_ACTION', { BUY: 0, SELL: 0.58, NO_ACTION: 0.42 }, { jevChoice: 'SELL', closeCall: true }),
    entry('BADX', 'BUY', { BUY: 0.55, SELL: 0.05, NO_ACTION: 0.4 }),
    entry('HELDX', 'NO_ACTION', { BUY: 0.1, SELL: 0.8, NO_ACTION: 0.1 }, { jevChoice: 'SELL', unconfirmed: true, confirmedNews: [] })
  ]
};

test('a final BUY gives a call, a final SELL gives a put, and NO_ACTION gives no direction', () => {
  assert.equal(jevDirection(labels, RUN, 'BUYX').direction, 'call');
  assert.equal(jevDirection(labels, RUN, 'SELLX').direction, 'put');
  assert.equal(jevDirection(labels, RUN, 'NONEX').direction, null);
});

test('labels that are missing, from another run, or below the 0.6 gate are refused', () => {
  assert.throws(() => jevDirection(null, RUN, 'BUYX'), /not found or malformed/);
  assert.throws(() => jevDirection(labels, 'other-run', 'BUYX'), /different analysis run/);
  assert.throws(() => jevDirection(labels, RUN, 'ZZZ'), /no label for ZZZ/);
  assert.throws(() => jevDirection(labels, RUN, 'BADX'), /gate/);
  const weakened = { ...labels, labels: [entry('BUYX', 'BUY', { BUY: 0.75, SELL: 0, NO_ACTION: 0.25 }, { closeCall: true })] };
  assert.throws(() => jevDirection(weakened, RUN, 'BUYX'), /gate/);
});

test('only confirmed news with some effect, pointing the label\'s way, backs a BUY or SELL', () => {
  const note = (url, direction, confirmed, strength = 3) => ({ url, impact: { direction, confirmed, strength } });
  const notes = [note('good', 'bullish', true), note('rumor', 'bullish', false), note('mention', 'bullish', true, 0), note('bad', 'bearish', true), note('mixed', 'neutral', true)];
  assert.deepEqual(confirmingNews(notes, 'BUY'), ['good']);
  assert.deepEqual(confirmingNews(notes, 'SELL'), ['bad']);
  assert.deepEqual(confirmingNews(notes, 'NO_ACTION'), []);
  assert.deepEqual(confirmingNews([note('rumor', 'bearish', false), note('unsure', 'bearish', undefined), { url: 'none' }], 'SELL'), []);
  assert.deepEqual(confirmingNews(undefined, 'BUY'), []);

  const held = jevDirection(labels, RUN, 'HELDX');
  assert.deepEqual([held.direction, held.reason], [null, 'Jev said SELL, but no confirmed news backs it']);
  for (const confirmedNews of [undefined, []]) {
    const unchecked = { ...labels, labels: [entry('BUYX', 'BUY', { BUY: 0.75, SELL: 0, NO_ACTION: 0.25 }, { confirmedNews })] };
    assert.throws(() => jevDirection(unchecked, RUN, 'BUYX'), /without a confirmed-news check; run jev-labels analysis-1 again/);
  }
});

test('swing screen follows the Jev label and refuses NO_ACTION; directions lists it read-only', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'swing-jev-'));
  const runDir = join(workspace, 'outputs/analysis-runs', RUN);
  await mkdir(join(runDir, 'jev'), { recursive: true });
  const summaries = ['BUYX', 'SELLX', 'NONEX', 'HELDX'].map(ticker => ({ ticker, keyEvidence: [], evidenceAssessment: 'x', signals: { bullish: [], bearish: [] } }));
  await writeFile(join(runDir, 'analysis-report.json'), JSON.stringify({ run_id: RUN, source: { run_id: 'research-1' }, summaries }));
  await writeFile(join(runDir, 'jev/labels.json'), JSON.stringify(labels));

  const day = 86_400_000;
  const asOf = new Date(Date.now() - 60_000).toISOString();
  const expiration = new Date(Date.now() + 30 * day).toISOString().slice(0, 10);
  await writeCapture(workspace, 'screen-1', spreadReplies({ tickers: ['BUYX', 'SELLX'], asOf, expiration }));
  const run = (...args) => execFileAsync(process.execPath, [cli, ...args], { cwd: workspace });
  const snapshotPath = JSON.parse((await run('snapshot', 'screen-1')).stdout).written;

  const call = JSON.parse((await run('screen', RUN, 'BUYX', '--snapshot', snapshotPath)).stdout);
  assert.equal(call.type, 'call');
  assert.equal(call.status, 'CANDIDATES');
  assert.equal(call.venue, 'robinhood');
  assert.equal(call.feed, `Robinhood, quote as of ${asOf}`);
  assert.equal(call.strategy, 'bull_call_spread');
  assert.deepEqual([call.candidates[0].long.contract.slice(-9), call.candidates[0].short.contract.slice(-9)], ['C00100000', 'C00105000']);
  // SELLX has a lower probability than BUYX but is still a top-three pick, so it gets its own spread.
  const put = JSON.parse((await run('screen', RUN, 'SELLX', '--snapshot', snapshotPath)).stdout);
  assert.equal(put.type, 'put');
  assert.equal(put.strategy, 'bear_put_spread');
  assert.deepEqual([put.candidates[0].long.contract.slice(-9), put.candidates[0].short.contract.slice(-9)], ['P00100000', 'P00095000']);
  await assert.rejects(run('screen', RUN, 'NONEX', '--snapshot', snapshotPath), /NO_ACTION/);
  await assert.rejects(run('screen', RUN, 'HELDX', '--snapshot', snapshotPath), /No screen for HELDX: Jev said SELL, but no confirmed news backs it/);

  const { tickers, topPicks } = JSON.parse((await run('directions', RUN)).stdout);
  assert.ok(!topPicks.some(pick => pick.ticker === 'HELDX'), 'the highest probability of all, but never a pick');
  assert.deepEqual(tickers.map(item => [item.ticker, item.jev.direction]), [['BUYX', 'call'], ['SELLX', 'put'], ['NONEX', null], ['HELDX', null]]);
});
