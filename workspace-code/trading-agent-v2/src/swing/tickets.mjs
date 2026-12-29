import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { TICKET_LIFE_MINUTES, clockTime, readAll } from './approvals.mjs';
import {
  CLOSE_MAX_GAP, ENTRY_MAX_GAP, ceilCent, closeMidLimit, dateOnly, describeOptionQuote, earningsConflict, isSpreadPlan, legContracts,
  midLimit, spreadQuote, underlyingPrice
} from './plans.mjs';
import { priceMoveFor } from './price-move.mjs';

/**
 * Order tickets for debit spreads. A ticket holds the exact arguments for Robinhood's order
 * review and expires after 15 minutes; the arguments for placing it come only from approvals.mjs,
 * after Mathew's "place" or "close" message, a selling rule, or a top pick from Jev. This code never
 * places, confirms, or cancels an order.
 */

const ACTIVE = new Set(['pending', 'open', 'partially_filled', 'pending_cancel', 'pending_replace']);
const UNFILLED_DONE = new Set(['canceled', 'expired', 'rejected']);
/** An order that ended (cancelled, expired, or rejected) with nothing filled. */
export const endedUnfilled = order => Boolean(order) && UNFILLED_DONE.has(order.status) && !(Number(order.exec_quantity) > 0);
const round2 = value => Math.round(value * 100) / 100;
/** The most an entry may ever pay: the proposal's natural ask. */
const maxLimitOf = plan => round2(plan.maxLimit ?? plan.ask);
const attemptPath = (dir, proposalId, side) => join(dir, `attempt-${proposalId}-${side}.json`);

/** When the trade was entered and the stock price then: from its entry ticket, else its proposal. */
export const entryFor = async (dir, plan) => {
  const attempt = await readJson(attemptPath(dir, plan.id, 'buy_to_open'));
  const ticket = attempt?.ticketId ? await readJson(join(dir, `ticket-${attempt.ticketId}.json`)) : null;
  return { enteredAt: ticket?.createdAt ?? plan.createdAt, entryPrice: ticket?.stockPrice ?? plan.spot };
};

export const enteredAtFor = async (dir, plan) => (await entryFor(dir, plan)).enteredAt;

export function requireSpread(plan) {
  if (!isSpreadPlan(plan)) {
    throw new Error('This proposal is a single option from before spreads. Ask Trading Analysis for a new spread proposal');
  }
  return plan;
}

/** Signed quantity held of one contract (short legs are negative). */
export const heldQuantity = (positions, contract) => positions
  .filter(position => position.symbol === contract)
  .reduce((sum, position) => sum + Number(position.quantity), 0);

async function conditions(broker, plan, side, now = Date.now()) {
  const opening = side === 'buy_to_open';
  const [longContract, shortContract] = legContracts(plan);
  const symbols = opening ? `${plan.ticker},${longContract},${shortContract}` : `${longContract},${shortContract}`;
  const [clock, quotes, positions, orders] = await Promise.all([
    broker.clock(), broker.quotes(symbols), broker.positions(), broker.orders()
  ]);
  if (clock?.state !== 'open') throw new Error('BLOCKED: the Robinhood snapshot says the market is closed');
  if (plan.expiration <= dateOnly(now)) throw new Error('The spread is at expiration');
  const legs = {};
  for (const [role, contract] of [['long', longContract], ['short', shortContract]]) {
    const described = describeOptionQuote(quotes.find(item => item.symbol === contract), now,
      opening ? ENTRY_MAX_GAP : CLOSE_MAX_GAP);
    if (!described.ok) {
      if (described.issue !== 'gap') {
        throw new Error(`BLOCKED: the Robinhood quote for the ${role} leg ${contract} is ${described.issue}`);
      }
      throw new Error(`The ${role} leg ${contract} has a bid-ask gap over ${(opening ? ENTRY_MAX_GAP : CLOSE_MAX_GAP) * 100}%`);
    }
    legs[role] = { bid: described.bid, ask: described.ask, asOf: described.asOf, gap: described.gap };
  }
  let stock = null;
  if (opening) {
    stock = underlyingPrice(quotes.find(item => item.symbol === plan.ticker), now);
    if (stock === null) throw new Error(`BLOCKED: the Robinhood stock quote for ${plan.ticker} is missing or stale`);
    if (plan.type === 'call' ? stock <= plan.invalidation : stock >= plan.invalidation) {
      throw new Error('The stock has crossed the invalidation price; the thesis is invalidated');
    }
  }
  if (orders.some(order => ACTIVE.has(order.status) && order.underlying === plan.ticker)) {
    throw new Error(`There is already a working order for ${plan.ticker}`);
  }
  if (opening && positions.some(position => position.underlying === plan.ticker && Number(position.quantity) !== 0)) {
    throw new Error(`There is already a position in ${plan.ticker} options`);
  }
  if (!opening && !(heldQuantity(positions, longContract) >= 1 && heldQuantity(positions, shortContract) <= -1)) {
    throw new Error('Both legs of the spread must be held to close it (long leg +1, short leg -1). Never close one leg alone; tell Mathew');
  }
  return { quote: { ...legs, ...spreadQuote(legs.long, legs.short) }, stock };
}

