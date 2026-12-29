#!/usr/bin/env node
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { researchPosts } from './analysis/research-runs.mjs';
import { readJson, writeJsonAtomic } from './storage/json-files.mjs';
import { earningsConflict, legContracts, planSpread, repriceSpread, screenSpreads } from './swing/plans.mjs';
import { earningsFor, withEarnings } from './swing/earnings.mjs';
import { buildPracticeRequests, practiceResults } from './swing/earnings-practice.mjs';
import { scoreLabels } from './swing/label-scores.mjs';
import { jevDirection } from './swing/jev.mjs';
import { NEWS_WINDOW_DAYS, TOP_PICKS, buildJevLabels, buildJevRequests, tickerNews, topPicks } from './swing/jev-requests.mjs';
import { buildTicket, enteredAtFor, entryFor, orderStatus, recordRobinhoodOrder, requireSpread } from './swing/tickets.mjs';
import { approveBuy, approveSale, approveTickets } from './swing/approvals.mjs';
import { newsMove, priceMoveFor } from './swing/price-move.mjs';
import { createSnapshotBroker } from './swing/snapshot.mjs';
import { buildSnapshot, checkSlot, checkTimes, verifiedSnapshot } from './swing/robinhood-raw.mjs';
import { CHART_VERSION, chartFromCapture, chartWords, reviewChart, verifiedChartRead } from './swing/chart.mjs';
import { buildJournal, exitCheck, stopReviewDir, takeProfitDir } from './swing/review.mjs';
import { dayThreeDir, dayThreeRecord } from './swing/day-three.mjs';
import { REVIEW_AGE, decideStopReview, decideTakeProfitReview, freshSpreadQuote, reviewRequest } from './swing/tracker.mjs';
import {
  HISTORY_DAYS, approvedPostsSince, chartCheck, chartFromRead, companyFor, decideHealth, entryLevel, healthDir, healthRecovery, healthRequest,
  lastResearchRun, latestChartRead, latestLabel, marketPostsSinceEntry, newsCheck, newsFreshness, postsSinceEntry, previousHealth, recentRead
} from './swing/health.mjs';
import { dateOnly } from './swing/plans.mjs';

const root = process.cwd();
const dir = resolve(root, 'state/swing-paper');
const argv = process.argv.slice(2);
const snapshotFlag = argv.indexOf('--snapshot');
const snapshotPath = snapshotFlag >= 0 ? argv.splice(snapshotFlag, 2)[1] ?? '' : null;
const [command, id, ...args] = argv;
const maxDebit = Number(process.env.SWING_MAX_DEBIT_USD);
let snapshotBroker;
function blocked(message) {
  return new Error(message.startsWith('BLOCKED:') ? message : `BLOCKED: ${message}`);
}
// Every market and account number comes from a Robinhood snapshot that code built from the raw
// MCP replies (npm run swing -- snapshot <capture-id>). A hand-written or edited snapshot is refused.
async function broker() {
  if (!snapshotPath) {
    throw blocked('Robinhood quote data is missing. Capture the raw replies, run npm run swing -- snapshot <capture-id>, and pass --snapshot <file>');
  }
  try {
    const snapshot = await requireJson(resolve(snapshotPath), `Robinhood snapshot not found: ${snapshotPath}`);
    snapshotBroker ??= createSnapshotBroker(await verifiedSnapshot({ root, snapshot }));
  } catch (error) {
    throw blocked(error.message);
  }
  return snapshotBroker;
}

function safeId(value) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value ?? '')) throw new Error('Supply a valid run, proposal, or ticket ID');
  return value;
}

async function requireJson(path, message) {
  const data = await readJson(path);
  if (!data) throw new Error(message);
  return data;
}

const loadPlan = planId => requireJson(join(dir, `proposal-${safeId(planId)}.json`), 'Proposal not found');
const loadTicket = ticketId => requireJson(join(dir, `ticket-${safeId(ticketId)}.json`), 'Ticket not found');

