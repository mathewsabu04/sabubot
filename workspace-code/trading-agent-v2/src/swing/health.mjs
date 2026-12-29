/**
 * Daily health check for open swing trades: green, yellow, or red.
 *
 * Four areas feed it: news since entry (Jev answers up to three yes/no questions), the chart (EMA
 * trend and support, computed here from Robinhood daily closes), price (gain or loss), and
 * time (can the option still recover by the exit date). Jev makes the news judgments; this
 * code holds the rules that turn every answer into a color. Red sells, yellow is reported
 * only, green holds. With no fresh price there is no color: the trade is NOT_CHECKED. It is
 * read-only and never creates tickets or orders.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { dateOnly } from './plans.mjs';
import { closesPastLine } from './review.mjs';
import { checkSlot, easternDate, sessionBefore } from './robinhood-raw.mjs';
import { badNewsQuestion, recoveryCheck } from './tracker.mjs';
import { LEVEL_BREAK, ema, keyLevel, levelsFrom, round, rsiReading, weekKey } from './chart-math.mjs';

const DAY = 86_400_000;
const REVIEW_AGE = 24 * 3_600_000;
export const NEWS_YES = 0.7;
export const NEWS_NO = 0.3;
export const LOSS_WARNING_PCT = -20;
export const MAX_POSTS = 30;
export const MAX_MARKET_POSTS = 30;
export const MARKET_NEWS_DAYS = 7;
/** How old Research's last run may be at the close check, which asks for a news-only run of its own. */
export const CLOSE_NEWS_MINUTES = 90;
/**
 * Warnings that say something wasn't looked at, or that the whole market is weak. They never count
 * as the first of the two weak checks behind WEAK_NO_RECOVERY, which sells.
 */
const NOT_WEAKNESS = new Set(['NEWS_STALE', 'CHART_NOT_CHECKED', 'MARKET_NEWS_AGAINST']);
export const HISTORY_DAYS = 200;
const RUN_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/;
const HEALTH_DAY = /^(\d{4}-\d{2}-\d{2})\.json$/;

export const healthDir = (dir, proposalId) => join(dir, 'health', proposalId);

