import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { dayThreeDir, dayThreeOutcome, dayThreeTally } from './day-three.mjs';
import { NEAR_EXPIRATION_DAYS, dateOnly, isSpreadPlan, legContracts, underlyingPrice } from './plans.mjs';
import { checkSlot, easternDate, lastCloseBefore, marketOpenAt, sessionBefore } from './robinhood-raw.mjs';
import { endedUnfilled, entryFor, heldQuantity } from './tickets.mjs';
import {
  HARD_FLOOR_PCT, STOP_LOSS_PCT, TAKE_PROFIT_PCT, TAKE_PROFIT_REVIEW_DAYS, freshSpreadQuote, pnlPct, priceReasons, recoveryCheck
} from './tracker.mjs';

const DAY = 86_400_000;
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

const TAKE_PROFIT_SLOT = /^\d{4}-\d{2}-\d{2}-(open|close)$/;
/** Each check (an Eastern date plus `open` or `close`) gets its own take-profit review folder. */
export const takeProfitDir = (dir, proposalId, slot) => join(dir, 'take-profit', proposalId, slot);

/** Every take-profit decision saved for a trade, oldest first, each with the check it was made in. */
async function takeProfitDecisions(dir, proposalId) {
  // Within a day, "open" comes before "close" even though it sorts after it.
  const order = slot => slot.replace(/open$/, '1').replace(/close$/, '2');
  const slots = (await listFiles(join(dir, 'take-profit', proposalId), TAKE_PROFIT_SLOT))
    .sort((a, b) => order(a).localeCompare(order(b)));
  const saved = await Promise.all(slots.map(async slot => ({ slot, ...await readJson(join(takeProfitDir(dir, proposalId, slot), 'decision.json')) })));
  return saved.filter(item => item.decision);
}

/** The first RED daily health record for a trade, if any. A red check stays a sell. */
async function redHealth(dir, proposalId) {
  for (const name of await listFiles(join(dir, 'health', proposalId), /^\d{4}-\d{2}-\d{2}\.json$/)) {
    const record = await readJson(join(dir, 'health', proposalId, name));
    if (record?.color === 'RED') return record;
  }
  return null;
}

const contractsOf = plan => ({ long: plan.legs.long.contract, short: plan.legs.short.contract });

/** Market days in a row the stock must finish past the invalidation line before the trade sells. */
export const INVALIDATION_CLOSES = 3;

/**
 * Counts the market days in a row, back from the latest, that the stock finished past a line
 * (`past` says whether a price is). Finished sessions use their daily close from the price
 * history. While the market is open, today's price stands in for today's close, because the daily
 * check runs near 3:00 PM so a sale can go in before 4:00 PM. One day back on the right side of
 * the line restarts the count. A missing close stops the count, with a note, so the line is never
 * crossed on a guess. Days before `from` (YYYY-MM-DD, the day the trade was entered) never count.
 */
export function closesPastLine({ past, name, needed, bars, spot, now, from }) {
  const lastClose = lastCloseBefore(now);
  const closes = new Map(bars.filter(bar => bar.date <= lastClose && Number.isFinite(bar.close))
    .map(bar => [bar.date, bar.close]));
  const days = [];
  const notes = [];
  let closesPast = 0;
  let restarted = false;
  const count = (date, price, source) => {
    const isPast = past(price);
    days.push({ date, price, from: source, past: isPast });
    if (isPast) closesPast += 1;
    else restarted = true;
  };
  if (marketOpenAt(now)) {
    if (spot === null) notes.push(`Today isn't counted toward the ${name}, only finished closes`);
    else count(easternDate(now), spot, 'price now');
  }
  for (let date = lastClose; !restarted && closesPast < needed && date >= from; date = sessionBefore(date)) {
    const close = closes.get(date);
    if (close === undefined) {
      notes.push(`No daily close for ${date} in the price history, so closes past the ${name} were counted only after it; capture get_equity_historicals again`);
      break;
    }
    count(date, close, 'close');
  }
  return { closesPast, needed, crossed: closesPast >= needed, days, notes };
}

/**
 * Closes in a row past the proposal's invalidation line: at or below it for a bull call spread,
 * at or above it for a bear put spread. Only days since the trade was entered count: a stock that
 * jumped on news may have closed past the line just before.
 */
