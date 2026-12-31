#!/usr/bin/env node
/**
 * For Grok Bot's cloud computer, which freezes every program when no bot is working. A command that
 * a bot is waiting on keeps it awake, so a bot runs this again and again through the day. Each run
 * starts the paper agent if it isn't running, waits up to 12 minutes, and prints what happened.
 * The last line says what to do next: AGAIN or STOP.
 *
 * "test <minutes>" does the same with a plain timer instead of the agent. It needs no sign-in and
 * no open market, and measures whether the computer really stayed awake.
 *
 * It needs no installed packages, so it can say when they are missing.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MINUTE, clockText, session } from './clock.mjs';
import { recap } from './recap.mjs';
import { Store, isRunning, readJson, writeJson } from './store.mjs';
import { watchText } from './watch.mjs';

const HOLD = 12 * MINUTE; // a bot's command may run for about 13 minutes
const EARLIEST = 60; // minutes before the open
const TEST_PAUSE = 30_000;
const TEST_STEP = 5_000;
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

/** Whether another chat is already waiting. One whose time is up no longer counts, even if it still runs. */
export const isHeld = (holder, now) => Boolean(holder && holder.pid !== process.pid && now < holder.until && isRunning(holder.pid, 'shift.mjs'));

/** The result of an awake test, in words. */
export function testText({ startedAt, seenAt, until, pauses }) {
  const minutes = Math.round((Math.min(seenAt, until) - startedAt) / MINUTE);
  if (!pauses.length) return `PASSED: awake for all ${minutes} minutes, with no pause over 30 seconds.`;
  const lost = pauses.reduce((sum, [from, to]) => sum + to - from, 0);
  return `FAILED: ${pauses.length} pause${pauses.length === 1 ? '' : 's'}, ${(lost / MINUTE).toFixed(1)} minutes in all: `
    + pauses.map(([from, to]) => `${clockText(from)} for ${((to - from) / MINUTE).toFixed(1)} minutes`).join(', ');
}

export function noteTick(test, now) {
  if (now - test.seenAt > TEST_PAUSE) test.pauses.push([test.seenAt, now]);
  test.seenAt = now;
}

function startDetached(folder, script, args) {
  mkdirSync(folder, { recursive: true });
  const log = openSync(join(folder, 'agent.log'), 'a');
  const file = fileURLToPath(new URL(script, import.meta.url));
  const child = spawn(process.execPath, [file, ...args], { detached: true, stdio: ['ignore', log, log] });
  closeSync(log);
  child.unref();
  return child.pid;
}

/** Waits until `finished()` or the hold is over. Returns whether it finished. */
async function hold(until, finished) {
  while (Date.now() < until) {
    if (await finished()) return true;
    await sleep(Math.min(TEST_STEP, Math.max(0, until - Date.now())));
  }
  return finished();
}

async function tradingShift(store, until) {
  const now = Date.now();
  const day = session(now);
  if (day.phase === 'closed') return ['The market is closed today.', 'STOP'];
  if (day.phase === 'after') return [await recap(store, day.date), 'STOP'];
  if (day.phase === 'before' && day.sinceOpen < -EARLIEST) return ['Too early: start within an hour of the 9:30 AM ET open.', 'STOP'];
  if (!existsSync(new URL('../node_modules', import.meta.url))) return ['Packages are missing. Run "npm ci" in this folder, then run this once more.', 'STOP'];

  const running = async () => {
    const pid = Number(await readFile(join(store.folder, 'agent.lock'), 'utf8').catch(() => ''));
    return pid > 0 && isRunning(pid, 'cli.mjs');
  };
  const told = (await store.events(day.date)).length;
  if (!await running()) {
    const pid = startDetached(store.folder, './cli.mjs', ['run']);
    await hold(Date.now() + 15_000, async () => await running() || !isRunning(pid, 'cli.mjs'));
  }
  const ended = await hold(until, async () => !await running());
  const news = (await store.events(day.date)).slice(told).map(event => event.text);
  if (!ended) {
    const watched = watchText(await store.loadWatch(day.date), day.date, Date.now());
    return [...news, `${clockText(Date.now())}  The agent is running.${watched ? ` ${watched}` : ''}`, 'AGAIN'];
  }
  if (session(Date.now()).phase === 'after') return [...news, '', await recap(store, day.date), 'STOP'];
  const log = (await readFile(join(store.folder, 'agent.log'), 'utf8')).trim().split('\n').slice(-5);
  return [...news, 'PROBLEM: the agent stopped before the close. The end of its log:', ...log, 'STOP'];
}

async function testShift(store, until, minutes) {
  const file = join(store.folder, 'awake-test.json');
  let test = await readJson(file);
  if (!test || test.reported) {
    if (!(minutes > 0)) throw new Error('Say how many minutes to test, for example: npm run awake-test -- 60');
    const now = Date.now();
    test = { startedAt: now, seenAt: now, until: now + minutes * MINUTE, pauses: [] };
    await writeJson(file, test);
    startDetached(store.folder, './shift.mjs', ['ticker']);
  }
  await hold(Math.min(until, test.until + 2 * TEST_STEP), async () => (await readJson(file)).seenAt >= test.until);
  test = await readJson(file);
  if (test.seenAt < test.until && Date.now() < test.until) {
    return [`Awake test: ${Math.round((test.until - Date.now()) / MINUTE)} minutes left, ${test.pauses.length} pauses so far.`, 'AGAIN'];
  }
  // A timer that was killed stops ticking; the time since then was not seen either.
  noteTick(test, Math.max(test.seenAt, Math.min(Date.now(), test.until)));
  await writeJson(file, { ...test, reported: true });
  return [testText(test), 'STOP'];
}

/** The plain timer that the awake test runs in the background. */
async function ticker(store) {
  const file = join(store.folder, 'awake-test.json');
  const test = await readJson(file);
  while (test.seenAt < test.until) {
    await sleep(Math.min(TEST_STEP, Math.max(0, test.until - Date.now())));
    if ((await readJson(file))?.reported) return; // already judged, after a long freeze
    noteTick(test, Date.now());
    await writeJson(file, test);
  }
}

async function main([command, minutes]) {
  const store = new Store();
  if (command === 'ticker') return ticker(store);
  const file = join(store.folder, 'shift.json');
  const until = Date.now() + HOLD;
  if (isHeld(await readJson(file), Date.now())) {
    console.log('Another chat is already keeping the computer awake.\nSTOP');
    return;
  }
  await writeJson(file, { pid: process.pid, until });
  try {
    const lines = command === 'test' ? await testShift(store, until, Number(minutes)) : await tradingShift(store, until);
    console.log(lines.join('\n'));
  } finally {
    await rm(file, { force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.log(`PROBLEM: ${error.message}\nSTOP`);
    process.exitCode = 1;
  });
}