/**
 * What is in open trades in this snapshot, for the open-trades limit (approvals.mjs): each spread
 * still held, at its net fill price, and each entry order still working, at its limit. It goes by
 * what Robinhood shows is held, so a trade Mathew sold by hand stops counting. `unknown` names the
 * stocks with contracts or working orders that our tickets don't explain, whose cost code can't tell.
 */
async function openTrades(dir, broker) {
  for (const tool of ['get_option_positions', 'get_option_orders']) {
    if (broker.replies && !broker.replies.includes(tool)) throw new Error(`BLOCKED: the capture has no ${tool} reply, so what is already open is unknown. Capture again`);
  }
  const [positions, orders, attempts, tickets] = await Promise.all([
    broker.positions(), broker.orders(), readAll(dir, 'attempt-'), readAll(dir, 'ticket-')
  ]);
  const ticketOf = new Map(tickets.map(ticket => [ticket.id, ticket]));
  const orderOf = new Map(orders.map(order => [order.id, order]));
  const left = new Map();
  for (const { symbol, underlying, quantity } of positions) {
    left.set(symbol, { underlying, quantity: (left.get(symbol)?.quantity ?? 0) + Number(quantity) });
  }
  const holds = (contract, sign) => (left.get(contract)?.quantity ?? 0) * sign > 0;

  const trades = [];
  // Newest first: contracts bought again after a sale by hand belong to the newer trade.
  const entries = attempts.map(attempt => ({ ticket: ticketOf.get(attempt.ticketId), order: orderOf.get(String(attempt.orderId)) }))
    .filter(({ ticket }) => ticket?.side === 'buy_to_open' && ticket.contracts)
    .sort((a, b) => b.ticket.createdAt.localeCompare(a.ticket.createdAt));
  for (const { ticket, order } of entries) {
    const working = ACTIVE.has(order?.status);
    const legs = [[ticket.contracts.long, 1], [ticket.contracts.short, -1]].filter(([contract, sign]) => holds(contract, sign));
    if (!working && (endedUnfilled(order) || !legs.length)) continue;
    if (!working) for (const [contract, sign] of legs) left.get(contract).quantity -= sign;
    const fill = order?.status === 'filled' ? Number(order.avg_fill_price) : 0;
    trades.push({ ticker: ticket.ticker, proposalId: ticket.proposalId, amount: fill > 0 ? Math.round(fill * 100) : ticket.estimatedAmount });
  }

  const recorded = new Set(attempts.map(attempt => String(attempt.orderId)));
  const strangers = orders.filter(order => ACTIVE.has(order.status) && !recorded.has(order.id) &&
    !order.legs.every(leg => leg.positionEffect === 'close'));
  const unknown = [...[...left.values()].filter(item => item.quantity !== 0), ...strangers].map(item => item.underlying);
  return { trades, unknown: [...new Set(unknown)].sort() };
}

/**
 * The one allowed step-up for an entry that did not fill: the earlier entry order must be
 * cancelled, expired, or rejected with nothing filled, and it must not itself be a step-up.
 */
async function priorEntry({ dir, broker, plan }) {
  const attempt = await readJson(attemptPath(dir, plan.id, 'buy_to_open'));
  if (!attempt?.orderId) throw new Error('No recorded entry order to step up from; use a normal entry ticket');
  const prior = await readJson(join(dir, `ticket-${attempt.ticketId}.json`));
  if (!prior) throw new Error('The earlier entry ticket is missing');
  if (prior.retryOf) throw new Error('This entry already had its one step-up; ask Mathew before trying again');
  const order = await broker.order(attempt.orderId);
  if (!endedUnfilled(order)) {
    throw new Error(`The earlier entry order ${attempt.orderId} is ${order?.status ?? 'not in the snapshot'}; cancel it first (it must show cancelled, expired, or rejected with nothing filled)`);
  }
  return prior;
}

