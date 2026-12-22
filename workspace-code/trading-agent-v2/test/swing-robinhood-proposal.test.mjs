import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { occSymbol } from '../src/swing/snapshot.mjs';
import { spreadReplies, writeCapture } from './helpers/raw-replies.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/swing-cli.mjs');
const RUN = 'analysis-1';
const DAY = 86_400_000;

test('the CLI screens and proposes a spread only from snapshots built from raw Robinhood replies', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'swing-rh-proposal-'));
  const runDir = join(workspace, 'outputs/analysis-runs', RUN);
  await mkdir(join(runDir, 'jev'), { recursive: true });
  await mkdir(join(workspace, 'state/swing-paper'), { recursive: true });
  await writeFile(join(runDir, 'analysis-report.json'), JSON.stringify({
    run_id: RUN, source: { run_id: 'research-1' },
    summaries: [{ ticker: 'BUYX', keyEvidence: [], evidenceAssessment: 'x', signals: { bullish: [], bearish: [] } }]
  }));
  await writeFile(join(runDir, 'jev/labels.json'), JSON.stringify({
    analysisRunId: RUN, closeCallLine: 0.6,
    labels: [{ ticker: 'BUYX', jevChoice: 'BUY', probabilities: { BUY: 0.8, SELL: 0, NO_ACTION: 0.2 },
      closeCall: false, finalLabel: 'BUY' }]
  }));
  // Good news three days ago; the stock closed at $80 every day before today's $100.
  const daysAgo = days => new Date(Date.now() - days * DAY).toISOString();
  await writeFile(join(runDir, 'jev/BUYX-request.json'), JSON.stringify({ state: {
    ticker: 'BUYX', approvedPosts: [{ url: 'https://x.com/a/status/1', publishedAt: daysAgo(3) }],
    signalNotes: [{ url: 'https://x.com/a/status/1', impact: { ticker: 'BUYX', direction: 'bullish', strength: 4 } }]
  } }));
  const historicals = { results: [{ symbol: 'BUYX',
    historicals: Array.from({ length: 14 }, (_, index) => ({ begins_at: daysAgo(14 - index), close_price: '80.0000' })) }] };

  const asOf = new Date(Date.now() - 60_000).toISOString();
  const expiration = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  const long = occSymbol('BUYX', expiration, 'call', 100);
  const short = occSymbol('BUYX', expiration, 'call', 105);
  const exitDate = new Date(Date.now() + 14 * DAY).toISOString().slice(0, 10);
  const env = { ...process.env };
  delete env.SWING_BROKER;
  const run = args => execFileAsync(process.execPath, [cli, ...args], { cwd: workspace, env });
  const snapshot = async (captureId, at, prices) => {
    await writeCapture(workspace, captureId, { ...spreadReplies({ tickers: ['BUYX'], asOf: at, expiration, prices }),
      'get_equity_historicals.json': historicals });
    return JSON.parse((await run(['snapshot', captureId])).stdout).written;
  };
  const proposeArgs = ['propose', RUN, 'BUYX', long, short, exitDate, '96', 'none', 'https://example.com/ir'];

  await assert.rejects(run(['screen', RUN, 'BUYX']), error => {
    assert.match(String(error.stderr), /^BLOCKED: Robinhood quote data is missing/);
    assert.doesNotMatch(String(error.stderr), /tradier/i);
    return true;
  });
  await assert.rejects(run(['exit-check']), /BLOCKED: Robinhood quote data is missing/);
  await assert.rejects(run(['journal']), /BLOCKED: Robinhood quote data is missing/);
  await assert.rejects(run(['screen', RUN, 'BUYX', '--snapshot', join(workspace, 'missing.json')]), /BLOCKED: Robinhood snapshot not found/);

  const stalePath = await snapshot('BUYX-stale', new Date(Date.now() - 2 * 60 * 60_000).toISOString());
  await assert.rejects(run(['screen', RUN, 'BUYX', '--snapshot', stalePath]), /BLOCKED: Robinhood (stock quote|option quotes)/);

  const screened = JSON.parse((await run(['screen', RUN, 'BUYX', '--snapshot', await snapshot('BUYX-screen', asOf)])).stdout);
  assert.deepEqual([screened.status, screened.strategy, screened.feed], ['CANDIDATES', 'bull_call_spread', `Robinhood, quote as of ${asOf}`]);
  assert.deepEqual([screened.candidates[0].long.contract, screened.candidates[0].short.contract], [long, short]);
  assert.match(screened.priceMove.line, /^BUYX is up 25% since its main news \([A-Z][a-z]{2} \d+\)\.$/);

  await assert.rejects(run(proposeArgs), /BLOCKED: Robinhood quote data is missing/);
  await assert.rejects(run(['propose', RUN, 'BUYX', long, 'not-a-contract', exitDate, '96', 'none', 'https://example.com/ir',
    '--snapshot', stalePath]), /OCC option symbols for both legs/);
  assert.equal((await readdir(join(workspace, 'state/swing-paper'))).some(name => name.startsWith('proposal-')), false);

  // Propose re-prices from a newer capture: the long leg is now 4.80 x 5.00.
  const fresh = await snapshot('BUYX-propose', asOf, { 'BUYX-call-100': ['4.8000', '5.0000'] });
  const proposal = JSON.parse((await run([...proposeArgs, '--snapshot', fresh])).stdout);
  assert.deepEqual([proposal.strategy, proposal.legs.long.contract, proposal.legs.short.contract], ['bull_call_spread', long, short]);
  assert.deepEqual([proposal.legs.long.bid, proposal.legs.long.instrumentId, proposal.legs.short.instrumentId],
    [4.8, 'BUYX-call-100', 'BUYX-call-105']);
  assert.deepEqual([proposal.bid, proposal.ask, proposal.plannedLimit, proposal.maxLimit, proposal.maxLossBeforeFees, proposal.maxValue],
    [1.7, 2.1, 1.9, 2.1, 190, 500]);
  assert.deepEqual([proposal.spot, proposal.feed], [100, `Robinhood, quote as of ${asOf}`]);
  assert.match(proposal.priceMove.line, /^BUYX is up 25% since its main news .+ From here it needs to rise [\d.]+%, to \$[\d.]+, by .+ for the spread to be up 50%/);
  const saved = JSON.parse(await readFile(join(workspace, 'state/swing-paper', `proposal-${proposal.id}.json`), 'utf8'));
  assert.deepEqual(saved, proposal);
});
