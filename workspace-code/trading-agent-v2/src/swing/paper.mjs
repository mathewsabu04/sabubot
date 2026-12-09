import { createHash, randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { dateOnly, describeOptionQuote, underlyingPrice } from './plans.mjs';

const ACTIVE = new Set(['pending', 'open', 'partially_filled', 'pending_cancel', 'pending_replace']);
const APPROVAL_LIFETIME = 5 * 60_000;
const digest = object => createHash('sha256').update(JSON.stringify(object)).digest('hex');
const optionRoot = symbol => String(symbol || '').replace(/\d{6}[CP]\d{8}$/, '');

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
  const described = describeOptionQuote(quotes.find(item => item.symbol === plan.contract), now);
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
    if (quote.ask > ticket.limit) throw new Error('The ask exceeds the approved limit. Refresh the proposal');
    if (!Number.isFinite(maxDebit) || maxDebit <= 0) throw new Error('Set SWING_MAX_DEBIT_USD for paper entries');
    const buyingPower = await broker.optionBuyingPower();
    if (ticket.estimatedAmount > maxDebit || !Number.isFinite(buyingPower) || ticket.estimatedAmount > buyingPower) {
      throw new Error('The paper debit exceeds the configured budget or available option buying power');
    }
  } else if (quote.bid < ticket.limit) {
    throw new Error('The bid fell below the approved close limit. Request a new ticket');
  }
}

export async function previewPaper({ dir, broker, plan, side, maxDebit, now = Date.now() }) {
  if (side === 'buy_to_open' && plan.exitDate <= dateOnly(now)) throw new Error('The planned exit is due');
  if (side === 'sell_to_close') {
    const prior = await readJson(join(dir, `attempt-${plan.id}-buy_to_open.json`));
    if (!prior?.orderId || (await broker.order(prior.orderId))?.status !== 'filled') {
      throw new Error('A filled paper entry from this proposal is required to close');
    }
  }
  const quote = await conditions(broker, plan, side, now);
  const ticket = {
    id: randomUUID().replaceAll('-', ''), proposalId: plan.id, ticker: plan.ticker, contract: plan.contract,
    side, quantity: 1, limit: side === 'buy_to_open' ? plan.plannedLimit : quote.bid, quote,
    estimatedAmount: Math.round((side === 'buy_to_open' ? plan.plannedLimit : quote.bid) * 100),
    exitDate: plan.exitDate, invalidation: plan.invalidation, createdAt: new Date(now).toISOString(),
    environment: broker.venue === 'robinhood' ? 'robinhood-live' : 'paper'
  };
  await checkLimit(broker, ticket, quote, maxDebit);
  if (broker.venue === 'robinhood') {
    // Exact arguments for the Action agent's Robinhood MCP review_option_order and place_option_order calls.
    ticket.robinhoodOrder = {
      symbol: plan.ticker, expiration: plan.expiration, strike: plan.strike, optionType: plan.type,
      side: side === 'buy_to_open' ? 'buy' : 'sell', positionEffect: side === 'buy_to_open' ? 'open' : 'close',
      quantity: 1, orderType: 'limit', limitPrice: ticket.limit.toFixed(2), timeInForce: 'gfd'
    };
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