async function list(path) {
  try {
    return (await readdir(path)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Time encoded at the start of a run ID such as 2026-12-09T20-42-51-884Z-51b6a13f. */
export function runTime(runId) {
  const match = String(runId).match(RUN_TIME);
  return match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN;
}

// ---- News ----

const mentions = (item, ticker, company) => (item.filter?.companies ?? []).some(entry =>
  (entry.ticker && String(entry.ticker).toUpperCase() === ticker) ||
  (company && String(entry.name ?? '').toLowerCase() === company.toLowerCase()));

/** Research posts published after `since` that `wanted` accepts, newest first, deduplicated. */
async function filteredPosts({ root, since, wanted, max, from = 'ranked' }) {
  const runsDir = join(root, 'outputs/runs');
  const byUrl = new Map();
  for (const runId of await list(runsDir)) {
    const result = await readJson(join(runsDir, runId, 'final-result.json'));
    for (const item of result?.[from] ?? []) {
      const post = item.post ?? {};
      const at = Date.parse(post.posted_at);
      if (!post.url || !post.text || !(at > since) || !wanted(item)) continue;
      byUrl.set(post.url, { source: post.source_name || post.author_handle || null, publishedAt: post.posted_at,
        url: post.url, text: post.text });
    }
  }
  return [...byUrl.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, max);
}

/**
 * Every post that passed Research filtering (any rank score, not only the 70+ approved
 * ones) about this stock, published after the trade was entered.
 */
export const postsSinceEntry = ({ root, ticker, company, enteredAt }) => filteredPosts({ root,
  since: Date.parse(enteredAt), max: MAX_POSTS, wanted: item => mentions(item, ticker, company) });

/**
 * Approved posts (70+) about this stock since `since`, straight from Research. The reviews add these
 * to the posts Analysis has read, so news from a news-only run counts before Analysis runs again.
 */
export const approvedPostsSince = ({ root, ticker, company, since }) => filteredPosts({ root, since,
  max: MAX_POSTS, from: 'approved_for_export', wanted: item => mentions(item, ticker, company) });

/**
 * Posts that passed Research filtering but name no company, such as a sell-off of all AI stocks:
 * published after the entry and in the last week, so an old scare doesn't warn for the whole hold.
 */
export const marketPostsSinceEntry = ({ root, enteredAt, now }) => filteredPosts({ root,
  since: Math.max(Date.parse(enteredAt), now - MARKET_NEWS_DAYS * DAY), max: MAX_MARKET_POSTS,
  wanted: item => !item.filter?.companies?.length });

/**
 * When Research last collected news: the newest research run with a final result (live or
 * dry run). The health check sees only posts Research has collected, so "no news" means
 * nothing unless Research ran recently.
 */
export async function lastResearchRun(root) {
  const runsDir = join(root, 'outputs/runs');
  for (const runId of (await list(runsDir)).reverse()) {
    const time = runTime(runId);
    if (!Number.isFinite(time)) continue;
    if (await readJson(join(runsDir, runId, 'final-result.json'))) return { runId, at: new Date(time).toISOString() };
  }
  return null;
}

/**
 * Whether Research ran recently enough for this check. The close check (11:00 AM Eastern on) asks
 * for its own news-only run, so its news must be from the last CLOSE_NEWS_MINUTES. At the open
 * check, before Research's 10 AM run, the last trading day counts. Stale news turns the health
 * check yellow (NEWS_STALE), which never sells, and makes a take-profit review take the profit.
 */
export function newsFreshness(lastRun, now) {
  const at = lastRun ? Date.parse(lastRun.at) : NaN;
  const recent = checkSlot(now).endsWith('open')
    ? easternDate(at || 0) >= sessionBefore(easternDate(now))
    : now - at <= CLOSE_NEWS_MINUTES * 60_000;
  return { researchLastRan: lastRun?.at ?? null, fresh: Number.isFinite(at) && recent };
}

const THESIS_QUESTION = {
  type: 'noul',
  instructions: 'Does a post in `posts` report confirmed news that undercuts the reason for this trade in `tradeReason`?',
  criteria: {
    true: 'A post confirms news that directly undercuts `tradeReason`, for example a deal or demand driver named in `tradeReason.keyEvidence` is cancelled, delayed, cut, or shown to be false.',
    false: 'The posts support `tradeReason`, are unrelated to it, or report only unconfirmed claims about it.'
  }
};

/** Asks about news for the whole market, in the direction that hurts this trade. It can only warn. */
function marketNewsQuestion(type) {
  const [move, example] = type === 'call'
    ? ['fall', 'a broad sell-off of technology stocks, a higher interest rate, or a new tariff']
    : ['rise', 'a broad rally of technology stocks, a lower interest rate, or a lifted tariff'];
  return {
    type: 'noul',
    instructions: `Does a post in \`marketPosts\` report confirmed news that should make AI and technology stocks as a group ${move} over the next few weeks?`,
    criteria: {
      true: `A post reports confirmed news, such as ${example}, that should make AI and technology stocks as a group ${move} over the next few weeks.`,
      false: 'Every post reports news that is unconfirmed, minor, about one company only, or points the other way.'
    }
  };
}

/** The fixed questions, only for the lists that hold posts: Jev is never asked about an empty list. */
export const healthQuestions = (type, { posts = [], marketPosts = [] }) => ({
  ...(posts.length ? { thesisBroken: THESIS_QUESTION, badNews: badNewsQuestion(type, 'posts') } : {}),
  ...(marketPosts.length ? { marketNews: marketNewsQuestion(type) } : {})
});

/** The full Jev request for one trade's daily health check; null when there is no news since entry. */
export function healthRequest({ plan, company, model, enteredAt, posts, marketPosts = [], now }) {
  if (!posts.length && !marketPosts.length) return null;
  if (!model || /-latest$/.test(model)) throw new Error('Set TYPESAFE_MODEL in .env to a pinned Jev model, never -latest');
  return {
    model,
    state: {
      ticker: plan.ticker,
      company: company ?? plan.ticker,
      trade: plan.type === 'call' ? 'bull call spread: the trade profits if the stock rises' : 'bear put spread: the trade profits if the stock falls',
      asOf: new Date(now).toISOString(),
      enteredAt,
      tradeReason: {
        assessment: plan.rationale ?? '',
        keyEvidence: (plan.evidence ?? []).map(item => item.detail ?? String(item))
      },
      posts,
      marketPosts
    },
    questions: healthQuestions(plan.type, { posts, marketPosts })
  };
}

function newsCheck({ plan, posts, marketPosts = [], request, response, now }) {
  const base = { posts: posts.length, marketPosts: marketPosts.length };
  if (!posts.length && !marketPosts.length) return { ...base, status: 'NO_NEWS' };
  if (!request || !response) return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request or response is missing' };
  const sent = { posts: request.state?.posts ?? [], marketPosts: request.state?.marketPosts ?? [] };
  const questions = healthQuestions(plan.type, sent);
  if (request.state?.ticker !== plan.ticker || JSON.stringify(request.questions) !== JSON.stringify(questions)) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request does not match this trade or the fixed questions' };
  }
  const asOf = Date.parse(request.state?.asOf);
  if (!Number.isFinite(asOf) || now - asOf > REVIEW_AGE || asOf > now + 60_000) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request is more than a day old' };
  }
  const sentUrls = new Set([...sent.posts, ...sent.marketPosts].map(post => post.url));
  if ([...posts, ...marketPosts].some(post => !sentUrls.has(post.url))) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Research collected new posts after the Jev health request was written; run health-request and Jev Label again' };
  }
  const answers = Object.keys(questions).map(name => [name, response.answers?.[name]]);
  if (answers.some(([, answer]) => answer?.type !== 'noul' || !Number.isFinite(answer.noul))) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health response is missing an answer' };
  }
  return { ...base, status: 'CHECKED', ...Object.fromEntries(answers.map(([name, answer]) => [name, answer.noul])) };
}

