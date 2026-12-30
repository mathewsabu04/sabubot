import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildSnapshot, checkSlot, checkTimes, marketOpenAt, readRawCapture } from '../src/swing/robinhood-raw.mjs';
import { screenSpreads } from '../src/swing/plans.mjs';
import { createSnapshotBroker } from '../src/swing/snapshot.mjs';

const execFileAsync = promisify(execFile);
const cli = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'src/swing-cli.mjs');
const now = Date.parse('2026-12-01T16:00:00Z');
const asOf = '2026-12-01T15:59:00.123456789Z';
const URL_C100 = 'https://api.robinhood.com/options/instruments/inst-c100/';
const URL_C105 = 'https://api.robinhood.com/options/instruments/inst-c105/';
const C100 = 'XYZ270106C00100000';
const C105 = 'XYZ270106C00105000';

async function writeCapture(root, captureId, files) {
  const folder = join(root, 'outputs/robinhood-raw', captureId);
  await mkdir(folder, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(folder, name), typeof data === 'string' ? data : JSON.stringify(data));
  }
  return folder;
}

const replies = () => ({
  // Wrapped the way an MCP text reply arrives.
  'get_equity_quotes.json': { content: [{ type: 'text', text: JSON.stringify({ results: [{ symbol: 'XYZ', quote: {
    last_trade_price: '100.1000', venue_last_trade_time: '2026-12-01T15:58:00Z',
    last_non_reg_trade_price: '100.5000', venue_last_non_reg_trade_time: asOf, updated_at: asOf } }] }) }] },
  'get_option_chains.json': { results: [{ id: 'chain-1', symbol: 'XYZ', expiration_dates: ['2027-01-06', '2027-01-15'] }] },
  'get_option_instruments-1.json': { results: [
    { id: 'inst-c100', chain_id: 'chain-1', chain_symbol: 'XYZ', expiration_date: '2027-01-06', type: 'call', strike_price: '100.0000', state: 'active' },
    { id: 'inst-c105', chain_id: 'chain-1', expiration_date: '2027-01-06', type: 'call', strike_price: '105.0000', state: 'active' },
    { id: 'inst-c110', chain_id: 'chain-1', expiration_date: '2027-01-06', type: 'call', strike_price: '110.0000', state: 'active' }
  ], next: null },
  'get_option_quotes-1.json': { results: [
    { instrument_id: 'inst-c100', quote: { bid_price: '1.9500', ask_price: '2.0500', updated_at: asOf,
      open_interest: 400, volume: '20', delta: '0.5200', gamma: null, implied_volatility: '0.4100' } },
    { instrument: URL_C105, bid_price: '0.9600', ask_price: '1.0400', updated_at: asOf, open_interest: '300' },
    { instrument_id: 'inst-c110', bid_price: null, ask_price: '0.5000', updated_at: asOf }
  ] },
  'get_equity_historicals.json': { results: [{ symbol: 'XYZ', interval: 'day', historicals: [
    { begins_at: '2026-11-30T00:00:00Z', close_price: '99.0000' }, { begins_at: '2026-11-27T00:00:00Z', close_price: '98.0000' }
  ] }] },
  'get_portfolio.json': { account_number: 'agentic', buying_power: { amount: '500.00', currency_code: 'USD' } },
  'get_option_positions.json': { results: [
    { chain_symbol: 'XYZ', quantity: '1.0000', type: 'long', option_id: 'inst-c100' },
    { chain_symbol: 'XYZ', quantity: '1.0000', type: 'short', option_id: 'inst-c105' },
    { chain_symbol: 'XYZ', quantity: '0.0000', type: 'long', option_id: 'inst-unknown' }
  ] },
  'get_option_orders.json': { results: [
    { id: 'ord-1', state: 'filled', chain_symbol: 'XYZ', type: 'limit', processed_quantity: '1.00000',
      legs: [{ option: URL_C100, side: 'buy', position_effect: 'open', executions: [{ price: '2.0300', quantity: '1.00000' }] }] },
    // A bull call spread: one two-leg debit order. Its fill is the net price, 5.05 - 3.00.
    { id: 'ord-2', state: 'filled', chain_symbol: 'XYZ', direction: 'debit', type: 'limit', processed_quantity: '1.00000',
      legs: [
        { option: URL_C100, side: 'buy', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '5.0500', quantity: '1.00000' }] },
        { option: URL_C105, side: 'sell', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '3.0000', quantity: '1.00000' }] }
      ] },
    { id: 'ord-3', state: 'cancelled', chain_symbol: 'XYZ', direction: 'debit', processed_quantity: '0',
      legs: [{ option: URL_C100, side: 'buy', position_effect: 'open' }, { option: URL_C105, side: 'sell', position_effect: 'open' }] }
  ] }
});

