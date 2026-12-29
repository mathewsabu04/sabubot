import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { approveBuy, approveTickets } from '../src/swing/approvals.mjs';
import { buildTicket, recordRobinhoodOrder } from '../src/swing/tickets.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { CLEAR, START, enter, marketBroker, propose, spreadMarket } from './helpers/spread-market.mjs';

// Jev's top picks are bought without Mathew's message (his decision, 2026-12-28).
const run = promisify(execFile);
const MINUTE = 60_000;
const DAY = 86_400_000;

async function inTemp(work) {
  const root = await mkdtemp(join(tmpdir(), 'swing-auto-buy-'));
  try {
    await work(join(root, 'state/swing-paper'), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const entry = (ticker, label, probability, changes = {}) => ({ ticker, jevChoice: label, finalLabel: label, closeCall: false,
  confirmedNews: ['https://example.com/news'], newConfirmedNews: ['https://example.com/news'],
  probabilities: { BUY: 0, SELL: 0, NO_ACTION: 0, [label]: probability, [label === 'NO_ACTION' ? 'BUY' : 'NO_ACTION']: Number((1 - probability).toFixed(2)) },
  ...changes });
const labelsWith = (labels, changes = {}) => ({ analysisRunId: 'analysis-1', labeledAt: new Date(START - 30 * MINUTE).toISOString(),
  closeCallLine: 0.6, labels, ...changes });
const JEV = { call: labelsWith([entry('XYZ', 'BUY', 0.8)]), put: labelsWith([entry('XYZ', 'SELL', 0.8)]) };

const buyTicket = (dir, market, plan, retry = false) => buildTicket({ dir, broker: marketBroker(market), plan, side: 'buy_to_open',
  maxDebit: 300, earnings: CLEAR, retry, now: market.now });
const approvals = async dir => (await readdir(dir)).filter(name => name.startsWith('approval-'));

test("today's top pick buys without a message, once: a call spread for BUY, a put spread for SELL", () => inTemp(async base => {
  for (const type of ['call', 'put']) {
    const dir = join(base, type);
    const market = spreadMarket({ type });
    const plan = await propose(dir, market);
    const ticket = await buyTicket(dir, market, plan);
    const buy = () => approveBuy({ dir, ticket, plan, labels: JEV[type], now: market.now + MINUTE });
    const result = await buy();
    assert.deepEqual(result.approved.map(item => item.robinhoodPlace), [{ ...ticket.robinhoodOrder, ref_id: ticket.id }]);
    assert.deepEqual([result.jev, result.newTradesToday], [{ label: type === 'call' ? 'BUY' : 'SELL', probability: 0.8 }, { approved: 200, limit: 900 }]);
    const saved = await readJson(join(dir, `approval-${ticket.id}.json`));
    assert.deepEqual([saved.standing, saved.label, saved.analysisRunId, saved.request], ['JEV_PICK', result.jev.label, 'analysis-1', undefined]);
    await assert.rejects(buy(), /already approved/);
  }
}));

test('no buy unless Jev backs this exact trade', () => inTemp(async dir => {
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const ticket = await buyTicket(dir, market, plan);
  const buy = (labels, changes = {}) => approveBuy({ dir, ticket, plan, labels, now: market.now, ...changes });
  const better = ['AA', 'BB', 'CC'].map(ticker => entry(ticker, 'BUY', 0.9));
  const refused = {
    'NO_ACTION': [labelsWith([entry('XYZ', 'NO_ACTION', 0.9)]), /Jev's label for XYZ is NO_ACTION, which does not back this bull_call_spread/],
    'the opposite label': [JEV.put, /Jev's label for XYZ is SELL, which does not back/],
    'under the 0.6 line': [labelsWith([entry('XYZ', 'BUY', 0.55)]), /does not pass the 0.6 gate/],
    'no new confirmed news': [labelsWith([entry('XYZ', 'BUY', 0.8, { newConfirmedNews: [] })]), /without a check for new confirmed news/],
    'a label from before the new-news rule': [labelsWith([entry('XYZ', 'BUY', 0.8, { newConfirmedNews: undefined })]), /without a check for new confirmed news/],
    'a fourth-best pick': [labelsWith([...better, entry('XYZ', 'BUY', 0.8)]), /XYZ is not one of Jev's top picks/],
    'no label for the stock': [labelsWith(better), /no label for XYZ/],
    'labels from another run': [{ ...JEV.call, analysisRunId: 'analysis-2' }, /different analysis run/],
    "yesterday's labels": [labelsWith([entry('XYZ', 'BUY', 0.8)], { labeledAt: new Date(START - DAY).toISOString() }), /Only today's picks buy on their own.*type place XYZ/],
    'labels with no time': [labelsWith([entry('XYZ', 'BUY', 0.8)], { labeledAt: null }), /Only today's picks/]
  };
  for (const [name, [labels, reason]] of Object.entries(refused)) await assert.rejects(buy(labels), reason, name);
  await assert.rejects(buy(JEV.call, { plan: { ...plan, id: 'other' } }), /does not match this ticket/);
  await assert.rejects(buy(JEV.call, { plan: { ...plan, createdAt: new Date(START - DAY).toISOString() } }), /Only today's picks/);
  await assert.rejects(buy(JEV.call, { now: START + 16 * MINUTE }), /ticket expired/);
  assert.deepEqual(await approvals(dir), [], 'nothing was approved by any of those');
  assert.equal((await approveTickets({ dir, action: 'place', names: ['XYZ'], now: market.now })).approved.length, 1, 'his message still buys it');
}));

test('the $900 daily limit and the open market still hold', () => inTemp(async dir => {
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const ticket = await buyTicket(dir, market, plan);
  const spent = amount => writeJsonAtomic(join(dir, 'approval-other.json'), { ticketId: 'other', proposalId: 'p-other', ticker: 'NVDA',
    side: 'buy_to_open', amount, approvedAt: new Date(START - MINUTE).toISOString() });
  const buy = (now = market.now) => approveBuy({ dir, ticket, plan, labels: JEV.call, now });
  await spent(701);
  await assert.rejects(buy(), /\$901 of new trades today, over the \$900 daily limit \(\$701 already approved, \$200 asked for\)/);
  await spent(700);
  assert.deepEqual((await buy()).newTradesToday, { approved: 900, limit: 900 });

  const late = join(dir, 'late');
  const nearClose = spreadMarket();
  nearClose.now = Date.parse('2026-11-30T20:55:00Z'); // 3:55 PM Eastern
  const latePlan = await propose(late, nearClose);
  const lateTicket = await buyTicket(late, nearClose, latePlan);
  await assert.rejects(approveBuy({ dir: late, ticket: lateTicket, plan: latePlan, labels: JEV.call, now: nearClose.now + 6 * MINUTE }), /market is closed/);
}));

test('the one step-up is the same buy, and only that', () => inTemp(async dir => {
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const buy = ticket => approveBuy({ dir, ticket, plan, labels: JEV.call, now: market.now });
  const first = await buyTicket(dir, market, plan);
  await buy(first);
  await recordRobinhoodOrder({ dir, ticket: first, orderId: 'o1' });
  market.orders.push({ id: 'o1', legs: [{ contract: market.long }, { contract: market.short }], status: 'cancelled' });
  market.now += 20 * MINUTE;
  const second = await buyTicket(dir, market, plan, true);
  const result = await buy(second);
  assert.deepEqual([result.approved[0].limit, result.newTradesToday.approved], [2.1, 210], 'counted once toward the day');
  await recordRobinhoodOrder({ dir, ticket: second, orderId: 'o2' });
  market.orders.push({ id: 'o2', legs: [{ contract: market.long }, { contract: market.short }], status: 'cancelled' });
  market.now += 20 * MINUTE;
  await assert.rejects(buyTicket(dir, market, plan, true), /already had its one step-up/);
  // A plain new entry ticket for the same trade is not a way around that.
  await assert.rejects(buy(await buyTicket(dir, market, plan)), /XYZ already had a buy approved today, so another buy needs Mathew/);
}));

test('a stock already bought or sold today is not bought again on its own', () => inTemp(async dir => {
  const market = spreadMarket();
  await enter(dir, market);
  await writeJsonAtomic(join(dir, 'approval-sold.json'), { ticketId: 'sold', proposalId: 'p-old', ticker: 'XYZ', side: 'sell_to_close',
    amount: 80, standing: 'SELL_RULE', approvedAt: new Date(START + 5 * MINUTE).toISOString() });
  market.positions.length = 0;
  market.now += 30 * MINUTE;
  const plan = await propose(dir, market);
  const ticket = await buyTicket(dir, market, plan);
  await assert.rejects(approveBuy({ dir, ticket, plan, labels: JEV.call, now: market.now }), /XYZ already had a sale approved today.*type place XYZ/);
}));

test('approve-buy never sells', () => inTemp(async dir => {
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  market.now += MINUTE;
  const ticket = await buildTicket({ dir, broker: marketBroker(market), plan, side: 'sell_to_close', now: market.now });
  await assert.rejects(approveBuy({ dir, ticket, plan, labels: JEV.call, now: market.now }), /Only a buy can use approve-buy/);
}));

test('the approve-buy command reads the proposal and the labels file itself', () => inTemp(async (dir, root) => {
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const ticket = await buyTicket(dir, market, plan);
  const command = () => run(process.execPath, ['--import', resolve('test/helpers/fixed-clock.mjs'), resolve('src/swing-cli.mjs'), 'approve-buy', ticket.id],
    { cwd: root, env: { ...process.env, TEST_NOW: String(market.now) } });
  await assert.rejects(command(), /Jev labels not found for this proposal/);
  await writeJsonAtomic(join(root, 'outputs/analysis-runs/analysis-1/jev/labels.json'), JEV.call);
  const result = JSON.parse((await command()).stdout);
  assert.deepEqual([result.approved[0].ticker, result.approved[0].robinhoodPlace.direction, result.jev.label], ['XYZ', 'debit', 'BUY']);
}));
