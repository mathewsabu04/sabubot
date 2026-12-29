import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { jevDirection } from './jev.mjs';
import { topPicks } from './jev-requests.mjs';
import { dateOnly } from './plans.mjs';
import { checkSlot, easternDate, marketOpenAt } from './robinhood-raw.mjs';

/**
 * Mathew's typed "place NVDA" or "close NVDA" approves an order, so code decides which ticket it
 * means. It must match exactly one unexpired, unused ticket per stock; anything else approves
 * nothing. He has two standing approvals (his decisions, 2026-12-28), and code decides those too: a
 * sale the exit check's own rules ask for, and a buy of one of Jev's top picks from today. These
 * three are the only sources of `robinhoodPlace`, the fields Trading Action passes to
 * place_option_order. This code never places an order itself.
 */

/** How long a ticket can be approved after it is made (Mathew's decision, 2026-12-16). */
export const TICKET_LIFE_MINUTES = 15;
/** The most new trades may cost in one day (Mathew's decision, 2026-12-16): three at $300. */
export const MAX_DAILY_ENTRIES = 900;
/** The most all open trades may have cost together (Mathew's decision, 2026-12-28): about three trades. */
export const MAX_OPEN_TRADES = 900;

const SIDES = Object.freeze({ place: 'buy_to_open', close: 'sell_to_close' });
const TICKET_ID = /^[0-9a-f]{32}$/;
const TICKER = /^[A-Z][A-Z0-9]{0,9}$/;
const easternTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export const clockTime = milliseconds => `${easternTime.format(new Date(milliseconds))} ET`;

export async function readAll(dir, prefix) {
  const names = await readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return Promise.all(names.filter(name => name.startsWith(prefix) && name.endsWith('.json')).sort()
    .map(name => readJson(join(dir, name))));
}

/** The newest ticket for each proposal and side. An older one was replaced, even if it has not expired. */
function newestTickets(tickets) {
  const newest = new Map();
  for (const ticket of tickets) {
    const key = `${ticket.proposalId} ${ticket.side}`;
    const current = newest.get(key);
    if (!current || Date.parse(ticket.createdAt) > Date.parse(current.createdAt)) newest.set(key, ticket);
  }
  return [...newest.values()];
}

const sum = amounts => amounts.reduce((total, amount) => total + amount, 0);

/**
 * Checks new buys against both of Mathew's limits: $900 of new trades a day, and $900 in open
 * trades at once. A step-up replaces its proposal's earlier entry, so each trade counts once.
 *
 * Open trades are what the newest ticket's snapshot shows from earlier days (`openTrades` in
 * tickets.mjs) plus every buy approved today. Today's count in full for both limits, even one that
 * never fills, because the snapshot may be from before that order.
 */
function requireRoom({ chosen, approvals, now, advice }) {
  const buying = new Set(chosen.map(ticket => ticket.proposalId));
  const today = new Map();
  for (const item of [...approvals].sort((a, b) => a.approvedAt.localeCompare(b.approvedAt))) {
    if (item.side === SIDES.place && dateOnly(Date.parse(item.approvedAt)) === dateOnly(now) && !buying.has(item.proposalId)) {
      today.set(item.proposalId, item.amount);
    }
  }
  const cost = sum(chosen.map(ticket => ticket.estimatedAmount));
  const spent = sum([...today.values()]);
  if (!(spent + cost <= MAX_DAILY_ENTRIES)) {
    throw new Error(`That would be $${spent + cost} of new trades today, over the $${MAX_DAILY_ENTRIES} daily limit ($${spent} already approved, $${cost} asked for). ${advice}`);
  }
  if (chosen.some(ticket => !Array.isArray(ticket.openTrades?.trades))) throw new Error('This ticket does not say what is already open. Capture again and make a new one');
  const newest = chosen.reduce((a, b) => (Date.parse(b.snapshotAt) > Date.parse(a.snapshotAt) ? b : a)).openTrades;
  const earlier = newest.trades.filter(trade => !today.has(trade.proposalId) && !buying.has(trade.proposalId));
  const open = spent + sum(earlier.map(trade => trade.amount));
  if (!(open + cost <= MAX_OPEN_TRADES)) {
    const held = [...earlier.map(trade => `${trade.ticker} $${trade.amount}`), ...(spent ? [`today's buys $${spent}`] : [])].join(', ');
    throw new Error(`That would be $${open + cost} in open trades, over the $${MAX_OPEN_TRADES} limit ($${open} already open: ${held}). ${advice}`);
  }
  return {
    newTradesToday: { approved: spent + cost, limit: MAX_DAILY_ENTRIES },
    openTrades: { total: open + cost, limit: MAX_OPEN_TRADES, ...(newest.unknown.length ? { notCounted: newest.unknown } : {}) }
  };
}

