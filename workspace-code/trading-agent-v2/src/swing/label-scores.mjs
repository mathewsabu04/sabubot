/**
 * The weekly score for every label Jev gave: what the stock did 2 and 4 weeks later (Mathew's
 * decision, 2026-12-23). Labels held back for having no confirmed news, or only old confirmed news,
 * are scored beside the ones that passed, so Mathew can see whether those rules help. Record
 * keeping only: nothing that labels, screens, or trades reads these scores.
 *
 * A score starts at the first market close after the label was given, so a jump that came before
 * the label never counts for it. Closes come from Nasdaq; only the ticker is sent.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { addDays, dailyCloses, daysBetween, each } from './earnings.mjs';
import { runTime } from './health.mjs';
import { labelBacking } from './jev.mjs';
import { MAX_HOLD_DAYS, MIN_HOLD_DAYS } from './plans.mjs';
import { easternDate, lastCloseBefore, sessionAfter, sessionBefore } from './robinhood-raw.mjs';

/** The shortest and longest planned hold: a label is scored at both. */
export const CHECKPOINTS = [MIN_HOLD_DAYS, MAX_HOLD_DAYS];
/** BUY and SELL calls needed before the tally says anything about Jev. */
export const ENOUGH_CALLS = 50;
export const scoresPath = dir => join(dir, 'label-scores.json');

const NASDAQ_TICKER = /^[A-Z][A-Z0-9]{0,9}$/;
const keyOf = entry => `${entry.analysisRunId}:${entry.ticker}`;

async function runIds(root) {
  try {
    return (await readdir(join(root, 'outputs/analysis-runs'))).filter(name => Number.isFinite(runTime(name))).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * The market day whose close starts the score: the first close after the label. Older labels did
 * not save their time, so they start the day after their run, never the same day.
 */
export function startDay(labeledAt, runId) {
  if (labeledAt) return sessionAfter(lastCloseBefore(Date.parse(labeledAt)));
  return sessionAfter(easternDate(runTime(runId)));
}

/**
 * A BUY or SELL call is PASSED with new confirmed news behind it, OLD_NEWS when all of its confirmed
 * news was older, and HELD_BACK with none. The rest is NO_ACTION.
 */
function groupOf(entry, { confirmedNews, newConfirmedNews }) {
  if (entry.closeCall === true || !['BUY', 'SELL'].includes(entry.jevChoice)) return { group: 'NO_ACTION', call: null };
  return { group: newConfirmedNews.length ? 'PASSED' : confirmedNews.length ? 'OLD_NEWS' : 'HELD_BACK', call: entry.jevChoice };
}

/** Every saved label, oldest first. A run that can't be read is a problem, not a silent gap. */
async function savedLabels(root, problems) {
  const found = [];
  for (const analysisRunId of await runIds(root)) {
    const folder = join(root, 'outputs/analysis-runs', analysisRunId, 'jev');
    try {
      const saved = await readJson(join(folder, 'labels.json'));
      if (!saved) continue;
      if (!Array.isArray(saved.labels)) throw new Error('labels.json has no list of labels');
      const mine = [];
      const start = startDay(saved.labeledAt, analysisRunId);
      for (const entry of saved.labels) {
        // Labels from before the rules did not save which confirmed news was new; their request still
        // has the posts, so every label is sorted the same way.
        const backing = entry.newConfirmedNews ? entry : labelBacking({
          request: await readJson(join(folder, `${entry.ticker}-request.json`)), label: entry.jevChoice,
          at: Date.parse(saved.labeledAt) || runTime(analysisRunId) });
        mine.push({ analysisRunId, ticker: entry.ticker, ...groupOf(entry, backing),
          probability: entry.probabilities?.[entry.jevChoice] ?? null, start, moves: {} });
      }
      found.push(...mine);
    } catch (error) {
      problems.push({ analysisRunId, reason: error.message });
    }
  }
  return found;
}

/** The market day a checkpoint is scored on: that date, or the last market day before it. */
const endDay = (start, days) => sessionBefore(addDays(start, days + 1));

const average = values => values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)) : null;
const percent = (part, whole) => whole ? Math.round(part / whole * 100) : null;

/**
 * One checkpoint's tally. The same label on the same stock counts once per window, because a stock
 * labeled every day would otherwise be the same move counted many times.
 */
export function tallyAt(entries, days) {
  const last = new Map();
  const counted = entries.filter(entry => {
    if (!Number.isFinite(entry.moves[days]?.movePct)) return false;
    const key = `${entry.ticker}:${entry.group}:${entry.call}`;
    if (last.has(key) && daysBetween(last.get(key), entry.start) < days) return false;
    last.set(key, entry.start);
    return true;
  });
  const move = entry => entry.moves[days].movePct;
  const calls = (group, call) => {
    const mine = counted.filter(entry => entry.group === group && entry.call === call);
    const right = mine.filter(entry => (call === 'BUY' ? move(entry) > 0 : move(entry) < 0)).length;
    return { calls: mine.length, right, rightPct: percent(right, mine.length), averageMovePct: average(mine.map(move)) };
  };
  const waited = counted.filter(entry => entry.group === 'NO_ACTION');
  const rose = counted.filter(entry => move(entry) > 0).length;
  return {
    passed: { BUY: calls('PASSED', 'BUY'), SELL: calls('PASSED', 'SELL') },
    oldNews: { BUY: calls('OLD_NEWS', 'BUY'), SELL: calls('OLD_NEWS', 'SELL') },
    heldBack: { BUY: calls('HELD_BACK', 'BUY'), SELL: calls('HELD_BACK', 'SELL') },
    noAction: { labels: waited.length, rose: waited.filter(entry => move(entry) > 0).length,
      fell: waited.filter(entry => move(entry) < 0).length, averageSizePct: average(waited.map(entry => Math.abs(move(entry)))) },
    allLabels: { labels: counted.length, rose, rosePct: percent(rose, counted.length) }
  };
}