/**
 * The last close order for this trade, if any. A new close, or the one step-down to the natural
 * bid, may follow it only once it shows cancelled, expired, or rejected with nothing filled.
 */
async function priorClose({ dir, broker, plan, retry }) {
  const attempt = await readJson(attemptPath(dir, plan.id, 'sell_to_close'));
  if (!attempt?.orderId) {
    if (retry) throw new Error('No recorded close order to step down from; use a normal close ticket');
    return null;
  }
  const prior = await readJson(join(dir, `ticket-${attempt.ticketId}.json`));
  if (!prior) throw new Error('The earlier close ticket is missing');
  const order = await broker.order(attempt.orderId);
  if (order?.status === 'filled') throw new Error('This spread is already closed');
  if (!endedUnfilled(order)) {
    throw new Error(`The earlier close order ${attempt.orderId} is ${order?.status ?? 'not in the snapshot'}; cancel it first (it must show cancelled, expired, or rejected with nothing filled)`);
  }
  if (retry && prior.retryOf) {
    throw new Error(`This close already stepped down to the natural bid; start a new close with ticket ${plan.id} close`);
  }
  return prior;
}

/**
 * Builds an entry, step-up, close, or step-down ticket from a fresh snapshot. Entries go in at
 * the spread's current midpoint; the one step-up goes halfway from the last limit to the natural
 * ask, never above the proposal's natural ask. Closes start at the midpoint (rounded down); the
 * one step-down sells at the natural bid, so a trade can always be sold. Entries also need a fresh
 * `earnings` window, because a report date can move after the proposal; closes never look at it.
 */
export async function buildTicket({ dir, broker, plan, side, maxDebit, earnings, retry = false, now = Date.now() }) {
  requireSpread(plan);
  if (broker?.venue !== 'robinhood') throw new Error('BLOCKED: tickets need a Robinhood snapshot');
  const opening = side === 'buy_to_open';
  if (!opening && side !== 'sell_to_close') throw new Error('Use entry, entry-retry, close, or close-retry');
  if (opening && plan.exitDate <= dateOnly(now)) throw new Error('The planned exit is due');
  const conflict = opening ? earningsConflict(earnings, { ticker: plan.ticker, exitDate: plan.exitDate }) : null;
  if (conflict) throw new Error(`No entry: ${conflict}. Ask Trading Analysis for a new proposal`);
  if (!opening) {
    const entry = await readJson(attemptPath(dir, plan.id, 'buy_to_open'));
    if (!entry?.orderId || (await broker.order(entry.orderId))?.status !== 'filled') {
      throw new Error('A filled entry from this proposal is required to close');
    }
  }
  const prior = opening
    ? (retry ? await priorEntry({ dir, broker, plan }) : null)
    : await priorClose({ dir, broker, plan, retry });
  const { quote, stock } = await conditions(broker, plan, side, now);
  const extra = {};
  let limit;
  if (opening) {
    extra.maxLimit = maxLimitOf(plan);
    // The health check's entry-day support or resistance is measured from this price.
    extra.stockPrice = stock;
    limit = prior
      ? Math.min(quote.ask, extra.maxLimit, Math.max(ceilCent((prior.limit + quote.ask) / 2), ceilCent(prior.limit + 0.01)))
      : midLimit(quote.bid, quote.ask);
    if (prior && !(limit > prior.limit)) {
      throw new Error(`No room to step up: the last limit was $${prior.limit} and the natural ask is $${quote.ask} (proposal $${extra.maxLimit})`);
    }
    if (prior) extra.retryOf = prior.id;
    if (!(limit <= extra.maxLimit)) {
      throw new Error(`The limit $${limit} is above the proposal's natural ask of $${extra.maxLimit}; the price moved up. Ask Trading Analysis for a new proposal`);
    }
    if (!Number.isFinite(maxDebit) || maxDebit <= 0) throw new Error('Set SWING_MAX_DEBIT_USD for entries');
    const buyingPower = await broker.optionBuyingPower();
    const cost = Math.round(limit * 100);
    if (cost > maxDebit || !Number.isFinite(buyingPower) || cost > buyingPower) {
      throw new Error('The spread costs more than SWING_MAX_DEBIT_USD or the available option buying power');
    }
    extra.openTrades = await openTrades(dir, broker);
    // How far the stock moved since the news, at this ticket's price. Shown to Mathew; never a check.
    const mid = leg => (leg.bid + leg.ask) / 2;
    extra.priceMove = priceMoveFor({ priceMove: plan.priceMove, plan, limit, spot: stock,
      mids: { long: mid(quote.long), short: mid(quote.short) }, now });
  } else {
    if (!(quote.bid >= 0.01)) {
      throw new Error(`The spread has no bid to sell into right now (long bid minus short ask is $${quote.bid}). Capture again later; never close one leg alone`);
    }
    limit = retry ? quote.bid : closeMidLimit(quote.bid, quote.ask);
    extra.naturalBid = quote.bid;
    // The step-down follows the unfilled midpoint close; a new close follows any older unfilled one.
    if (prior) extra[retry ? 'retryOf' : 'replaces'] = prior.id;
  }
  const id = randomUUID().replaceAll('-', '');
  // Exact arguments for the Action agent's Robinhood MCP calls, in the tools' own field names.
  // review_option_order takes robinhoodOrder. The fields for place_option_order come from the
  // approve commands (approvals.mjs), once Mathew or one of his standing approvals covers this ticket.
  const robinhoodOrder = {
    legs: [
      { option_id: String(plan.legs.long.instrumentId), side: opening ? 'buy' : 'sell',
        position_effect: opening ? 'open' : 'close', ratio_quantity: 1 },
      { option_id: String(plan.legs.short.instrumentId), side: opening ? 'sell' : 'buy',
        position_effect: opening ? 'open' : 'close', ratio_quantity: 1 }
    ],
    direction: opening ? 'debit' : 'credit',
    type: 'limit', quantity: '1', price: limit.toFixed(2), time_in_force: 'gfd', market_hours: 'regular_hours'
  };
  const expiresAt = now + TICKET_LIFE_MINUTES * 60_000;
  const ticket = {
    id, proposalId: plan.id, ticker: plan.ticker, strategy: plan.strategy, side, quantity: 1,
    contracts: { long: plan.legs.long.contract, short: plan.legs.short.contract },
    limit, ...extra, quote, estimatedAmount: Math.round(limit * 100),
    exitDate: plan.exitDate, invalidation: plan.invalidation, snapshotAt: new Date(broker.capturedAt).toISOString(),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(expiresAt).toISOString(),
    approval: { mathewTypes: `${opening ? 'place' : 'close'} ${plan.ticker}`, before: clockTime(expiresAt) },
    environment: 'robinhood-live', robinhoodOrder
  };
  await writeJsonAtomic(join(dir, `ticket-${ticket.id}.json`), ticket);
  return ticket;
}

