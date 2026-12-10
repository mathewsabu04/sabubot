#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { researchResultToAnalysisItems } from './analysis/input.mjs';
import { readJson, writeJsonAtomic } from './storage/json-files.mjs';
import { createTradierSandbox } from './swing/tradier.mjs';
import { planOption, repriceFromRobinhood, screenOptions } from './swing/plans.mjs';
import { jevDirection } from './swing/jev.mjs';
import { approvePaper, paperStatus, previewPaper, recordRobinhoodOrder, submitPaper } from './swing/paper.mjs';
import { createSnapshotBroker } from './swing/snapshot.mjs';
import { buildJournal, exitCheck, stopReviewDir } from './swing/review.mjs';
import { decideStopReview, stopReviewRequest } from './swing/tracker.mjs';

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
async function broker() {
  if (snapshotPath !== null) {
    if (!snapshotPath) throw blocked('Pass a Robinhood snapshot file after --snapshot. Refusing to fetch Tradier quotes.');
    try {
      const snapshot = await requireJson(resolve(snapshotPath), `Robinhood snapshot not found: ${snapshotPath}`);
      snapshotBroker ??= createSnapshotBroker(snapshot);
    } catch (error) {
      throw blocked(`${error.message}. Refusing to fetch Tradier quotes.`);
    }
    return snapshotBroker;
  }
  if (process.env.SWING_BROKER === 'robinhood') {
    throw blocked('Robinhood quote data is missing. Pass --snapshot <file> written by the Analysis agent from the Robinhood MCP. Refusing to fetch Tradier quotes.');
  }
  return createTradierSandbox({
    token: process.env.TRADIER_SANDBOX_TOKEN, accountId: process.env.TRADIER_SANDBOX_ACCOUNT_ID
  });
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

const loadPlan = planId => requireJson(join(dir, `proposal-${safeId(planId)}.json`), 'Paper proposal not found');
const loadTicket = ticketId => requireJson(join(dir, `ticket-${safeId(ticketId)}.json`), 'Paper ticket not found');

function tickerName(value) {
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(value ?? '')) throw new Error('Supply a valid standard U.S. equity ticker');
  return value;
}

