/**
 * Real money only: does Robinhood hold exactly what our records say, and what Mathew has to be told
 * about a real trade that must close. Read-only, with no files and no clock. Positions are matched by
 * Robinhood's own option ID, so nothing depends on reading a strike or a name.
 */
import { records } from '../swing/robinhood-raw.mjs';
import { rolesOf } from './action-rules.mjs';

const MOVING = { pending_assignment_quantity: 'assignment', pending_exercise_quantity: 'exercise' };

/** Contracts held by option ID (sold ones negative), or { problem } when the list can't be trusted. */
export function readPositions(files) {
  const pages = files.filter(file => file.tool === 'get_option_positions');
  if (!pages.length) return { problem: 'no saved list of positions' };
  if (pages.every(({ data }) => data?.data?.next || data?.next)) return { problem: 'the list of positions has more pages that were not saved' };
  const held = new Map();
  for (const { name, data } of pages) {
    // An error reply must never look like "nothing is held".
    if (!Array.isArray(data?.data?.positions ?? data?.positions ?? data?.results)) return { problem: `${name} is not a list of positions` };
    for (const item of records(data)) {
      const quantity = Number(item?.quantity);
      if (!item?.option_id || !item.chain_symbol || !Number.isFinite(quantity) || !['long', 'short'].includes(item.type)) {
        return { problem: `${name} has a position without an option, ticker, type, or quantity` };
      }
      const moving = Object.keys(MOVING).filter(key => Number(item[key]) > 0).map(key => MOVING[key]);
      if (quantity === 0 && !moving.length) continue;
      held.set(String(item.option_id), {
        symbol: item.chain_symbol, expiration: item.expiration_date ?? null, moving,
        quantity: item.type === 'short' ? -Math.abs(quantity) : quantity,
      });
    }
  }
  return { held };
}

const addExpected = (trade, into) => {
  for (const role of rolesOf(trade.legs)) {
    const id = String(trade.legs[role].instrumentId);
    into.set(id, (into.get(id) ?? 0) + (role.startsWith('short') ? -1 : 1) * trade.quantity);
  }
  return into;
};
const lastClose = trade => (trade.orders ?? []).filter(order => order.side === 'close').at(-1) ?? null;

/**
 * Compares open real trades with what Robinhood holds. `pending` are entries approved or working but
 * not yet recorded as filled: their options are allowed, never required. Any problem on a trade means
 * no close may be sent for it, because closing a leg that isn't held would open a new position.
 */
export function comparePositions({ trades, pending = [], held, symbols }) {
  const expected = trades.reduce((into, trade) => addExpected(trade, into), new Map());
  const problems = [];
  for (const trade of trades) {
    const ids = rolesOf(trade.legs).map(role => String(trade.legs[role].instrumentId));
    const wrong = ids.filter(id => (held.get(id)?.quantity ?? 0) !== expected.get(id));
    const moving = [...new Set(ids.flatMap(id => held.get(id)?.moving ?? []))];
    const add = (code, text) => problems.push({ tradeId: trade.id, code, text: `${trade.id}: ${text}` });
    if (moving.length) add('ASSIGNMENT', `Robinhood shows an ${moving.join(' and ')} in progress on one of its options`);
    else if (ids.every(id => !held.has(id))) {
      if (lastClose(trade)?.orderId) add('CLOSE_NOT_RECORDED', 'Robinhood no longer shows it, and a close order was placed. Trading Action has to record the fill');
      else add('NOT_HELD', 'our records say it is open, but Robinhood shows none of its options. If it was closed in the app, Trading Action has to record that');
    } else if (ids.some(id => !held.has(id))) add('LEG_MISSING', 'Robinhood shows only part of the spread');
    else if (wrong.length) add('WRONG_QUANTITY', 'Robinhood shows a different number of contracts than our records');
  }
  for (const trade of pending) {
    const ids = rolesOf(trade.legs).map(role => String(trade.legs[role].instrumentId));
    if (ids.every(id => held.has(id) && !expected.has(id))) {
      problems.push({ tradeId: trade.id, code: 'FILL_NOT_RECORDED', text: `${trade.id}: Robinhood shows it as filled, but it has no record yet, so its exits are not being watched. Trading Action has to record the fill` });
    }
  }
  const allowed = pending.reduce((into, trade) => addExpected(trade, into), new Map(expected));
  for (const [id, item] of held) {
    if (allowed.has(id) || !symbols.includes(item.symbol)) continue;
    problems.push({
      tradeId: null, code: 'NO_RECORD', id,
      text: `Robinhood holds a ${item.symbol} option${item.expiration ? ` that expires ${item.expiration}` : ''} that no record explains, so nothing here watches it`,
    });
  }
  return problems;
}

/** These only need Trading Action to read the orders again, so Mathew hears of them only if they last. */
export const FOR_ACTION = ['CLOSE_NOT_RECORDED', 'NOT_HELD', 'FILL_NOT_RECORDED'];

const money = perShare => `$${Math.round(perShare * 100)}`;
const WHY = { STOP_LOSS: 'hit its loss exit', TIME: 'has to close before it expires' };

/** The message for a real trade that must close: what happened, what it costs now, and where the close stands. */
export function closeAlert({ trade, reason, natural, minutesWaiting = 0, expiresToday = false, closeItYourself = false }) {
  const order = lastClose(trade);
  const state = order?.orderId && !/cancel|reject|fail|expire/i.test(order.status ?? '')
    ? `A close order is in at ${money(Number(order.price))} and is not recorded as filled`
    : 'No close order is in at Robinhood yet';
  // Two closes at once could leave a new position behind.
  const now = closeItYourself ? ' Close it yourself in the Robinhood app now. If a close order is already waiting there, cancel that one first.' : '';
  return `REAL MONEY: ${trade.id} ${WHY[reason]}${minutesWaiting > 0 ? ` ${minutesWaiting} minutes ago and is still open` : ''}. `
    + `${natural == null ? 'There is no fresh price' : `It costs ${money(natural)} per contract to buy back`}, and you collected ${money(trade.credit)}. ${state}. `
    + 'Nothing here closes it until you approve the close Trading Action asks you about.'
    + (expiresToday ? ' It expires today, and Robinhood may start closing it on its own 30 minutes before the market closes.' : '') + now;
}

/** Whether to say this again: at once the first time, then every `everyMinutes`. */
export function alertDue({ alerts, key, now, everyMinutes }) {
  const last = alerts.filter(item => item.key === key).at(-1);
  return !last || now - Date.parse(last.at) >= everyMinutes * 60_000;
}