/**
 * Records the Robinhood order ID the Action agent received after placing a ticket. Fills and
 * status are read later from Robinhood snapshots.
 */
export async function recordRobinhoodOrder({ dir, ticket, orderId }) {
  if (ticket.environment !== 'robinhood-live') throw new Error('Only Robinhood tickets can record an order');
  if (!/^[A-Za-z0-9-]{1,64}$/.test(orderId ?? '')) throw new Error('Supply the Robinhood order ID');
  const path = attemptPath(dir, ticket.proposalId, ticket.side);
  const follows = ticket.retryOf ?? ticket.replaces;
  if (follows) {
    // A step-up, step-down, or new close replaces the earlier, unfilled order (checked when the
    // ticket was made). The chain of earlier orders is kept under `previous`.
    const earlier = await readJson(path);
    if (earlier?.ticketId !== follows) {
      throw new Error(ticket.side === 'buy_to_open'
        ? 'This step-up ticket does not follow the recorded entry order'
        : 'This close ticket does not follow the recorded close order');
    }
    const previous = { ticketId: earlier.ticketId, orderId: earlier.orderId, ...(earlier.previous ? { previous: earlier.previous } : {}) };
    await writeJsonAtomic(path, { ticketId: ticket.id, orderId, venue: 'robinhood', previous });
    return { ticketId: ticket.id, orderId, recorded: true, replaced: earlier.orderId };
  }
  const file = await open(path, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('This proposal and side already have a recorded order');
    throw error;
  });
  await file.close();
  await writeJsonAtomic(path, { ticketId: ticket.id, orderId, venue: 'robinhood' });
  return { ticketId: ticket.id, orderId, recorded: true };
}

export async function orderStatus({ dir, broker, ticket }) {
  const attempt = await readJson(attemptPath(dir, ticket.proposalId, ticket.side));
  if (!attempt?.orderId || attempt.ticketId !== ticket.id) return { ticketId: ticket.id, status: 'NOT_RECORDED' };
  const order = await broker.order(attempt.orderId);
  return { ticketId: ticket.id, orderId: attempt.orderId, status: order?.status ?? 'NOT_IN_SNAPSHOT',
    filledQuantity: order?.exec_quantity ?? null, filledPrice: order?.avg_fill_price ?? null };
}