function contractName(value) {
  if (!/^[A-Z][A-Z0-9]{0,9}\d{6}[CP]\d{8}$/.test(value ?? '')) throw new Error(`Supply OCC option symbols for both legs (got ${value ?? 'nothing'})`);
  return value;
}

function tickerName(value) {
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(value ?? '')) throw new Error('Supply a valid standard U.S. equity ticker');
  return value;
}

/** Splits `--name value` options from plain arguments. Repeatable options collect into a list. */
function parseOptions(list, names, repeatable = []) {
  const options = { _: [] };
  for (let i = 0; i < list.length; i += 1) {
    if (!list[i].startsWith('--')) {
      options._.push(list[i]);
      continue;
    }
    const name = list[i].slice(2);
    const value = list[i + 1];
    if (!names.includes(name)) throw new Error(`Unknown option ${list[i]} (use ${names.map(item => `--${item}`).join(', ')})`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${list[i]} needs a value`);
    if (repeatable.includes(name)) (options[name] ??= []).push(value);
    else if (name in options) throw new Error(`Give ${list[i]} once`);
    else options[name] = value;
    i += 1;
  }
  return options;
}

/** Where a chart read is saved: an analysis run, today's health check, a trade's one stop review, or this check's take-profit review. */
async function chartTarget(spec, ticker) {
  const [kind, target, extra] = String(spec).split(':');
  if (extra === undefined && kind === 'analysis') {
    const runDir = join(root, 'outputs/analysis-runs', safeId(target));
    const report = await requireJson(join(runDir, 'analysis-report.json'), 'Analysis report not found');
    if (report.run_id !== target) throw new Error('Analysis run ID mismatch');
    if (!(report.summaries ?? []).some(item => item.ticker === ticker)) throw new Error('Ticker is absent from the analysis report');
    if (await readJson(join(runDir, 'jev', `${ticker}-request.json`))) {
      throw new Error(`Jev's request for ${ticker} already holds this run's chart read; it can't be replaced`);
    }
    return join(runDir, 'chart-reads', `${ticker}.json`);
  }
  if (extra === undefined && (kind === 'health' || Object.hasOwn(REVIEWS, kind))) {
    const plan = await loadPlan(target);
    if (plan.ticker !== ticker) throw new Error(`Proposal ${plan.id} is for ${plan.ticker}, not ${ticker}`);
    if (kind === 'health') return join(healthDir(dir, plan.id), `${dateOnly(Date.now())}-chart-read.json`);
    const folder = REVIEWS[kind].folder(plan);
    if (await readJson(join(folder, 'decision.json'))) throw new Error(`${REVIEWS[kind].done}; its chart read can't change`);
    // Locked once Jev's review request carries it, so Jev and the decision see the same
    // chart. A request over a day old, or holding a read from older chart code, can be redone.
    const request = await readJson(join(folder, 'jev-request.json'));
    const sent = request?.state?.chartRead;
    if (sent && typeof sent === 'object' && (sent.chartVersion ?? 1) === CHART_VERSION &&
        Date.now() - Date.parse(request.state.asOf) <= REVIEW_AGE) {
      throw new Error(`Jev's ${kind} request already holds this trade's chart read; it can't be replaced`);
    }
    return join(folder, 'chart-read.json');
  }
  throw new Error('Use --for analysis:<run-id>, --for health:<proposal-id>, --for stop-review:<proposal-id>, or --for take-profit:<proposal-id>');
}

/** A saved chart read whose numbers still match their raw Robinhood replies, or an error saying why not. */
const checkedChart = (read, ticker) => verifiedChartRead({ root, read, ticker });

/**
 * The two reviews that ask TA Agent and Jev about an open trade: the one stop review at -40%, and
 * the take-profit review at +50%, which each of the day's two checks may run once.
 */
const REVIEWS = {
  'stop-review': {
    request: 'stop-request', review: 'stop-review', action: 'STOP_REVIEW', done: 'This trade already had its one stop review',
    folder: plan => stopReviewDir(dir, plan.id)
  },
  'take-profit': {
    request: 'profit-request', review: 'profit-review', action: 'TAKE_PROFIT_REVIEW', done: 'This check already made its take-profit decision for this trade',
    folder: plan => takeProfitDir(dir, plan.id, checkSlot(Date.now()))
  }
};