// ---- Jev label flips ----

/**
 * The newest Jev label for this ticker from an analysis run that started after the trade was
 * entered. The new-news rule is only about opening a trade, so a label it held back counts here as
 * what Jev said: confirmed news against a held trade still matters when it is a few days old.
 */
export async function latestLabel({ root, plan, enteredAt }) {
  const since = Date.parse(enteredAt);
  const runsDir = join(root, 'outputs/analysis-runs');
  let latest = null;
  for (const runId of await list(runsDir)) {
    const at = runTime(runId);
    if (runId === plan.analysisRunId || !(at > since)) continue;
    const labels = await readJson(join(runsDir, runId, 'jev/labels.json'));
    const entry = labels?.labels?.find(item => item.ticker === plan.ticker);
    if (entry && (!latest || at > latest.at)) latest = { at, analysisRunId: runId, entry };
  }
  if (!latest) return null;
  const { finalLabel, jevChoice, unconfirmed, oldNewsOnly, probabilities } = latest.entry;
  return { analysisRunId: latest.analysisRunId, finalLabel: oldNewsOnly === true ? jevChoice : finalLabel, probabilities, ...(unconfirmed === true ? { unconfirmed, jevChoice } : {}) };
}

// ---- Chart ----
// One chart shape whether it comes from TA Agent's saved read or from code: daily and weekly
// 9/20 EMA trend, daily and weekly RSI, support and resistance lines, and the key level.

export const RSI_WEAK = 40;
export const RSI_STRONG = 60;
export { LEVEL_BREAK, LEVEL_NEAR, keyLevel, pivotLevels, rsi } from './chart-math.mjs';

const trendFromState = (type, state) => state === 'above' || state === 'below'
  ? ((type === 'call') === (state === 'above') ? 'with' : 'against') : null;

