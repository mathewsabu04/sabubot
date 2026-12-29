import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { MAX_DAILY_ENTRIES, TICKET_LIFE_MINUTES, approveTickets } from '../src/swing/approvals.mjs';
import { buildTicket, recordRobinhoodOrder } from '../src/swing/tickets.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';
import { CLEAR, START, enter, marketBroker, propose, setMark, spreadMarket } from './helpers/spread-market.mjs';

const MINUTE = 60_000;
const ids = result => result.approved.map(item => item.ticketId);
const hex = number => String(number).padStart(32, '0');

async function inTemp(work) {
  const dir = await mkdtemp(join(tmpdir(), 'swing-approve-'));
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Saves a bare ticket, so tests can line up several stocks. */
async function saveTicket(dir, number, ticker, { side = 'buy_to_open', amount = 250, at = START, proposalId = `p-${number}`,
  openTrades = { trades: [], unknown: [] } } = {}) {
  const ticket = { id: hex(number), proposalId, ticker, side, strategy: 'bull_call_spread', limit: amount / 100, estimatedAmount: amount,
    ...(side === 'buy_to_open' ? { openTrades } : {}),
    snapshotAt: new Date(at - MINUTE).toISOString(), createdAt: new Date(at).toISOString(),
    expiresAt: new Date(at + TICKET_LIFE_MINUTES * MINUTE).toISOString(), robinhoodOrder: { price: (amount / 100).toFixed(2) } };
  await writeJsonAtomic(join(dir, `ticket-${ticket.id}.json`), ticket);
  return ticket;
}

const approver = dir => (message, now = START + MINUTE) => {
  const [action, ...names] = message.split(' ');
  return approveTickets({ dir, action, names, now });
};
const approvals = async dir => (await readdir(dir)).filter(name => name.startsWith('approval-'));

test('"place XYZ" approves the one real ticket, once, and only then gives the fields for placing it', () => inTemp(async dir => {
  const approve = approver(dir);
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const ticket = await buildTicket({ dir, broker: marketBroker(market), plan, side: 'buy_to_open', maxDebit: 300, earnings: CLEAR, now: START });
  assert.equal(ticket.robinhoodPlace, undefined, 'a ticket alone cannot be placed');
  assert.deepEqual(ticket.approval, { mathewTypes: 'place XYZ', before: '12:45 PM ET' });

  await assert.rejects(approve('close XYZ'), /No open close ticket for XYZ/, 'close never buys');
  const result = await approve('place xyz');
  assert.deepEqual(result.approved, [{ ticketId: ticket.id, proposalId: plan.id, ticker: 'XYZ', strategy: 'bull_call_spread',
    side: 'buy_to_open', limit: 2, amount: 200, robinhoodPlace: { ...ticket.robinhoodOrder, ref_id: ticket.id } }]);
  assert.deepEqual(result.newTradesToday, { approved: 200, limit: 900 });
  const saved = await readJson(join(dir, `approval-${ticket.id}.json`));
  assert.deepEqual([saved.request, saved.approvedAt], ['place xyz', new Date(START + MINUTE).toISOString()]);
  await assert.rejects(approve('place XYZ'), /No open place ticket for XYZ/, 'a ticket is good for one approval');
}));

test('a ticket expires after 15 minutes, and nothing is approved while the market is closed', () => inTemp(async dir => {
  const approve = approver(dir);
  assert.equal(TICKET_LIFE_MINUTES, 15);
  await saveTicket(dir, 1, 'NVDA');
  await assert.rejects(approve('place NVDA', START + 15 * MINUTE), /NVDA ticket expired at 12:45 PM ET.*show Mathew the new price/);
  assert.equal(ids(await approve('place NVDA', START + 15 * MINUTE - 1)).length, 1);

  const nearClose = Date.parse('2026-11-30T20:50:00Z'); // 3:50 PM Eastern
  await saveTicket(dir, 2, 'AMD', { at: nearClose });
  await assert.rejects(approve('place AMD', nearClose + 11 * MINUTE), /market is closed/);
  assert.equal((await approvals(dir)).length, 1);
}));

test('several stocks and "all" work, and one problem approves nothing', () => inTemp(async dir => {
  const approve = approver(dir);
  await saveTicket(dir, 1, 'NVDA');
  await saveTicket(dir, 2, 'SNPS');
  await saveTicket(dir, 3, 'ANT');
  await saveTicket(dir, 4, 'AMD', { side: 'sell_to_close' });
  await assert.rejects(approve('place NVDA and TSM'), /No open place ticket for TSM/);
  await assert.rejects(approve('place all NVDA'), /"all" works only as "place all"/);
  await assert.rejects(approve('close all'), /name each stock to close/);
  for (const bad of ['yes NVDA', 'place', 'constructor NVDA']) await assert.rejects(approve(bad), /Use approve place/);
  await assert.rejects(approve('place ../NVDA'), /not a stock ticker or ticket ID/);
  assert.deepEqual(await approvals(dir), [], 'nothing was approved by any of those');

  assert.deepEqual(ids(await approve('place NVDA, and SNPS')), [hex(1), hex(2)]);
  assert.deepEqual(ids(await approve('place all')), [hex(3)], '"place all" takes only open buys that are left');
  assert.deepEqual(ids(await approve('close AMD')), [hex(4)]);
}));

test('two open tickets for one stock need a ticket ID, and a newer ticket replaces an older one', () => inTemp(async dir => {
  const approve = approver(dir);
  await saveTicket(dir, 1, 'NVDA', { proposalId: 'a' });
  await saveTicket(dir, 2, 'NVDA', { proposalId: 'b' });
  await assert.rejects(approve('place NVDA'), /NVDA has 2 open tickets. Ask Mathew which one/);
  await assert.rejects(approve('place all'), /NVDA has more than one ticket/);

  await saveTicket(dir, 3, 'NVDA', { proposalId: 'b', at: START + MINUTE });
  await assert.rejects(approve(`place ${hex(2)}`, START + 2 * MINUTE), /No open place ticket/, 'replaced by ticket 3');
  assert.deepEqual(ids(await approve(`place ${hex(3)}`, START + 2 * MINUTE)), [hex(3)]);
  await assert.rejects(approve(`place ${hex(2)}`, START + 3 * MINUTE), /No open place ticket/, 'an approved ticket does not revive the older one');
  await assert.rejects(approve('place NVDA', START + 3 * MINUTE), /snapshot from before the last approved NVDA order/);
}));

test('new trades stop at $900 a day; closes are never blocked and a new day starts over', () => inTemp(async dir => {
  const approve = approver(dir);
  assert.equal(MAX_DAILY_ENTRIES, 900);
  for (const [index, ticker] of ['AA', 'BB', 'CC'].entries()) await saveTicket(dir, index + 1, ticker, { amount: 300 });
  assert.deepEqual((await approve('place all')).newTradesToday, { approved: 900, limit: 900 });
  await saveTicket(dir, 4, 'DD', { amount: 100 });
  await assert.rejects(approve('place DD'), /\$1000 of new trades today, over the \$900 daily limit \(\$900 already approved, \$100 asked for\)/);
  await saveTicket(dir, 5, 'EE', { side: 'sell_to_close', amount: 400 });
  assert.equal(ids(await approve('close EE')).length, 1);

  const tomorrow = START + 24 * 60 * MINUTE;
  await saveTicket(dir, 6, 'DD', { amount: 100, at: tomorrow });
  assert.equal((await approve('place DD', tomorrow + MINUTE)).newTradesToday.approved, 100);
}));

test('a step-up and a close each need a new approval, and a step-up counts once toward the day', () => inTemp(async dir => {
  const approve = approver(dir);
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const build = (side, retry = false) => buildTicket({ dir, broker: marketBroker(market), plan, side, maxDebit: 300, earnings: CLEAR, retry, now: market.now });
  const first = await build('buy_to_open');
  await approve('place XYZ');
  await recordRobinhoodOrder({ dir, ticket: first, orderId: 'o1' });
  market.orders.push({ id: 'o1', legs: [{ contract: market.long }, { contract: market.short }], status: 'cancelled' });
  market.now += 25 * MINUTE;
  await assert.rejects(approve('place XYZ', market.now), /No open place ticket/, 'the first yes does not cover a new price');
  const second = await build('buy_to_open', true);
  const result = await approve('place XYZ', market.now + MINUTE);
  assert.deepEqual([ids(result), result.newTradesToday.approved], [[second.id], 210]);
}));

test('a held trade is sold only by "close", never by "place"', () => inTemp(async dir => {
  const approve = approver(dir);
  const market = spreadMarket();
  const { plan } = await enter(dir, market);
  setMark(market, 3.1);
  market.now += MINUTE;
  const close = await buildTicket({ dir, broker: marketBroker(market), plan, side: 'sell_to_close', maxDebit: 300, now: market.now });
  assert.equal(close.approval.mathewTypes, 'close XYZ');
  const result = await approve('close XYZ', market.now + MINUTE);
  assert.deepEqual([ids(result), result.approved[0].robinhoodPlace.direction], [[close.id], 'credit']);
}));

test('the approve command refuses when no ticket matches', () => inTemp(async dir => {
  const run = promisify(execFile)(process.execPath, [resolve('src/swing-cli.mjs'), 'approve', 'place', 'NVDA'], { cwd: dir });
  await assert.rejects(run, /No open place ticket for NVDA\. Make one, show Mathew, and wait for his answer/);
}));
