import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { dateOnly, underlyingPrice } from './plans.mjs';
import {
  HARD_FLOOR_PCT, STOP_LOSS_PCT, TAKE_PROFIT_PCT, freshOptionQuote, pnlPct, priceReasons, recoveryCheck
} from './tracker.mjs';

const DAY = 86_400_000;
const NEAR_EXPIRATION_DAYS = 7;
const PASS_HORIZON_DAYS = 14;
const ATTEMPT = /^attempt-(.+)-(buy_to_open|sell_to_close)\.json$/;
const SCREEN = /^screen-.+\.json$/;
const PROPOSAL = /^proposal-(.+)\.json$/;
const round = (value, places = 2) => Number.isFinite(value) ? Number(value.toFixed(places)) : null;
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

async function listFiles(dir, pattern) {
  try {
    return (await readdir(dir)).filter(name => pattern.test(name)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function attempts(dir) {
  const result = new Map();
  for (const name of await listFiles(dir, ATTEMPT)) {
    const [, proposalId, side] = name.match(ATTEMPT);
    const record = await readJson(join(dir, name));
    if (!result.has(proposalId)) result.set(proposalId, {});
    result.get(proposalId)[side] = record;
  }
  return result;
}

async function orderFor(broker, attempt) {
  if (attempt?.orderId == null) return null;
  try {
    return await broker.order(attempt.orderId);
  } catch {
    return null;
  }
}

const fillPrice = order => order?.status === 'filled' && Number.isFinite(Number(order.avg_fill_price))
  ? Number(order.avg_fill_price) : null;

export const stopReviewDir = (dir, proposalId) => join(dir, 'stop-reviews', proposalId);

/** The first RED daily health record for a trade, if any. A red check stays a sell. */
async function redHealth(dir, proposalId) {
  for (const name of await listFiles(join(dir, 'health', proposalId), /^\d{4}-\d{2}-\d{2}\.json$/)) {
    const record = await readJson(join(dir, 'health', proposalId, name));
    if (record?.color === 'RED') return record;
  }
  return null;
}

/**
 * Read-only check of every filled entry against its exit rules: the proposal's exit date,
 * invalidation price, and expiration, plus the Tracker's option-price rules (50% take profit,
 * 40% stop with one stop review, -60% hard floor). It never creates tickets or orders.
 */
export async function exitCheck({ dir, broker, now = Date.now() }) {
  const today = dateOnly(now);
  const byProposal = await attempts(dir);
  const open = [];
  for (const [proposalId, sides] of byProposal) {
    const entry = await orderFor(broker, sides.buy_to_open);
    if (entry?.status !== 'filled') continue;
    const exit = await orderFor(broker, sides.sell_to_close);
    if (exit?.status === 'filled') continue;
    const plan = await readJson(join(dir, `proposal-${proposalId}.json`));
    if (!plan) continue;
    const review = await readJson(join(stopReviewDir(dir, proposalId), 'decision.json'));
    const health = await redHealth(dir, proposalId);
    open.push({ plan, entryFill: fillPrice(entry), exit, exitAttempt: sides.sell_to_close, review, health });
  }
  if (!open.length) return { checkedAt: new Date(now).toISOString(), positions: [] };

  const symbols = new Set(open.flatMap(item => [item.plan.ticker, item.plan.contract]));
  const [positions, quotes] = await Promise.all([broker.positions(), broker.quotes([...symbols].join(','))]);
  return {
    checkedAt: new Date(now).toISOString(),
    rules: { takeProfitPct: TAKE_PROFIT_PCT, stopLossPct: STOP_LOSS_PCT, hardFloorPct: HARD_FLOOR_PCT },
    positions: open.map(({ plan, entryFill, exit, exitAttempt, review, health }) => {
      const held = positions.some(position => position.symbol === plan.contract && Number(position.quantity) >= 1);
      const spot = underlyingPrice(quotes.find(quote => quote.symbol === plan.ticker), now);
      const option = freshOptionQuote(quotes.find(quote => quote.symbol === plan.contract), now);
      const pct = pnlPct(entryFill, option?.bid);
      const reasons = [];
      if (plan.exitDate <= today) reasons.push('EXIT_DATE_REACHED');
      if (spot !== null && (plan.type === 'call' ? spot <= plan.invalidation : spot >= plan.invalidation)) {
        reasons.push('THESIS_INVALIDATED');
      }
      if (daysBetween(today, plan.expiration) <= NEAR_EXPIRATION_DAYS) reasons.push('NEAR_EXPIRATION');
      reasons.push(...priceReasons(pct, { held: review?.decision === 'HOLD' }));
      if (review?.decision === 'SELL' && !reasons.includes('STOP_LOSS')) reasons.push('STOP_REVIEW_SELL');
      if (health) reasons.push('HEALTH_RED');

      const pendingClose = exitAttempt && exit?.status !== 'filled';
      // A stop with nothing else wrong gets one review; every other reason closes the trade.
      const stopOnly = reasons.length === 1 && reasons[0] === 'STOP_LOSS';
      const action = !held ? 'RECONCILE'
        : pendingClose ? 'CLOSE_PENDING'
          : stopOnly && !review ? 'STOP_REVIEW'
            : reasons.length ? 'CLOSE' : 'HOLD';
      const robinhood = broker.venue === 'robinhood';
      const notes = [];
      if (spot === null) notes.push('Fresh stock quote unavailable; invalidation not checked');
      if (pct === null) {
        notes.push(entryFill === null ? 'Entry fill price unknown; stop and take profit not checked'
          : 'Fresh option quote unavailable; stop and take profit not checked');
      }
      if (review?.decision === 'HOLD') notes.push(`Stop held once on ${review.decidedAt.slice(0, 10)}; the ${HARD_FLOOR_PCT}% floor still applies`);
      return {
        proposalId: plan.id, ticker: plan.ticker, contract: plan.contract, type: plan.type,
        exitDate: plan.exitDate, invalidation: plan.invalidation, expiration: plan.expiration,
        spot, entry: entryFill, bid: option?.bid ?? null, optionAsOf: option?.asOf ?? null, pnlPct: pct,
        stopReview: review ? { decision: review.decision, decidedAt: review.decidedAt } : null,
        healthRed: health ? { date: health.date, reasons: health.red } : null,
        quoteNote: notes.length ? notes.join('. ') : undefined,
        action, reasons,
        recovery: action === 'STOP_REVIEW' && option && spot !== null
          ? recoveryCheck({ plan, entry: entryFill, spot, mid: option.mid, today }) : undefined,
        next: action === 'CLOSE'
          ? `npm run swing -- ${robinhood ? `ticket ${plan.id} close --snapshot <file>` : `paper-preview ${plan.id} close`}`
          : action === 'STOP_REVIEW'
            ? `npm run swing -- stop-request ${plan.id}, then the Jev and chart checks, then stop-review ${plan.id} --snapshot <file>`
            : action === 'CLOSE_PENDING'
              ? `Check the close ticket with ${robinhood ? 'order-status' : 'paper-status'} before any new close ${robinhood ? 'ticket' : 'preview'}`
              : action === 'RECONCILE'
                ? (robinhood
                  ? 'Filled entry but no matching Robinhood position in the snapshot; check the Agentic account'
                  : 'Filled entry but no matching paper position; check the Tradier sandbox account')
                : null
      };
    })
  };
}

function closeOnOrBefore(bars, date) {
  let found = null;
  for (const bar of bars) {
    if (bar.date <= date && Number.isFinite(bar.close)) found = bar;
  }
  return found;
}

async function safeHistory(broker, symbol, start) {
  try {
    return [...await broker.history(symbol, start)].sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

/** Stock move from the close on `from` to the close on `to` (or the latest close if `to` has not arrived). */
async function stockMove(broker, ticker, from, to, today) {
  const bars = await safeHistory(broker, ticker, dateOnly(Date.parse(`${from}T00:00:00Z`) - 7 * DAY));
  const start = closeOnOrBefore(bars, from);
  const end = closeOnOrBefore(bars, to <= today ? to : today);
  if (!start || !end || end.date <= start.date) return null;
  return { from: start.date, to: end.date, startClose: start.close, endClose: end.close,
    changePct: round((end.close / start.close - 1) * 100), complete: to <= today };
}

const agrees = (direction, changePct) => changePct === null || changePct === undefined || direction === null ? null
  : direction === 'call' ? changePct > 0 : changePct < 0;

async function proposalEntry({ dir, broker, plan, sides, today }) {
  const [entryOrder, exitOrder] = await Promise.all([
    orderFor(broker, sides?.buy_to_open), orderFor(broker, sides?.sell_to_close)
  ]);
  const entryFill = fillPrice(entryOrder);
  const exitFill = fillPrice(exitOrder);
  const proposedOn = plan.createdAt.slice(0, 10);
  const stock = await stockMove(broker, plan.ticker, proposedOn, plan.exitDate, today);

  let option = null;
  if (entryFill !== null && exitFill !== null) {
    option = { basis: 'paper fills', entry: entryFill, exit: exitFill };
  } else {
    // Hypothetical or open position: mark the contract at its close on the planned exit date (or latest).
    const bars = await safeHistory(broker, plan.contract, proposedOn);
    const mark = closeOnOrBefore(bars, plan.exitDate <= today ? plan.exitDate : today);
    if (mark) {
      option = { basis: entryFill !== null ? 'open paper position, marked at close' : 'not traded, hypothetical at planned limit',
        entry: entryFill ?? plan.plannedLimit, exit: mark.close, markDate: mark.date };
    }
  }
  if (option) {
    option.pnlPerContract = round((option.exit - option.entry) * 100);
    option.returnPct = round((option.exit / option.entry - 1) * 100);
  }
  return {
    kind: 'proposal', proposalId: plan.id, ticker: plan.ticker, type: plan.type, contract: plan.contract,
    analysisRunId: plan.analysisRunId, researchRunId: plan.researchRunId, proposedOn,
    exitDate: plan.exitDate, invalidation: plan.invalidation, plannedLimit: plan.plannedLimit,
    traded: entryFill !== null, entryStatus: entryOrder?.status ?? (sides?.buy_to_open ? 'UNKNOWN' : 'NOT_SUBMITTED'),
    exitStatus: exitOrder?.status ?? (sides?.sell_to_close ? 'UNKNOWN' : 'NOT_SUBMITTED'),
    status: plan.exitDate <= today ? 'SCORED' : 'OPEN',
    stock, thesisHeld: agrees(plan.type, stock?.changePct), option,
    stopReview: await stopReviewOutcome(dir, plan.id, option, entryFill !== null && exitFill !== null),
    earlyExit: await earlyExitOutcome({ dir, broker, plan, option, closed: entryFill !== null && exitFill !== null, today })
  };
}

/**
 * The Tracker's stop-review decision for this trade, and whether holding helped: a HOLD helped
 * when the trade, once closed, ended better than the loss it had at the review.
 */
async function stopReviewOutcome(dir, proposalId, option, closed) {
  const review = await readJson(join(stopReviewDir(dir, proposalId), 'decision.json'));
  if (!review) return null;
  const finalPct = closed && option ? option.returnPct : null;
  return {
    decision: review.decision, decidedAt: review.decidedAt, pnlPctAtReview: review.pnlPct, finalPct,
    holdHelped: review.decision === 'HOLD' && finalPct !== null ? finalPct > review.pnlPct : null
  };
}

/**
 * For a trade the daily health check sold early: what the option was worth at its planned
 * exit date, and whether selling early beat holding. Scored once the exit date has passed.
 */
async function earlyExitOutcome({ dir, broker, plan, option, closed, today }) {
  const red = await redHealth(dir, plan.id);
  if (!red) return null;
  const base = { date: red.date, reasons: red.red, soldReturnPct: closed && option ? option.returnPct : null };
  if (!closed || !option || plan.exitDate > today) return { ...base, heldReturnPct: null, earlyExitHelped: null };
  const mark = closeOnOrBefore(await safeHistory(broker, plan.contract, red.date), plan.exitDate);
  const heldReturnPct = mark ? round((mark.close / option.entry - 1) * 100) : null;
  return { ...base, heldReturnPct, heldMarkDate: mark?.date ?? null,
    earlyExitHelped: heldReturnPct === null ? null : option.returnPct > heldReturnPct };
}

async function screenEntry({ broker, screen, createdAt, proposed, today }) {
  const screenedOn = createdAt.slice(0, 10);
  const horizon = dateOnly(Date.parse(`${screenedOn}T00:00:00Z`) + PASS_HORIZON_DAYS * DAY);
  const direction = screen.type ?? null;
  const stock = await stockMove(broker, screen.ticker, screenedOn, horizon, today);
  return {
    kind: 'screen', ticker: screen.ticker, analysisRunId: screen.analysisRunId, researchRunId: screen.researchRunId,
    screenedOn, status: screen.status, reason: screen.reason ?? null, direction,
    proposed, horizon, scoreStatus: horizon <= today ? 'SCORED' : 'OPEN',
    stock, directionHeld: agrees(direction, stock?.changePct)
  };
}

function summarize(entries) {
  const rate = items => {
    const known = items.filter(item => item !== null);
    return known.length ? { agreed: known.filter(Boolean).length, of: known.length,
      pct: round(known.filter(Boolean).length / known.length * 100, 1) } : null;
  };
  const proposals = entries.filter(entry => entry.kind === 'proposal');
  const scored = proposals.filter(entry => entry.status === 'SCORED');
  const withOption = scored.filter(entry => entry.option);
  const screens = entries.filter(entry => entry.kind === 'screen' && entry.scoreStatus === 'SCORED');
  return {
    proposals: proposals.length,
    scoredProposals: scored.length,
    tradedProposals: proposals.filter(entry => entry.traded).length,
    proposalThesisHeld: rate(scored.map(entry => entry.thesisHeld)),
    optionWins: rate(withOption.map(entry => entry.option.pnlPerContract > 0)),
    averageOptionReturnPct: withOption.length
      ? round(withOption.reduce((sum, entry) => sum + entry.option.returnPct, 0) / withOption.length, 1) : null,
    stopReviews: {
      holds: proposals.filter(entry => entry.stopReview?.decision === 'HOLD').length,
      sells: proposals.filter(entry => entry.stopReview?.decision === 'SELL').length,
      holdHelped: rate(proposals.filter(entry => entry.stopReview?.decision === 'HOLD').map(entry => entry.stopReview.holdHelped))
    },
    earlyExits: {
      count: proposals.filter(entry => entry.earlyExit).length,
      helped: rate(proposals.filter(entry => entry.earlyExit).map(entry => entry.earlyExit.earlyExitHelped))
    },
    screens: entries.filter(entry => entry.kind === 'screen').length,
    passedScreensDirectionHeld: rate(screens.filter(entry => entry.status === 'PASS').map(entry => entry.directionHeld)),
    note: 'Results come from recorded fills, snapshot marks, or hypothetical fills at the planned limit, before fees. Small samples are not evidence of an edge.'
  };
}

/** Builds the outcome journal from saved screens, proposals, and paper attempts. Read-only toward the broker. */
export async function buildJournal({ dir, broker, now = Date.now() }) {
  const today = dateOnly(now);
  const byProposal = await attempts(dir);
  const entries = [];
  const proposedKeys = new Set();
  for (const name of await listFiles(dir, PROPOSAL)) {
    const plan = await readJson(join(dir, name));
    if (!plan?.id) continue;
    proposedKeys.add(`${plan.analysisRunId}:${plan.ticker}`);
    entries.push(await proposalEntry({ dir, broker, plan, sides: byProposal.get(plan.id), today }));
  }
  for (const name of await listFiles(dir, SCREEN)) {
    const screen = await readJson(join(dir, name));
    if (!screen?.ticker) continue;
    const createdAt = screen.createdAt ?? (await stat(join(dir, name))).mtime.toISOString();
    entries.push(await screenEntry({ broker, screen, createdAt, today,
      proposed: proposedKeys.has(`${screen.analysisRunId}:${screen.ticker}`) }));
  }
  entries.sort((a, b) => (a.proposedOn ?? a.screenedOn).localeCompare(b.proposedOn ?? b.screenedOn));
  return { builtAt: new Date(now).toISOString(), summary: summarize(entries), entries };
}