test('builds the snapshot from raw Robinhood replies without retyping a number', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-'));
  await writeCapture(root, 'cap-1', replies());
  const { snapshot, path } = await buildSnapshot({ root, captureId: 'cap-1', capturedAt: new Date(now).toISOString() });

  assert.equal(snapshot.source, 'robinhood-mcp');
  assert.equal(snapshot.rawCapture, 'cap-1');
  assert.equal(snapshot.marketOpen, true);
  assert.equal(snapshot.rawFiles.length, 8);
  assert.equal(snapshot.buyingPower, 500);
  // The later of the two venue times wins.
  assert.deepEqual(snapshot.quotes, [{ symbol: 'XYZ', last: 100.5, asOf }]);
  assert.deepEqual(snapshot.expirations, { XYZ: ['2027-01-06', '2027-01-15'] });
  assert.deepEqual(snapshot.options, [{ underlying: 'XYZ', expiration: '2027-01-06', type: 'call', strike: 100,
    bid: 1.95, ask: 2.05, asOf, openInterest: 400, volume: 20, instrumentId: 'inst-c100',
    greeks: { delta: 0.52, impliedVolatility: 0.41 } }, { underlying: 'XYZ', expiration: '2027-01-06', type: 'call', strike: 105,
    bid: 0.96, ask: 1.04, asOf, openInterest: 300, volume: null, instrumentId: 'inst-c105' }]);
  assert.deepEqual(snapshot.history, { XYZ: [{ date: '2026-11-27', close: 98 }, { date: '2026-11-30', close: 99 }] });
  assert.deepEqual(snapshot.positions, [{ contract: C100, quantity: 1 }, { contract: C105, quantity: -1 }]);
  const spreadLegs = [{ contract: C100, side: 'buy', positionEffect: 'open' }, { contract: C105, side: 'sell', positionEffect: 'open' }];
  assert.deepEqual(snapshot.orders, [
    { id: 'ord-1', underlying: 'XYZ', legs: [{ contract: C100, side: 'buy', positionEffect: 'open' }], type: 'limit', status: 'filled', filledPrice: 2.03, filledQuantity: 1 },
    { id: 'ord-2', underlying: 'XYZ', legs: spreadLegs, direction: 'debit', type: 'limit', status: 'filled', filledPrice: 2.05, filledQuantity: 1 },
    { id: 'ord-3', underlying: 'XYZ', legs: spreadLegs, direction: 'debit', status: 'cancelled', filledPrice: null, filledQuantity: 0 }
  ]);
  assert.match(snapshot.warnings.join('\n'), /XYZ270106C00110000: Robinhood returned no bid or ask/);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), snapshot);

  // The built snapshot runs through the spread screen: long 100, short 105.
  const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };
  const screen = await screenSpreads({ broker: createSnapshotBroker(snapshot, now), report,
    summary: { ticker: 'XYZ', keyEvidence: [] }, type: 'call', now });
  assert.equal(screen.status, 'CANDIDATES');
  assert.deepEqual([screen.candidates[0].long.contract, screen.candidates[0].short.contract, screen.candidates[0].bid, screen.candidates[0].ask],
    [C100, C105, 0.91, 1.09]);
  const broker = createSnapshotBroker(snapshot, now);
  assert.deepEqual([(await broker.order('ord-2')).avg_fill_price, (await broker.order('ord-3')).status], [2.05, 'canceled']);
  assert.equal(screen.feed, `Robinhood, quote as of ${new Date(Date.parse(asOf)).toISOString()}`);
});