export function invalidationLine({ plan, bars, enteredAt, spot, now }) {
  const past = price => (plan.type === 'call' ? price <= plan.invalidation : price >= plan.invalidation);
  return { price: plan.invalidation,
    ...closesPastLine({ past, name: 'invalidation line', needed: INVALIDATION_CLOSES, bars, spot, now,
      from: easternDate(Date.parse(enteredAt)) }) };
}

/** Contracts held in the snapshot, so each recorded trade can be matched to its two legs. */
function heldLegs(positions) {
  const left = new Map();
  for (const { symbol, quantity } of positions) left.set(symbol, (left.get(symbol) ?? 0) + Number(quantity));
  return {
    /** True when either leg of the plan is held; those legs then no longer count for another trade. */
    take(plan) {
      const legs = [[plan.legs.long.contract, 1], [plan.legs.short.contract, -1]]
        .filter(([contract, sign]) => (left.get(contract) ?? 0) * sign > 0);
      for (const [contract, sign] of legs) left.set(contract, left.get(contract) - sign);
      return legs.length > 0;
    },
    rest: () => [...left].filter(([, quantity]) => quantity !== 0).map(([contract, quantity]) => ({ contract, quantity }))
  };
}

/** Stops the check when the capture can't show what is held: an empty answer must never look like "no open trades". */
function requireAccountReplies(broker) {
  for (const tool of ['get_option_positions', 'get_option_orders']) {
    if (broker.replies && !broker.replies.includes(tool)) {
      throw new Error(`BLOCKED: the capture has no ${tool} reply, so open trades can't be checked. Capture again`);
    }
  }
  if (broker.morePages?.includes('get_option_positions')) {
    throw new Error('BLOCKED: Robinhood has more pages of get_option_positions than the capture saved, so an open trade could be missed. Save every page and build the snapshot again');
  }
}

/**
 * Read-only check of every filled spread against its exit rules: the proposal's exit date,
 * invalidation line (three closes past it since the entry day), and expiration, plus the
 * Tracker's price rules on the spread's mark (50% take profit, 40% stop with one stop review,
 * -60% hard floor). At +50% with TAKE_PROFIT_REVIEW_DAYS or more to the exit date and nothing else
 * wrong, a trade gets a take-profit review at each check: HOLD keeps it until the next check, SELL
 * sells it that day even if it slips under +50% first. A spread missing one leg (early assignment
 * or a manual close) is flagged for Mathew. A trade whose legs are held but whose entry order is
 * missing from the snapshot stays in the result, with its entry price unknown; `untracked` lists
 * held contracts that no recorded trade explains. It never creates tickets or orders.
 */