/** Writes the complete Jev request for a review: the fixed questions, 14 days of news, and TA's chart read. */
async function writeReviewRequest(kind, planId) {
  const { folder: folderOf, done, review } = REVIEWS[kind];
  const plan = requireSpread(await loadPlan(planId));
  const folder = folderOf(plan);
  if (await readJson(join(folder, 'decision.json'))) throw new Error(done);
  const attempt = await requireJson(join(dir, `attempt-${plan.id}-buy_to_open.json`), 'No recorded entry order for this proposal');
  const ticket = await readJson(join(dir, `ticket-${attempt.ticketId}.json`));
  const request = reviewRequest({ plan, model: process.env.TYPESAFE_MODEL,
    enteredAt: ticket?.createdAt ?? plan.createdAt, now: Date.now() });
  // Code fills the 14-day news and TA's chart read, so Jev Label only sends the file. Posts that
  // Research approved but Analysis hasn't read yet (a news-only run's) are added without a signal note.
  Object.assign(request.state, await tickerNews({ root, ticker: plan.ticker, asOf: request.state.asOf }));
  const read = new Set(request.state.approvedPosts.map(post => post.url));
  const unread = (await approvedPostsSince({ root, ticker: plan.ticker, company: await companyFor(root, plan),
    since: Date.parse(request.state.asOf) - NEWS_WINDOW_DAYS * 86_400_000 })).filter(post => !read.has(post.url));
  request.state.approvedPosts.push(...unread.reverse());
  const savedChart = await readJson(join(folder, 'chart-read.json'));
  request.state.chartRead = savedChart ? await checkedChart(savedChart, plan.ticker) : 'no chart data';
  const path = join(folder, 'jev-request.json');
  await writeJsonAtomic(path, request);
  return { written: path.slice(root.length + 1), ticker: plan.ticker,
    enteredAt: request.state.enteredAt, posts: request.state.approvedPosts.length, notYetAnalyzed: unread.length,
    researchLastRan: (await lastResearchRun(root))?.at ?? null,
    chartRead: request.state.chartRead === 'no chart data' ? 'missing' : 'present',
    next: `Jev Label sends it unchanged and saves jev-response.json beside it; then run ${review}.` };
}

/** Everything a review decides from: the trade's fresh exit check, and the saved request, answers, and chart read. */
async function loadReview(kind, planId) {
  const { folder: folderOf, done, action, ...names } = REVIEWS[kind];
  const plan = requireSpread(await loadPlan(planId));
  const folder = folderOf(plan);
  if (await readJson(join(folder, 'decision.json'))) throw new Error(done);
  const now = Date.now();
  const check = await exitCheck({ dir, broker: await broker(), now });
  const position = check.positions.find(item => item.proposalId === plan.id);
  if (position?.action !== action) {
    throw new Error(`No ${kind === 'take-profit' ? 'take-profit' : 'stop'} review: the exit check says ${position?.action ?? 'this trade is not open'}${position?.reasons?.length ? ` (${position.reasons.join(', ')})` : ''}`);
  }
  // A chart read whose numbers don't match their Robinhood replies fails the chart check. One
  // from older chart code, or not the one Jev saw, stops here without a decision.
  const request = await readJson(join(folder, 'jev-request.json'));
  const chart = await reviewChart({ root, saved: await readJson(join(folder, 'chart-read.json')), request, ticker: plan.ticker, names });
  return { plan, folder, now, position, request, chart, response: await readJson(join(folder, 'jev-response.json')) };
}

