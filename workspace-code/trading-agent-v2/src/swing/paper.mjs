import { createHash, randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { CLOSE_MAX_SPREAD, ENTRY_MAX_SPREAD, ceilCent, dateOnly, describeOptionQuote, midLimit, underlyingPrice } from './plans.mjs';

const ACTIVE = new Set(['pending', 'open', 'partially_filled', 'pending_cancel', 'pending_replace']);
const APPROVAL_LIFETIME = 5 * 60_000;
const digest = object => createHash('sha256').update(JSON.stringify(object)).digest('hex');
const optionRoot = symbol => String(symbol || '').replace(/\d{6}[CP]\d{8}$/, '');
const UNFILLED_DONE = new Set(['canceled', 'expired', 'rejected']);
/** The most an entry may ever pay: the proposal's ask (older proposals: their planned limit). */
const maxLimitOf = plan => Math.round((plan.maxLimit ?? plan.ask ?? plan.plannedLimit) * 100) / 100;

async function conditions(broker, plan, side, now = Date.now()) {
  const opening = side === 'buy_to_open';
  const symbols = opening ? `${plan.ticker},${plan.contract}` : plan.contract;
  const [clock, quotes, positions, orders] = await Promise.all([
    broker.clock(), broker.quotes(symbols), broker.positions(), broker.orders()
  ]);
  if (clock?.state !== 'open') {
    throw new Error(broker.venue === 'robinhood'
      ? 'BLOCKED: Robinhood snapshot says the market is closed. Refusing to use Tradier.'
      : 'Tradier reports the market is closed');
  }
  if (plan.expiration <= dateOnly(now)) throw new Error('Contract is at expiration');
  const described = describeOptionQuote(quotes.find(item => item.symbol === plan.contract), now,
    opening ? ENTRY_MAX_SPREAD : CLOSE_MAX_SPREAD);
  if (!described.ok) {
    if (broker.venue === 'robinhood' && described.issue !== 'spread') {
      throw new Error(`BLOCKED: Robinhood option quote for ${plan.contract} failed the freshness check (${described.issue}). Refusing to use Tradier.`);
    }
    throw new Error('Contract quote failed the spread or freshness check');
  }
  const quote = { bid: described.bid, ask: described.ask, asOf: described.asOf, spread: described.spread };
  if (opening) {
    const stock = underlyingPrice(quotes.find(item => item.symbol === plan.ticker), now);
    if (broker.venue === 'robinhood' && stock === null) {
      throw new Error(`BLOCKED: Robinhood stock quote for ${plan.ticker} failed the freshness check. Refusing to use Tradier.`);
    }
    if (stock === null || (plan.type === 'call' ? stock <= plan.invalidation : stock >= plan.invalidation)) {
      throw new Error('The underlying quote is unavailable or the stock thesis has been invalidated');
    }
  }
  const sameUnderlying = symbol => optionRoot(symbol) === plan.ticker;
  if (orders.some(order => ACTIVE.has(order.status) && sameUnderlying(order.option_symbol || order.symbol))) {
    throw new Error('There is already a working paper order for this underlying');
  }
  if (opening && positions.some(position => sameUnderlying(position.symbol) && Number(position.quantity) !== 0)) {
    throw new Error('There is already a paper position for this underlying');
  }
  if (side === 'sell_to_close' && !positions.some(position => position.symbol === plan.contract && position.quantity >= 1)) {
    throw new Error('The matching long paper contract is unavailable to close');
  }
  return quote;
}

async function checkLimit(broker, ticket, quote, maxDebit) {
  if (ticket.side === 'buy_to_open') {
    if (!(ticket.limit <= ticket.maxLimit)) {
      throw new Error(`The limit $${ticket.limit} is above the proposal's ask of $${ticket.maxLimit}; the price moved up. Ask Trading Analysis for a new proposal`);
    }
    if (!Number.isFinite(maxDebit) || maxDebit <= 0) throw new Error('Set SWING_MAX_DEBIT_USD for paper entries');
    const buyingPower = await broker.optionBuyingPower();
    if (ticket.estimatedAmount > maxDebit || !Number.isFinite(buyingPower) || ticket.estimatedAmount > buyingPower) {
      throw new Error('The paper debit exceeds the configured budget or available option buying power');
    }
  } else if (quote.bid < ticket.limit) {
    throw new Error('The bid fell below the approved close limit. Request a new ticket');
  }
}

/**
 * The one allowed step-up for an entry that did not fill: the earlier entry order must be
 * cancelled, expired, or rejected with nothing filled, and it must not itself be a step-up.
 */
async function priorEntry({ dir, broker, plan }) {
  const attempt = await readJson(join(dir, `attempt-${plan.id}-buy_to_open.json`));
  if (!attempt?.orderId) throw new Error('No recorded entry order to step up from; use a normal entry ticket');
  const prior = await readJson(join(dir, `ticket-${attempt.ticketId}.json`));
  if (!prior) throw new Error('The earlier entry ticket is missing');
  if (prior.retryOf) throw new Error('This entry already had its one step-up; ask Mathew before trying again');
  const order = await broker.order(attempt.orderId);
  if (!order || !UNFILLED_DONE.has(order.status) || Number(order.exec_quantity) > 0) {
    throw new Error(`The earlier entry order ${attempt.orderId} is ${order?.status ?? 'not in the snapshot'}; cancel it first (it must show cancelled, expired, or rejected with nothing filled)`);
  }
  return prior;
}

export async function previewPaper({ dir, broker, plan, side, maxDebit, retry = false, now = Date.now() }) {
  if (side === 'buy_to_open' && plan.exitDate <= dateOnly(now)) throw new Error('The planned exit is due');
  if (retry && side !== 'buy_to_open') throw new Error('Only an entry can step up its limit');
  const prior = retry ? await priorEntry({ dir, broker, plan }) : null;
  if (side === 'sell_to_close') {
    const prior = await readJson(join(dir, `attempt-${plan.id}-buy_to_open.json`));
    if (!prior?.orderId || (await broker.order(prior.orderId))?.status !== 'filled') {
      throw new Error('A filled paper entry from this proposal is required to close');
    }
  }
  const quote = await conditions(broker, plan, side, now);
  let limit = quote.bid;
  const entry = side === 'buy_to_open' ? { maxLimit: maxLimitOf(plan) } : {};
  if (side === 'buy_to_open') {
    // Entries go in at the current midpoint. The one step-up goes halfway from the last limit to
    // the ask (at least a cent higher), never above the ask or the proposal's ask.
    limit = prior
      ? Math.min(quote.ask, entry.maxLimit, Math.max(ceilCent((prior.limit + quote.ask) / 2), ceilCent(prior.limit + 0.01)))
      : midLimit(quote.bid, quote.ask);
    if (prior && !(limit > prior.limit)) {
      throw new Error(`No room to step up: the last limit was $${prior.limit} and the ask is $${quote.ask} (proposal ask $${entry.maxLimit})`);
    }
    if (prior) entry.retryOf = prior.id;
  }
  const ticket = {
    id: randomUUID().replaceAll('-', ''), proposalId: plan.id, ticker: plan.ticker, contract: plan.contract,
    side, quantity: 1, limit, ...entry, quote,
    estimatedAmount: Math.round(limit * 100),
    exitDate: plan.exitDate, invalidation: plan.invalidation, createdAt: new Date(now).toISOString(),
    environment: broker.venue === 'robinhood' ? 'robinhood-live' : 'paper'
  };
  await checkLimit(broker, ticket, quote, maxDebit);
  if (broker.venue === 'robinhood') {
    if (!plan.instrumentId) {
      throw new Error(`BLOCKED: the proposal has no Robinhood option id for ${plan.contract}. Ask Trading Analysis for a new proposal`);
    }
    // Exact arguments for the Action agent's Robinhood MCP calls, in the tools' own field names.
    // review_option_order takes robinhoodOrder. place_option_order takes robinhoodPlace: the same
    // fields plus ref_id (the ticket ID), so Robinhood never places the same ticket twice.
    const opening = side === 'buy_to_open';
    ticket.robinhoodOrder = {
      legs: [{ option_id: String(plan.instrumentId), side: opening ? 'buy' : 'sell',
        position_effect: opening ? 'open' : 'close', ratio_quantity: 1 }],
      type: 'limit', quantity: '1', price: ticket.limit.toFixed(2), time_in_force: 'gfd', market_hours: 'regular_hours'
    };
    ticket.robinhoodPlace = { ...ticket.robinhoodOrder, ref_id: ticket.id };
    await writeJsonAtomic(join(dir, `ticket-${ticket.id}.json`), ticket);
    return ticket;
  }
  const preview = await broker.place(ticket, true);
  if (preview?.result !== true) throw new Error('Tradier did not confirm the paper preview');
  ticket.fees = preview.fees ?? null;
  ticket.commission = preview.commission ?? null;
  await writeJsonAtomic(join(dir, `ticket-${ticket.id}.json`), ticket);
  return ticket;
}

/**
 * Records the Robinhood order ID the Action agent received after the user confirmed
 * the order. Fills and status are read later from Robinhood snapshots.
 */
export async function recordRobinhoodOrder({ dir, ticket, orderId }) {
  if (ticket.environment !== 'robinhood-live') throw new Error('Only Robinhood tickets can record an external order');
  if (!/^[A-Za-z0-9-]{1,64}$/.test(orderId ?? '')) throw new Error('Supply the Robinhood order ID');
  const attemptPath = join(dir, `attempt-${ticket.proposalId}-${ticket.side}.json`);
  if (ticket.retryOf) {
    // A step-up replaces the earlier, unfilled entry order (checked when the ticket was made).
    const earlier = await readJson(attemptPath);
    if (earlier?.ticketId !== ticket.retryOf) throw new Error('This step-up ticket does not follow the recorded entry order');
    await writeJsonAtomic(attemptPath, { ticketId: ticket.id, orderId, venue: 'robinhood',
      previous: { ticketId: earlier.ticketId, orderId: earlier.orderId } });
    return { ticketId: ticket.id, orderId, recorded: true, replaced: earlier.orderId };
  }
  const file = await open(attemptPath, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('This proposal and side already have a recorded order');
    throw error;
  });
  await file.close();
  await writeJsonAtomic(attemptPath, { ticketId: ticket.id, orderId, venue: 'robinhood' });
  return { ticketId: ticket.id, orderId, recorded: true };
}

