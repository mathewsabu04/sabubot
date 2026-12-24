/**
 * Practice only (Mathew's decision, 2026-12-23): a few days before a followed stock reports
 * earnings, Jev says whether the stock will go up or down, code saves the answer, and scores it
 * once the report is out. No money, no proposal, no ticket. Nothing that trades reads this file or
 * its folder, state/swing-paper/earnings-practice/.
 *
 * One prediction per stock per report. Code picks the stocks, gathers the news, writes the
 * question, records when each answer was locked, and scores it from Nasdaq's daily closes. Jev is
 * weak at numbers and dates (docs.typesafe.ai, model jaggedness), so code turns past reports,
 * price moves, and forecasts into plain words before Jev sees them.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { addDays, dailyCloses, daysBetween, lookUpEarnings, shortDay, upcomingReport } from './earnings.mjs';
import { postsSinceEntry, runTime } from './health.mjs';
import { easternDate } from './robinhood-raw.mjs';

const DAY = 86_400_000;
/** Ask Jev when the report is this many calendar days away or fewer (and not today). */
export const ASK_WITHIN_DAYS = 5;
/** Stocks in an analysis report this recently are followed. */
export const FOLLOWED_DAYS = 60;
export const NEWS_DAYS = 30;
/** A report this long after the answer was locked isn't the one Jev was asked about. */
export const STALE_AFTER_DAYS = 14;
/** Nasdaq sometimes corrects a past report's date by a day or two. Only one this much later is a new report. */
export const NEW_REPORT_DAYS = 30;
/** Scored up-or-down calls needed before the hit rate means much. */
export const ENOUGH_CALLS = 50;
const LOOKUPS_AT_ONCE = 5;
const ANSWERS = ['UP', 'DOWN', 'CANT_TELL'];

export const practiceDir = dir => join(dir, 'earnings-practice');

export const PRACTICE_QUESTIONS = {
  direction: {
    type: 'choice',
    instructions: 'This company is about to report quarterly earnings. Going by the news in `posts`, will its stock price go up or down after the report? All `posts` were published before the report. `pastReports`, `recentPrice` and `analystForecast` are background.',
    criteria: {
      UP: 'The posts report confirmed news that points to results or an outlook better than investors already expect.',
      DOWN: 'The posts report confirmed news that points to results or an outlook worse than investors already expect.',
      CANT_TELL: 'The posts say little about the coming results or outlook, are unconfirmed or mixed, or report news that investors already know and that the stock price already reflects.'
    }
  }
};

