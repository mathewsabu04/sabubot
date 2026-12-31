import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MINUTE } from '../src/clock.mjs';
import { isHeld, noteTick, testText } from '../src/shift.mjs';
import { isRunning } from '../src/store.mjs';
import { newWatch, sawPrices, watchText } from '../src/watch.mjs';
import { at } from './helpers/fake-market.mjs';

const date = '2027-01-05';
const shift = fileURLToPath(new URL('../src/shift.mjs', import.meta.url));
const watchFrom = (watch, from, to) => { for (let now = at(date, from); now <= at(date, to); now += MINUTE) sawPrices(watch, now); };

test('a day watched throughout says so', () => {
  const watch = newWatch(date);
  watchFrom(watch, '09:30', '15:59');
  assert.match(watchText(watch, date, at(date, '20:00')), /^Watched the whole time/);
});

test('a late start, a freeze and an early end are all reported', () => {
  const watch = newWatch(date);
  watchFrom(watch, '09:40', '11:00');
  watchFrom(watch, '11:20', '15:30');
  const text = watchText(watch, date, at(date, '20:00'));
  assert.match(text, /^NOT WATCHED for 60 of 390 minutes/);
  for (const gap of ['9:30 AM ET to 9:40 AM ET', '11:00 AM ET to 11:20 AM ET', '3:30 PM ET to 4:00 PM ET']) assert.ok(text.includes(gap));
});

test('a market day that never ran is not silent, and other days say nothing', () => {
  assert.match(watchText(null, date, at(date, '20:00')), /^NOT WATCHED for 390 of 390/);
  assert.equal(watchText(null, date, at(date, '09:00')), null);
  assert.equal(watchText(null, '2027-01-01', at(date, '20:00')), null);
});

test('the awake test fails on a pause and passes without one', () => {
  const start = at(date, '10:00');
  const run = { startedAt: start, seenAt: start, until: start + 60 * MINUTE, pauses: [] };
  noteTick(run, start + 5_000);
  assert.match(testText({ ...run, seenAt: run.until }), /^PASSED: awake for all 60 minutes/);
  noteTick(run, start + 5_000 + 6 * MINUTE);
  assert.match(testText(run), /^FAILED: 1 pause, 6.0 minutes/);
});

test('a wait whose time is up no longer blocks the next one', () => {
  assert.equal(isHeld(null, 1000), false);
  assert.equal(isHeld({ pid: process.ppid, until: 500 }, 1000), false);
});

test('a process number reused by another program does not count as running', { skip: process.platform !== 'linux' }, () => {
  assert.equal(isRunning(process.pid, 'shift.test.mjs'), true);
  assert.equal(isRunning(process.pid, 'cli.mjs'), false);
});

test('the awake test runs for real and reports once', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  const { stdout } = await promisify(execFile)(process.execPath, [shift, 'test', '0.03'], { env: { ...process.env, DAY_TRADING_DATA: folder } });
  assert.match(stdout, /^PASSED.*\nSTOP\n$/);
});

test('an awake test whose timer was killed is a failure', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  const now = Date.now();
  await writeFile(join(folder, 'awake-test.json'), JSON.stringify({ startedAt: now - 10 * MINUTE, seenAt: now - 9 * MINUTE, until: now - MINUTE, pauses: [] }));
  const { stdout } = await promisify(execFile)(process.execPath, [shift, 'test', '10'], { env: { ...process.env, DAY_TRADING_DATA: folder } });
  assert.match(stdout, /^FAILED: 1 pause, 8.0 minutes.*\nSTOP\n$/);
  assert.equal(JSON.parse(await readFile(join(folder, 'awake-test.json'), 'utf8')).reported, true);
});