async function main() {
  switch (command) {
    case 'evidence': {
      const finalized = await requireJson(join(root, 'outputs/runs', safeId(id), 'final-result.json'), 'Finalized research run not found');
      if (finalized.run_id !== id) throw new Error('Research run ID mismatch');
      return { researchRunId: id, approved: researchResultToAnalysisItems(finalized) };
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
      return {
        analysisRunId: id,
        tickers: (report.summaries ?? []).map(item => ({
          ticker: item.ticker,
          jev: jev(item.ticker),
          bullish: brief(item.signals?.bullish),
          bearish: brief(item.signals?.bearish)
        }))
      };
    }
    case 'screen': {
      // The direction comes only from Jev's saved label; a NO_ACTION or failed gate is refused.
      const ticker = tickerName(args[0]);
      const report = await requireJson(join(root, 'outputs/analysis-runs', safeId(id), 'analysis-report.json'), 'Analysis report not found');
      if (report.run_id !== id) throw new Error('Analysis run ID mismatch');
      const summary = (report.summaries ?? []).find(item => item.ticker === ticker);
      if (!summary) throw new Error('Ticker is absent from the analysis report');
      const labels = await requireJson(join(root, 'outputs/analysis-runs', id, 'jev/labels.json'), 'Jev labels not found; run Jev Label first');
      const { direction } = jevDirection(labels, id, ticker);
      if (!direction) throw new Error(`No screen for ${ticker}: Jev label is NO_ACTION`);
      const result = await screenOptions({ broker: await broker(), report, summary, type: direction });
      await writeJsonAtomic(join(dir, `screen-${id}-${ticker}.json`), result);
      return result;
    }
    case 'propose': {
      const [symbol, contract, exitDate, invalidation, earningsDate, earningsUrl] = args;
      const screen = await requireJson(join(dir, `screen-${safeId(id)}-${tickerName(symbol)}.json`), 'Run an option screen first');
      const priced = snapshotPath !== null || process.env.SWING_BROKER === 'robinhood'
        ? await repriceFromRobinhood({ broker: await broker(), screen, contract })
        : screen;
      const plan = planOption(priced, { contract, exitDate, invalidation: Number(invalidation), earningsDate, earningsUrl });
      await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
      return plan;
    }
    case 'proposal':
      return loadPlan(id);
    case 'ticket':
    case 'paper-preview': {
      const kind = args[0] ?? 'entry';
      if (kind !== 'entry' && kind !== 'close') throw new Error('Use entry or close');
      return previewPaper({ dir, broker: await broker(), plan: await loadPlan(id), maxDebit,
        side: kind === 'entry' ? 'buy_to_open' : 'sell_to_close' });
    }
    case 'paper-approve': {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Approve the ticket personally in an interactive local terminal');
      const ticket = await loadTicket(id);
      if (ticket.environment === 'robinhood-live') throw new Error('Robinhood orders are confirmed in the Robinhood app (Trade approvals)');
      console.log(JSON.stringify(ticket, null, 2));
      const input = createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (await input.question(`Type APPROVE ${ticket.id} to approve this exact paper ticket: `) !== `APPROVE ${ticket.id}`) {
          throw new Error('Paper ticket approval did not match');
        }
        await approvePaper({ dir, ticket });
      } finally {
        input.close();
      }
      return { approved: true, ticketId: ticket.id };
    }
    case 'paper-submit': {
      const ticket = await loadTicket(id);
      if (ticket.environment === 'robinhood-live') throw new Error('Place Robinhood orders through the Robinhood MCP, then use record-order');
      return submitPaper({ dir, broker: await broker(), ticket, plan: await loadPlan(ticket.proposalId), maxDebit });
    }
    case 'paper-status':
    case 'order-status':
      return paperStatus({ dir, broker: await broker(), ticket: await loadTicket(id) });
    case 'record-order':
      return recordRobinhoodOrder({ dir, ticket: await loadTicket(id), orderId: args[0] });
    case 'exit-check':
      return exitCheck({ dir, broker: await broker() });
    case 'stop-request': {
      // Writes the Jev request shell for a stop review. Jev Label fills in the posts and chart read.
      const plan = await loadPlan(id);
      const folder = stopReviewDir(dir, plan.id);
      if (await readJson(join(folder, 'decision.json'))) throw new Error('This trade already had its one stop review');
      const attempt = await requireJson(join(dir, `attempt-${plan.id}-buy_to_open.json`), 'No recorded entry order for this proposal');
      const ticket = await readJson(join(dir, `ticket-${attempt.ticketId}.json`));
      const request = stopReviewRequest({ plan, model: process.env.TYPESAFE_MODEL,
        enteredAt: ticket?.createdAt ?? plan.createdAt, now: Date.now() });
      await writeJsonAtomic(join(folder, 'jev-request.json'), request);
      return { written: `state/swing-paper/stop-reviews/${plan.id}/jev-request.json`, ticker: plan.ticker,
        enteredAt: request.state.enteredAt,
        next: 'Jev Label fills approvedPosts, signalNotes, and chartRead, sends it, and saves jev-response.json beside it. Save the TA read as chart-read.json there too.' };
    }
    case 'stop-review': {
      // Decides HOLD or SELL once per trade from the recovery math, Jev's answers, and TA's chart read.
      const plan = await loadPlan(id);
      const folder = stopReviewDir(dir, plan.id);
      if (await readJson(join(folder, 'decision.json'))) throw new Error('This trade already had its one stop review');
      const now = Date.now();
      const check = await exitCheck({ dir, broker: await broker(), now });
      const position = check.positions.find(item => item.proposalId === plan.id);
      if (position?.action !== 'STOP_REVIEW') {
        throw new Error(`No stop review: the exit check says ${position?.action ?? 'this trade is not open'}${position?.reasons?.length ? ` (${position.reasons.join(', ')})` : ''}`);
      }
      const decision = decideStopReview({
        plan, position, now,
        recovery: position.recovery ?? { passes: false, reason: 'Recovery math needs fresh stock and option quotes' },
        request: await readJson(join(folder, 'jev-request.json')),
        response: await readJson(join(folder, 'jev-response.json')),
        chart: await readJson(join(folder, 'chart-read.json'))
      });
      await writeJsonAtomic(join(folder, 'decision.json'), decision);
      return { ...decision, next: decision.decision === 'SELL'
        ? `Send Action Agent: close ${plan.id} (stop loss, review said sell). Action runs ticket ${plan.id} close --snapshot <file>.`
        : 'No order. Report the hold and the checks to Mathew.' };
    }
    case 'journal': {
      const journal = await buildJournal({ dir, broker: await broker() });
      await writeJsonAtomic(join(dir, 'journal.json'), journal);
      return { written: 'state/swing-paper/journal.json', summary: journal.summary };
    }
    default:
      throw new Error('Use evidence, directions, screen, propose, proposal, paper-preview, paper-approve, paper-submit, paper-status, ticket, record-order, order-status, exit-check, stop-request, stop-review, or journal (add --snapshot <file> for Robinhood)');
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