test('a missing or unreadable field stops the build instead of being guessed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-bad-'));
  const build = async (captureId, files) => {
    await writeCapture(root, captureId, files);
    return buildSnapshot({ root, captureId, capturedAt: new Date(now).toISOString(), write: false });
  };
  await assert.rejects(build('bad-name', { 'quotes.json': {} }), /name each file after the Robinhood tool/);
  await assert.rejects(build('bad-json', { 'get_option_quotes.json': 'bid 1.95 ask 2.05' }), /not valid JSON/);
  await assert.rejects(build('bad-text', { 'get_option_quotes.json': { content: [{ type: 'text', text: 'bid 1.95' }] } }),
    /reply's text is not JSON/);
  await assert.rejects(build('no-instrument', { 'get_option_quotes.json': { results: [
    { instrument_id: 'inst-zzz', bid_price: '1', ask_price: '1.1', updated_at: asOf }] } }),
  /option instrument inst-zzz.*Save get_option_instruments/);
  const { 'get_option_quotes-1.json': _, ...rest } = replies();
  await assert.rejects(build('no-time', { ...rest, 'get_option_quotes-1.json': { results: [
    { instrument_id: 'inst-c100', bid_price: '1.95', ask_price: '2.05' }] } }), /updated_at is missing/);
  await assert.rejects(build('two-accounts', { 'get_portfolio.json': { results: [{ buying_power: '1' }, { buying_power: '2' }] } }),
    /more than one account/);
  await assert.rejects(build('minute-bars', { 'get_equity_historicals.json': { symbol: 'XYZ', interval: '5minute', historicals: [] } }),
    /interval is 5minute, not day/);
  await assert.rejects(readRawCapture(join(root, 'nothing-here')), /Raw Robinhood capture not found/);
});

test('reads the connector\'s { data, guide } replies, including its nested buying power', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-connector-'));
  const plain = replies();
  const wrap = (key, file) => ({ data: { [key]: plain[file].results }, guide: 'how to read this reply' });
  await writeCapture(root, 'cap-connector', {
    ...plain,
    'get_option_chains.json': wrap('chains', 'get_option_chains.json'),
    'get_option_instruments-1.json': wrap('instruments', 'get_option_instruments-1.json'),
    'get_option_quotes-1.json': wrap('results', 'get_option_quotes-1.json'),
    'get_option_positions.json': wrap('positions', 'get_option_positions.json'),
    'get_option_orders.json': wrap('orders', 'get_option_orders.json'),
    // As the connector sent it on 2026-12-14: buying power nested under its own name.
    'get_portfolio.json': { data: { total_value: '1000.0000', cash: '1000.0000', currency: 'USD',
      buying_power: { buying_power: '1000.0000', unleveraged_buying_power: '900.0000', display_currency: 'USD' },
      crypto_buying_power: { buying_power: '5000.0000' } }, guide: 'how to read this reply' }
  });
  const { snapshot } = await buildSnapshot({ root, captureId: 'cap-connector', capturedAt: new Date(now).toISOString(), write: false });
  // The smaller, unleveraged figure: options can't be bought on margin.
  assert.equal(snapshot.buyingPower, 900);
  assert.deepEqual(snapshot.expirations, { XYZ: ['2027-01-06', '2027-01-15'] });
  assert.equal(snapshot.options.length, 2);
  assert.deepEqual(snapshot.positions, [{ contract: C100, quantity: 1 }, { contract: C105, quantity: -1 }]);
  assert.deepEqual(snapshot.orders.map(order => order.id), ['ord-1', 'ord-2', 'ord-3']);

  // Empty positions and orders lists are read as none, not as one blank record.
  await writeCapture(root, 'cap-empty', { 'get_option_positions.json': { data: { positions: [] }, guide: '' },
    'get_option_orders.json': { data: { orders: [] }, guide: '' },
    'get_portfolio.json': { data: { buying_power: { buying_power: '1000.0000', unleveraged_buying_power: '1000.0000' } } } });
  const empty = await buildSnapshot({ root, captureId: 'cap-empty', capturedAt: new Date(now).toISOString(), write: false });
  assert.deepEqual([empty.snapshot.buyingPower, empty.snapshot.positions, empty.snapshot.orders], [1000, [], []]);

  // A nested buying-power object with no number still stops the build.
  await writeCapture(root, 'cap-no-number', { 'get_portfolio.json': { data: { buying_power: { display_currency: 'USD' } } } });
  await assert.rejects(buildSnapshot({ root, captureId: 'cap-no-number', capturedAt: new Date(now).toISOString(), write: false }),
    /buying_power is missing/);
});