export async function approvePaper({ dir, ticket, now = Date.now() }) {
  if (now - Date.parse(ticket.createdAt) > APPROVAL_LIFETIME) throw new Error('Preview a new paper ticket');
  await writeJsonAtomic(join(dir, `approval-${ticket.id}.json`), {
    ticketDigest: digest(ticket), expiresAt: now + APPROVAL_LIFETIME
  });
}

export async function submitPaper({ dir, broker, ticket, plan, maxDebit, clock = Date.now }) {
  const approved = await readJson(join(dir, `approval-${ticket.id}.json`));
  if (approved?.ticketDigest !== digest(ticket) || approved.expiresAt <= clock()) {
    throw new Error('This exact paper ticket needs a current approval');
  }
  const lock = join(dir, `submit-${ticket.ticker}.lock`);
  const file = await open(lock, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('A paper submission for this ticker needs reconciliation');
    throw error;
  });
  let unlock = true;
  try {
    const attemptPath = join(dir, `attempt-${ticket.proposalId}-${ticket.side}.json`);
    if (await readJson(attemptPath)) throw new Error('This proposal and side already attempted submission. Check its status');
    const quote = await conditions(broker, plan, ticket.side, clock());
    await checkLimit(broker, ticket, quote, maxDebit);
    if (clock() >= approved.expiresAt) {
      throw new Error('Paper ticket approval expired during revalidation');
    }
    await writeJsonAtomic(attemptPath, { ticketId: ticket.id, status: 'SUBMITTING' });
    unlock = false;
    try {
      const order = await broker.place(ticket, false);
      if (order?.id == null) throw new Error('Missing order ID');
      await writeJsonAtomic(attemptPath, { ticketId: ticket.id, orderId: order.id });
      unlock = true;
    } catch {
      await writeJsonAtomic(attemptPath, { ticketId: ticket.id, status: 'UNKNOWN' });
      return { ticketId: ticket.id, status: 'UNKNOWN', detail: 'Check paper status before any further order attempt' };
    }
    return await paperStatus({ dir, broker, ticket });
  } finally {
    await file.close();
    if (unlock) await unlink(lock);
  }
}

export async function paperStatus({ dir, broker, ticket }) {
  const attemptPath = join(dir, `attempt-${ticket.proposalId}-${ticket.side}.json`);
  const attempt = await readJson(attemptPath);
  if (!attempt || attempt.ticketId !== ticket.id) return { ticketId: ticket.id, status: 'PREVIEWED' };
  let orderId = attempt.orderId;
  if (orderId == null) {
    if (attempt.status === 'SUBMITTING') return { ticketId: ticket.id, status: 'SUBMITTING' };
    const match = (await broker.orders()).find(order => order.tag === ticket.id);
    if (match?.id == null) return { ticketId: ticket.id, status: 'UNKNOWN' };
    orderId = match.id;
    const claim = await open(`${attemptPath}.reconciled`, 'wx').catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (claim) {
      await claim.close();
      await writeJsonAtomic(attemptPath, { ticketId: ticket.id, orderId });
      await unlink(join(dir, `submit-${ticket.ticker}.lock`)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }
  const order = await broker.order(orderId);
  return { ticketId: ticket.id, orderId, status: order?.status ?? 'UNKNOWN', filledQuantity: order?.exec_quantity ?? null };
}
