/**
 * Daily health check for open swing trades: green, yellow, or red.
 *
 * Four areas feed it: news since entry (Jev answers two yes/no questions), the chart (EMA
 * trend and support, computed here from Robinhood daily closes), price (gain or loss), and
 * time (can the option still recover by the exit date). Jev makes the news judgments; this
 * code holds the rules that turn every answer into a color. Red sells, yellow is reported
 * only, green holds. It is read-only and never creates tickets or orders.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { dateOnly } from './plans.mjs';
import { closesPastLine } from './review.mjs';
import { easternDate } from './robinhood-raw.mjs';
import { badNewsQuestion, recoveryCheck } from './tracker.mjs';
import { LEVEL_BREAK, ema, keyLevel, levelsFrom, round, rsiReading, weekKey } from './chart-math.mjs';

const DAY = 86_400_000;
const REVIEW_AGE = 24 * 3_600_000;
export const NEWS_YES = 0.7;
export const NEWS_NO = 0.3;
export const LOSS_WARNING_PCT = -20;
export const MAX_POSTS = 30;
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

/**
 * Every post that passed Research filtering (any rank score, not only the 70+ approved
 * ones) about this stock, published after the trade was entered. Newest first, deduplicated.
 */
export async function postsSinceEntry({ root, ticker, company, enteredAt }) {
  const since = Date.parse(enteredAt);
  const runsDir = join(root, 'outputs/runs');
  const byUrl = new Map();
  for (const runId of await list(runsDir)) {
    const result = await readJson(join(runsDir, runId, 'final-result.json'));
    for (const item of result?.ranked ?? []) {
      const post = item.post ?? {};
      const at = Date.parse(post.posted_at);
      if (!post.url || !post.text || !(at > since) || !mentions(item, ticker, company)) continue;
      byUrl.set(post.url, { source: post.source_name || post.author_handle || null, publishedAt: post.posted_at,
        url: post.url, text: post.text });
    }
  }
  return [...byUrl.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, MAX_POSTS);
}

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
 * News is fresh when Research ran today or on the last weekday before today (the same window
 * as a recent TA read). Stale news turns the health check yellow (NEWS_STALE); it never sells.
 */
export function newsFreshness(lastRun, today) {
  const at = lastRun ? Date.parse(lastRun.at) : NaN;
  return {
    researchLastRan: lastRun?.at ?? null,
    fresh: Number.isFinite(at) && dateOnly(at) >= lastWeekdayBefore(today)
  };
}

const THESIS_QUESTION = {
  type: 'noul',
  instructions: 'Does a post in `posts` report confirmed news that undercuts the reason for this trade in `tradeReason`?',
  criteria: {
    true: 'A post confirms news that directly undercuts `tradeReason`, for example a deal or demand driver named in `tradeReason.keyEvidence` is cancelled, delayed, cut, or shown to be false.',
    false: 'The posts support `tradeReason`, are unrelated to it, or report only unconfirmed claims about it.'
  }
};

export const healthQuestions = type => ({ thesisBroken: THESIS_QUESTION, badNews: badNewsQuestion(type, 'posts') });

/** The full Jev request for one trade's daily health check; null when there is no news since entry. */
export function healthRequest({ plan, company, model, enteredAt, posts, now }) {
  if (!posts.length) return null;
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
      posts
    },
    questions: healthQuestions(plan.type)
  };
}

function newsCheck({ plan, posts, request, response, now }) {
  if (!posts.length) return { status: 'NO_NEWS', posts: 0 };
  const base = { posts: posts.length };
  if (!request || !response) return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request or response is missing' };
  if (request.state?.ticker !== plan.ticker || JSON.stringify(request.questions) !== JSON.stringify(healthQuestions(plan.type))) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request does not match this trade or the fixed questions' };
  }
  const asOf = Date.parse(request.state?.asOf);
  if (!Number.isFinite(asOf) || now - asOf > REVIEW_AGE || asOf > now + 60_000) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health request is more than a day old' };
  }
  const thesis = response.answers?.thesisBroken;
  const bad = response.answers?.badNews;
  if (thesis?.type !== 'noul' || bad?.type !== 'noul' || !Number.isFinite(thesis.noul) || !Number.isFinite(bad.noul)) {
    return { ...base, status: 'NOT_CHECKED', reason: 'Jev health response is missing an answer' };
  }
  return { ...base, status: 'CHECKED', thesisBroken: thesis.noul, badNews: bad.noul };
}

