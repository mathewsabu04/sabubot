import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jevDirection } from '../src/swing/jev.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/swing-cli.mjs');
const RUN = 'analysis-1';

const entry = (ticker, finalLabel, probabilities, extra = {}) => ({
  ticker, jevChoice: finalLabel, probabilities, closeCall: false, finalLabel, ...extra
});
const labels = {
  analysisRunId: RUN, closeCallLine: 0.6,
  labels: [
    entry('BUYX', 'BUY', { BUY: 0.75, SELL: 0, NO_ACTION: 0.25 }),
    entry('SELLX', 'SELL', { BUY: 0, SELL: 0.6, NO_ACTION: 0.4 }),
    entry('NONEX', 'NO_ACTION', { BUY: 0, SELL: 0.58, NO_ACTION: 0.42 }, { jevChoice: 'SELL', closeCall: true }),
    entry('BADX', 'BUY', { BUY: 0.55, SELL: 0.05, NO_ACTION: 0.4 })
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

test('swing screen follows the Jev label and refuses NO_ACTION; directions lists it read-only', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'swing-jev-'));
  const runDir = join(workspace, 'outputs/analysis-runs', RUN);
  await mkdir(join(runDir, 'jev'), { recursive: true });
  const summaries = ['BUYX', 'SELLX', 'NONEX'].map(ticker => ({ ticker, keyEvidence: [], evidenceAssessment: 'x', signals: { bullish: [], bearish: [] } }));
  await writeFile(join(runDir, 'analysis-report.json'), JSON.stringify({ run_id: RUN, source: { run_id: 'research-1' }, summaries }));
  await writeFile(join(runDir, 'jev/labels.json'), JSON.stringify(labels));

  const day = 86_400_000;
  const asOf = new Date(Date.now() - 60_000).toISOString();
  const expiration = new Date(Date.now() + 90 * day).toISOString().slice(0, 10);
  const symbols = ['BUYX', 'SELLX'];
  const snapshot = {
    source: 'robinhood-mcp', capturedAt: asOf, marketOpen: true, buyingPower: 1000,
    quotes: symbols.map(symbol => ({ symbol, last: 100, asOf })),
    options: symbols.flatMap(underlying => ['call', 'put'].map(type => ({
      underlying, expiration, type, strike: 100, bid: 1.95, ask: 2.05, asOf, openInterest: 400, volume: 20 }))),
    history: {}, positions: [], orders: []
  };
  const snapshotPath = join(workspace, 'snapshot.json');
  await writeFile(snapshotPath, JSON.stringify(snapshot));
  const run = (...args) => execFileAsync(process.execPath, [cli, ...args], { cwd: workspace });

  const call = JSON.parse((await run('screen', RUN, 'BUYX', '--snapshot', snapshotPath)).stdout);
  assert.equal(call.type, 'call');
  assert.equal(call.status, 'CANDIDATES');
  assert.equal(call.venue, 'robinhood');
  assert.equal(call.feed, `Robinhood, quote as of ${asOf}`);
  assert.match(call.candidates[0].contract, /C00100000$/);
  await assert.rejects(run('screen', RUN, 'SELLX', '--snapshot', snapshotPath), /only Jev's top pick is screened \(BUYX BUY 0.75\)/);
  const sellOnTop = { ...labels, labels: labels.labels.map(item => item.ticker === 'SELLX'
    ? entry('SELLX', 'SELL', { BUY: 0, SELL: 0.8, NO_ACTION: 0.2 }) : item) };
  await writeFile(join(runDir, 'jev/labels.json'), JSON.stringify(sellOnTop));
  const put = JSON.parse((await run('screen', RUN, 'SELLX', '--snapshot', snapshotPath)).stdout);
  assert.equal(put.type, 'put');
  assert.match(put.candidates[0].contract, /P00100000$/);
  await assert.rejects(run('screen', RUN, 'NONEX', '--snapshot', snapshotPath), /NO_ACTION/);

  const { tickers } = JSON.parse((await run('directions', RUN)).stdout);
  assert.deepEqual(tickers.map(item => [item.ticker, item.jev.direction]), [['BUYX', 'call'], ['SELLX', 'put'], ['NONEX', null]]);
});
