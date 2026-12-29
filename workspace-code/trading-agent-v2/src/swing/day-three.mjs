import { join } from 'node:path';
import { dateOnly } from './plans.mjs';
import { HARD_FLOOR_PCT, STOP_LOSS_PCT, TAKE_PROFIT_PCT } from './tracker.mjs';

// The day-three chart read (Mathew's call, 2026-12-28). Three closes past the invalidation line
// still sell, on their own (his call later that day). The chart is shown beside that EXIT, and the
// journal keeps score of selling that day against keeping the trade. Nothing here changes an
// action or an order.

/** Scored flags needed before the tally says anything about which choice is better. */
export const ENOUGH_TO_JUDGE = 20;

export const dayThreeDir = (dir, proposalId) => join(dir, 'day-three', proposalId);

/**
 * Whether the chart still backs the trade. TURNED: the daily 9/20 EMA is against it. AGREES: that
 * EMA is with it, and so is every other sign that can be read (weekly 9/20 EMA, daily RSI on the
 * trade's side of 50, the next key level not broken, TA Agent's swing lean). MIXED: anything between.
 * UNKNOWN: too little history for the daily EMA or RSI. `line` says it in one sentence.
 */
export function chartVerdict({ type, chart }) {
  const up = type === 'call';
  const rsi = chart.rsi?.daily?.value;
  if (!chart.daily?.trend || !Number.isFinite(rsi)) {
    return { verdict: 'UNKNOWN', line: "Chart can't be read: too little price history." };
  }
  const daily = chart.daily.trend === 'with';
  const weeklyAgainst = chart.weekly?.trend === 'against';
  const leanAgainst = Boolean(chart.lean) && chart.lean !== (up ? 'bullish' : 'bearish');
  const rsiWith = up ? rsi > 50 : rsi < 50;
  const { kind, level, broken } = chart.key ?? {};
  const verdict = !daily ? 'TURNED' : rsiWith && !weeklyAgainst && !leanAgainst && broken !== true ? 'AGREES' : 'MIXED';
  const signs = [`9 EMA ${up === daily ? 'over' : 'under'} the 20`];
  if (weeklyAgainst) signs.push(`weekly 9 EMA ${up ? 'under' : 'over'} the 20`);
  signs.push(`RSI ${Math.round(rsi)}`);
  if (Number.isFinite(level)) signs.push(`${kind} ${level} ${broken ? 'broken' : 'holding'}`);
  if (leanAgainst) signs.push(`TA Agent leans ${chart.lean}`);
  const says = { AGREES: `Chart still says ${up ? 'up' : 'down'}`, MIXED: 'Chart is mixed', TURNED: `Chart has turned ${up ? 'down' : 'up'}` };
  return { verdict, line: `${says[verdict]}: ${signs.join(', ')}.` };
}

/** One day's record for a trade the three-close rule flagged: the spread's price then, and what the chart said. */
export function dayThreeRecord({ plan, position, chart, pattern, now }) {
  if (!position?.reasons?.includes('THESIS_INVALIDATED')) {
    throw new Error(`No day-three chart read: the exit check doesn't show three closes past the invalidation line for ${plan.ticker}`);
  }
  if (position.pnlPct === null || position.spot === null) {
    throw new Error('Fresh stock and option prices are missing; capture again. The close request to Trading Action still stands');
  }
  return {
    proposalId: plan.id, ticker: plan.ticker, type: plan.type, date: dateOnly(now), checkedAt: new Date(now).toISOString(),
    pnlPct: position.pnlPct, entry: position.entry, mark: position.mark, spot: position.spot, reasons: position.reasons,
    // With another sell reason too, selling was not this rule's choice alone, so it isn't scored.
    counts: position.reasons.length === 1,
    // After a stop review held the trade, only the hard floor is left below it.
    stopPct: position.stopReview?.decision === 'HOLD' ? HARD_FLOOR_PCT : STOP_LOSS_PCT,
    ...chartVerdict({ type: plan.type, chart }), ...(pattern ? { pattern } : {}), chart
  };
}

/**
 * Selling on the flagged day against keeping the trade. Keeping ends at the first daily close at
 * +50% or at the trade's stop, or else at the planned exit date. Without option prices up to that
 * date, the stock's move from the flagged day decides, and `basis` says so.
 */
export function dayThreeOutcome({ record, plan, marks, stockClose, today }) {
  if (!record) return null;
  const base = { date: record.date, verdict: record.verdict, soldReturnPct: record.pnlPct, counts: record.counts };
  if (!record.counts) return { ...base, status: 'NOT_COUNTED', keptReturnPct: null, better: null };
  const kept = marks.filter(mark => mark.date > record.date && mark.date <= plan.exitDate)
    .map(mark => ({ date: mark.date, returnPct: Number(((mark.close / record.entry - 1) * 100).toFixed(2)) }));
  const stopped = kept.find(item => item.returnPct >= TAKE_PROFIT_PCT || item.returnPct <= record.stopPct);
  const last = kept.at(-1);
  // The last option close must be at the exit date, give or take a long weekend.
  const reachedExit = plan.exitDate <= today && last && Date.parse(plan.exitDate) - Date.parse(last.date) <= 4 * 86_400_000;
  const end = stopped ?? (reachedExit ? last : null);
  if (end) {
    return { ...base, status: 'SCORED', basis: 'spread prices', keptReturnPct: end.returnPct, keptUntil: end.date,
      better: end.returnPct > record.pnlPct ? 'keep' : end.returnPct < record.pnlPct ? 'sell' : 'same' };
  }
  if (plan.exitDate <= today && stockClose && stockClose.date > record.date) {
    const move = (stockClose.close - record.spot) * (plan.type === 'call' ? 1 : -1);
    return { ...base, status: 'SCORED', basis: 'stock move only', keptReturnPct: null, keptUntil: stockClose.date,
      better: move > 0 ? 'keep' : move < 0 ? 'sell' : 'same' };
  }
  return { ...base, status: 'WAITING', keptReturnPct: null, better: null };
}

/** The running tally for the weekly journal. `line` is copied to Mathew as is; null before the first flag. */
export function dayThreeTally(outcomes) {
  const counted = outcomes.filter(item => item?.counts);
  const scored = counted.filter(item => item.status === 'SCORED');
  const group = verdicts => {
    const items = scored.filter(item => verdicts.includes(item.verdict));
    return { scored: items.length, sellBetter: items.filter(item => item.better === 'sell').length,
      keepBetter: items.filter(item => item.better === 'keep').length };
  };
  const chartAgreed = group(['AGREES']);
  const chartDidNot = group(['MIXED', 'TURNED']);
  const stockOnly = scored.filter(item => item.basis === 'stock move only').length;
  const waiting = counted.length - scored.length;
  const say = (name, { scored: total, sellBetter, keepBetter }) => (total
    ? ` ${name}: selling was better ${sellBetter} of ${total}, keeping ${keepBetter} of ${total}.` : '');
  const line = counted.length ? `Day-3 flags: ${scored.length} scored, ${waiting} waiting.${say('Chart still agreed', chartAgreed)}${
    say('Chart mixed or turned', chartDidNot)}${stockOnly ? ` ${stockOnly} judged on the stock's move only.` : ''}${
    scored.length < ENOUGH_TO_JUDGE ? ' Too few to judge yet.' : ''}` : null;
  return { flagged: counted.length, waiting, chartAgreed, chartDidNot, stockOnly, line };
}