async function list(path) {
  try {
    return (await readdir(path)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Runs `work` on every item, a few at a time, keeping order. */
async function each(items, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

/** U.S. tickers in recent analysis reports, with the newest company name for each. */
export async function followedStocks(root, now) {
  const runsDir = join(root, 'outputs/analysis-runs');
  const stocks = new Map();
  for (const runId of await list(runsDir)) {
    if (!(now - runTime(runId) <= FOLLOWED_DAYS * DAY)) continue;
    const report = await readJson(join(runsDir, runId, 'analysis-report.json'));
    for (const { ticker, company } of report?.summaries ?? []) {
      if (/^[A-Z][A-Z0-9]{0,9}$/.test(ticker ?? '')) stocks.set(ticker, company ?? stocks.get(ticker) ?? null);
    }
  }
  return [...stocks].sort(([a], [b]) => a.localeCompare(b)).map(([ticker, company]) => ({ ticker, company }));
}

// ---- Numbers turned into words ----

export function moveWords(percent) {
  const size = Math.abs(percent);
  if (size < 2) return 'barely moved';
  return `${percent > 0 ? 'rose' : 'fell'}${size >= 8 ? ' sharply' : ''}`;
}

const surpriseWords = percent => percent === null ? 'reported profit' : percent > 0 ? 'beat the profit forecast'
  : percent < 0 ? 'missed the profit forecast' : 'matched the profit forecast';

export function forecastWords(forecast) {
  const { eps, yearAgoEps } = forecast ?? {};
  if (!Number.isFinite(eps) || !Number.isFinite(yearAgoEps)) return null;
  if (eps >= 0 && yearAgoEps < 0) return 'Analysts expect a profit, after a loss a year ago.';
  if (eps < 0 && yearAgoEps >= 0) return 'Analysts expect a loss, after a profit a year ago.';
  const kind = eps < 0 ? 'loss' : 'profit';
  const change = Math.abs(eps) - Math.abs(yearAgoEps);
  if (Math.abs(change) <= 0.05 * Math.abs(yearAgoEps)) return `Analysts expect about the same ${kind} as a year ago.`;
  return `Analysts expect a ${change > 0 ? 'bigger' : 'smaller'} ${kind} than a year ago.`;
}

/**
 * The stock's move over a report, in percent: from the last close before the report day to the
 * first close after it, which covers reports before the open and after the close. Null until both exist.
 */
export function reportMove(bars, reportDate) {
  const before = bars.filter(bar => bar.date < reportDate).at(-1);
  const after = bars.find(bar => bar.date > reportDate);
  return before && after ? Number(((after.close / before.close - 1) * 100).toFixed(1)) : null;
}

// ---- Before the report ----

/** Writes one Jev request for each followed stock that reports within a few days and has news. */
export async function buildPracticeRequests({ root, dir, model, now = Date.now(), look = lookUpEarnings, closes = dailyCloses }) {
  if (!model || /-latest$/.test(model)) throw new Error('Set TYPESAFE_MODEL in .env to a pinned Jev model, never -latest');
  const today = easternDate(now);
  const stocks = await followedStocks(root, now);
  const outcomes = await each(stocks, async ({ ticker, company }) => {
    try {
      const lookup = await look(ticker, { now });
      const past = lookup.past.filter(report => report.date <= today);
      const next = upcomingReport({ next: lookup.next, past }, today);
      const daysAway = next ? daysBetween(today, next.date) : null;
      // Without a past report there is nothing to tell this quarter's report from the next one.
      if (!past.length || daysAway === null || daysAway < 1 || daysAway > ASK_WITHIN_DAYS) return null;
      const id = `${ticker}-after-${past[0].date}`;
      const folder = join(practiceDir(dir), id);
      if (await readJson(join(folder, 'prediction.json')) || await readJson(join(folder, 'jev-response.json'))) return null;
      const posts = await postsSinceEntry({ root, ticker, company, enteredAt: new Date(now - NEWS_DAYS * DAY).toISOString() });
      if (!posts.length) return { kind: 'noNews', ticker, expectedReport: next.date };
      const bars = await closes(ticker, { from: addDays(past.at(-1).date, -10), now });
      const recent = bars.slice(-11);
      const pastReports = past.flatMap(report => {
        const move = reportMove(bars, report.date);
        return move === null ? [] : [`${shortDay(report.date)}: ${surpriseWords(report.surprisePct)}, and the stock ${moveWords(move)}.`];
      });
      const analystForecast = forecastWords(lookup.forecast);
      const state = {
        company: company ?? ticker, ticker, posts,
        ...(pastReports.length ? { pastReports } : {}),
        ...(recent.length === 11 ? { recentPrice: `The stock ${moveWords((recent[10].close / recent[0].close - 1) * 100)} over the last two weeks.` } : {}),
        ...(analystForecast ? { analystForecast } : {})
      };
      await writeJsonAtomic(join(folder, 'case.json'), { id, ticker, company, lastReport: past[0].date, expectedReport: next.date,
        estimated: next.estimated, posts: posts.length, requestedAt: new Date(now).toISOString() });
      await writeJsonAtomic(join(folder, 'jev-request.json'), { model, state, questions: PRACTICE_QUESTIONS });
      return { kind: 'written', ticker, expectedReport: next.date, posts: posts.length,
        file: `state/swing-paper/earnings-practice/${id}/jev-request.json` };
    } catch (error) {
      return { kind: 'notChecked', ticker, reason: error.message };
    }
  });
  const of = kind => outcomes.filter(item => item?.kind === kind).map(({ kind: _, ...rest }) => rest);
  const written = of('written');
  return { practiceOnly: true, stocksChecked: stocks.length, requests: written, noNews: of('noNews'), notChecked: of('notChecked'),
    next: written.length ? 'Send each request unchanged, save jev-response.json beside it, then run earnings-results.'
      : 'Nothing to send. Run earnings-results.' };
}

// ---- After Jev answers, and after the report ----

/** Saves Jev's answer with the time code first saw it. A malformed answer is never counted. */
async function lockPrediction(folder, now) {
  const [details, request, response] = await Promise.all(['case.json', 'jev-request.json', 'jev-response.json']
    .map(name => readJson(join(folder, name))));
  if (!details || !request || !response) return null;
  if (JSON.stringify(request.questions) !== JSON.stringify(PRACTICE_QUESTIONS)) throw new Error('the request questions differ from the fixed wording');
  const answer = response.answers?.direction;
  if (answer?.type !== 'choice' || !ANSWERS.includes(answer.choice) || !ANSWERS.every(key => Number.isFinite(answer.probabilities?.[key]))) {
    throw new Error("Jev's answer is missing or malformed");
  }
  const prediction = { ...details, model: response.model ?? request.model, choice: answer.choice,
    probabilities: answer.probabilities, lockedAt: new Date(now).toISOString() };
  await writeJsonAtomic(join(folder, 'prediction.json'), prediction);
  return prediction;
}

/** The report Jev was asked about: the first one well after the last report known then. `past` is newest first. */
const reportAfter = (prediction, past) =>
  past.filter(report => report.date >= addDays(prediction.lastReport, NEW_REPORT_DAYS)).at(-1) ?? null;

/** The score for one prediction, or null while the report or the close after it is still to come. */
export function scorePrediction({ prediction, past, bars, now }) {
  const locked = easternDate(Date.parse(prediction.lockedAt));
  const report = reportAfter(prediction, past);
  if (!report) return null;
  const base = { reportedOn: report.date, scoredAt: new Date(now).toISOString() };
  if (report.date <= locked) return { ...base, status: 'VOID', reason: 'The answer was locked on or after the report day' };
  if (daysBetween(locked, report.date) > STALE_AFTER_DAYS) {
    return { ...base, status: 'VOID', reason: `The report came more than ${STALE_AFTER_DAYS} days after the answer` };
  }
  const movePct = reportMove(bars, report.date);
  if (movePct === null) return null;
  const went = movePct > 0 ? 'UP' : movePct < 0 ? 'DOWN' : 'FLAT';
  return { ...base, status: 'SCORED', movePct, went, right: prediction.choice === 'CANT_TELL' ? null : prediction.choice === went };
}

export function tally(entries) {
  const scored = entries.filter(entry => entry.score?.status === 'SCORED');
  const calls = scored.filter(entry => entry.score.right !== null);
  const right = calls.filter(entry => entry.score.right).length;
  const cantTell = scored.length - calls.length;
  const rightPct = calls.length ? Math.round(right / calls.length * 100) : null;
  const enough = calls.length >= ENOUGH_CALLS;
  const line = !calls.length
    ? `Earnings practice (no money): no up-or-down calls scored yet, ${cantTell} "can't tell".`
    : `Earnings practice (no money): ${right} of ${calls.length} up-or-down calls right (${rightPct}%; a coin flip gets about 50%), ${cantTell} "can't tell". ` +
      (enough ? 'Enough calls to judge.' : `Too few to judge: ${ENOUGH_CALLS - calls.length} more needed.`);
  return { calls: calls.length, right, rightPct, cantTell, waiting: entries.filter(entry => !entry.score).length,
    void: entries.filter(entry => entry.score?.status === 'VOID').length, enough, line };
}

/** Locks new answers, scores reports that are out, and writes the running tally to results.json. */
export async function practiceResults({ dir, now = Date.now(), look = lookUpEarnings, closes = dailyCloses }) {
  const base = practiceDir(dir);
  const today = easternDate(now);
  const ids = (await list(base)).filter(name => name.includes('-after-'));
  const problems = [];
  const newlyLocked = [];
  const newlyScored = [];
  const entries = (await each(ids, async id => {
    const folder = join(base, id);
    let prediction = null;
    try {
      prediction = await readJson(join(folder, 'prediction.json'));
      if (!prediction) {
        prediction = await lockPrediction(folder, now);
        if (prediction) newlyLocked.push(id);
      }
      if (!prediction) return null;
      let score = await readJson(join(folder, 'score.json'));
      if (!score) {
        const past = (await look(prediction.ticker, { now })).past.filter(report => report.date <= today);
        const bars = reportAfter(prediction, past) ? await closes(prediction.ticker, { from: addDays(prediction.lastReport, -10), now }) : [];
        score = scorePrediction({ prediction, past, bars, now });
        if (score) {
          await writeJsonAtomic(join(folder, 'score.json'), score);
          newlyScored.push(id);
        }
      }
      return { id, ticker: prediction.ticker, choice: prediction.choice, probabilities: prediction.probabilities,
        expectedReport: prediction.expectedReport, lockedAt: prediction.lockedAt, score };
    } catch (error) {
      problems.push({ id, reason: error.message });
      return prediction && { id, ticker: prediction.ticker, choice: prediction.choice, probabilities: prediction.probabilities,
        expectedReport: prediction.expectedReport, lockedAt: prediction.lockedAt, score: null };
    }
  })).filter(Boolean);
  const summary = tally(entries);
  if (ids.length) await writeJsonAtomic(join(base, 'results.json'), { practiceOnly: true, updatedAt: new Date(now).toISOString(), summary, predictions: entries });
  const pick = wanted => entries.filter(entry => wanted.includes(entry.id));
  return { practiceOnly: true, summary, newlyLocked: pick(newlyLocked), newlyScored: pick(newlyScored), problems };
}