/** A snapshot from before this stock's last approved order can't show that order, so it could be sent twice. */
function requireNewerSnapshot(ticket, approvals) {
  const last = Math.max(...approvals.filter(item => item.ticker === ticket.ticker).map(item => Date.parse(item.approvedAt)));
  if (!(Date.parse(ticket.snapshotAt) > last)) {
    throw new Error(`The ${ticket.ticker} ticket uses a snapshot from before the last approved ${ticket.ticker} order. Capture again and make a new ticket`);
  }
}

/** Saves one ticket's approval. "wx" makes each ticket usable once, even if two approvals run at the same moment. */
async function saveApproval(dir, ticket, extra, now) {
  const path = join(dir, `approval-${ticket.id}.json`);
  const file = await open(path, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error(`The ${ticket.ticker} ticket was already approved`);
    throw error;
  });
  await file.close();
  await writeJsonAtomic(path, {
    ticketId: ticket.id, proposalId: ticket.proposalId, ticker: ticket.ticker, side: ticket.side, limit: ticket.limit,
    amount: ticket.estimatedAmount, ...extra, approvedAt: new Date(now).toISOString()
  });
}

const approvedOrder = ticket => ({
  ticketId: ticket.id, proposalId: ticket.proposalId, ticker: ticket.ticker, strategy: ticket.strategy, side: ticket.side,
  limit: ticket.limit, amount: ticket.estimatedAmount,
  // The reviewed order plus ref_id (the ticket ID), so Robinhood never places the same ticket twice.
  robinhoodPlace: { ...ticket.robinhoodOrder, ref_id: ticket.id }
});

/**
 * What every order without Mathew's message needs first: the newest ticket for its trade, unused and
 * unexpired, with prices from after this stock's last order, while the market is open. `snapshotAt`,
 * when given, must be the snapshot the ticket was made from. Returns the saved approvals.
 */
async function requireUsable(dir, ticket, now, snapshotAt = ticket.snapshotAt) {
  const [tickets, approvals] = await Promise.all([readAll(dir, 'ticket-'), readAll(dir, 'approval-')]);
  if (approvals.some(item => item.ticketId === ticket.id)) throw new Error(`The ${ticket.ticker} ticket was already approved`);
  if (!newestTickets(tickets).some(item => item.id === ticket.id)) throw new Error(`A newer ${ticket.ticker} ticket replaced this one. Use the newest`);
  if (!(Date.parse(ticket.expiresAt) > now)) throw new Error(`The ${ticket.ticker} ticket expired. Capture again and make a new one`);
  if (new Date(snapshotAt).getTime() !== Date.parse(ticket.snapshotAt)) throw new Error('Pass the same snapshot the ticket was made from');
  requireNewerSnapshot(ticket, approvals);
  if (!marketOpenAt(now)) throw new Error('The market is closed, so nothing was approved. Make a new ticket when it is open');
  return approvals;
}

/**
 * Mathew's standing approval for buys (2026-12-28): an entry ticket may go in without his message
 * when Jev labeled the stock BUY or SELL today, it is one of that run's top picks, and the spread
 * goes the label's way. Its one step-up the same day is the same buy.
 *
 * The ticket has already checked the price, the $300 cap, buying power, earnings, and that nothing
 * is held or working in the stock. This adds what his message used to cover: the pick is from
 * today, both $900 limits hold, and a stock already bought or sold today is not bought again.
 */
