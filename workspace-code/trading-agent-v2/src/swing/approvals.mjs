import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { dateOnly } from './plans.mjs';
import { marketOpenAt } from './robinhood-raw.mjs';

/**
 * Mathew's typed "place NVDA" or "close NVDA" is the only approval an order needs, so code decides
 * which ticket it means. It must match exactly one unexpired, unused ticket per stock; anything
 * else approves nothing. This is the only source of `robinhoodPlace`, the fields Trading Action
 * passes to place_option_order. This code never places an order itself.
 */

/** How long a ticket can be approved after it is made (Mathew's decision, 2026-12-16). */
export const TICKET_LIFE_MINUTES = 15;
/** The most new trades may cost in one day (Mathew's decision, 2026-12-16): three at $300. */
export const MAX_DAILY_ENTRIES = 900;

const SIDES = Object.freeze({ place: 'buy_to_open', close: 'sell_to_close' });
const TICKET_ID = /^[0-9a-f]{32}$/;
const TICKER = /^[A-Z][A-Z0-9]{0,9}$/;
const easternTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export const clockTime = milliseconds => `${easternTime.format(new Date(milliseconds))} ET`;

async function readAll(dir, prefix) {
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

/**
 * Today's approved entries in dollars. A step-up replaces its proposal's earlier entry, so each
 * trade counts once. An order that never fills still counts for the day.
 */
function spentToday(approvals, now, except) {
  const trades = new Map();
  for (const item of [...approvals].sort((a, b) => a.approvedAt.localeCompare(b.approvedAt))) {
    if (item.side === SIDES.place && dateOnly(Date.parse(item.approvedAt)) === dateOnly(now)) trades.set(item.proposalId, item.amount);
  }
  for (const proposalId of except) trades.delete(proposalId);
  return [...trades.values()].reduce((sum, amount) => sum + amount, 0);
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

  for (const ticket of chosen) {
    // A snapshot from before this stock's last approved order can't show that order, so it could be sent twice.
    const last = Math.max(...approvals.filter(item => item.ticker === ticket.ticker).map(item => Date.parse(item.approvedAt)));
    if (!(Date.parse(ticket.snapshotAt) > last)) {
      throw new Error(`The ${ticket.ticker} ticket uses a snapshot from before the last approved ${ticket.ticker} order. Capture again and make a new ticket`);
    }
  }
  if (!marketOpenAt(now)) throw new Error('The market is closed, so nothing was approved. Make new tickets when it is open');

  const opening = action === 'place';
  const cost = opening ? chosen.reduce((sum, ticket) => sum + ticket.estimatedAmount, 0) : 0;
  const spent = spentToday(approvals, now, opening ? chosen.map(ticket => ticket.proposalId) : []);
  if (opening && !(spent + cost <= MAX_DAILY_ENTRIES)) {
    throw new Error(`That would be $${spent + cost} of new trades today, over the $${MAX_DAILY_ENTRIES} daily limit ($${spent} already approved, $${cost} asked for). Ask Mathew which to place`);
  }

  for (const ticket of chosen) {
    const path = join(dir, `approval-${ticket.id}.json`);
    // "wx" makes each ticket usable once, even if two approvals run at the same moment.
    const file = await open(path, 'wx').catch(error => {
      if (error.code === 'EEXIST') throw new Error(`The ${ticket.ticker} ticket was already approved`);
      throw error;
    });
    await file.close();
    await writeJsonAtomic(path, {
      ticketId: ticket.id, proposalId: ticket.proposalId, ticker: ticket.ticker, side, limit: ticket.limit,
      amount: ticket.estimatedAmount, request: [action, ...names].join(' '), approvedAt: new Date(now).toISOString()
    });
  }
  return {
    approved: chosen.map(ticket => ({
      ticketId: ticket.id, proposalId: ticket.proposalId, ticker: ticket.ticker, strategy: ticket.strategy, side,
      limit: ticket.limit, amount: ticket.estimatedAmount,
      // The reviewed order plus ref_id (the ticket ID), so Robinhood never places the same ticket twice.
      robinhoodPlace: { ...ticket.robinhoodOrder, ref_id: ticket.id }
    })),
    newTradesToday: { approved: spent + cost, limit: MAX_DAILY_ENTRIES },
    next: 'Call place_option_order once per ticket with exactly its robinhoodPlace, then record-order.'
  };
}