/** The chart check computed from daily closes before today plus today's live price. */
export function chartCheck({ type, bars, spot, today }) {
  const prior = bars.filter(bar => bar.date < today && Number.isFinite(bar.close));
  const priorCloses = prior.map(bar => bar.close);
  const daily = [...priorCloses, spot];
  const weeks = new Map();
  for (const bar of prior) weeks.set(weekKey(bar.date), bar.close);
  weeks.set(weekKey(today), spot);
  const weekly = [...weeks.values()];
  const trend = values => {
    const fast = ema(values, 9);
    const slow = values.length >= 21 ? ema(values, 20) : null;
    if (fast === null || slow === null) return { trend: null, ema9: null, ema20: null };
    return { trend: trendFromState(type, fast > slow ? 'above' : 'below'), ema9: round(fast), ema20: round(slow) };
  };
  const reference = priorCloses.at(-1);
  const { support, resistance } = priorCloses.length ? levelsFrom(priorCloses) : { support: [], resistance: [] };
  return {
    source: 'code', asOf: null,
    daily: trend(daily), weekly: trend(weekly),
    rsi: { daily: rsiReading(daily), weekly: rsiReading(weekly) },
    levels: { support, resistance },
    key: priorCloses.length >= 20 ? keyLevel({ type, support, resistance, reference, spot }) : { kind: type === 'call' ? 'support' : 'resistance', level: null, broken: null, near: null }
  };
}

/** A TA chart read is recent when its data is from today or the last trading day before it. */
export const recentRead = (read, today) => {
  const asOf = Date.parse(read?.asOf);
  return Number.isFinite(asOf) && dateOnly(asOf) >= sessionBefore(today) && dateOnly(asOf) <= today;
};

/**
 * The newest TA chart read for this ticker that `accept` passes: from analysis runs
 * (chart-reads/<TICKER>.json) or from reads saved for this trade (health/<id>/<date>-chart-read.json).
 * The health check's `accept` keeps only reads whose numbers match their Robinhood replies.
 */
export async function latestChartRead({ root, dir, plan, accept = async () => true }) {
  const found = [];
  const runsDir = join(root, 'outputs/analysis-runs');
  for (const runId of await list(runsDir)) {
    const read = await readJson(join(runsDir, runId, 'chart-reads', `${plan.ticker}.json`));
    if (read?.ticker === plan.ticker) found.push(read);
  }
  for (const name of await list(healthDir(dir, plan.id))) {
    if (!name.endsWith('-chart-read.json')) continue;
    const read = await readJson(join(healthDir(dir, plan.id), name));
    if (read?.ticker === plan.ticker) found.push(read);
  }
  const newestFirst = found.filter(read => Number.isFinite(Date.parse(read.asOf)))
    .sort((a, b) => Date.parse(b.asOf) - Date.parse(a.asOf));
  for (const read of newestFirst) if (await accept(read)) return read;
  return null;
}

const levelsOf = value => (Array.isArray(value) ? value : []).map(Number).filter(Number.isFinite);
const taRsi = value => value && Number.isFinite(Number(value.value))
  ? { value: Number(value.value), direction: ['up', 'down', 'flat'].includes(value.direction) ? value.direction : null } : null;

/**
 * The chart check from a recent TA read, with code filling any part the read leaves out
 * (TA sometimes has no weekly EMA or weekly RSI). The key level uses TA's support and
 * resistance lines against yesterday's close and today's price.
 */
export function chartFromRead({ type, read, code, bars, spot, today }) {
  const fromTa = trendFromState(type, read.ema9vs20?.daily?.state);
  const weeklyTa = trendFromState(type, read.ema9vs20?.weekly?.state);
  const support = levelsOf(read.support);
  const resistance = levelsOf(read.resistance);
  const reference = bars.filter(bar => bar.date < today && Number.isFinite(bar.close)).at(-1)?.close ?? spot;
  const hasLevels = type === 'call' ? support.length : resistance.length;
  return {
    source: 'ta', asOf: read.asOf, lean: read.lean ?? null,
    daily: fromTa ? { trend: fromTa, from: 'ta' } : { ...code.daily, from: 'code' },
    weekly: weeklyTa ? { trend: weeklyTa, from: 'ta' } : { ...code.weekly, from: 'code' },
    rsi: { daily: taRsi(read.rsi?.daily) ?? code.rsi.daily, weekly: taRsi(read.rsi?.weekly) ?? code.rsi.weekly },
    levels: { support, resistance },
    key: hasLevels ? keyLevel({ type, support, resistance, reference, spot }) : code.key
  };
}

/** Market days in a row the stock must finish past the entry-day level before the trade sells. */
export const LEVEL_CLOSES = 3;