export async function exitCheck({ dir, broker, now = Date.now() }) {
  requireAccountReplies(broker);
  const today = dateOnly(now);
  const positions = await broker.positions();
  const held = heldLegs(positions);
  const found = [];
  const missing = [];
  for (const [proposalId, sides] of await attempts(dir)) {
    const entry = await orderFor(broker, sides.buy_to_open);
    if (entry && entry.status !== 'filled') continue;
    if (!entry && sides.buy_to_open?.orderId == null) continue;
    const exit = await orderFor(broker, sides.sell_to_close);
    if (exit?.status === 'filled') continue;
    const plan = await readJson(join(dir, `proposal-${proposalId}.json`));
    if (!isSpreadPlan(plan)) continue;
    (entry ? found : missing).push({ proposalId, sides, entry, exit, plan });
  }
  for (const item of found) item.held = held.take(item.plan);
  // An entry order the snapshot doesn't show is an old, finished trade unless its legs are still held.
  const kept = [...found, ...missing.filter(item => { item.held = held.take(item.plan); return item.held; })];
  const orderMissing = kept.find(item => item.held && (!item.entry || (item.sides.sell_to_close && !item.exit)));
  if (orderMissing && broker.morePages?.includes('get_option_orders')) {
    throw new Error(`BLOCKED: the ${orderMissing.plan.ticker} trade's order is not in the capture and Robinhood has more pages of get_option_orders. Save every page and build the snapshot again`);
  }
  const rest = held.rest();
  const untracked = rest.length ? { untracked: rest } : {};

  const open = [];
  for (const { proposalId, sides, entry, exit, plan } of kept) {
    const review = await readJson(join(stopReviewDir(dir, proposalId), 'decision.json'));
    const health = await redHealth(dir, proposalId);
    const profitReviews = await takeProfitDecisions(dir, proposalId);
    const { enteredAt } = await entryFor(dir, plan);
    open.push({ plan, enteredAt, entryFound: Boolean(entry), entryFill: fillPrice(entry), exit, exitAttempt: sides.sell_to_close, review, health, profitReviews });
  }
  if (!open.length) return { checkedAt: new Date(now).toISOString(), positions: [], ...untracked };

  const symbols = new Set(open.flatMap(item => [item.plan.ticker, ...legContracts(item.plan)]));
  const quotes = await broker.quotes([...symbols].join(','));
  const historyStart = dateOnly(now - 14 * DAY);
  const tickers = [...new Set(open.map(item => item.plan.ticker))];
  const histories = new Map(await Promise.all(tickers.map(async ticker =>
    [ticker, await safeHistory(broker, ticker, historyStart)])));
  return {
    checkedAt: new Date(now).toISOString(),
    rules: { takeProfitPct: TAKE_PROFIT_PCT, stopLossPct: STOP_LOSS_PCT, hardFloorPct: HARD_FLOOR_PCT,
      takeProfitReviewDays: TAKE_PROFIT_REVIEW_DAYS,
      measuredOn: 'the spread mark (midpoint of its net bid and ask) against the net entry fill' },
    positions: open.map(({ plan, enteredAt, entryFound, entryFill, exit, exitAttempt, review, health, profitReviews }) => {
      const contracts = contractsOf(plan);
      const longHeld = heldQuantity(positions, contracts.long) >= 1;
      const shortHeld = heldQuantity(positions, contracts.short) <= -1;
      const spot = underlyingPrice(quotes.find(quote => quote.symbol === plan.ticker), now);
      const value = freshSpreadQuote(quotes, plan, now);
      const pct = pnlPct(entryFill, value?.mid);
      const line = invalidationLine({ plan, bars: histories.get(plan.ticker), enteredAt, spot, now });
      const reasons = [];
      if (plan.exitDate <= today) reasons.push('EXIT_DATE_REACHED');
      if (line.crossed) reasons.push('THESIS_INVALIDATED');
      if (daysBetween(today, plan.expiration) <= NEAR_EXPIRATION_DAYS) reasons.push('NEAR_EXPIRATION');
      reasons.push(...priceReasons(pct, { held: review?.decision === 'HOLD' }));
      if (review?.decision === 'SELL' && !reasons.includes('STOP_LOSS')) reasons.push('STOP_REVIEW_SELL');
      if (health) reasons.push('HEALTH_RED');
      // A take-profit review that said sell stands for the rest of that day.
      const soldToday = profitReviews.some(item => item.decision === 'SELL' && item.slot.startsWith(easternDate(now)));
      if (soldToday && !reasons.includes('TAKE_PROFIT')) reasons.push('TAKE_PROFIT_REVIEW_SELL');
      // Past +50% with a lot of time left and nothing else wrong, the review decides, once a check.
      const canReview = reasons.length === 1 && reasons[0] === 'TAKE_PROFIT' && !soldToday &&
        daysBetween(today, plan.exitDate) >= TAKE_PROFIT_REVIEW_DAYS;
      const profitHold = canReview ? profitReviews.find(item => item.slot === checkSlot(now) && item.decision === 'HOLD') : undefined;
      if (profitHold) reasons.length = 0;

      // A close that ended unfilled (cancelled, expired, rejected) no longer blocks a new close.
      const lastCloseUnfilled = Boolean(exitAttempt) && endedUnfilled(exit);
      const pendingClose = Boolean(exitAttempt) && !lastCloseUnfilled;
      // A stop with nothing else wrong gets one review; every other reason closes the trade.
      const stopOnly = reasons.length === 1 && reasons[0] === 'STOP_LOSS';
      const action = !longHeld && !shortHeld ? 'RECONCILE'
        : longHeld !== shortHeld ? 'LEG_MISSING'
          : pendingClose ? 'CLOSE_PENDING'
            : stopOnly && !review ? 'STOP_REVIEW'
              : canReview && !profitHold ? 'TAKE_PROFIT_REVIEW'
                : reasons.length ? 'CLOSE' : 'HOLD';
      const notes = [];
      if (spot === null) notes.push('Fresh stock quote unavailable');
      notes.push(...line.notes);
      if (pct === null) {
        notes.push(!entryFound ? 'The entry order is not in the snapshot, so its price is unknown; stop and take profit not checked'
          : entryFill === null ? 'Entry fill price unknown; stop and take profit not checked'
          : 'Fresh quotes for both legs unavailable; stop and take profit not checked');
      }
      if (review?.decision === 'HOLD') notes.push(`Stop held once on ${review.decidedAt.slice(0, 10)}; the ${HARD_FLOOR_PCT}% floor still applies`);
      if (profitHold) notes.push(`Take-profit review held it past +${TAKE_PROFIT_PCT}% at this check; the next check reviews it again`);
      if (lastCloseUnfilled) notes.push(`The last close order ${exitAttempt.orderId} ended ${exit.status} with nothing filled`);
      return {
        proposalId: plan.id, ticker: plan.ticker, strategy: plan.strategy, contracts, type: plan.type,
        exitDate: plan.exitDate, invalidation: plan.invalidation, expiration: plan.expiration,
        invalidationLine: { price: line.price, closesPast: line.closesPast, needed: line.needed, days: line.days },
        spot, entry: entryFill, mark: value ? round(value.mid, 3) : null, bid: value?.bid ?? null,
        quoteAsOf: value?.asOf ?? null, pnlPct: pct,
        legsHeld: { long: heldQuantity(positions, contracts.long), short: heldQuantity(positions, contracts.short) },
        stopReview: review ? { decision: review.decision, decidedAt: review.decidedAt } : null,
        takeProfitReviews: profitReviews.map(item => ({ check: item.slot, decision: item.decision, pnlPct: item.pnlPct })),
        healthRed: health ? { date: health.date, reasons: health.red } : null,
        quoteNote: notes.length ? notes.join('. ') : undefined,
        action, reasons,
        recovery: action === 'STOP_REVIEW' && value && spot !== null
          ? recoveryCheck({ plan, entry: entryFill, spot, mids: { long: value.long.mid, short: value.short.mid }, today })
          : undefined,
        next: action === 'CLOSE'
          ? `npm run swing -- ticket ${plan.id} close --snapshot <file>`
          : action === 'STOP_REVIEW'
            ? `npm run swing -- stop-request ${plan.id}, then the Jev and chart checks, then stop-review ${plan.id} --snapshot <file>`
            : action === 'TAKE_PROFIT_REVIEW'
              ? `TA Agent saves a chart read with --for take-profit:${plan.id}, then npm run swing -- profit-request ${plan.id}, then Jev Label, then profit-review ${plan.id} --snapshot <file>`
              : action === 'CLOSE_PENDING'
                ? 'Check the close ticket with order-status before any new close ticket'
                : action === 'LEG_MISSING'
                  ? 'One leg of the spread is missing from the Agentic account (early assignment or a manual close). Tell Mathew now. Never close the other leg on your own'
                  : action === 'RECONCILE'
                    ? 'Filled entry but neither leg is in the snapshot; check the Agentic account'
                    : null
      };
    }),
    ...untracked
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

/** The spread's closing value on each day from `from` to `date` that has a close for both legs: long close minus short close. */
async function spreadMarks(broker, plan, from, date) {
  const [longBars, shortBars] = await Promise.all(legContracts(plan).map(contract => safeHistory(broker, contract, from)));
  const shortByDate = new Map(shortBars.filter(bar => Number.isFinite(bar.close)).map(bar => [bar.date, bar.close]));
  return longBars.filter(bar => bar.date <= date && Number.isFinite(bar.close) && shortByDate.has(bar.date))
    .map(bar => ({ date: bar.date, close: round(bar.close - shortByDate.get(bar.date), 4) }));
}

/** The latest of those closing values, or null. */
const spreadMark = async (...args) => (await spreadMarks(...args)).at(-1) ?? null;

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

  let spread = null;
  if (entryFill !== null && exitFill !== null) {
    spread = { basis: 'fills', entry: entryFill, exit: exitFill };
  } else {
    // Hypothetical or open position: mark the spread at its close on the planned exit date (or latest).
    const mark = await spreadMark(broker, plan, proposedOn, plan.exitDate <= today ? plan.exitDate : today);
    if (mark) {
      spread = { basis: entryFill !== null ? 'open position, marked at close' : 'not traded, hypothetical at planned limit',
        entry: entryFill ?? plan.plannedLimit, exit: mark.close, markDate: mark.date };
    }
  }
  if (spread) {
    spread.pnlPerSpread = round((spread.exit - spread.entry) * 100);
    spread.returnPct = round((spread.exit / spread.entry - 1) * 100);
  }
  return {
    kind: 'proposal', proposalId: plan.id, ticker: plan.ticker, type: plan.type, strategy: plan.strategy,
    contracts: contractsOf(plan),
    analysisRunId: plan.analysisRunId, researchRunId: plan.researchRunId, proposedOn,
    exitDate: plan.exitDate, invalidation: plan.invalidation, plannedLimit: plan.plannedLimit,
    traded: entryFill !== null, entryStatus: entryOrder?.status ?? (sides?.buy_to_open ? 'UNKNOWN' : 'NOT_SUBMITTED'),
    exitStatus: exitOrder?.status ?? (sides?.sell_to_close ? 'UNKNOWN' : 'NOT_SUBMITTED'),
    status: plan.exitDate <= today ? 'SCORED' : 'OPEN',
    stock, thesisHeld: agrees(plan.type, stock?.changePct), spread,
    stopReview: await stopReviewOutcome(dir, plan.id, spread, entryFill !== null && exitFill !== null),
    takeProfitReview: await takeProfitOutcome(dir, plan.id, spread, entryFill !== null && exitFill !== null),
    earlyExit: await earlyExitOutcome({ dir, broker, plan, spread, closed: entryFill !== null && exitFill !== null, today }),
    dayThree: await dayThreeResult({ dir, broker, plan, today })
  };
}

/** The first day the three-close rule flagged this trade, scored: selling that day against keeping it. */
async function dayThreeResult({ dir, broker, plan, today }) {
  const folder = dayThreeDir(dir, plan.id);
  const [first] = await listFiles(folder, /^\d{4}-\d{2}-\d{2}\.json$/);
  if (!first) return null;
  const record = await readJson(join(folder, first));
  const [marks, stock] = await Promise.all([
    spreadMarks(broker, plan, record.date, plan.exitDate), safeHistory(broker, plan.ticker, record.date)]);
  return dayThreeOutcome({ record, plan, marks, stockClose: closeOnOrBefore(stock, plan.exitDate), today });
}

/**
 * The Tracker's stop-review decision for this trade, and whether holding helped: a HOLD helped
 * when the trade, once closed, ended better than the loss it had at the review.
 */
async function stopReviewOutcome(dir, proposalId, spread, closed) {
  const review = await readJson(join(stopReviewDir(dir, proposalId), 'decision.json'));
  if (!review) return null;
  const finalPct = closed && spread ? spread.returnPct : null;
  return {
    decision: review.decision, decidedAt: review.decidedAt, pnlPctAtReview: review.pnlPct, finalPct,
    holdHelped: review.decision === 'HOLD' && finalPct !== null ? finalPct > review.pnlPct : null
  };
}

/**
 * The take-profit reviews for this trade, and whether holding past +50% helped: it did when the
 * trade, once closed, ended better than the gain it had at the first hold.
 */
async function takeProfitOutcome(dir, proposalId, spread, closed) {
  const reviews = await takeProfitDecisions(dir, proposalId);
  if (!reviews.length) return null;
  const firstHold = reviews.find(item => item.decision === 'HOLD');
  const finalPct = closed && spread ? spread.returnPct : null;
  return {
    reviews: reviews.length, held: Boolean(firstHold), pnlPctAtFirstHold: firstHold?.pnlPct ?? null, finalPct,
    holdHelped: firstHold && finalPct !== null ? finalPct > firstHold.pnlPct : null
  };
}

/**
 * For a trade the daily health check sold early: what the spread was worth at its planned exit
 * date, and whether selling early beat holding. Scored once the exit date has passed.
 */
async function earlyExitOutcome({ dir, broker, plan, spread, closed, today }) {
  const red = await redHealth(dir, plan.id);
  if (!red) return null;
  const base = { date: red.date, reasons: red.red, soldReturnPct: closed && spread ? spread.returnPct : null };
  if (!closed || !spread || plan.exitDate > today) return { ...base, heldReturnPct: null, earlyExitHelped: null };
  const mark = await spreadMark(broker, plan, red.date, plan.exitDate);
  const heldReturnPct = mark ? round((mark.close / spread.entry - 1) * 100) : null;
  return { ...base, heldReturnPct, heldMarkDate: mark?.date ?? null,
    earlyExitHelped: heldReturnPct === null ? null : spread.returnPct > heldReturnPct };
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

function summarize(entries, legacy) {
  const rate = items => {
    const known = items.filter(item => item !== null);
    return known.length ? { agreed: known.filter(Boolean).length, of: known.length,
      pct: round(known.filter(Boolean).length / known.length * 100, 1) } : null;
  };
  const proposals = entries.filter(entry => entry.kind === 'proposal');
  const scored = proposals.filter(entry => entry.status === 'SCORED');
  const withSpread = scored.filter(entry => entry.spread);
  const screens = entries.filter(entry => entry.kind === 'screen' && entry.scoreStatus === 'SCORED');
  return {
    proposals: proposals.length,
    scoredProposals: scored.length,
    tradedProposals: proposals.filter(entry => entry.traded).length,
    proposalThesisHeld: rate(scored.map(entry => entry.thesisHeld)),
    spreadWins: rate(withSpread.map(entry => entry.spread.pnlPerSpread > 0)),
    averageSpreadReturnPct: withSpread.length
      ? round(withSpread.reduce((sum, entry) => sum + entry.spread.returnPct, 0) / withSpread.length, 1) : null,
    stopReviews: {
      holds: proposals.filter(entry => entry.stopReview?.decision === 'HOLD').length,
      sells: proposals.filter(entry => entry.stopReview?.decision === 'SELL').length,
      holdHelped: rate(proposals.filter(entry => entry.stopReview?.decision === 'HOLD').map(entry => entry.stopReview.holdHelped))
    },
    takeProfitReviews: {
      held: proposals.filter(entry => entry.takeProfitReview?.held).length,
      soldAtOnce: proposals.filter(entry => entry.takeProfitReview && !entry.takeProfitReview.held).length,
      holdHelped: rate(proposals.filter(entry => entry.takeProfitReview?.held).map(entry => entry.takeProfitReview.holdHelped))
    },
    earlyExits: {
      count: proposals.filter(entry => entry.earlyExit).length,
      helped: rate(proposals.filter(entry => entry.earlyExit).map(entry => entry.earlyExit.earlyExitHelped))
    },
    dayThree: dayThreeTally(proposals.map(entry => entry.dayThree)),
    screens: entries.filter(entry => entry.kind === 'screen').length,
    passedScreensDirectionHeld: rate(screens.filter(entry => entry.status === 'PASS').map(entry => entry.directionHeld)),
    ...(legacy ? { singleOptionProposalsSkipped: legacy } : {}),
    note: 'Results come from recorded fills, snapshot marks, or hypothetical fills at the planned limit, before fees. Small samples are not evidence of an edge.'
  };
}

/** Builds the outcome journal from saved screens, proposals, and order attempts. Read-only toward the broker. */
export async function buildJournal({ dir, broker, now = Date.now() }) {
  const today = dateOnly(now);
  const byProposal = await attempts(dir);
  const entries = [];
  const proposedKeys = new Set();
  let legacy = 0;
  for (const name of await listFiles(dir, PROPOSAL)) {
    const plan = await readJson(join(dir, name));
    if (!plan?.id) continue;
    proposedKeys.add(`${plan.analysisRunId}:${plan.ticker}`);
    // Single-option proposals from before spreads were never traded; they are counted, not scored.
    if (!isSpreadPlan(plan)) {
      legacy += 1;
      continue;
    }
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
  return { builtAt: new Date(now).toISOString(), summary: summarize(entries, legacy), entries };
}
