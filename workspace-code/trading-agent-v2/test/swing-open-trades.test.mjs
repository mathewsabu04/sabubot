import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_OPEN_TRADES, approveBuy, approveTickets } from '../src/swing/approvals.mjs';
import { createSnapshotBroker, occSymbol } from '../src/swing/snapshot.mjs';
import { buildTicket } from '../src/swing/tickets.mjs';
import { writeJsonAtomic } from '../src/storage/json-files.mjs';
import { CLEAR, EXP, START, enter, marketBroker, propose, snapshotOf, spreadMarket } from './helpers/spread-market.mjs';

// No more than $900 in open trades at once (Mathew's decision, 2026-12-28).
const MINUTE = 60_000;
const DAY = 86_400_000;
const LABELS = { analysisRunId: 'analysis-1', labeledAt: new Date(START - 30 * MINUTE).toISOString(), closeCallLine: 0.6,
  labels: [{ ticker: 'XYZ', jevChoice: 'BUY', finalLabel: 'BUY', closeCall: false, confirmedNews: ['https://example.com/news'], newConfirmedNews: ['https://example.com/news'],
    probabilities: { BUY: 0.8, SELL: 0, NO_ACTION: 0.2 } }] };

async function inTemp(work) {
  const dir = await mkdtemp(join(tmpdir(), 'swing-open-trades-'));
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let count = 0;
/** Another stock's trade: its entry ticket and recorded order, the order at Robinhood, and (when held) both legs. */
async function otherTrade(dir, market, ticker, amount, { fill = amount / 100, status = 'filled', held = true, approvedAt, daysAgo = 5 } = {}) {
  const id = String(count += 1).padStart(32, '0');
  const contracts = { long: occSymbol(ticker, EXP, 'call', 50), short: occSymbol(ticker, EXP, 'call', 55) };
  const proposalId = `p-${id}`;
  await writeJsonAtomic(join(dir, `ticket-${id}.json`), { id, proposalId, ticker, side: 'buy_to_open', contracts, limit: amount / 100,
    estimatedAmount: amount, createdAt: new Date(START - daysAgo * DAY).toISOString(), expiresAt: new Date(START - daysAgo * DAY + 15 * MINUTE).toISOString() });
  await writeJsonAtomic(join(dir, `attempt-${proposalId}-buy_to_open.json`), { ticketId: id, orderId: `rh-${id}`, venue: 'robinhood' });
  if (approvedAt) {
    await writeJsonAtomic(join(dir, `approval-${id}.json`), { ticketId: id, proposalId, ticker, side: 'buy_to_open', amount,
      approvedAt: new Date(approvedAt).toISOString() });
  }
  if (status) market.orders.push({ id: `rh-${id}`, legs: [{ contract: contracts.long }, { contract: contracts.short }], status,
    ...(status === 'filled' ? { filledPrice: fill, filledQuantity: 1 } : {}) });
  if (held) market.positions.push({ contract: contracts.long, quantity: 1 }, { contract: contracts.short, quantity: -1 });
}

/** A fresh $200 XYZ buy ticket, and both ways it can be approved. */
async function xyz(dir, market) {
  const plan = await propose(dir, market);
  const ticket = await buildTicket({ dir, broker: marketBroker(market), plan, side: 'buy_to_open', maxDebit: 300, earnings: CLEAR, now: market.now });
  return { ticket, auto: () => approveBuy({ dir, ticket, plan, labels: LABELS, now: market.now }),
    typed: () => approveTickets({ dir, action: 'place', names: ['XYZ'], now: market.now }) };
}
const approvals = async dir => (await readdir(dir)).filter(name => name.startsWith('approval-'));

test('trades still held count at what they cost, and a buy past $900 is refused both ways', () => inTemp(async base => {
  assert.equal(MAX_OPEN_TRADES, 900);
  const full = join(base, 'full');
  const market = spreadMarket();
  await otherTrade(full, market, 'NVDA', 300, { fill: 2.9 });
  await otherTrade(full, market, 'SNPS', 300);
  await otherTrade(full, market, 'AMD', 120);
  const over = await xyz(full, market);
  await assert.rejects(over.auto(), /\$910 in open trades, over the \$900 limit \(\$710 already open: .*NVDA \$290.*\)\. Place nothing and tell Mathew/);
  await assert.rejects(over.typed(), /\$910 in open trades, over the \$900 limit.*Ask Mathew which to place/);
  assert.deepEqual(await approvals(full), []);

  const room = join(base, 'room');
  const exact = spreadMarket();
  await otherTrade(room, exact, 'NVDA', 300);
  await otherTrade(room, exact, 'SNPS', 300);
  await otherTrade(room, exact, 'AMD', 100);
  assert.deepEqual((await (await xyz(room, exact)).auto()).openTrades, { total: 900, limit: 900 });
}));

test('a trade that is no longer held stops counting, even one Mathew sold by hand', () => inTemp(async dir => {
  const market = spreadMarket();
  for (const ticker of ['ANT', 'NVDA', 'SNPS']) await otherTrade(dir, market, ticker, 300, { held: false });
  await otherTrade(dir, market, 'AMD', 300, { status: 'cancelled', held: false });
  assert.deepEqual((await (await xyz(dir, market)).auto()).openTrades, { total: 200, limit: 900 });
}));

test('contracts sold by hand and bought again count once, at the newer price', () => inTemp(async dir => {
  const market = spreadMarket();
  await otherTrade(dir, market, 'ANT', 300, { held: false, daysAgo: 12 });
  await otherTrade(dir, market, 'ANT', 250, { daysAgo: 3 });
  assert.deepEqual((await xyz(dir, market)).ticket.openTrades.trades.map(trade => [trade.ticker, trade.amount]), [['ANT', 250]]);
}));

test('a working buy, an old fill Robinhood no longer lists, and a spread missing one leg all still count', () => inTemp(async dir => {
  const market = spreadMarket();
  await otherTrade(dir, market, 'NVDA', 280, { status: 'confirmed', held: false });
  await otherTrade(dir, market, 'SNPS', 270, { status: null });
  await otherTrade(dir, market, 'AMD', 260);
  market.positions.pop(); // AMD's short leg was assigned early
  const { ticket, auto } = await xyz(dir, market);
  assert.deepEqual(ticket.openTrades.trades.map(trade => trade.amount).sort(), [260, 270, 280]);
  assert.deepEqual(ticket.openTrades.unknown, []);
  await assert.rejects(auto(), /\$1010 in open trades/);
}));

test("today's buys count on top of older trades, once each, even if the snapshot is from before them", () => inTemp(async dir => {
  const market = spreadMarket();
  await otherTrade(dir, market, 'NVDA', 300);
  await otherTrade(dir, market, 'SNPS', 200, { approvedAt: START - 10 * MINUTE, daysAgo: 0 });
  const { auto } = await xyz(dir, market);
  // Approved after XYZ's ticket was made, so its snapshot can't show it.
  await writeJsonAtomic(join(dir, 'approval-later.json'), { ticketId: 'later', proposalId: 'p-later', ticker: 'AMD', side: 'buy_to_open',
    amount: 250, approvedAt: new Date(START).toISOString() });
  await assert.rejects(auto(), /\$950 in open trades, over the \$900 limit \(\$750 already open: NVDA \$300, today's buys \$450\)/);
  await rm(join(dir, 'approval-later.json'));
  assert.deepEqual((await auto()).openTrades, { total: 700, limit: 900 });
}));

test("options code can't price stop automatic buys and are shown when Mathew types place", () => inTemp(async dir => {
  const market = spreadMarket();
  market.positions.push({ contract: occSymbol('TSM', EXP, 'call', 200), quantity: 1 });
  market.orders.push({ id: 'by-hand', legs: [{ contract: occSymbol('AMD', EXP, 'call', 90), positionEffect: 'open' }], status: 'confirmed' },
    { id: 'closing', legs: [{ contract: occSymbol('ANT', EXP, 'call', 90), positionEffect: 'close' }], status: 'confirmed' });
  const { auto, typed } = await xyz(dir, market);
  await assert.rejects(auto(), /AMD and TSM options that did not come from our tickets.*type place XYZ/);
  assert.deepEqual((await typed()).openTrades, { total: 200, limit: 900, notCounted: ['AMD', 'TSM'] });
}));

test('no positions or orders reply means no ticket, and a full account never blocks a sale', () => inTemp(async dir => {
  const market = spreadMarket();
  const plan = await propose(dir, market);
  const names = ['get_portfolio', 'get_option_quotes-1', 'get_option_quotes-2', 'get_option_positions', 'get_option_orders'];
  const build = without => buildTicket({ dir, plan, side: 'buy_to_open', maxDebit: 300, earnings: CLEAR, now: market.now,
    broker: createSnapshotBroker({ ...snapshotOf(market), rawFiles: names.filter(name => name !== without).map(name => ({ name: `${name}.json` })) }, market.now) });
  await assert.rejects(build('get_option_positions'), /BLOCKED: the capture has no get_option_positions reply/);
  await assert.rejects(build('get_option_orders'), /BLOCKED: the capture has no get_option_orders reply/);
  assert.deepEqual((await build()).openTrades, { trades: [], unknown: [] });

  const sale = join(dir, 'sale');
  const { plan: held } = await enter(sale, market);
  for (const ticker of ['NVDA', 'SNPS', 'AMD', 'TSM']) await otherTrade(sale, market, ticker, 300);
  market.now += MINUTE;
  await buildTicket({ dir: sale, broker: marketBroker(market), plan: held, side: 'sell_to_close', now: market.now });
  assert.equal((await approveTickets({ dir: sale, action: 'close', names: ['XYZ'], now: market.now })).approved.length, 1);
}));