/**
 * The support (bull call spread) or resistance (bear put spread) the trade was entered with, and
 * how many market days in a row the stock has finished more than 0.5% past it. The level is the
 * nearest one to the stock price at entry, from the daily closes before the entry day, so it
 * stays the same for the whole trade. Days before the entry never count: a stock that jumped on
 * news may have closed below that level just before.
 */
export function entryLevel({ type, bars, enteredAt, entryPrice, spot, now }) {
  const entryDay = easternDate(Date.parse(enteredAt));
  const kind = type === 'call' ? 'support' : 'resistance';
  const prior = bars.filter(bar => bar.date < entryDay && Number.isFinite(bar.close)).map(bar => bar.close);
  const level = Number.isFinite(entryPrice)
    ? keyLevel({ type, ...levelsFrom([...prior, entryPrice]), reference: entryPrice, spot: entryPrice }).level : null;
  if (level === null) {
    return { kind, level, entryDay, closesPast: 0, needed: LEVEL_CLOSES, crossed: false, days: [],
      notes: [`No ${kind} level found for the entry day, so the ${kind} rule can't sell this trade`] };
  }
  const past = price => (type === 'call' ? price < level * (1 - LEVEL_BREAK) : price > level * (1 + LEVEL_BREAK));
  return { kind, level, entryDay,
    ...closesPastLine({ past, name: `entry-day ${kind}`, needed: LEVEL_CLOSES, bars, spot, now, from: entryDay }) };
}

// ---- Decision ----

/**
 * The health truth table. Red when the reason for the trade looks broken; yellow when
 * something is weakening; green otherwise. Red sells, even a trade that is up. Without a fresh
 * stock and spread price, a trade that isn't red is NOT_CHECKED: missing data is never green.
 */