test('held legs quoted by instrument ID alone are matched through their saved proposal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-hint-'));
  await mkdir(join(root, 'state/swing-paper'), { recursive: true });
  await writeFile(join(root, 'state/swing-paper/proposal-p1.json'), JSON.stringify({ id: 'p1', strategy: 'bear_put_spread', legs: {
    long: { contract: 'XYZ270106P00100000', instrumentId: 'inst-p100' }, short: { contract: 'XYZ270106P00095000', instrumentId: 'inst-p95' } } }));
  // An older single-option proposal still names its one contract.
  await writeFile(join(root, 'state/swing-paper/proposal-p0.json'),
    JSON.stringify({ id: 'p0', contract: 'XYZ270106P00090000', instrumentId: 'inst-p90' }));
  await writeCapture(root, 'tracker-1', { 'get_option_quotes.json': { results: [
    { instrument_id: 'inst-p100', bid_price: '5.10', ask_price: '5.30', updated_at: asOf },
    { instrument_id: 'inst-p95', bid_price: '3.10', ask_price: '3.30', updated_at: asOf },
    { instrument_id: 'inst-p90', bid_price: '1.90', ask_price: '2.00', updated_at: asOf }] } });
  const { snapshot } = await buildSnapshot({ root, captureId: 'tracker-1', capturedAt: new Date(now).toISOString(), write: false });
  assert.deepEqual(snapshot.options.map(option => [option.type, option.strike, option.bid]), [['put', 90, 1.9], ['put', 95, 3.1], ['put', 100, 5.1]]);
});

test('a strategy-level position becomes one signed position per leg', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-strategy-'));
  await writeCapture(root, 'pos-1', {
    'get_option_chains.json': replies()['get_option_chains.json'],
    'get_option_instruments.json': replies()['get_option_instruments-1.json'],
    'get_option_positions.json': { results: [{ chain_symbol: 'XYZ', quantity: '2.0000', strategy: 'long_call_spread', legs: [
      { option_id: 'inst-c100', position_type: 'long', ratio_quantity: 1 },
      { option_id: 'inst-c105', position_type: 'short', ratio_quantity: 1 }] }] }
  });
  const { snapshot } = await buildSnapshot({ root, captureId: 'pos-1', capturedAt: new Date(now).toISOString(), write: false });
  assert.deepEqual(snapshot.positions, [{ contract: C100, quantity: 2 }, { contract: C105, quantity: -2 }]);
});

