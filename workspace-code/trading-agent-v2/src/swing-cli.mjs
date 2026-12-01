#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { researchResultToAnalysisItems } from './analysis/input.mjs';
import { readJson, writeJsonAtomic } from './storage/json-files.mjs';
import { createTradierSandbox } from './swing/tradier.mjs';
import { planOption, screenOptions, tradeDirection } from './swing/plans.mjs';
import { approvePaper, paperStatus, previewPaper, recordRobinhoodOrder, submitPaper } from './swing/paper.mjs';
import { createSnapshotBroker } from './swing/snapshot.mjs';
import { buildJournal, exitCheck } from './swing/review.mjs';

const root = process.cwd();
const dir = resolve(root, 'state/swing-paper');
const argv = process.argv.slice(2);
const snapshotFlag = argv.indexOf('--snapshot');
const snapshotPath = snapshotFlag >= 0 ? argv.splice(snapshotFlag, 2)[1] ?? '' : null;
const [command, id, ...args] = argv;
const maxDebit = Number(process.env.SWING_MAX_DEBIT_USD);
let snapshotBroker;
async function broker() {
  if (snapshotPath !== null) {
    if (!snapshotPath) throw new Error('Pass a Robinhood snapshot file after --snapshot');
    snapshotBroker ??= createSnapshotBroker(await requireJson(resolve(snapshotPath), 'Robinhood snapshot not found'));
    return snapshotBroker;
  }
  if (process.env.SWING_BROKER === 'robinhood') throw new Error('Pass --snapshot <file> captured from the Robinhood MCP');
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

async function stockReport(runId) {
  const report = await requireJson(join(root, 'outputs/analysis-runs', safeId(runId), 'analysis-report.json'), 'Stock analysis report not found');
  if (report.run_id !== runId || report.source?.type !== 'research-run' || !Array.isArray(report.summaries)) {
    throw new Error('Use a finalized stock report created with analysis collect --research-run');
  }
  return report;
}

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
      const report = await stockReport(id);
      return { analysisRunId: id, researchRunId: report.source.run_id,
        tickers: report.summaries.map(summary => ({ ticker: summary.ticker,
          direction: tradeDirection(summary) ?? 'PASS', rationale: summary.decisionRationale })) };
    }
    case 'screen': {
      const ticker = tickerName(args[0]);
      const report = await stockReport(id);
      const summary = report.summaries.find(item => item.ticker === ticker);
      if (!summary) throw new Error('Ticker is absent from the validated stock report');
      const result = await screenOptions({ broker: tradeDirection(summary) ? await broker() : null, report, summary });
      await writeJsonAtomic(join(dir, `screen-${id}-${ticker}.json`), result);
      return result;
    }
    case 'propose': {
      const [symbol, contract, exitDate, invalidation, earningsDate, earningsUrl] = args;
      const screen = await requireJson(join(dir, `screen-${safeId(id)}-${tickerName(symbol)}.json`), 'Run an option screen first');
      const plan = planOption(screen, { contract, exitDate, invalidation: Number(invalidation), earningsDate, earningsUrl });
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
    case 'journal': {
      const journal = await buildJournal({ dir, broker: await broker() });
      await writeJsonAtomic(join(dir, 'journal.json'), journal);
      return { written: 'state/swing-paper/journal.json', summary: journal.summary };
    }
    default:
      throw new Error('Use evidence, directions, screen, propose, proposal, paper-preview, paper-approve, paper-submit, paper-status, ticket, record-order, order-status, exit-check, or journal (add --snapshot <file> for Robinhood)');
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