async function main() {
  switch (command) {
    case 'evidence': {
      // The same posts Analysis will collect: this run's, plus any from earlier runs it has not used yet.
      const { items, carried } = await researchPosts({ root, runId: safeId(id) });
      return { researchRunId: id, carriedRuns: carried, approved: items };
    }
    case 'directions': {
      // Read-only: report each ticker's signals and, when Jev Label has saved labels.json,
      // the direction its final label gives (BUY -> call, SELL -> put, NO_ACTION -> none).
      const report = await requireJson(join(root, 'outputs/analysis-runs', safeId(id), 'analysis-report.json'), 'Analysis report not found');
      const labels = await readJson(join(root, 'outputs/analysis-runs', id, 'jev/labels.json'));
      const brief = list => (Array.isArray(list) ? list : []).map(({ postId, strength, confirmed }) => ({ postId, strength, confirmed }));
      const jev = ticker => {
        if (!labels) return { label: null, direction: null, reason: 'No Jev labels yet; do not screen' };
        try {
          const { label, direction, probability, reason } = jevDirection(labels, id, ticker);
          return { label, direction, ...(probability == null ? {} : { probability }), ...(reason ? { reason } : {}) };
        } catch (error) {
          return { label: null, direction: null, reason: error.message };
        }
      };
      const top = labels ? topPicks(labels) : [];
      return {
        analysisRunId: id,
        topPicks: top,
        note: top.length ? `Screen every top pick, and only these: ${top.map(item => `${item.ticker} ${item.label} ${item.probability}`).join(', ')}`
          : labels ? 'No BUY or SELL past the close-call line with new confirmed news behind it; nothing to screen' : 'No Jev labels yet; do not screen',
        tickers: (report.summaries ?? []).map(item => ({
          ticker: item.ticker,
          jev: jev(item.ticker),
          top: top.some(pick => pick.ticker === item.ticker),
          bullish: brief(item.signals?.bullish),
          bearish: brief(item.signals?.bearish)
        }))
      };
    }
    case 'snapshot': {
      // Builds outputs/robinhood-snapshots/<capture-id>.json from the raw replies in outputs/robinhood-raw/<capture-id>/.
      const { snapshot, path } = await buildSnapshot({ root, captureId: safeId(id) });
      return {
        written: path.slice(root.length + 1), capturedAt: snapshot.capturedAt, marketOpen: snapshot.marketOpen,
        buyingPower: snapshot.buyingPower ?? null, quotes: snapshot.quotes.length, options: snapshot.options.length,
        history: Object.fromEntries(Object.entries(snapshot.history).map(([key, bars]) => [key, bars.length])),
        positions: snapshot.positions.length, orders: snapshot.orders.length, warnings: snapshot.warnings,
        next: `Pass --snapshot ${path.slice(root.length + 1)} to the next swing command`
      };
    }
    case 'chart': {
      // Code computes every number of TA Agent's chart read from raw Robinhood replies. Without
      // --for it only prints them; with --for it saves them with TA Agent's words.
      const options = parseOptions(args, ['for', 'lean', 'why', 'pattern', 'short-term', 'note'], ['note']);
      const ticker = tickerName(options._[0]);
      if (options._.length > 1) throw new Error('Give one ticker; put words in quotes after --why, --pattern, --short-term, or --note');
      const numbers = await chartFromCapture({ root, captureId: safeId(id), ticker });
      if (!options.for) {
        if (Object.keys(options).length > 1) throw new Error('Add --for analysis:<run-id>, health:<proposal-id>, stop-review:<proposal-id>, or take-profit:<proposal-id> to save the read');
        return { ...numbers, next: `Read these numbers, then save the read: npm run swing -- chart ${id} ${ticker} --for <where> --lean bullish|bearish|neutral --why "<one sentence>" --pattern "<pattern or none clear>" --short-term "<1h and 2h timing note>"` };
      }
      const words = chartWords({ lean: options.lean, why: options.why, pattern: options.pattern,
        shortTerm: options['short-term'], notes: options.note ?? [] });
      const path = await chartTarget(options.for, ticker);
      await writeJsonAtomic(path, { ...numbers, ...words, for: options.for, writtenAt: new Date().toISOString() });
      return { written: path.slice(root.length + 1), ticker, asOf: numbers.asOf, capturedAt: numbers.capturedAt, lean: words.lean,
        daily: numbers.ema9vs20.daily.state, weekly: numbers.ema9vs20.weekly.state, rsiDaily: numbers.rsi.daily,
        volume: numbers.volume.vsAverage, support: numbers.support, resistance: numbers.resistance, dataNotes: numbers.dataNotes };
    }
    case 'jev-request':
      return buildJevRequests({ root, runId: safeId(id), model: process.env.TYPESAFE_MODEL });
    case 'jev-labels':
      return buildJevLabels({ root, runId: safeId(id) });
    case 'screen': {
      // The direction comes only from Jev's saved label; a NO_ACTION or failed gate is refused.
      const ticker = tickerName(args[0]);
      const report = await requireJson(join(root, 'outputs/analysis-runs', safeId(id), 'analysis-report.json'), 'Analysis report not found');
      if (report.run_id !== id) throw new Error('Analysis run ID mismatch');
      const summary = (report.summaries ?? []).find(item => item.ticker === ticker);
      if (!summary) throw new Error('Ticker is absent from the analysis report');
      const labels = await requireJson(join(root, 'outputs/analysis-runs', id, 'jev/labels.json'), 'Jev labels not found; run Jev Label first');
      const { direction, reason } = jevDirection(labels, id, ticker);
      if (!direction) throw new Error(`No screen for ${ticker}: ${reason}`);
      const top = topPicks(labels);
      if (!top.some(pick => pick.ticker === ticker)) {
        throw new Error(`No screen for ${ticker}: only Jev's top ${TOP_PICKS} picks are screened (${top.map(pick => `${pick.ticker} ${pick.label} ${pick.probability}`).join(', ')})`);
      }
      const market = await broker();
      const result = await screenSpreads({ broker: market, report, summary, type: direction });
      // How far the stock moved since the news. Information for Mathew only: it never blocks a pick.
      const [quote] = await market.quotes(ticker);
      result.priceMove = newsMove({ ticker,
        request: await readJson(join(root, 'outputs/analysis-runs', id, 'jev', `${ticker}-request.json`)),
        type: direction, spot: quote.last, history: await market.history(ticker, dateOnly(Date.now() - 45 * 86_400_000))
      });
      await writeJsonAtomic(join(dir, `screen-${id}-${ticker}.json`), result);
      return result;
    }
    case 'earnings': {
      // Read-only: the last day a trade in this stock may be held before its next report.
      const ticker = tickerName(id);
      const earnings = await earningsFor(ticker);
      const conflict = earningsConflict(earnings, { ticker, from: dateOnly(Date.now()) });
      return { ...earnings, status: conflict ? 'PASS' : 'OK',
        next: conflict ? `No trade in ${ticker}: ${conflict}.` : `Choose an exit date by ${earnings.latestExit}.` };
    }
    case 'propose': {
      const [symbol, long, short, exitDate, invalidation, ...extra] = args;
      if (extra.length) throw new Error('Code looks up the earnings date now. Leave the date and calendar link off propose, and re-read analysis.md');
      const screen = await requireJson(join(dir, `screen-${safeId(id)}-${tickerName(symbol)}.json`), 'Run a spread screen first');
      const priced = await repriceSpread({ broker: await broker(), screen, long: contractName(long), short: contractName(short) });
      const earnings = await earningsFor(screen.ticker).catch(error => {
        throw new Error(`PASS: the earnings date for ${screen.ticker} could not be checked. ${error.message}`);
      });
      const plan = planSpread(priced, { long, short, exitDate, invalidation: Number(invalidation), earnings });
      const mid = leg => (leg.bid + leg.ask) / 2;
      plan.priceMove = priceMoveFor({ priceMove: screen.priceMove, plan, limit: plan.plannedLimit, spot: plan.spot,
        mids: { long: mid(plan.legs.long), short: mid(plan.legs.short) }, now: Date.now() });
      await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
      return plan;
    }
    case 'proposal':
      return loadPlan(id);
    case 'ticket': {
      const kind = args[0] ?? 'entry';
      if (!['entry', 'entry-retry', 'close', 'close-retry'].includes(kind)) {
        throw new Error('Use entry, entry-retry, close, or close-retry');
      }
      const plan = await loadPlan(id);
      const opening = kind.startsWith('entry');
      const activeBroker = await broker();
      // Only an entry looks up earnings. A close never waits on it.
      const earnings = opening ? await earningsFor(plan.ticker).catch(error => {
        throw new Error(`No entry: the earnings date for ${plan.ticker} could not be checked. ${error.message}`);
      }) : undefined;
      return buildTicket({ dir, broker: activeBroker, plan, maxDebit, earnings,
        side: opening ? 'buy_to_open' : 'sell_to_close', retry: kind.endsWith('-retry') });
    }
    case 'approve':
      // Mathew's typed "place NVDA" or "close NVDA": finds the one ticket it means and returns its order fields.
      return approveTickets({ dir, action: id, names: args });
    case 'approve-buy': {
      // Mathew's standing approval for a buy of one of today's top picks from Jev. Anything else is refused.
      const ticket = await loadTicket(id);
      const plan = await loadPlan(ticket.proposalId);
      const labels = await requireJson(join(root, 'outputs/analysis-runs', safeId(plan.analysisRunId), 'jev/labels.json'), 'Jev labels not found for this proposal');
      return approveBuy({ dir, ticket, plan, labels });
    }
    case 'approve-sale': {
      // Mathew's standing approval for a sale the exit check's rules ask for. Anything else is refused.
      const ticket = await loadTicket(id);
      const market = await broker();
      const check = await exitCheck({ dir, broker: market });
      return approveSale({ dir, ticket, check: { ...check, snapshotAt: market.capturedAt } });
    }
    case 'check-time':
      // Read-only: today's two Tracker checks, and which one (if any) is due right now.
      return checkTimes(Date.now());
    case 'order-status':
      return orderStatus({ dir, broker: await broker(), ticket: await loadTicket(id) });
    case 'record-order':
      return recordRobinhoodOrder({ dir, ticket: await loadTicket(id), orderId: args[0] });
    case 'exit-check':
      // The earnings line only warns; it never changes an action.
      return withEarnings(await exitCheck({ dir, broker: await broker() }));
    case 'earnings-request':
      // Practice only: writes Jev's up/down question for followed stocks that report within a few days.
      return buildPracticeRequests({ root, dir, model: process.env.TYPESAFE_MODEL });
    case 'earnings-results':
      // Practice only: locks Jev's new answers, scores the finished ones, and prints the running tally.
      return practiceResults({ dir });
    case 'stop-request':
      return writeReviewRequest('stop-review', id);
    case 'stop-review': {
      // Decides HOLD or SELL once per trade from the recovery math, Jev's answers, and TA's chart read.
      const { folder, ...review } = await loadReview('stop-review', id);
      const decision = decideStopReview({ ...review,
        recovery: review.position.recovery ?? { passes: false, reason: 'Recovery math needs fresh stock and option quotes' } });
      await writeJsonAtomic(join(folder, 'decision.json'), decision);
      return { ...decision, next: decision.decision === 'SELL'
        ? `Send Action Agent: close ${review.plan.id} (stop loss, review said sell). Action sells it without waiting for Mathew.`
        : 'No order. Report the hold and the checks to Mathew.' };
    }
    case 'profit-request':
      return writeReviewRequest('take-profit', id);
    case 'profit-review': {
      // Past +50% with a lot of time left: HOLD for more only if the news and the chart both back it, else take profit.
      const { folder, ...review } = await loadReview('take-profit', id);
      const decision = decideTakeProfitReview({ ...review, news: newsFreshness(await lastResearchRun(root), review.now) });
      await writeJsonAtomic(join(folder, 'decision.json'), decision);
      return { ...decision, next: decision.decision === 'SELL'
        ? `Send Action Agent now: take profit ${review.plan.id} (review said sell). Action sells it without waiting for Mathew.`
        : 'No order. Report the hold and the checks to Mathew.' };
    }
    case 'health-request': {
      // Gathers every filtered post about the stock since entry and writes today's Jev health request.
      const plan = requireSpread(await loadPlan(id));
      const now = Date.now();
      const today = dateOnly(now);
      const [enteredAt, company] = await Promise.all([enteredAtFor(dir, plan), companyFor(root, plan)]);
      const [posts, marketPosts, lastRun] = await Promise.all([
        postsSinceEntry({ root, ticker: plan.ticker, company, enteredAt }), marketPostsSinceEntry({ root, enteredAt, now }), lastResearchRun(root)]);
      const freshness = newsFreshness(lastRun, now);
      const staleNote = freshness.fresh ? {} : { newsWarning: `${freshness.researchLastRan
        ? `Research last ran ${freshness.researchLastRan}, too long ago for this check` : 'Research has never run'}: news since then is not checked and health will be YELLOW (NEWS_STALE). If this check hasn't asked Research for fresh news yet, do that first (tracker.md, Fresh news).` };
      const request = healthRequest({ plan, company, model: process.env.TYPESAFE_MODEL, enteredAt, posts, marketPosts, now });
      // An earlier check's answers must not pass for answers to this request.
      await rm(join(healthDir(dir, plan.id), `${today}-jev-response.json`), { force: true });
      if (!request) {
        return { ticker: plan.ticker, enteredAt, posts: 0, marketPosts: 0, ...freshness, ...staleNote,
          next: 'No news since entry in what Research collected; skip Jev and run health.' };
      }
      const path = join(healthDir(dir, plan.id), `${today}-jev-request.json`);
      await writeJsonAtomic(path, request);
      return { written: `state/swing-paper/health/${plan.id}/${today}-jev-request.json`, ticker: plan.ticker, enteredAt,
        posts: posts.length, marketPosts: marketPosts.length, ...freshness, ...staleNote, next: `Jev Label sends it and saves ${today}-jev-response.json beside it; then run health.` };
    }
    case 'health': {
      // Today's green / yellow / red health check for one open trade. Red sells.
      const plan = requireSpread(await loadPlan(id));
      const now = Date.now();
      const today = dateOnly(now);
      const folder = healthDir(dir, plan.id);
      const saved = await readJson(join(folder, `${today}.json`));
      if (saved?.color === 'RED') return { ...saved, next: `Already RED today. Send Action Agent: close ${plan.id}.` };
      const activeBroker = await broker();
      const check = await exitCheck({ dir, broker: activeBroker, now });
      const position = check.positions.find(item => item.proposalId === plan.id);
      if (position?.action !== 'HOLD') {
        throw new Error(`No health check: the exit check says ${position?.action ?? 'this trade is not open'}${position?.reasons?.length ? ` (${position.reasons.join(', ')})` : ''}. Handle that first.`);
      }
      const [{ enteredAt, entryPrice }, company] = await Promise.all([entryFor(dir, plan), companyFor(root, plan)]);
      // Only a TA read whose numbers still match their Robinhood replies is used.
      const rejectedReads = [];
      const accept = candidate => checkedChart(candidate, plan.ticker).then(() => true, error => {
        if (recentRead(candidate, today)) rejectedReads.push({ asOf: candidate.asOf, reason: error.message });
        return false;
      });
      const [posts, marketPosts, label, previous, history, quotes, read, lastRun] = await Promise.all([
        postsSinceEntry({ root, ticker: plan.ticker, company, enteredAt }),
        marketPostsSinceEntry({ root, enteredAt, now }),
        latestLabel({ root, plan, enteredAt }),
        previousHealth(dir, plan.id, today),
        activeBroker.history(plan.ticker, dateOnly(now - HISTORY_DAYS * 86_400_000)),
        activeBroker.quotes(legContracts(plan).join(',')),
        latestChartRead({ root, dir, plan, accept }),
        lastResearchRun(root)
      ]);
      const value = freshSpreadQuote(quotes, plan, now);
      const bars = [...history].sort((a, b) => a.date.localeCompare(b.date));
      // TA Agent's read when it is from today or the last trading day; code otherwise.
      const code = position.spot === null ? null : chartCheck({ type: plan.type, bars, spot: position.spot, today });
      const chart = code === null
        ? { source: 'none', daily: { trend: null }, weekly: { trend: null }, rsi: {}, levels: {}, key: { level: null, broken: null, near: null } }
        : recentRead(read, today) ? chartFromRead({ type: plan.type, read, code, bars, spot: position.spot, today }) : code;
      if (rejectedReads.length) chart.rejectedReads = rejectedReads;
      const result = decideHealth({
        plan, position, now, label, previous, chart,
        entryLine: entryLevel({ type: plan.type, bars, enteredAt, entryPrice, spot: position.spot, now }),
        news: { ...newsCheck({ plan, posts, marketPosts, now,
          request: await readJson(join(folder, `${today}-jev-request.json`)),
          response: await readJson(join(folder, `${today}-jev-response.json`)) }), ...newsFreshness(lastRun, now) },
        recovery: healthRecovery({ plan, position, mids: value && { long: value.long.mid, short: value.short.mid }, today })
      });
      await writeJsonAtomic(join(folder, `${today}.json`), result);
      return { ...result, next: result.color === 'RED'
        ? `Send Action Agent: close ${plan.id} (health check RED: ${result.red.join(', ')}).`
        : result.color === 'NOT_CHECKED' ? 'No order, and no color: the gain or loss is unknown (see notes). Capture fresh replies once, build a new snapshot, and run exit-check and health again. If it is still unknown, tell Mathew NOT CHECKED and what is missing.'
          : result.color === 'YELLOW' ? 'No order. Tell Mathew why it is yellow; ask TA Agent for a full chart read.' : 'No order.' };
    }
    case 'day-three': {
      // Three closes past the invalidation line still sell. This only adds what the chart says, and saves it for the journal.
      const plan = requireSpread(await loadPlan(id));
      const now = Date.now();
      const today = dateOnly(now);
      const activeBroker = await broker();
      const [check, history, read] = await Promise.all([
        exitCheck({ dir, broker: activeBroker, now }),
        activeBroker.history(plan.ticker, dateOnly(now - HISTORY_DAYS * 86_400_000)),
        // Only a TA read made from today's prices whose numbers still match Robinhood's replies; otherwise code reads the chart.
        latestChartRead({ root, dir, plan, accept: async candidate => dateOnly(Date.parse(candidate.asOf)) === today &&
          checkedChart(candidate, plan.ticker).then(() => true, () => false) })
      ]);
      const position = check.positions.find(item => item.proposalId === plan.id);
      const bars = [...history].sort((a, b) => a.date.localeCompare(b.date));
      const code = chartCheck({ type: plan.type, bars, spot: position?.spot ?? null, today });
      const chart = read ? chartFromRead({ type: plan.type, read, code, bars, spot: position?.spot ?? null, today }) : code;
      const pattern = read?.pattern && !/^none\b/i.test(read.pattern) ? read.pattern : null;
      const record = dayThreeRecord({ plan, position, chart, pattern, now });
      await writeJsonAtomic(join(dayThreeDir(dir, plan.id), `${today}.json`), record);
      return { ...record, next: 'Still EXIT, and the sale does not wait for this. Put line in the update, copied exactly.' };
    }
    case 'journal': {
      const journal = await buildJournal({ dir, broker: await broker() });
      await writeJsonAtomic(join(dir, 'journal.json'), journal);
      return { written: 'state/swing-paper/journal.json', summary: journal.summary };
    }
    case 'label-scores':
      // Record keeping only: what each labeled stock did 2 and 4 weeks later. Needs no snapshot.
      return scoreLabels({ root, dir });
    default:
      throw new Error('Use snapshot, chart, evidence, directions, jev-request, jev-labels, screen, propose, proposal, ticket, approve, approve-buy, approve-sale, record-order, order-status, check-time, exit-check, day-three, health-request, health, stop-request, stop-review, profit-request, profit-review, journal, label-scores, earnings, earnings-request, or earnings-results (market commands need --snapshot <file>)');
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