export function decideHealth({ plan, position, chart, entryLine, news, label, recovery, previous, now }) {
  const red = [];
  const yellow = [];
  const notes = [];
  const wantedLabel = plan.type === 'call' ? 'BUY' : 'SELL';
  const oppositeLabel = plan.type === 'call' ? 'SELL' : 'BUY';

  if (news.status === 'CHECKED') {
    if (news.thesisBroken >= NEWS_YES) red.push('THESIS_BROKEN');
    else if (news.thesisBroken >= NEWS_NO) yellow.push('NEWS_UNCLEAR');
    if (news.badNews >= NEWS_YES) yellow.push('BAD_NEWS');
    else if (news.badNews >= NEWS_NO && !yellow.includes('NEWS_UNCLEAR')) yellow.push('NEWS_UNCLEAR');
    if (news.marketNews >= NEWS_YES) yellow.push('MARKET_NEWS_AGAINST');
  } else if (news.status === 'NOT_CHECKED') {
    yellow.push('NEWS_NOT_CHECKED');
    if (news.reason) notes.push(news.reason);
  }
  if (news.fresh === false) {
    yellow.push('NEWS_STALE');
    notes.push(news.researchLastRan
      ? `Research last ran ${news.researchLastRan}; news since then was not checked`
      : 'Research has never run; news was not checked');
  }

  if (label?.finalLabel === oppositeLabel) red.push('JEV_FLIPPED');
  else if (label?.unconfirmed && label.jevChoice === wantedLabel) {
    // Held back as a new trade only. Jev still points this trade's way, so it is no warning here.
    notes.push(`Jev still says ${wantedLabel}, with no confirmed news behind it`);
  } else if (label?.finalLabel === 'NO_ACTION') {
    yellow.push('JEV_NO_ACTION');
    if (label.unconfirmed) notes.push(`Jev said ${oppositeLabel}, but no confirmed news backs it, so it is a warning and not a sale`);
  }

  // Only the entry-day level sells, after three closes past it. Anything less is a warning.
  if (entryLine.crossed) red.push(entryLine.kind === 'support' ? 'SUPPORT_BROKEN' : 'RESISTANCE_BROKEN');
  else if (entryLine.closesPast > 0 || chart.key.broken === true) yellow.push('PAST_KEY_LEVEL');
  else if (chart.key.near === true) yellow.push('NEAR_KEY_LEVEL');
  if (entryLine.closesPast > 0) {
    notes.push(`${entryLine.closesPast} of ${entryLine.needed} closes past the entry-day ${entryLine.kind} ${entryLine.level}`);
  }
  notes.push(...entryLine.notes);
  if (chart.daily.trend === 'against') yellow.push('DAILY_TREND_AGAINST');
  if (chart.weekly.trend === 'against') yellow.push('WEEKLY_TREND_AGAINST');
  const dailyRsi = chart.rsi?.daily;
  if (dailyRsi && (plan.type === 'call'
    ? dailyRsi.value < RSI_WEAK && dailyRsi.direction === 'down'
    : dailyRsi.value > RSI_STRONG && dailyRsi.direction === 'up')) yellow.push('RSI_AGAINST');
  if (chart.daily.trend === null || chart.weekly.trend === null || chart.key.broken === null || !dailyRsi) {
    notes.push('Too little price history for part of the chart check');
  }
  if (chart.daily.trend === null && chart.weekly.trend === null && chart.key.broken === null && !dailyRsi) {
    yellow.push('CHART_NOT_CHECKED');
  }

  const losing = position.pnlPct !== null && position.pnlPct < 0;
  if (position.pnlPct === null) notes.push(`${position.entry === null ? 'Entry price unknown' : 'Spread price unavailable'}; price and time checks skipped`);
  if (position.pnlPct !== null && position.pnlPct <= LOSS_WARNING_PCT) yellow.push('LOSS_OVER_20');
  if (losing && recovery && recovery.passes === false) yellow.push('RECOVERY_DOUBTFUL');

  // Weak two checks running, losing money, and no realistic way back by the exit date.
  const wasWeak = ['YELLOW', 'NOT_CHECKED'].includes(previous?.color) &&
    (!previous.yellow || previous.yellow.some(reason => !NOT_WEAKNESS.has(reason)));
  if (!red.length && yellow.length && wasWeak && losing && recovery?.passes === false) {
    red.push('WEAK_NO_RECOVERY');
  }

  const noPrice = position.pnlPct === null || position.spot === null;
  const color = red.length ? 'RED' : noPrice ? 'NOT_CHECKED' : yellow.length ? 'YELLOW' : 'GREEN';
  return {
    proposalId: plan.id, ticker: plan.ticker, strategy: plan.strategy, contracts: position.contracts, type: plan.type,
    date: dateOnly(now), checkedAt: new Date(now).toISOString(), color, red, yellow,
    pnlPct: position.pnlPct, entry: position.entry, mark: position.mark, spot: position.spot,
    daysToExit: Math.round((Date.parse(`${plan.exitDate}T00:00:00Z`) - Date.parse(`${dateOnly(now)}T00:00:00Z`)) / DAY),
    news, label: label ? { ...label, wanted: wantedLabel } : null, chart,
    entryLevel: { kind: entryLine.kind, level: entryLine.level, entryDay: entryLine.entryDay,
      closesPast: entryLine.closesPast, needed: entryLine.needed, days: entryLine.days },
    recovery: recovery ?? null,
    previousColor: previous?.color ?? null, notes,
    action: { RED: 'SELL', NOT_CHECKED: 'CHECK_AGAIN', YELLOW: 'WATCH', GREEN: 'HOLD' }[color]
  };
}

/** The most recent saved health record before today, if any. */
export async function previousHealth(dir, proposalId, today) {
  const days = (await list(healthDir(dir, proposalId))).map(name => name.match(HEALTH_DAY)?.[1]).filter(day => day && day < today);
  return days.length ? readJson(join(healthDir(dir, proposalId), `${days.at(-1)}.json`)) : null;
}

/** Recovery math for the health check, only meaningful for a losing trade with fresh quotes. */
export function healthRecovery({ plan, position, mids, today }) {
  if (position.pnlPct === null || position.pnlPct >= 0 || !Number.isFinite(mids?.long) || !Number.isFinite(mids?.short) ||
      position.spot === null) return null;
  return recoveryCheck({ plan, entry: position.entry, spot: position.spot, mids, today });
}

export const companyFor = async (root, plan) => {
  const report = await readJson(join(root, 'outputs/analysis-runs', plan.analysisRunId ?? '', 'analysis-report.json'));
  return report?.summaries?.find(item => item.ticker === plan.ticker)?.company ?? null;
};

export { newsCheck };