test('market hours follow the NYSE calendar in Eastern time', () => {
  const open = iso => marketOpenAt(Date.parse(iso));
  assert.equal(open('2026-12-10T14:29:00Z'), false); // 9:29 AM ET
  assert.equal(open('2026-12-10T14:30:00Z'), true);
  assert.equal(open('2026-12-10T20:59:00Z'), true);
  assert.equal(open('2026-12-10T21:00:00Z'), false); // 4:00 PM ET
  assert.equal(open('2026-07-06T13:30:00Z'), true); // summer time
  assert.equal(open('2026-12-12T15:00:00Z'), false); // Saturday
  assert.equal(open('2026-12-25T15:00:00Z'), false); // Christmas
  assert.equal(open('2026-12-24T17:59:00Z'), true);
  assert.equal(open('2026-12-24T18:00:00Z'), false); // 1:00 PM early close
  assert.throws(() => open('2028-03-01T15:00:00Z'), /No NYSE holiday calendar for 2028/);
});

test('check times: 9:45 AM and an hour before the close, earlier on half days, and none when the market is closed', () => {
  const at = value => checkTimes(Date.parse(value));
  assert.deepEqual(at('2026-12-28T14:45:00Z'), { date: '2026-12-28', marketDay: true, halfDay: false,
    openCheck: '9:45 AM ET', closeCheck: '3:00 PM ET', marketCloses: '4:00 PM ET', due: 'open' });
  assert.equal(at('2026-12-28T14:35:00Z').due, null, '9:35 AM is too early');
  assert.equal(at('2026-12-28T17:00:00Z').due, null, 'noon is no check on a full day');
  assert.equal(at('2026-12-28T20:00:00Z').due, 'close');
  assert.equal(at('2026-12-28T21:00:00Z').due, null, 'closed at 4:00 PM');
  // Christmas Eve closes at 1:00 PM, so the close check is at noon and 3:00 PM is too late.
  const eve = at('2026-12-24T17:00:00Z');
  assert.deepEqual([eve.halfDay, eve.closeCheck, eve.marketCloses, eve.due], [true, '12:00 PM ET', '1:00 PM ET', 'close']);
  assert.equal(at('2026-12-24T20:00:00Z').due, null);
  assert.deepEqual(at('2026-12-25T15:00:00Z'), { date: '2026-12-25', marketDay: false, due: null });
  assert.equal(at('2026-07-06T13:45:00Z').due, 'open', 'summer time');
  assert.deepEqual(['2026-12-28T14:45:00Z', '2026-12-28T20:00:00Z', '2026-12-24T17:00:00Z'].map(value => checkSlot(Date.parse(value))),
    ['2026-12-28-open', '2026-12-28-close', '2026-12-24-close']);
});

test('the CLI refuses hand-written or edited snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rh-raw-cli-'));
  const env = { ...process.env };
  delete env.SWING_BROKER;
  const run = (...args) => execFileAsync(process.execPath, [cli, ...args], { cwd: root, env });
  await writeCapture(root, 'cap-2', replies());

  const handWritten = join(root, 'hand.json');
  await writeFile(handWritten, JSON.stringify({ source: 'robinhood-mcp', capturedAt: new Date().toISOString(), marketOpen: true,
    quotes: [], options: [], positions: [], orders: [] }));
  await assert.rejects(run('exit-check', '--snapshot', handWritten), /BLOCKED: This snapshot was not built from raw Robinhood replies/);

  const built = JSON.parse((await run('snapshot', 'cap-2')).stdout);
  assert.equal(built.written, 'outputs/robinhood-snapshots/cap-2.json');
  assert.equal(built.options, 2);
  assert.equal(built.buyingPower, 500);
  const checked = JSON.parse((await run('exit-check', '--snapshot', built.written)).stdout);
  assert.deepEqual(checked.positions, []);

  const edited = JSON.parse(await readFile(join(root, built.written), 'utf8'));
  edited.options[0].bid = 9.99;
  await writeFile(join(root, built.written), JSON.stringify(edited));
  await assert.rejects(run('exit-check', '--snapshot', built.written), /BLOCKED: Snapshot does not match its raw Robinhood replies/);
});
