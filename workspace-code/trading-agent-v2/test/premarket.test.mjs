import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { dailyPath, readDailyResult, writeDailyResult } from '../src/condor/daily-result.mjs';
import { decidePremarket, marketDay, premarketLines } from '../src/condor/premarket.mjs';
import { isSession } from '../src/swing/robinhood-raw.mjs';

const config = JSON.parse(await readFile(new URL('../config/premarket.json', import.meta.url), 'utf8'));
const at = (date, time = '08:50', zone = '-05:00') => Date.parse(`${date}T${time}:00${zone}`);
const QUIET = '2027-01-05'; // a Tuesday with nothing on the calendar
const mood = (score = 0, premarketMovePct = 0.2) => ({ score, why: 'Headlines point both ways', premarketMovePct,
  sources: ['https://example.com/a', 'https://example.com/b'] });
const findings = (now, extra = {}) => ({ checkedAt: new Date(now - 60_000).toISOString(), calendarSource: 'https://example.com/calendar',
  events: [], news: [], sentiment: { SPY: mood(), QQQ: mood() }, ...extra });
const decide = (now, extra, more = {}) => decidePremarket({ config, now, findings: findings(now, extra), ...more });
const codes = (result, symbol) => result.symbols[symbol].reasons.map(reason => reason.code);

test('a quiet day is GO for both', () => {
  const result = decide(at(QUIET));
  assert.equal(result.symbols.SPY.decision, 'GO');
  assert.equal(result.symbols.QQQ.decision, 'GO');
  assert.match(premarketLines(result)[0], /^SPY: TRADE \(if the chart check agrees\)/);
});

test('Fed, inflation, and jobs days are SKIP without any findings, in summer time too', () => {
  for (const [now, code] of [[at('2027-01-27'), 'FED_DAY'], [at('2027-01-13'), 'INFLATION_REPORT'], [at('2027-01-08'), 'JOBS_REPORT'],
    [at('2027-06-09', '08:50', '-04:00'), 'FED_DAY']]) {
    const result = decidePremarket({ config, now });
    for (const symbol of ['SPY', 'QQQ']) {
      assert.equal(result.symbols[symbol].decision, 'SKIP');
      assert.deepEqual(codes(result, symbol), [code]);
    }
  }
});

test('half days and dates past the saved calendar are SKIP; closed days have nothing to decide', () => {
  assert.equal(marketDay({ config, now: at('2027-11-26') }).skip[0].code, 'HALF_DAY');
  const short = { ...config, calendar: { ...config.calendar, through: '2027-01-04' } };
  assert.equal(marketDay({ config: short, now: at(QUIET) }).skip[0].code, 'NO_CALENDAR');
  assert.equal(marketDay({ config, now: at('2027-01-01') }).marketDay, false);
  assert.throws(() => decide(at('2027-01-02')), /closed/);
});

test('a strong mood either way, a big early move, and major news each skip only the symbol they touch', () => {
  const now = at(QUIET);
  for (const score of [2, -2]) assert.deepEqual(codes(decide(now, { sentiment: { SPY: mood(), QQQ: mood(score) } }), 'QQQ'), ['ONE_SIDED_MOOD']);
  for (const move of [1, -1.4]) assert.deepEqual(codes(decide(now, { sentiment: { SPY: mood(0, move), QQQ: mood() } }), 'SPY'), ['BIG_PREMARKET_MOVE']);
  const item = { title: 'New chip export ban', url: 'https://example.com/n', why: 'Hits large tech', major: true, affects: ['QQQ'] };
  const result = decide(now, { news: [item] });
  assert.deepEqual(codes(result, 'QQQ'), ['MAJOR_NEWS']);
  assert.equal(result.symbols.SPY.decision, 'GO');
  assert.equal(decide(now, { news: [{ ...item, major: false }] }).symbols.QQQ.decision, 'GO');
  assert.deepEqual(codes(decide(now, { events: [{ ...item, affects: ['SPY', 'QQQ'] }] }), 'SPY'), ['MAJOR_EVENT']);
});

