import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildJournal, exitCheck } from '../src/swing/review.mjs';
import {
  LEVEL_CLOSES, chartCheck, chartFromRead, entryLevel, keyLevel, latestChartRead, pivotLevels, recentRead, rsi, decideHealth, healthDir, healthQuestions, healthRequest, lastResearchRun, latestLabel, newsCheck, newsFreshness,
  postsSinceEntry, runTime
} from '../src/swing/health.mjs';
import { entryFor } from '../src/swing/tickets.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';
import { enter, fill, marketBroker, setMark, spreadMarket } from './helpers/spread-market.mjs';

const DAY = 86_400_000;
const start = Date.parse('2026-11-30T17:30:00Z');
const plan = { id: 'p1', ticker: 'XYZ', type: 'call', strategy: 'bull_call_spread', expiration: '2027-02-19', exitDate: '2027-01-15',
  legs: { long: { contract: 'XYZ270219C00100000', strike: 100 }, short: { contract: 'XYZ270219C00105000', strike: 105 } },
  analysisRunId: '2026-11-30T16-00-00-000Z-aaaa', rationale: 'Confirmed new cloud order.',
  evidence: [{ detail: 'XYZ signs a multi-year GPU supply deal with a cloud provider.' }] };

// Daily closes ending the day before `today`, one per weekday.
function bars(today, closes) {
  const out = [];
  let time = Date.parse(`${today}T00:00:00Z`) - DAY;
  for (let i = closes.length - 1; i >= 0; time -= DAY) {
    const day = new Date(time).getUTCDay();
    if (day === 0 || day === 6) continue;
    out.unshift({ date: new Date(time).toISOString().slice(0, 10), close: closes[i] });
    i -= 1;
  }
  return out;
}

const rising = Array.from({ length: 160 }, (_, i) => 60 + i * 0.25);
const key = { kind: 'support', level: 95, broken: false, near: false };
const green = { daily: { trend: 'with' }, weekly: { trend: 'with' }, rsi: { daily: { value: 55, direction: 'up' } }, key };
const entryLine = { kind: 'support', level: 95, entryDay: '2026-12-01', closesPast: 0, needed: 3, crossed: false, days: [], notes: [] };
const position = (pnlPct, extra = {}) => ({ pnlPct, entry: 2, mark: 2 * (1 + pnlPct / 100), spot: 100, ...extra });

test('chart check reads EMA trend, RSI, and support and resistance lines from daily closes', () => {
  assert.ok(Math.abs(rsi(Array.from({ length: 30 }, (_, i) => 100 + i)) - 100) < 1e-9, 'only gains is RSI 100');
  assert.ok(rsi([1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2]) > 40);
  assert.equal(rsi([1, 2, 3]), null);
  assert.deepEqual(pivotLevels([10, 9, 8, 9, 10, 11, 12, 11, 10, 11, 12]), { lows: [8, 10], highs: [12] });

  const up = chartCheck({ type: 'call', bars: bars('2026-12-10', rising), spot: 100, today: '2026-12-10' });
  assert.deepEqual([up.source, up.daily.trend, up.weekly.trend, up.key.broken], ['code', 'with', 'with', false]);
  assert.ok(up.rsi.daily.value > 70 && up.rsi.weekly.value > 70);
  assert.equal(up.key.kind, 'support');
  assert.ok(up.levels.support.length > 0 && up.levels.support.every(level => level < 99.75));

  const breakdown = chartCheck({ type: 'call', bars: bars('2026-12-10', rising), spot: 90, today: '2026-12-10' });
  assert.equal(breakdown.key.broken, true, 'a close well under the nearest support breaks it');

  const put = chartCheck({ type: 'put', bars: bars('2026-12-10', rising), spot: 100, today: '2026-12-10' });
  assert.deepEqual([put.daily.trend, put.weekly.trend, put.key.kind], ['against', 'against', 'resistance']);

  const short = chartCheck({ type: 'call', bars: bars('2026-12-10', rising.slice(-10)), spot: 100, today: '2026-12-10' });
  assert.deepEqual([short.daily.trend, short.weekly.trend, short.key.broken, short.rsi.daily], [null, null, null, null]);

  assert.deepEqual(keyLevel({ type: 'call', support: [90, 95, 101], resistance: [], reference: 100, spot: 94 }),
    { kind: 'support', level: 95, broken: true, near: false });
  assert.deepEqual(keyLevel({ type: 'call', support: [90, 95], resistance: [], reference: 100, spot: 96 }),
    { kind: 'support', level: 95, broken: false, near: true });
  assert.deepEqual(keyLevel({ type: 'put', support: [], resistance: [105, 110], reference: 100, spot: 106 }),
    { kind: 'resistance', level: 105, broken: true, near: false });
});

