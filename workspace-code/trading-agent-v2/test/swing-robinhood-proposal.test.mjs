import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { occSymbol } from '../src/swing/snapshot.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/swing-cli.mjs');
const RUN = 'analysis-1';
const DAY = 86_400_000;

function cliEnv(extra = {}) {
  const copy = { ...process.env, ...extra };
  delete copy.TRADIER_SANDBOX_TOKEN;
  delete copy.TRADIER_SANDBOX_ACCOUNT_ID;
  return copy;
}

test('SWING_BROKER=robinhood prices proposals from the snapshot and refuses Tradier', async () => {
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

  const asOf = new Date(Date.now() - 60_000).toISOString();
  const expiration = new Date(Date.now() + 90 * DAY).toISOString().slice(0, 10);
  const contract = occSymbol('BUYX', expiration, 'call', 100);
  const exitDate = new Date(Date.now() + 14 * DAY).toISOString().slice(0, 10);
  // Raw Robinhood replies, saved exactly as the MCP returned them; code builds the snapshot.
  const replies = at => ({
    'get_equity_quotes.json': { results: [{ symbol: 'BUYX', last_trade_price: '100.0000', venue_last_trade_time: at }] },
    'get_option_chains.json': { results: [{ id: 'chain-buyx', symbol: 'BUYX', expiration_dates: [expiration] }] },
    'get_option_instruments.json': { results: [{ id: 'rh-buyx', chain_symbol: 'BUYX', expiration_date: expiration,
      type: 'call', strike_price: '100.0000', state: 'active' }] },
    'get_option_quotes.json': { results: [{ instrument_id: 'rh-buyx', bid_price: '1.9500', ask_price: '2.0500', updated_at: at,
      open_interest: '400', volume: '20', delta: '0.52', gamma: '0.02', theta: '-0.05', vega: '0.12', rho: '0.03',
      implied_volatility: '0.4' }] },
    'get_portfolio.json': { buying_power: '1000.00' }
  });
  const writeCapture = async (captureId, at) => {
    const folder = join(workspace, 'outputs/robinhood-raw', captureId);
    await mkdir(folder, { recursive: true });
    for (const [name, data] of Object.entries(replies(at))) await writeFile(join(folder, name), JSON.stringify(data));
  };
  await writeCapture('BUYX-quote', asOf);
  await writeFile(join(workspace, 'state/swing-paper', `screen-${RUN}-BUYX.json`), JSON.stringify({
    analysisRunId: RUN, researchRunId: 'research-1', ticker: 'BUYX', type: 'call', status: 'CANDIDATES',
    spot: 110, venue: 'tradier', feed: 'Tradier sandbox, 15-minute delay, Greeks unavailable',
    candidates: [{ contract, strike: 100, expiration, multiplier: 100, bid: 2.4, ask: 2.5, asOf,
      spread: 0.04, openInterest: 10, volume: 1 }]
  }));

  const run = (args, extra = {}) => execFileAsync(process.execPath, [cli, ...args], { cwd: workspace, env: cliEnv(extra) });
  const snapshotPath = join(workspace, JSON.parse((await run(['snapshot', 'BUYX-quote'])).stdout).written);
  const proposeArgs = ['propose', RUN, 'BUYX', contract, exitDate, '96', 'none', 'https://example.com/ir'];
  const refused = () => assert.rejects(run(proposeArgs, { SWING_BROKER: 'robinhood' }), error => {
    assert.match(String(error.stderr), /^BLOCKED: Robinhood quote data is missing/);
    assert.match(String(error.stderr), /Refusing to fetch Tradier quotes/);
    assert.doesNotMatch(String(error.stderr), /sandbox\.tradier|TRADIER_SANDBOX_TOKEN/);
    return true;
  });
  await refused();
  assert.equal((await readdir(join(workspace, 'state/swing-paper'))).some(name => name.startsWith('proposal-')), false);

  await assert.rejects(run(['screen', RUN, 'BUYX'], { SWING_BROKER: 'robinhood' }), error => {
    assert.match(String(error.stderr), /^BLOCKED: Robinhood quote data is missing/);
    assert.doesNotMatch(String(error.stderr), /sandbox\.tradier|TRADIER_SANDBOX_TOKEN/);
    return true;
  });
  await assert.rejects(run(['exit-check'], { SWING_BROKER: 'robinhood' }), /BLOCKED: Robinhood quote data is missing/);
  await assert.rejects(run(['journal'], { SWING_BROKER: 'robinhood' }), /BLOCKED: Robinhood quote data is missing/);
  await assert.rejects(run(['screen', RUN, 'BUYX', '--snapshot', join(workspace, 'missing.json')], { SWING_BROKER: 'robinhood' }),
    /BLOCKED: Robinhood snapshot not found/);

  const staleAt = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  await writeCapture('BUYX-stale', staleAt);
  const stalePath = join(workspace, JSON.parse((await run(['snapshot', 'BUYX-stale'])).stdout).written);
  await assert.rejects(run(['screen', RUN, 'BUYX', '--snapshot', stalePath], { SWING_BROKER: 'robinhood' }),
    /BLOCKED: Robinhood (stock quote|option quotes)/);

  const paperEnv = cliEnv();
  delete paperEnv.SWING_BROKER;
  const paper = JSON.parse((await execFileAsync(process.execPath, [cli, ...proposeArgs], { cwd: workspace, env: paperEnv })).stdout);
  assert.equal(paper.bid, 2.4);
  assert.equal(paper.feed, 'Tradier sandbox, 15-minute delay, Greeks unavailable');

  const screened = JSON.parse((await run(['screen', RUN, 'BUYX', '--snapshot', snapshotPath], { SWING_BROKER: 'robinhood' })).stdout);
  assert.equal(screened.status, 'CANDIDATES');
  assert.equal(screened.feed, `Robinhood, quote as of ${asOf}`);
  assert.equal(screened.candidates[0].bid, 1.95);

  const proposal = JSON.parse((await run([...proposeArgs, '--snapshot', snapshotPath], { SWING_BROKER: 'robinhood' })).stdout);
  assert.equal(proposal.bid, 1.95);
  assert.equal(proposal.ask, 2.05);
  assert.equal(proposal.openInterest, 400);
  assert.equal(proposal.volume, 20);
  assert.equal(proposal.asOf, asOf);
  assert.equal(proposal.feed, `Robinhood, quote as of ${asOf}`);
  assert.equal(proposal.instrumentId, 'rh-buyx');
  assert.equal(proposal.greeks.delta, 0.52);
  assert.equal(proposal.spot, 100);
  assert.doesNotMatch(proposal.feed, /Tradier|15-minute/);
  const saved = JSON.parse(await readFile(join(workspace, 'state/swing-paper', `proposal-${proposal.id}.json`), 'utf8'));
  assert.equal(saved.feed, proposal.feed);
  assert.equal(saved.bid, 1.95);
});