export async function approveBuy({ dir, ticket, plan, labels, now = Date.now() }) {
  const ask = `Show Mathew the ticket and wait for him to type place ${ticket.ticker}`;
  if (ticket.side !== SIDES.place) throw new Error('Only a buy can use approve-buy. A sale uses approve-sale');
  if (plan?.id !== ticket.proposalId) throw new Error('The proposal does not match this ticket');
  const approvals = await requireUsable(dir, ticket, now);

  const today = easternDate(now);
  const isToday = time => Number.isFinite(Date.parse(time)) && easternDate(Date.parse(time)) === today;
  if (!isToday(plan.createdAt) || !isToday(labels?.labeledAt)) {
    throw new Error(`Only today's picks buy on their own, and this ${ticket.ticker} label or proposal is not from today. ${ask}`);
  }
  const { label, direction, probability } = jevDirection(labels, plan.analysisRunId, plan.ticker);
  if (direction !== plan.type) throw new Error(`Jev's label for ${ticket.ticker} is ${label}, which does not back this ${plan.strategy}. Place nothing and tell Mathew`);
  if (!topPicks(labels).some(pick => pick.ticker === plan.ticker)) {
    throw new Error(`${ticket.ticker} is not one of Jev's top picks in this run. Place nothing and tell Mathew`);
  }
  const already = approvals.find(item => item.ticker === ticket.ticker && isToday(item.approvedAt) && item.ticketId !== ticket.retryOf);
  if (already) {
    throw new Error(`${ticket.ticker} already had a ${already.side === SIDES.place ? 'buy' : 'sale'} approved today, so another buy needs Mathew. ${ask}`);
  }
  const room = requireRoom({ chosen: [ticket], approvals, now, advice: 'Place nothing and tell Mathew' });
  if (room.openTrades.notCounted) {
    throw new Error(`The account has ${room.openTrades.notCounted.join(' and ')} options that did not come from our tickets, so code can't tell what is in open trades. ${ask}`);
  }
  await saveApproval(dir, ticket, { standing: 'JEV_PICK', label, probability, analysisRunId: plan.analysisRunId }, now);
  return {
    approved: [approvedOrder(ticket)],
    jev: { label, probability },
    ...room,
    next: 'Call place_option_order once with exactly robinhoodPlace, then record-order, then tell Mathew what was bought and why.'
  };
}

const PROFIT_REASONS = ['TAKE_PROFIT', 'TAKE_PROFIT_REVIEW_SELL'];

/**
 * Mathew's standing approval for sales (take profit 2026-12-24, every selling rule 2026-12-28): a
 * close ticket may go in without his message when the exit check, run on the ticket's own snapshot,
 * says CLOSE. The one step-down of a sale approved this way today counts as the same sale.
 *
 * Two limits, because nobody looks at the price first. A sale made only to take profit must still
 * be above what the trade cost. Every other rule sells from the close check on, never in the
 * morning, when the exit check would count an opening price as that day's close. A sale no rule asks
 * for still needs his typed message.
 */
export async function approveSale({ dir, ticket, check, now = Date.now() }) {
  const ask = `Show Mathew the ticket and wait for him to type close ${ticket.ticker}`;
  if (ticket.side !== SIDES.close) throw new Error('Only a sale can use approve-sale. A buy uses approve-buy');
  const approvals = await requireUsable(dir, ticket, now, check.snapshotAt);

  const position = check.positions.find(item => item.proposalId === ticket.proposalId);
  if (!position) throw new Error('This trade is not open');
  const stepDownOf = approvals.find(item => item.ticketId === ticket.retryOf);
  const sameSale = stepDownOf?.standing && easternDate(Date.parse(stepDownOf.approvedAt)) === easternDate(now) ? stepDownOf.standing : null;
  const reasons = position.action === 'CLOSE' ? position.reasons : [];
  const takesProfit = sameSale === 'TAKE_PROFIT' || reasons.some(reason => PROFIT_REASONS.includes(reason));
  const otherRules = reasons.filter(reason => !PROFIT_REASONS.includes(reason));
  if (!takesProfit && !otherRules.length && sameSale !== 'SELL_RULE') {
    throw new Error(`No selling rule asks for this sale: the exit check says ${position.action}${position.reasons.length ? ` (${position.reasons.join(', ')})` : ''}. ${ask}`);
  }
  const profitSale = takesProfit && Number.isFinite(position.entry) && ticket.limit > position.entry;
  const ruleSale = sameSale === 'SELL_RULE' || (otherRules.length > 0 && checkSlot(now).endsWith('close'));
  if (!profitSale && !ruleSale) {
    throw new Error(otherRules.length
      ? `Too early in the day for ${otherRules.join(', ')}: before 11:00 AM ET only take profit sells on its own, and the close check handles the rest. To sell now: ${ask}`
      : `The sale at $${ticket.limit} is not above the entry of $${position.entry}, so it is no longer in profit. ${ask}`);
  }
  await saveApproval(dir, ticket, { standing: ruleSale ? 'SELL_RULE' : 'TAKE_PROFIT', reasons: position.reasons, entry: position.entry }, now);
  return {
    approved: [approvedOrder(ticket)],
    reasons: position.reasons,
    gainPct: position.entry > 0 ? Math.round((ticket.limit / position.entry - 1) * 1000) / 10 : null,
    next: 'Call place_option_order once with exactly robinhoodPlace, then record-order, then tell Mathew what sold, why, and at what price.'
  };
}