test('a recent TA read is used for the chart, with code filling what TA leaves out', async () => {
  const read = { ticker: 'XYZ', asOf: '2026-12-09T20:46:00Z', lean: 'bullish',
    ema9vs20: { daily: { state: 'below' } }, rsi: { daily: { value: 38, direction: 'down' } },
    support: [96, 92], resistance: [104, 110] };
  assert.equal(recentRead(read, '2026-12-10'), true);
  assert.equal(recentRead(read, '2026-12-11'), false);
  assert.equal(recentRead({ asOf: '2026-12-11T20:00:00Z' }, '2026-12-14'), true, 'Friday counts on Monday');

  const daily = bars('2026-12-10', rising);
  const code = chartCheck({ type: 'call', bars: daily, spot: 97, today: '2026-12-10' });
  const chart = chartFromRead({ type: 'call', read, code, bars: daily, spot: 97, today: '2026-12-10' });
  assert.deepEqual([chart.source, chart.daily.trend, chart.daily.from, chart.weekly.from], ['ta', 'against', 'ta', 'code']);
  assert.deepEqual(chart.rsi.daily, { value: 38, direction: 'down' });
  assert.deepEqual(chart.key, { kind: 'support', level: 96, broken: false, near: true });

  const now = Date.parse('2026-12-10T20:00:00Z');
  const health = decideHealth({ plan, position: position(-5), chart, entryLine, now, news: { status: 'NO_NEWS', posts: 0 },
    label: null, recovery: null, previous: null });
  assert.deepEqual(health.yellow, ['NEAR_KEY_LEVEL', 'DAILY_TREND_AGAINST', 'RSI_AGAINST']);
  assert.equal(health.color, 'YELLOW');

  const root = await mkdtemp(join(tmpdir(), 'swing-chart-'));
  try {
    const dir = join(root, 'state/swing-paper');
    await writeJsonAtomic(join(root, 'outputs/analysis-runs/run-a/chart-reads/XYZ.json'), read);
    await writeJsonAtomic(join(healthDir(dir, plan.id), '2026-12-10-chart-read.json'), { ...read, asOf: '2026-12-10T19:00:00Z' });
    await writeJsonAtomic(join(root, 'outputs/analysis-runs/run-b/chart-reads/OTH.json'), { ...read, ticker: 'OTH', asOf: '2026-12-10T19:30:00Z' });
    assert.equal((await latestChartRead({ root, dir, plan })).asOf, '2026-12-10T19:00:00Z');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('health truth table: green holds, yellow watches, red sells even when the trade is up', () => {
  const now = Date.parse('2026-12-10T20:00:00Z');
  const decide = (overrides = {}) => decideHealth({ plan, position: position(5), chart: green, entryLine, now,
    news: { status: 'NO_NEWS', posts: 0 }, label: null, recovery: null, previous: null, ...overrides });

  assert.deepEqual([decide().color, decide().action], ['GREEN', 'HOLD']);

  const weak = decide({ chart: { ...green, daily: { trend: 'against' } } });
  assert.deepEqual([weak.color, weak.yellow, weak.action], ['YELLOW', ['DAILY_TREND_AGAINST'], 'WATCH']);
  assert.deepEqual(decide({ news: { status: 'CHECKED', posts: 2, thesisBroken: 0.5, badNews: 0.1 } }).yellow, ['NEWS_UNCLEAR']);
  assert.deepEqual(decide({ news: { status: 'CHECKED', posts: 2, thesisBroken: 0.1, badNews: 0.8 } }).yellow, ['BAD_NEWS']);
  assert.deepEqual(decide({ news: { status: 'NOT_CHECKED', posts: 2 } }).yellow, ['NEWS_NOT_CHECKED']);
  assert.deepEqual(decide({ label: { finalLabel: 'NO_ACTION' } }).yellow, ['JEV_NO_ACTION']);
  assert.deepEqual(decide({ position: position(-25) }).yellow, ['LOSS_OVER_20']);
  // A held-back label: the same way as the trade is no warning, the other way warns but never sells.
  const held = jevChoice => decide({ label: { finalLabel: 'NO_ACTION', unconfirmed: true, jevChoice } });
  assert.deepEqual([held('BUY').color, held('BUY').yellow], ['GREEN', []]);
  assert.match(held('BUY').notes.join(' '), /Jev still says BUY, with no confirmed news/);
  assert.deepEqual([held('SELL').color, held('SELL').yellow, held('SELL').red], ['YELLOW', ['JEV_NO_ACTION'], []]);
  assert.match(held('SELL').notes.join(' '), /Jev said SELL, but no confirmed news backs it/);

  const broken = decide({ position: position(30), news: { status: 'CHECKED', posts: 1, thesisBroken: 0.85, badNews: 0.9 } });
  assert.deepEqual([broken.color, broken.red, broken.action], ['RED', ['THESIS_BROKEN'], 'SELL'], 'red sells a winner too');
  assert.deepEqual(decide({ label: { finalLabel: 'SELL' } }).red, ['JEV_FLIPPED']);

  // Support: only three closes past the entry-day level sell. One or two, or a dip through a newer level, watch.
  const oneDay = decide({ chart: { ...green, key: { ...key, broken: true } }, entryLine: { ...entryLine, closesPast: 1 } });
  assert.deepEqual([oneDay.color, oneDay.yellow, oneDay.red], ['YELLOW', ['PAST_KEY_LEVEL'], []]);
  assert.match(oneDay.notes.join(' '), /1 of 3 closes past the entry-day support 95/);
  assert.deepEqual(decide({ entryLine: { ...entryLine, closesPast: 2 } }).yellow, ['PAST_KEY_LEVEL']);
  const newerLevel = decide({ chart: { ...green, key: { ...key, broken: true } } });
  assert.deepEqual([newerLevel.color, newerLevel.yellow], ['YELLOW', ['PAST_KEY_LEVEL']], 'a newer support line never sells');
  const threeDays = decide({ entryLine: { ...entryLine, closesPast: 3, crossed: true } });
  assert.deepEqual([threeDays.color, threeDays.red, threeDays.action], ['RED', ['SUPPORT_BROKEN'], 'SELL']);
  assert.deepEqual(decide({ entryLine: { ...entryLine, kind: 'resistance', closesPast: 3, crossed: true } }).red, ['RESISTANCE_BROKEN']);
  assert.deepEqual(decide({ chart: { ...green, key: { ...key, near: true } } }).yellow, ['NEAR_KEY_LEVEL']);
  assert.deepEqual(decide({ chart: { ...green, rsi: { daily: { value: 35, direction: 'down' } } } }).yellow, ['RSI_AGAINST']);
  assert.equal(decide({ chart: { ...green, rsi: { daily: { value: 35, direction: 'up' } } } }).color, 'GREEN',
    'a low RSI that is turning up is not a warning');

  const doubtful = { passes: false, reason: 'too far' };
  const firstWeak = decide({ position: position(-10), recovery: doubtful });
  assert.deepEqual([firstWeak.color, firstWeak.yellow], ['YELLOW', ['RECOVERY_DOUBTFUL']], 'one weak day only watches');
  const secondWeak = decide({ position: position(-10), recovery: doubtful, previous: { color: 'YELLOW' } });
  assert.deepEqual([secondWeak.color, secondWeak.red], ['RED', ['WEAK_NO_RECOVERY']]);
  const weakButRecoverable = decide({ position: position(-10), recovery: { passes: true }, previous: { color: 'YELLOW' },
    chart: { ...green, daily: { trend: 'against' } } });
  assert.equal(weakButRecoverable.color, 'YELLOW', 'yellow days in a row alone never sell');
});

test('support rule: the level is fixed at entry, and only three closes in a row more than 0.5% past it sell', () => {
  assert.equal(LEVEL_CLOSES, 3);
  // Closes through Tuesday Dec 8 with one low at 96; entered Wednesday Dec 9 at $100, so support is 96.
  const before = bars('2026-12-09', [...Array.from({ length: 24 }, (_, i) => 92 + i * 0.25), 97, 96, 97, 98, 99, 99.5]);
  const entry = { enteredAt: '2026-12-09T15:00:00Z', entryPrice: 100 };
  const later = closes => ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15'].slice(0, closes.length)
    .map((date, i) => ({ date, close: closes[i] }));
  const at = (day, spot, closes, extra = {}) => entryLevel({ type: 'call', bars: [...before, ...later(closes)], ...entry,
    spot, now: Date.parse(`${day}T20:00:00Z`), ...extra });

  const first = at('2026-12-10', 95, [100]);
  assert.deepEqual([first.level, first.entryDay, first.closesPast, first.crossed], [96, '2026-12-09', 1, false], 'one day below never sells');
  assert.deepEqual([at('2026-12-11', 95, [100, 95]).closesPast, at('2026-12-11', 95, [100, 95]).crossed], [2, false]);
  const third = at('2026-12-14', 95, [100, 95, 95]);
  assert.deepEqual([third.level, third.closesPast, third.crossed], [96, 3, true], 'the level has not moved with the price');
  assert.deepEqual([at('2026-12-15', 95, [100, 95, 95, 97]).closesPast], [1], 'one close back above restarts the count');
  assert.equal(at('2026-12-10', 95.6, [100]).closesPast, 0, 'less than 0.5% below still holds');
  // Rising to new highs and pulling back to a newer, higher support is not a break of the entry-day level.
  assert.equal(at('2026-12-15', 104, [100, 108, 105, 109]).closesPast, 0);

  // A stock that jumped on news closed below that level just before the entry. Those days never count.
  const slump = bars('2026-12-09', [...Array.from({ length: 24 }, (_, i) => 92 + i * 0.25), 97, 96, 97, 98, 95, 95, 95]);
  const jumped = at('2026-12-09', 95, [], { bars: slump });
  assert.deepEqual([jumped.level, jumped.closesPast, jumped.crossed, jumped.days.length], [96, 1, false, 1]);

  // A bear put spread mirrors it with the resistance above the entry price.
  const falling = before.map(bar => ({ ...bar, close: 200 - bar.close }));
  const put = entryLevel({ type: 'put', bars: [...falling, ...later([100, 105, 105])], ...entry, spot: 105, now: Date.parse('2026-12-14T20:00:00Z') });
  assert.deepEqual([put.kind, put.level, put.closesPast, put.crossed], ['resistance', 104, 3, true]);

  // A newly listed stock with only eight earlier closes still has a support level.
  assert.equal(at('2026-12-10', 95, [100], { bars: [...before.slice(-8), { date: '2026-12-09', close: 100 }] }).level, 96);

  // Too little history, or a missing close, never sells on a guess.
  const none = at('2026-12-14', 50, [100, 50, 50], { bars: later([100, 50, 50]) });
  assert.deepEqual([none.level, none.crossed], [null, false]);
  assert.match(none.notes[0], /No support level found/);
  const gap = entryLevel({ type: 'call', bars: [...before, { date: '2026-12-09', close: 100 }, { date: '2026-12-10', close: 95 }], ...entry,
    spot: 95, now: Date.parse('2026-12-14T20:00:00Z') });
  assert.deepEqual([gap.closesPast, gap.crossed], [1, false]);
  assert.match(gap.notes[0], /No daily close for 2026-12-11/);
});

test('the entry price and time come from the filled entry ticket, or the proposal without one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-entry-'));
  try {
    const live = spreadMarket();
    live.spot = 101;
    const { plan: trade } = await enter(dir, live);
    assert.deepEqual(await entryFor(dir, trade), { enteredAt: new Date(live.now).toISOString(), entryPrice: 101 });
    assert.deepEqual(await entryFor(dir, { ...trade, id: 'other', spot: 99, createdAt: 'x' }), { enteredAt: 'x', entryPrice: 99 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('news check uses fixed questions and fresh answers; no news since entry needs no Jev call', () => {
  const now = Date.parse('2026-12-10T20:00:00Z');
  const posts = [{ source: 'XYZ IR', publishedAt: '2026-12-09T12:00:00Z', url: 'https://example.com/1', text: 'XYZ cancels the cloud deal.' }];
  assert.equal(healthRequest({ plan, model: 'jev-1.14.0', enteredAt: '2026-12-01T00:00:00Z', posts: [], now }), null);
  assert.throws(() => healthRequest({ plan, model: 'jev-latest', enteredAt: 'x', posts, now }), /pinned/);
  const request = healthRequest({ plan, company: 'XYZ Corp', model: 'jev-1.14.0', enteredAt: '2026-12-01T00:00:00Z', posts, now });
  assert.deepEqual(request.questions, healthQuestions('call', { posts }));
  assert.match(request.questions.badNews.instructions, /`posts`/);
  assert.deepEqual(request.state.tradeReason.keyEvidence, [plan.evidence[0].detail]);

  const response = { answers: { thesisBroken: { type: 'noul', noul: 0.9 }, badNews: { type: 'noul', noul: 0.8 } } };
  assert.deepEqual(newsCheck({ plan, posts, request, response, now }), { posts: 1, marketPosts: 0, status: 'CHECKED', thesisBroken: 0.9, badNews: 0.8 });
  assert.equal(newsCheck({ plan, posts, request, response: null, now }).status, 'NOT_CHECKED');
  assert.equal(newsCheck({ plan, posts, request, response, now: now + 2 * DAY }).status, 'NOT_CHECKED');
  const reworded = { ...request, questions: { ...request.questions, thesisBroken: { ...request.questions.thesisBroken, instructions: 'Fine?' } } };
  assert.equal(newsCheck({ plan, posts, request: reworded, response, now }).status, 'NOT_CHECKED');
  assert.equal(newsCheck({ plan, posts: [], request: null, response: null, now }).status, 'NO_NEWS');
});

test('news gathering reads every filtered post about the stock since entry; label flips come from later runs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'swing-health-root-'));
  try {
    const item = (url, postedAt, companies, text = 'news') => ({ post: { url, posted_at: postedAt, text, source_name: 'Src' },
      filter: { companies }, rank: { finalScore: 40 } });
    await writeJsonAtomic(join(root, 'outputs/runs/r1/final-result.json'), { ranked: [
      item('https://a', '2026-12-05T00:00:00Z', [{ name: 'XYZ Corp', ticker: 'XYZ' }], 'low-score but about XYZ'),
      item('https://b', '2026-12-06T00:00:00Z', [{ name: 'xyz corp' }], 'matched by company name'),
      item('https://c', '2026-11-20T00:00:00Z', [{ name: 'XYZ Corp', ticker: 'XYZ' }], 'before entry'),
      item('https://d', '2026-12-06T00:00:00Z', [{ name: 'Other', ticker: 'OTH' }], 'other stock')
    ] });
    await writeJsonAtomic(join(root, 'outputs/runs/r2/final-result.json'), { ranked: [
      item('https://a', '2026-12-05T00:00:00Z', [{ name: 'XYZ Corp', ticker: 'XYZ' }], 'duplicate')
    ] });
    const posts = await postsSinceEntry({ root, ticker: 'XYZ', company: 'XYZ Corp', enteredAt: '2026-12-01T00:00:00Z' });
    assert.deepEqual(posts.map(post => post.url), ['https://b', 'https://a']);

    assert.equal(runTime('2026-12-09T20-42-51-884Z-51b6a13f'), Date.parse('2026-12-09T20:42:51.884Z'));
    const labels = (runId, finalLabel) => writeJsonAtomic(join(root, 'outputs/analysis-runs', runId, 'jev/labels.json'),
      { labels: [{ ticker: 'XYZ', finalLabel, probabilities: {} }] });
    await labels(plan.analysisRunId, 'BUY');
    await labels('2026-12-03T16-00-00-000Z-bbbb', 'NO_ACTION');
    await labels('2026-12-08T16-00-00-000Z-cccc', 'SELL');
    const label = await latestLabel({ root, plan, enteredAt: '2026-12-01T00:00:00Z' });
    assert.deepEqual([label.analysisRunId, label.finalLabel], ['2026-12-08T16-00-00-000Z-cccc', 'SELL']);
    assert.equal(await latestLabel({ root, plan, enteredAt: '2026-12-09T00:00:00Z' }), null);
    await writeJsonAtomic(join(root, 'outputs/analysis-runs/2026-12-09T16-00-00-000Z-dddd/jev/labels.json'),
      { labels: [{ ticker: 'XYZ', finalLabel: 'NO_ACTION', jevChoice: 'SELL', unconfirmed: true, probabilities: {} }] });
    const held = await latestLabel({ root, plan, enteredAt: '2026-12-01T00:00:00Z' });
    assert.deepEqual([held.finalLabel, held.unconfirmed, held.jevChoice], ['NO_ACTION', true, 'SELL']);

    await writeJsonAtomic(join(root, 'outputs/analysis-runs/2026-12-09T17-00-00-000Z-eeee/jev/labels.json'),
      { labels: [{ ticker: 'XYZ', finalLabel: 'NO_ACTION', jevChoice: 'SELL', unconfirmed: false, oldNewsOnly: true, probabilities: {} }] });
    const old = await latestLabel({ root, plan, enteredAt: '2026-12-01T00:00:00Z' });
    assert.deepEqual([old.finalLabel, old.unconfirmed], ['SELL', undefined], 'too old to open a trade on, but confirmed news against a held one still counts');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a red health check closes the spread, and the journal scores the early exit against holding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'swing-health-'));
  try {
    const live = spreadMarket();
    // Daily closes for both legs: the spread is worth 2.00 on Dec 8 and 0.80 at the Dec 28 exit.
    live.history = {
      [live.long]: [{ date: '2026-12-08', close: 4.5 }, { date: '2026-12-28', close: 1.3 }],
      [live.short]: [{ date: '2026-12-08', close: 2.5 }, { date: '2026-12-28', close: 0.5 }]
    };
    const { plan: trade } = await enter(dir, live);
    const check = async () => (await exitCheck({ dir, broker: marketBroker(live), now: live.now })).positions[0];

    assert.equal((await check()).action, 'HOLD');
    await writeJsonAtomic(join(healthDir(dir, trade.id), '2026-12-07.json'), { date: '2026-12-07', color: 'YELLOW', red: [] });
    assert.equal((await check()).action, 'HOLD', 'yellow never closes');
    await writeJsonAtomic(join(healthDir(dir, trade.id), '2026-12-08.json'), { date: '2026-12-08', color: 'RED', red: ['THESIS_BROKEN'] });
    const position = await check();
    assert.deepEqual([position.action, position.reasons, position.healthRed], ['CLOSE', ['HEALTH_RED'], { date: '2026-12-08', reasons: ['THESIS_BROKEN'] }]);

    // Sold at the midpoint of $1.80: -10%. Held to the exit it would be worth $0.80: -60%.
    setMark(live, 1.8);
    await fill(dir, live, trade, 'sell_to_close');
    const journal = await buildJournal({ dir, broker: marketBroker(live), now: Date.parse('2027-01-20T15:00:00Z') });
    const entry = journal.entries.find(item => item.kind === 'proposal');
    assert.deepEqual([entry.earlyExit.soldReturnPct, entry.earlyExit.heldReturnPct, entry.earlyExit.earlyExitHelped], [-10, -60, true]);
    assert.deepEqual(journal.summary.earlyExits, { count: 1, helped: { agreed: 1, of: 1, pct: 100 } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('news counts as checked only when Research ran recently enough for the check; stale news is yellow, never red', async () => {
  const root = await mkdtemp(join(tmpdir(), 'health-news-age-'));
  try {
    // Monday at the 9:45 AM open check, before Research's 10 AM run, and at the 3 PM close check.
    const monday = Date.parse('2026-12-14T14:45:00Z');
    const mondayClose = Date.parse('2026-12-14T20:00:00Z');
    assert.deepEqual(newsFreshness(await lastResearchRun(root), monday), { researchLastRan: null, fresh: false });

    // Thursday's run is too old on Monday; a run folder without a final result doesn't count.
    await writeJsonAtomic(join(root, 'outputs/runs/2026-12-10T21-31-14-974Z-aaaa/final-result.json'), { ranked: [] });
    await writeJsonAtomic(join(root, 'outputs/runs/2026-12-12T15-00-00-000Z-bbbb/collection.json'), {});
    const thursday = await lastResearchRun(root);
    assert.deepEqual(thursday, { runId: '2026-12-10T21-31-14-974Z-aaaa', at: '2026-12-10T21:31:14.974Z' });
    assert.deepEqual(newsFreshness(thursday, monday), { researchLastRan: '2026-12-10T21:31:14.974Z', fresh: false });

    // Friday's run covers Monday: the last trading day before it.
    await writeJsonAtomic(join(root, 'outputs/runs/2026-12-11T19-30-00-000Z-cccc/final-result.json'), { ranked: [] });
    assert.equal(newsFreshness(await lastResearchRun(root), monday).fresh, true);
    assert.equal(newsFreshness(await lastResearchRun(root), Date.parse('2026-12-15T14:45:00Z')).fresh, false, 'Friday is too old on Tuesday');
    // The market is closed on Friday, December 25, so Thursday's run still covers Monday's open.
    assert.equal(newsFreshness({ at: '2026-12-24T15:00:00.000Z' }, Date.parse('2026-12-28T14:45:00Z')).fresh, true);
    assert.equal(newsFreshness({ at: '2026-12-23T15:00:00.000Z' }, Date.parse('2026-12-28T14:45:00Z')).fresh, false);
    // The close check asks for its own news-only run, so only a run from the last 90 minutes counts.
    assert.equal(newsFreshness(await lastResearchRun(root), mondayClose).fresh, false, "Friday's run says nothing about Monday's news");
    assert.equal(newsFreshness({ at: '2026-12-14T15:00:00.000Z' }, mondayClose).fresh, false, 'the 10 AM run is too old at 3 PM');
    assert.equal(newsFreshness({ at: '2026-12-14T18:30:00.000Z' }, mondayClose).fresh, true);
    assert.equal(newsFreshness({ at: '2026-12-14T20:04:00.000Z' }, Date.parse('2026-12-14T20:25:00Z')).fresh, true);
    assert.deepEqual(newsFreshness(null, mondayClose), { researchLastRan: null, fresh: false });
    assert.equal(newsFreshness({ at: '2026-12-14T15:00:00.000Z' }, Date.parse('2026-12-14T15:59:00Z')).fresh, true);

    const now = Date.parse('2026-12-14T19:30:00Z');
    const decide = news => decideHealth({ plan, position: position(5), chart: green, entryLine, now, news, label: null, recovery: null, previous: null });
    const stale = decide({ status: 'NO_NEWS', posts: 0, researchLastRan: '2026-12-10T21:31:14.974Z', fresh: false });
    assert.deepEqual([stale.color, stale.yellow, stale.red, stale.action], ['YELLOW', ['NEWS_STALE'], [], 'WATCH']);
    assert.match(stale.notes.join(' '), /Research last ran 2026-12-10T21:31:14.974Z; news since then was not checked/);
    assert.match(decide({ status: 'NO_NEWS', posts: 0, researchLastRan: null, fresh: false }).notes.join(' '), /Research has never run/);
    assert.deepEqual(decide({ status: 'NO_NEWS', posts: 0, researchLastRan: '2026-12-11T19:30:00.000Z', fresh: true }).color, 'GREEN');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
