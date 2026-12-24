// Shared fixture for spread tests: a Robinhood snapshot market that tests change between steps.
import { join } from 'node:path';
import { writeJsonAtomic } from '../../src/storage/json-files.mjs';
import { planSpread, screenSpreads } from '../../src/swing/plans.mjs';
import { createSnapshotBroker, occSymbol } from '../../src/swing/snapshot.mjs';
import { buildTicket, recordRobinhoodOrder } from '../../src/swing/tickets.mjs';

export const START = Date.parse('2026-11-30T17:30:00Z');
export const EXP = '2027-01-06';
export const report = { run_id: 'analysis-1', source: { run_id: 'research-1' } };
/** What the earnings lookup returns when XYZ is clear for the whole hold. Entries need it; closes never do. */
export const CLEAR = { ticker: 'XYZ', latestExit: '2027-02-26', line: 'XYZ is clear of earnings.' };
export const summary = { ticker: 'XYZ', keyEvidence: [], evidenceAssessment: 'Confirmed new cloud order.' };

/** Strikes for a direction: the long leg at the money, the short leg $5 further out, one more $5 out. */
export const strikesFor = type => (type === 'call' ? { long: 100, short: 105, far: 110 } : { long: 100, short: 95, far: 90 });
export const contractFor = (type, strike) => occSymbol('XYZ', EXP, type, strike);

/**
 * A market for XYZ at $100. The long leg is 4.90 x 5.10, the short leg 2.90 x 3.10, so the spread's
 * natural bid is 1.80, natural ask 2.20, and mark 2.00 (it enters at $2.00, worth up to $5.00).
 */
export function spreadMarket({ type = 'call' } = {}) {
  const strikes = strikesFor(type);
  return {
    now: START, spot: 100, type, marketOpen: true, buyingPower: 1000,
    quotes: { [strikes.long]: { bid: 4.9, ask: 5.1 }, [strikes.short]: { bid: 2.9, ask: 3.1 }, [strikes.far]: { bid: 1.6, ask: 1.75 } },
    history: {}, positions: [], orders: [],
    long: contractFor(type, strikes.long), short: contractFor(type, strikes.short)
  };
}

/** Moves the long leg so the spread's mark is `mark` (natural bid mark - 0.20, natural ask mark + 0.20). */
export function setMark(market, mark) {
  const strike = strikesFor(market.type).long;
  market.quotes[strike] = { bid: Number((2.9 + mark).toFixed(2)), ask: Number((3.1 + mark).toFixed(2)) };
}

export function snapshotOf(market) {
  const asOf = new Date(market.now - 60_000).toISOString();
  return {
    source: 'robinhood-mcp', capturedAt: asOf, marketOpen: market.marketOpen, buyingPower: market.buyingPower,
    quotes: [{ symbol: 'XYZ', last: market.spot, asOf }],
    options: Object.entries(market.quotes).map(([strike, quote]) => ({
      underlying: 'XYZ', expiration: EXP, type: market.type, strike: Number(strike), bid: quote.bid, ask: quote.ask,
      asOf: quote.asOf ?? asOf, openInterest: quote.openInterest ?? 400, volume: quote.volume ?? 20,
      instrumentId: `inst-${strike}`
    })),
    history: market.history, positions: market.positions, orders: market.orders
  };
}

/** A broker that reads the market as it is at each call, the way a fresh snapshot would. */
export function marketBroker(market) {
  const current = () => createSnapshotBroker(snapshotOf(market), market.now);
  const broker = { venue: 'robinhood', get capturedAt() { return current().capturedAt; } };
  for (const key of ['clock', 'quotes', 'history', 'expirations', 'chain', 'optionBuyingPower', 'positions', 'orders', 'order']) {
    broker[key] = (...args) => current()[key](...args);
  }
  return broker;
}

/** Screens XYZ and saves a proposal for the default long and short legs. */
export async function propose(dir, market, { exitDate = '2026-12-28', invalidation, saveScreen = false } = {}) {
  const screen = await screenSpreads({ broker: marketBroker(market), report, summary, type: market.type, now: market.now });
  if (saveScreen) await writeJsonAtomic(join(dir, 'screen-analysis-1-XYZ.json'), screen);
  const plan = planSpread(screen, { long: market.long, short: market.short, exitDate,
    invalidation: invalidation ?? (market.type === 'call' ? 90 : 110),
    earnings: CLEAR }, market.now);
  await writeJsonAtomic(join(dir, `proposal-${plan.id}.json`), plan);
  return plan;
}

/**
 * Builds a ticket, records an order for it, and has Robinhood fill it at the ticket's limit: the
 * snapshot then shows the filled two-leg order and the legs held (long +1, short -1) or closed.
 */
export async function fill(dir, market, plan, side) {
  const ticket = await buildTicket({ dir, broker: marketBroker(market), plan, side, maxDebit: 300, now: market.now,
    ...(side === 'buy_to_open' ? { earnings: CLEAR } : {}) });
  const orderId = `order-${market.orders.length + 1}`;
  await recordRobinhoodOrder({ dir, ticket, orderId });
  market.orders.push({ id: orderId, legs: [{ contract: market.long }, { contract: market.short }],
    direction: side === 'buy_to_open' ? 'debit' : 'credit', status: 'filled', filledPrice: ticket.limit, filledQuantity: 1 });
  if (side === 'buy_to_open') market.positions.push({ contract: market.long, quantity: 1 }, { contract: market.short, quantity: -1 });
  else market.positions.length = 0;
  return ticket;
}

/** Proposes and fills the entry: one spread at $2.00. */
export async function enter(dir, market, options) {
  const plan = await propose(dir, market, options);
  const ticket = await fill(dir, market, plan, 'buy_to_open');
  return { plan, ticket };
}