/**
 * Turns "place NVDA", "place NVDA and SNPS", "place all", or "close NVDA" into approved tickets.
 * A full ticket ID works in place of a ticker. All or nothing: one problem approves nothing.
 */
export async function approveTickets({ dir, action, names, now = Date.now() }) {
  const side = Object.hasOwn(SIDES, action ?? '') ? SIDES[action] : null;
  const words = names.flatMap(name => name.split(',')).map(word => word.trim()).filter(word => word && !/^and$/i.test(word));
  if (!side || !words.length) throw new Error('Use approve place <TICKER...>, approve place all, or approve close <TICKER...>');

  const [tickets, approvals] = await Promise.all([readAll(dir, 'ticket-'), readAll(dir, 'approval-')]);
  const used = new Set(approvals.map(item => item.ticketId));
  const unused = newestTickets(tickets).filter(ticket => ticket.side === side && !used.has(ticket.id));
  const live = unused.filter(ticket => Date.parse(ticket.expiresAt) > now);

  const find = word => {
    const id = word.toLowerCase();
    const ticker = word.toUpperCase();
    const byId = TICKET_ID.test(id);
    if (!byId && !TICKER.test(ticker)) throw new Error(`"${word}" is not a stock ticker or ticket ID`);
    const matches = ticket => (byId ? ticket.id === id : ticket.ticker === ticker);
    const found = live.filter(matches);
    if (found.length === 1) return found[0];
    if (found.length) {
      throw new Error(`${ticker} has ${found.length} open tickets. Ask Mathew which one: ${found.map(ticket => `${ticket.id} ($${ticket.estimatedAmount})`).join(', ')}`);
    }
    const expired = unused.find(matches);
    if (expired) {
      const when = expired.expiresAt ? ` at ${clockTime(Date.parse(expired.expiresAt))}` : '';
      throw new Error(`The ${expired.ticker} ticket expired${when}. Make a new ticket and show Mathew the new price`);
    }
    throw new Error(`No open ${action} ticket for ${byId ? id : ticker}. Make one, show Mathew, and wait for his answer`);
  };

  let chosen;
  if (words.some(word => /^all$/i.test(word))) {
    if (action !== 'place' || words.length > 1) throw new Error('"all" works only as "place all"; name each stock to close');
    if (live.some(ticket => ticket.ticker === 'ALL')) throw new Error('ALL is also a stock with an open ticket; name each stock by ticket ID');
    if (!live.length) throw new Error('No open place tickets. Make them, show Mathew, and wait for his answer');
    chosen = live;
  } else {
    chosen = [...new Set(words.map(find))];
  }
  const tickers = chosen.map(ticket => ticket.ticker);
  const repeated = tickers.find((ticker, index) => tickers.indexOf(ticker) !== index);
  if (repeated) throw new Error(`${repeated} has more than one ticket in this request. Ask Mathew which one`);

  for (const ticket of chosen) requireNewerSnapshot(ticket, approvals);
  if (!marketOpenAt(now)) throw new Error('The market is closed, so nothing was approved. Make new tickets when it is open');

  // A sale is never blocked by either limit.
  const room = action === 'place' ? requireRoom({ chosen, approvals, now, advice: 'Ask Mathew which to place' }) : {};

  for (const ticket of chosen) await saveApproval(dir, ticket, { request: [action, ...names].join(' ') }, now);
  return {
    approved: chosen.map(approvedOrder),
    ...room,
    next: 'Call place_option_order once per ticket with exactly its robinhoodPlace, then record-order.'
  };
}