test('missing, thin, or old findings are refused, never read as calm', () => {
  const now = at(QUIET);
  assert.throws(() => decidePremarket({ config, now }), /not found/);
  assert.throws(() => decide(now, { sentiment: { SPY: mood() } }), /QQQ needs a score/);
  assert.throws(() => decide(now, { sentiment: { SPY: mood(), QQQ: { ...mood(), sources: ['https://example.com/a', 'https://example.com/a'] } } }), /2 different/);
  assert.throws(() => decide(now, { sentiment: { SPY: mood(0, undefined), QQQ: { ...mood(), premarketMovePct: undefined } } }), /premarketMovePct/);
  assert.throws(() => decide(now, { news: undefined }), /news must be a list/);
  assert.throws(() => decide(now, { checkedAt: new Date(now - 2 * 3_600_000).toISOString() }), /last hour/);
  assert.throws(() => decide(at(QUIET, '08:40'), { checkedAt: new Date(at(QUIET, '08:20')).toISOString() }), /after 8:30/);
  assert.throws(() => decide(at(QUIET, '08:20')), /between 8:30 and 9:45/);
  assert.throws(() => decide(at(QUIET, '09:45')), /between 8:30 and 9:45/);
});

test('a second run can turn GO into SKIP but never SKIP into GO', () => {
  const now = at(QUIET);
  const skipped = decide(now, { sentiment: { SPY: mood(2), QQQ: mood() } });
  const again = decide(now, {}, { previous: skipped });
  assert.equal(again.symbols.SPY.decision, 'SKIP');
  assert.equal(again.symbols.QQQ.decision, 'GO');
});

test('an unverified early move is said out loud', () => {
  const lines = premarketLines(decide(at(QUIET), { sentiment: { SPY: mood(0, null), QQQ: mood() } }));
  assert.match(lines[0], /could not be checked/);
});

test('Action reads a missing, old, or damaged result as SKIP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'condor-'));
  const now = at(QUIET);
  const read = when => readDailyResult({ root, check: 'research', now: when });
  assert.equal((await read(now)).symbols.SPY.decision, 'SKIP');
  const path = await writeDailyResult({ root, result: decide(now) });
  assert.equal((await read(now)).symbols.SPY.decision, 'GO');
  assert.equal((await read(at('2027-01-06'))).symbols.SPY.decision, 'SKIP');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  await mkdir(join(root, 'state/condor/2027-01-06'));
  await writeFile(dailyPath(root, '2027-01-06', 'research'), JSON.stringify(saved));
  assert.equal((await read(at('2027-01-06'))).symbols.SPY.decision, 'SKIP');
  await writeFile(path, JSON.stringify({ ...saved, symbols: { ...saved.symbols, SPY: { decision: 'MAYBE', reasons: [] } } }));
  assert.equal((await read(now)).symbols.SPY.decision, 'SKIP');
  await writeFile(path, '{ not json');
  assert.equal((await read(now)).symbols.QQQ.decision, 'SKIP');
});

test('every saved calendar date is a real market day inside the calendar', () => {
  const { from, through, events } = config.calendar;
  for (const event of events) {
    assert.ok(isSession(event.date), `${event.name} ${event.date}`);
    assert.ok(event.date >= from && event.date <= through);
    assert.ok(config.skipKinds.includes(event.kind));
  }
});

test('the command line runs day, decide, and show end to end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'premarket-'));
  const project = resolve(new URL('..', import.meta.url).pathname);
  await mkdir(join(root, 'config'));
  await cp(join(project, 'config/premarket.json'), join(root, 'config/premarket.json'));
  const now = at(QUIET);
  const run = async command => JSON.parse((await promisify(execFile)(process.execPath,
    ['--import', pathToFileURL(join(project, 'test/helpers/fixed-clock.mjs')).href, join(project, 'src/premarket-cli.mjs'), command],
    { cwd: root, env: { ...process.env, TEST_NOW: String(now) } })).stdout);
  const day = await run('day');
  assert.deepEqual(day.skip, []);
  await assert.rejects(run('decide'), /not found/);
  await mkdir(join(root, 'outputs/premarket', QUIET), { recursive: true });
  await writeFile(join(root, day.findings), JSON.stringify(findings(now)));
  assert.equal((await run('decide')).written, `state/condor/${QUIET}/research.json`);
  assert.equal((await run('show')).symbols.QQQ.decision, 'GO');
});