// ---- Jev label flips ----

/** The newest Jev label for this ticker from an analysis run that started after the trade was entered. */
export async function latestLabel({ root, plan, enteredAt }) {
  const since = Date.parse(enteredAt);
  const runsDir = join(root, 'outputs/analysis-runs');
  let latest = null;
  for (const runId of await list(runsDir)) {
    const at = runTime(runId);
    if (runId === plan.analysisRunId || !(at > since)) continue;
    const labels = await readJson(join(runsDir, runId, 'jev/labels.json'));
    const entry = labels?.labels?.find(item => item.ticker === plan.ticker);
    if (entry && (!latest || at > latest.at)) latest = { at, analysisRunId: runId, finalLabel: entry.finalLabel, probabilities: entry.probabilities };
  }
  return latest && { analysisRunId: latest.analysisRunId, finalLabel: latest.finalLabel, probabilities: latest.probabilities };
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

const lastWeekdayBefore = today => {
  let time = Date.parse(`${today}T00:00:00Z`) - DAY;
  while ([0, 6].includes(new Date(time).getUTCDay())) time -= DAY;
  return dateOnly(time);
};

/** A TA chart read is recent when its data is from today or the last trading day before it. */
export const recentRead = (read, today) => {
  const asOf = Date.parse(read?.asOf);
  return Number.isFinite(asOf) && dateOnly(asOf) >= lastWeekdayBefore(today) && dateOnly(asOf) <= today;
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
 * something is weakening; green otherwise. Red sells, even a trade that is up.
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
  } else if (news.status === 'NOT_CHECKED') {
    yellow.push('NEWS_NOT_CHECKED');
  }
  if (news.fresh === false) {
    yellow.push('NEWS_STALE');
    notes.push(news.researchLastRan
      ? `Research last ran ${news.researchLastRan}; news since then was not checked`
      : 'Research has never run; news was not checked');
  }

  if (label?.finalLabel === oppositeLabel) red.push('JEV_FLIPPED');
  else if (label?.finalLabel === 'NO_ACTION') yellow.push('JEV_NO_ACTION');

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

  const losing = position.pnlPct !== null && position.pnlPct < 0;
  if (position.pnlPct === null) notes.push('Spread price unavailable; price and time checks skipped');
  if (position.pnlPct !== null && position.pnlPct <= LOSS_WARNING_PCT) yellow.push('LOSS_OVER_20');
  if (losing && recovery && recovery.passes === false) yellow.push('RECOVERY_DOUBTFUL');

  // Weak two checks running, losing money, and no realistic way back by the exit date.
  if (!red.length && yellow.length && previous?.color === 'YELLOW' && losing && recovery?.passes === false) {
    red.push('WEAK_NO_RECOVERY');
  }

  const color = red.length ? 'RED' : yellow.length ? 'YELLOW' : 'GREEN';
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
    action: color === 'RED' ? 'SELL' : color === 'YELLOW' ? 'WATCH' : 'HOLD'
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

/** When the trade was entered and the stock price then: from its entry ticket, else its proposal. */
export const entryFor = async (dir, plan) => {
  const attempt = await readJson(join(dir, `attempt-${plan.id}-buy_to_open.json`));
  const ticket = attempt?.ticketId ? await readJson(join(dir, `ticket-${attempt.ticketId}.json`)) : null;
  return { enteredAt: ticket?.createdAt ?? plan.createdAt, entryPrice: ticket?.stockPrice ?? plan.spot };
};

export const enteredAtFor = async (dir, plan) => (await entryFor(dir, plan)).enteredAt;

export const companyFor = async (root, plan) => {
  const report = await readJson(join(root, 'outputs/analysis-runs', plan.analysisRunId ?? '', 'analysis-report.json'));
  return report?.summaries?.find(item => item.ticker === plan.ticker)?.company ?? null;
};

export { newsCheck };
