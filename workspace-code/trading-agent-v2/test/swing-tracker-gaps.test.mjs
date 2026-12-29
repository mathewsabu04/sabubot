// The Tracker must say when it couldn't look: missing replies, a missing price, old news, and
// news that names no company never read as "all fine".
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { decideHealth, healthDir, healthQuestions, healthRequest, marketPostsSinceEntry, newsCheck } from '../src/swing/health.mjs';
import { exitCheck } from '../src/swing/review.mjs';
import { buildSnapshot, verifiedSnapshot } from '../src/swing/robinhood-raw.mjs';
import { createSnapshotBroker } from '../src/swing/snapshot.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { weekdaysBefore } from './helpers/chart-capture.mjs';
import { writeCapture } from './helpers/raw-replies.mjs';
import { enter, fill, setMark, snapshotOf, spreadMarket } from './helpers/spread-market.mjs';

const DAY = 86_400_000;
const run = promisify(execFile);
const cli = resolve('src/swing-cli.mjs');
const clock = resolve('test/helpers/fixed-clock.mjs');

async function inTemp(work) {
  const root = await mkdtemp(join(tmpdir(), 'swing-gaps-'));
  try {
    await mkdir(join(root, 'state/swing-paper'), { recursive: true });
    await work(root, join(root, 'state/swing-paper'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const ACCOUNT = [{ name: 'get_option_positions.json' }, { name: 'get_option_orders.json' }];
/** The exit check on a snapshot of the market, with `changes` made to that snapshot. */
const check = (dir, market, changes = {}) => exitCheck({ dir, now: market.now,
  broker: createSnapshotBroker({ ...snapshotOf(market), rawFiles: ACCOUNT, ...changes }, market.now) });

test('exit check refuses a capture that cannot show what is held', () => inTemp(async (root, dir) => {
  const market = spreadMarket();
  await enter(dir, market);
  assert.equal((await check(dir, market)).positions[0].action, 'HOLD');
  for (const [kept, gone] of [[0, 'get_option_orders'], [1, 'get_option_positions']]) {
    await assert.rejects(check(dir, market, { rawFiles: [ACCOUNT[kept]] }), new RegExp(`BLOCKED: the capture has no ${gone} reply`));
  }
  await assert.rejects(check(dir, market, { morePages: ['get_option_positions'] }), /more pages of get_option_positions/);
  // An unread page of old orders matters only when a held trade's order isn't on the saved pages.
  assert.equal((await check(dir, market, { morePages: ['get_option_orders'] })).positions[0].action, 'HOLD');
  await assert.rejects(check(dir, market, { orders: [], morePages: ['get_option_orders'] }), /the XYZ trade's order is not in the capture/);
}));

test('a held trade whose entry order is missing stays in the exit check; a finished one does not come back', () => inTemp(async (root, dir) => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market, { exitDate: '2026-12-28' });
  setMark(market, 0.6);
  const [seen] = (await check(dir, market, { orders: [] })).positions;
  assert.deepEqual([seen.proposalId, seen.action, seen.entry, seen.pnlPct, seen.mark], [plan.id, 'HOLD', null, null, 0.6]);
  assert.match(seen.quoteNote, /entry order is not in the snapshot.*stop and take profit not checked/);
  // The rules that don't need the entry price still sell it.
  const late = { ...market, now: Date.parse('2026-12-28T20:00:00Z') };
  const [due] = (await check(dir, late, { orders: [] })).positions;
  assert.deepEqual([due.action, due.reasons.includes('EXIT_DATE_REACHED')], ['CLOSE', true]);
  // One leg gone is still flagged.
  const [lone] = (await check(dir, market, { orders: [], positions: [market.positions[0]] })).positions;
  assert.equal(lone.action, 'LEG_MISSING');
  // Neither leg held: an old trade whose orders dropped off the list.
  assert.deepEqual(await check(dir, market, { orders: [], positions: [] }), { checkedAt: new Date(market.now).toISOString(), positions: [] });

  // Sold, then the same contracts bought again: the legs belong to the trade whose order is there.
  await fill(dir, market, plan, 'sell_to_close');
  market.now += 3 * DAY;
  setMark(market, 2);
  const { plan: second } = await enter(dir, market, { exitDate: '2026-12-30' });
  const lastOrder = market.orders.slice(-1);
  assert.deepEqual((await check(dir, market, { orders: lastOrder })).positions.map(item => item.proposalId), [second.id]);
}));

test('held contracts that no recorded trade explains are listed, even with no other open trade', () => inTemp(async (root, dir) => {
  const market = spreadMarket();
  const stranger = { contract: 'ZZZ270115C00050000', quantity: 1 };
  assert.deepEqual((await check(dir, market, { positions: [stranger] })).untracked, [stranger]);
  await enter(dir, market);
  const both = await check(dir, market, { positions: [...market.positions, stranger] });
  assert.deepEqual([both.positions.length, both.untracked], [1, [stranger]]);
  assert.ok(!('untracked' in await check(dir, market)));
}));

test('the snapshot says when Robinhood has pages the capture did not save', () => inTemp(async root => {
  const page = (key, next) => ({ data: { [key]: [], ...(next === undefined ? {} : { next }) }, guide: '' });
  const build = async (id, files) => {
    await writeCapture(root, id, files);
    return (await buildSnapshot({ root, captureId: id, capturedAt: '2026-12-02T20:00:00.000Z' })).snapshot;
  };
  const cut = await build('cut', { 'get_option_orders.json': page('orders', 'abc'), 'get_option_positions.json': page('positions', '') });
  assert.deepEqual(cut.morePages, ['get_option_orders']);
  assert.match(cut.warnings.join(' '), /get_option_orders has more pages/);
  assert.deepEqual((await verifiedSnapshot({ root, snapshot: cut })).morePages, ['get_option_orders']);
  const whole = await build('whole', { 'get_option_orders-1.json': page('orders', 'abc'), 'get_option_orders-2.json': page('orders', null) });
  assert.ok(!('morePages' in whole), 'the last page ends the list');
  assert.ok(!('morePages' in await build('plain', { 'get_option_orders.json': page('orders') })));
}));

// ---- Health color ----

const NOW = Date.parse('2026-12-10T20:00:00Z');
const plan = { id: 'p1', ticker: 'XYZ', type: 'call', strategy: 'bull_call_spread', exitDate: '2027-01-15', rationale: 'New order.', evidence: [] };
const chart = { daily: { trend: 'with' }, weekly: { trend: 'with' }, rsi: { daily: { value: 55, direction: 'up' } },
  key: { kind: 'support', level: 95, broken: false, near: false } };
const noChart = { source: 'none', daily: { trend: null }, weekly: { trend: null }, rsi: {}, levels: {}, key: { level: null, broken: null, near: null } };
const entryLine = { kind: 'support', level: 95, entryDay: '2026-12-01', closesPast: 0, needed: 3, crossed: false, days: [], notes: [] };
const decide = (overrides = {}) => decideHealth({ plan, position: { pnlPct: 5, entry: 2, mark: 2.1, spot: 100 }, chart, entryLine, now: NOW,
  news: { status: 'NO_NEWS', posts: 0, fresh: true }, label: null, recovery: null, previous: null, ...overrides });
const blind = { pnlPct: null, entry: 2, mark: null, spot: null };

test('no fresh price is NOT_CHECKED, never green; a red reason still sells', () => {
  assert.equal(decide().color, 'GREEN');
  const unseen = decide({ position: blind, chart: noChart });
  assert.deepEqual([unseen.color, unseen.action], ['NOT_CHECKED', 'CHECK_AGAIN']);
  assert.equal(decide({ position: { ...blind, spot: 100 } }).color, 'NOT_CHECKED', 'a stock price alone is not enough');
  assert.equal(decide({ position: blind, chart: noChart, label: { finalLabel: 'SELL' } }).color, 'RED');
  assert.deepEqual([decide({ chart: noChart }).color, decide({ chart: noChart }).yellow], ['YELLOW', ['CHART_NOT_CHECKED']]);
  // A newly listed stock with part of a chart is not flagged.
  assert.equal(decide({ chart: { ...chart, daily: { trend: null }, weekly: { trend: null } } }).color, 'GREEN');
});

test('the new warnings never sell: they do not count as the first of two weak checks', () => {
  const weakToday = previous => decide({ position: { pnlPct: -10, entry: 2, mark: 1.8, spot: 97 }, recovery: { passes: false }, previous }).color;
  for (const reason of ['NEWS_STALE', 'CHART_NOT_CHECKED', 'MARKET_NEWS_AGAINST']) {
    assert.equal(weakToday({ color: 'YELLOW', yellow: [reason] }), 'YELLOW', reason);
    assert.equal(weakToday({ color: 'YELLOW', yellow: [reason, 'LOSS_OVER_20'] }), 'RED', `${reason} with a real weakness`);
  }
  // As before: a weak day still counts when that day's price was missing.
  assert.equal(weakToday({ color: 'NOT_CHECKED', yellow: ['DAILY_TREND_AGAINST'] }), 'RED');
  assert.equal(weakToday({ color: 'NOT_CHECKED', yellow: [] }), 'YELLOW');
});

// ---- Market news ----

const post = (url, at, text = 'news') => ({ source: 'Src', publishedAt: at, url, text });
const market = [post('https://m', '2026-12-09T12:00:00Z', 'AI stocks sell off')];
const own = [post('https://x', '2026-12-09T12:00:00Z', 'XYZ news')];
const noul = value => ({ type: 'noul', noul: value });

test('posts that name no company reach the health check for a week, and only since the entry', () => inTemp(async root => {
  const item = (url, postedAt, companies) => ({ post: { url, posted_at: postedAt, text: 'text', source_name: 'Src' }, filter: { companies } });
  await writeJsonAtomic(join(root, 'outputs/runs/r1/final-result.json'), { ranked: [
    item('https://market', '2026-12-09T00:00:00Z', []), item('https://no-list', '2026-12-08T00:00:00Z'),
    item('https://other', '2026-12-09T00:00:00Z', [{ name: 'Other', ticker: 'OTH' }]),
    item('https://old', '2026-12-02T00:00:00Z', [])
  ] });
  const urls = async enteredAt => (await marketPostsSinceEntry({ root, enteredAt, now: NOW })).map(found => found.url);
  assert.deepEqual(await urls('2026-12-01T00:00:00Z'), ['https://market', 'https://no-list']);
  assert.deepEqual(await urls('2026-12-08T12:00:00Z'), ['https://market']);
}));

test('Jev is asked about market news only when there is some, and a yes only warns', () => {
  const request = (posts, marketPosts, type = 'call') => healthRequest({ plan: { ...plan, type }, model: 'jev-1.14.0', enteredAt: 'x', posts, marketPosts, now: NOW });
  assert.equal(request([], []), null);
  assert.deepEqual(Object.keys(request(own, []).questions), ['thesisBroken', 'badNews']);
  assert.deepEqual(Object.keys(request([], market).questions), ['marketNews']);
  assert.deepEqual(Object.keys(request(own, market).questions), ['thesisBroken', 'badNews', 'marketNews']);
  assert.match(request([], market).questions.marketNews.instructions, /as a group fall/);
  assert.match(request([], market, 'put').questions.marketNews.instructions, /as a group rise/);
  assert.deepEqual(request(own, market).questions, healthQuestions('call', { posts: own, marketPosts: market }));

  const answers = { thesisBroken: noul(0.1), badNews: noul(0.1), marketNews: noul(0.9) };
  const both = newsCheck({ plan, posts: own, marketPosts: market, request: request(own, market), response: { answers }, now: NOW });
  assert.deepEqual(both, { posts: 1, marketPosts: 1, status: 'CHECKED', thesisBroken: 0.1, badNews: 0.1, marketNews: 0.9 });
  const warned = decide({ news: { ...both, fresh: true } });
  assert.deepEqual([warned.color, warned.yellow, warned.red], ['YELLOW', ['MARKET_NEWS_AGAINST'], []]);
  assert.equal(decide({ news: { ...both, marketNews: 0.5, fresh: true } }).color, 'GREEN');

  const { marketNews, ...partial } = answers;
  assert.match(newsCheck({ plan, posts: own, marketPosts: market, request: request(own, market), response: { answers: partial }, now: NOW }).reason, /missing an answer/);
  const late = newsCheck({ plan, posts: own, marketPosts: market, request: request(own, []), response: { answers }, now: NOW });
  assert.deepEqual([late.status, /new posts after/.test(late.reason)], ['NOT_CHECKED', true], 'posts Jev never saw are not checked');
  // A post that left the one-week window after the request was written changes nothing.
  assert.equal(newsCheck({ plan, posts: own, marketPosts: [], request: request(own, market), response: { answers }, now: NOW }).status, 'CHECKED');
});

// ---- The commands, end to end ----

test('health-request and health: stale news asks Research, an old answer is dropped, and no price gives no color', () => inTemp(async (root, dir) => {
  const live = spreadMarket();
  const { plan: trade } = await enter(dir, live);
  live.now = Date.parse('2026-12-02T20:00:00Z');
  setMark(live, 2.1);
  const command = (...args) => run(process.execPath, ['--import', clock, cli, ...args],
    { cwd: root, env: { ...process.env, TEST_NOW: String(live.now), TYPESAFE_MODEL: 'jev-1.14.0' } }).then(({ stdout }) => JSON.parse(stdout));
  const quote = strike => ({ instrument_id: `inst-${strike}`, bid_price: String(live.quotes[strike].bid), ask_price: String(live.quotes[strike].ask),
    updated_at: new Date(live.now - 60_000).toISOString(), open_interest: '400', volume: '20' });
  const days = weekdaysBefore('2026-12-02', 160);
  const files = {
    'get_equity_quotes.json': { results: [{ symbol: 'XYZ', last_trade_price: '100', venue_last_trade_time: new Date(live.now - 60_000).toISOString() }] },
    'get_option_quotes.json': { results: [quote(100), quote(105)] },
    'get_option_positions.json': { results: [{ chain_symbol: 'XYZ', quantity: '1', type: 'long', option_id: 'inst-100' },
      { chain_symbol: 'XYZ', quantity: '1', type: 'short', option_id: 'inst-105' }] },
    'get_option_orders.json': { results: [{ id: 'order-1', state: 'filled', chain_symbol: 'XYZ', direction: 'debit', processed_quantity: '1',
      legs: [{ option_id: 'inst-100', side: 'buy', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '5', quantity: '1' }] },
        { option_id: 'inst-105', side: 'sell', position_effect: 'open', ratio_quantity: 1, executions: [{ price: '3', quantity: '1' }] }] }] },
    'get_equity_historicals.json': { results: [{ symbol: 'XYZ', interval: 'day',
      historicals: days.map((date, i) => ({ begins_at: `${date}T00:00:00Z`, close_price: String(60 + i * 0.25) })) }] }
  };
  const capture = async (id, changes = {}) => {
    await writeCapture(root, id, Object.fromEntries(Object.entries({ ...files, ...changes }).filter(([, data]) => data)));
    return (await command('snapshot', id)).written;
  };
  const research = (runId, ranked) => writeJsonAtomic(join(root, 'outputs/runs', runId, 'final-result.json'), { ranked });
  const market = { post: { url: 'https://m', posted_at: '2026-12-02T16:00:00Z', text: 'AI stocks sell off', source_name: 'Src' }, filter: { companies: [] } };

  await research('2026-12-01T15-00-00-000Z-aaaa', []);
  const stale = await command('health-request', trade.id);
  assert.equal(stale.fresh, false);
  assert.match(stale.newsWarning, /ask(ed)? Research for fresh news/);

  await research('2026-12-02T19-50-00-000Z-bbbb', [market]);
  const asked = await command('health-request', trade.id);
  assert.deepEqual([asked.fresh, asked.posts, asked.marketPosts, asked.newsWarning], [true, 0, 1, undefined]);
  const answer = join(healthDir(dir, trade.id), '2026-12-02-jev-response.json');
  await writeFile(answer, JSON.stringify({ answers: { marketNews: noul(0.9) } }));
  const good = await capture('good');
  const yellow = await command('health', trade.id, '--snapshot', good);
  assert.deepEqual([yellow.color, yellow.yellow], ['YELLOW', ['MARKET_NEWS_AGAINST']]);

  // Both reviews see a post Research approved minutes ago, before any analysis has read it.
  const item = (url, ticker) => ({ post: { url, posted_at: '2026-12-02T19:00:00Z', text: 'XYZ loses its biggest customer', source_name: 'Src' },
    filter: { companies: [{ name: 'Co', ticker }] }, rank: { finalScore: 80 } });
  await writeJsonAtomic(join(root, 'outputs/runs/2026-12-02T19-50-00-000Z-bbbb/final-result.json'),
    { ranked: [market], approved_for_export: [item('https://xyz-news', 'XYZ'), item('https://other', 'OTH')] });
  for (const review of ['profit-request', 'stop-request']) {
    const made = await command(review, trade.id);
    assert.deepEqual([made.posts, made.notYetAnalyzed], [1, 1], review);
    assert.deepEqual((await readJson(join(root, made.written))).state.approvedPosts.map(found => found.url), ['https://xyz-news']);
  }

  // Asking again drops the old answer, so a failed Jev call can't pass for a new one.
  await command('health-request', trade.id);
  assert.equal(await readJson(answer), undefined);
  const unanswered = await command('health', trade.id, '--snapshot', good);
  assert.deepEqual([unanswered.color, unanswered.yellow], ['YELLOW', ['NEWS_NOT_CHECKED']]);

  const noPrice = await capture('no-price', { 'get_option_quotes.json': null, 'get_equity_quotes.json': null });
  const unseen = await command('health', trade.id, '--snapshot', noPrice);
  assert.equal(unseen.color, 'NOT_CHECKED');
  assert.match(unseen.next, /Capture fresh replies once/);
  await assert.rejects(command('exit-check', '--snapshot', await capture('no-orders', { 'get_option_orders.json': null })), /no get_option_orders reply/);
}));