const signed = value => `${value > 0 ? '+' : ''}${value}%`;
const callWords = (name, { calls, right, averageMovePct }) =>
  calls ? `${name} ${right} of ${calls} right (average move ${signed(averageMovePct)})` : `${name} none scored yet`;

/** The tally in plain sentences, copied to Mathew as they are. */
export function scoreLines(tallies) {
  const lines = [];
  for (const days of CHECKPOINTS) {
    const { passed, oldNews, heldBack, noAction, allLabels } = tallies[days];
    const when = `After ${days / 7} weeks`;
    if (!allLabels.labels) {
      lines.push(`${when}: no labels are old enough to score yet.`);
      continue;
    }
    lines.push(`${when}, with new confirmed news: ${callWords('BUY', passed.BUY)}, ${callWords('SELL', passed.SELL)}.`);
    lines.push(`${when}, held back because the confirmed news was old: ${callWords('BUY', oldNews.BUY)}, ${callWords('SELL', oldNews.SELL)}.`);
    lines.push(`${when}, held back for no confirmed news: ${callWords('BUY', heldBack.BUY)}, ${callWords('SELL', heldBack.SELL)}.`);
    if (noAction.labels) {
      lines.push(`${when}, NO ACTION: ${noAction.labels} scored, ${noAction.rose} rose and ${noAction.fell} fell, by ${noAction.averageSizePct}% on average.`);
    }
    lines.push(`${when}, to compare: ${allLabels.rosePct}% of all ${allLabels.labels} scored labels were on stocks that rose.`);
  }
  const { passed } = tallies[CHECKPOINTS[0]];
  const calls = passed.BUY.calls + passed.SELL.calls;
  lines.push(calls >= ENOUGH_CALLS ? `${calls} confirmed BUY or SELL calls scored, enough to start judging.`
    : `Too few to judge: ${calls} of about ${ENOUGH_CALLS} confirmed BUY or SELL calls scored so far.`);
  return lines;
}

/** Scores every label that is old enough and writes state/swing-paper/label-scores.json. */
export async function scoreLabels({ root, dir, now = Date.now(), closes = dailyCloses }) {
  const today = easternDate(now);
  const problems = [];
  const noPrices = [];
  const entries = await savedLabels(root, problems);
  // A finished score is kept as it is, so an outage or a later stock split can't change it.
  const earlier = new Map(((await readJson(scoresPath(dir)))?.labels ?? []).map(entry => [keyOf(entry), entry]));
  for (const entry of entries) {
    const before = earlier.get(keyOf(entry));
    if (before?.start === entry.start) entry.moves = { ...before.moves };
  }
  const due = entry => CHECKPOINTS.filter(days => !entry.moves[days] && endDay(entry.start, days) < today);
  const newlyScored = [];

  await each([...new Set(entries.filter(entry => due(entry).length).map(entry => entry.ticker))], async ticker => {
    const waiting = entries.filter(entry => entry.ticker === ticker && due(entry).length);
    try {
      const bars = NASDAQ_TICKER.test(ticker) ? await closes(ticker, { from: waiting[0].start, now }) : [];
      if (!bars.length) {
        noPrices.push(ticker);
        return;
      }
      const closeOn = new Map(bars.map(bar => [bar.date, bar.close]));
      for (const entry of waiting) {
        for (const days of due(entry)) {
          const to = endDay(entry.start, days);
          const missing = [entry.start, to].find(date => !closeOn.has(date));
          if (missing) {
            problems.push({ analysisRunId: entry.analysisRunId, ticker, reason: `Nasdaq lists no close for ${missing}` });
            continue;
          }
          const movePct = Number(((closeOn.get(to) / closeOn.get(entry.start) - 1) * 100).toFixed(1));
          entry.moves[days] = { to, movePct };
          newlyScored.push({ ticker, label: entry.call ?? 'NO_ACTION', group: entry.group, labeledFrom: entry.start, weeks: days / 7, movePct });
        }
      }
    } catch (error) {
      problems.push({ ticker, reason: error.message });
    }
  });

  const tallies = Object.fromEntries(CHECKPOINTS.map(days => [days, tallyAt(entries, days)]));
  const summary = { labels: entries.length, lines: scoreLines(tallies), afterDays: tallies };
  await writeJsonAtomic(scoresPath(dir), { updatedAt: new Date(now).toISOString(), summary, noPrices: noPrices.sort(), problems, labels: entries });
  return { written: 'state/swing-paper/label-scores.json', summary, newlyScored: newlyScored.length, noPrices, problems };
}
