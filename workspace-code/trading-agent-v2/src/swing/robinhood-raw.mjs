/**
 * Builds a Robinhood snapshot from the Robinhood MCP's raw replies, so no number is retyped.
 *
 * A Grok Bot agent saves each Robinhood MCP tool reply, exactly as it came back, as one file
 * in outputs/robinhood-raw/<capture-id>/, named after the tool (get_option_quotes-1.json,
 * get_option_quotes-2.json, ...). This code reads those files and writes the snapshot that
 * the swing commands use. It never fills a missing number: a required field that is absent
 * stops the build with an error that names the file. marketOpen comes from the NYSE calendar
 * below, not from the agent.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { readBlocked, readTrades } from '../condor/action-trades.mjs';
import { realLegs } from '../condor/real-orders.mjs';
import { occSymbol, optionRoot } from './snapshot.mjs';

export const RAW_DIR = 'outputs/robinhood-raw';
export const SNAPSHOT_DIR = 'outputs/robinhood-snapshots';
export const RAW_TOOLS = Object.freeze([
  'get_equity_quotes', 'get_equity_historicals', 'get_option_chains', 'get_option_instruments',
  'get_option_quotes', 'get_option_historicals', 'get_option_positions', 'get_option_orders', 'get_portfolio'
]);

// ---- NYSE regular session (9:30 AM to 4:00 PM Eastern), holidays and 1:00 PM early closes. ----
const HOLIDAYS = {
  2026: ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03',
    '2026-09-07', '2026-11-26', '2026-12-25'],
  2027: ['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05',
    '2027-09-06', '2027-11-25', '2027-12-24']
};
const EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);
const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** The Eastern date and minutes past midnight of a moment. */
export function easternClock(milliseconds) {
  const parts = Object.fromEntries(eastern.formatToParts(new Date(milliseconds)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** The Eastern (New York) calendar date of a moment, as YYYY-MM-DD. */
export const easternDate = milliseconds => easternClock(milliseconds).date;

/** True when the NYSE has a regular session on this YYYY-MM-DD date. */
export function isSession(date) {
  const year = date.slice(0, 4);
  const holidays = HOLIDAYS[Number(year)];
  if (!holidays) throw new Error(`No NYSE holiday calendar for ${year}; add it to src/swing/robinhood-raw.mjs`);
  return ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !holidays.includes(date);
}

const OPEN_MINUTE = 9 * 60 + 30;
/** When the regular session ends on this date, in minutes after midnight Eastern. */
export const closeMinute = date => (EARLY_CLOSES.has(date) ? 13 * 60 : 16 * 60);

/** True only during the NYSE regular session at this moment. */
export function marketOpenAt(milliseconds) {
  const { date, minutes } = easternClock(milliseconds);
  return isSession(date) && minutes >= OPEN_MINUTE && minutes < closeMinute(date);
}

/** True when this moment is at or after 9:30 AM Eastern on this YYYY-MM-DD date. An unreadable time is not. */
export function sinceOpenOf(date, milliseconds) {
  if (!Number.isFinite(milliseconds)) return false;
  const clock = easternClock(milliseconds);
  return clock.date > date || (clock.date === date && clock.minutes >= OPEN_MINUTE);
}

// The Tracker's two checks each market day (Mathew's decision, 2026-12-24): 15 minutes after the
// open and an hour before the close, which is 12:00 PM on a 1:00 PM early close.
const OPEN_CHECK_MINUTE = 9 * 60 + 45;
const CLOSE_CHECK_LEAD = 60;
// Before this, a take-profit review belongs to the open check; from here on, to the close check.
const OPEN_CHECK_ENDS = 11 * 60;
const CHECK_EARLY_MINUTES = 5;
const clockText = minutes => `${(Math.floor(minutes / 60) + 11) % 12 + 1}:${String(minutes % 60).padStart(2, '0')} ${minutes < 720 ? 'AM' : 'PM'} ET`;

/** Which check a take-profit review belongs to: the Eastern date plus `open` or `close`. */
export function checkSlot(milliseconds) {
  const { date, minutes } = easternClock(milliseconds);
  return `${date}-${minutes < OPEN_CHECK_ENDS ? 'open' : 'close'}`;
}

/** Today's two check times, and which one (if any) a scheduled run at this moment is for. */
export function checkTimes(milliseconds) {
  const { date, minutes } = easternClock(milliseconds);
  if (!isSession(date)) return { date, marketDay: false, due: null };
  const close = closeMinute(date);
  const closeCheck = close - CLOSE_CHECK_LEAD;
  const due = minutes >= OPEN_CHECK_MINUTE - CHECK_EARLY_MINUTES && minutes < OPEN_CHECK_ENDS ? 'open'
    : minutes >= closeCheck - CHECK_EARLY_MINUTES && minutes < close ? 'close' : null;
  return { date, marketDay: true, halfDay: EARLY_CLOSES.has(date), openCheck: clockText(OPEN_CHECK_MINUTE),
    closeCheck: clockText(closeCheck), marketCloses: clockText(close), due };
}

/** The NYSE regular session before this YYYY-MM-DD date. */
export function sessionBefore(date) {
  let day = date;
  do {
    day = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  } while (!isSession(day));
  return day;
}

/** The NYSE regular session after this YYYY-MM-DD date. */
export function sessionAfter(date) {
  let day = date;
  do {
    day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  } while (!isSession(day));
  return day;
}

/** The date (Eastern) of the last regular session that had already closed at this moment. */
export function lastCloseBefore(milliseconds) {
  let { date, minutes } = easternClock(milliseconds);
  while (!isSession(date) || minutes < closeMinute(date)) {
    date = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    minutes = 24 * 60;
  }
  return date;
}

// ---- Reading the replies. ----

function toolOf(name) {
  return [...RAW_TOOLS].sort((a, b) => b.length - a.length)
    .find(tool => name === `${tool}.json` || (name.startsWith(`${tool}-`) && name.endsWith('.json'))) ?? null;
}

/** An MCP reply may arrive wrapped as { content: [{ type: 'text', text }] } or { structuredContent }. */
export function unwrap(value, file) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.structuredContent && typeof value.structuredContent === 'object') return unwrap(value.structuredContent, file);
    if (Array.isArray(value.content) && value.content.length && value.content.every(item => item?.type === 'text')) {
      const text = value.content.map(item => item.text).join('');
      try {
        return unwrap(JSON.parse(text), file);
      } catch {
        throw new Error(`${file}: the reply's text is not JSON; save the Robinhood reply exactly as it came back`);
      }
    }
  }
  return value;
}

/** The list of records in a reply: a bare array, or the array under results / data / items. */
export function records(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['results', 'data', 'items']) if (Array.isArray(value[key])) return value[key];
    // The connector wraps replies as { data: { results | chains | positions | orders | ... }, guide }.
    const inner = value.data;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      for (const key of ['results', 'chains', 'instruments', 'quotes', 'historicals', 'positions', 'orders', 'items']) {
        if (Array.isArray(inner[key])) return inner[key];
        // Robinhood's schemas allow null for an empty list. A reply without the list at all is not empty.
        if (inner[key] === null) return [];
      }
    }
    return [value];
  }
  return [];
}

/** Robinhood puts a cursor in `next` when a list has more pages. */
const nextPage = value => value?.data?.next || value?.next || null;

/** Tools whose list was not read to its end: every saved reply still points to another page. */
function unreadPages(files) {
  return ['get_option_positions', 'get_option_orders'].filter(tool => {
    const pages = files.filter(file => file.tool === tool);
    return pages.length > 0 && pages.every(page => nextPage(page.data));
  });
}

/** Reads every reply file in one capture folder. An unknown file name or non-JSON file stops the build. */
export async function readRawCapture(folder) {
  let names;
  try {
    names = (await readdir(folder)).filter(name => !name.startsWith('.')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Raw Robinhood capture not found: ${folder}`);
    throw error;
  }
  if (!names.length) throw new Error(`Raw Robinhood capture is empty: ${folder}`);
  const files = [];
  for (const name of names) {
    const tool = toolOf(name);
    if (!tool) throw new Error(`${name}: name each file after the Robinhood tool that returned it (${RAW_TOOLS.join(', ')}), for example get_option_quotes-1.json`);
    const text = await readFile(join(folder, name), 'utf8');
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`${name}: not valid JSON; save the Robinhood reply exactly as it came back`);
    }
    files.push({ name, tool, data: unwrap(data, name), sha256: createHash('sha256').update(text).digest('hex') });
  }
  return files;
}

// ---- Field helpers. Numbers may arrive as strings ("9.1000"); a missing required one is an error. ----

const blank = value => value === undefined || value === null || value === '';
function num(value, label, file) {
  if (blank(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${file}: ${label} is not a number (${JSON.stringify(value)})`);
  return parsed;
}
function need(value, label, file) {
  const parsed = num(value, label, file);
  if (parsed === null) throw new Error(`${file}: ${label} is missing`);
  return parsed;
}
function stamp(value, label, file) {
  if (blank(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${file}: ${label} is missing or not a time`);
  return String(value);
}
const withQuote = record => record?.quote && typeof record.quote === 'object' ? { ...record, ...record.quote } : record;
const idFromUrl = url => typeof url === 'string' ? url.match(/instruments\/([^/]+)\/?$/)?.[1] ?? null : null;
const upper = value => blank(value) ? null : String(value).toUpperCase();
const optionType = value => ['call', 'put'].includes(String(value ?? '').toLowerCase()) ? String(value).toLowerCase() : null;

const OCC = /^([A-Z][A-Z0-9]*)\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;
/** Contract details from an OCC symbol such as NVDA270115C00180000. */
export function parseOcc(symbol) {
  const match = String(symbol ?? '').toUpperCase().match(OCC);
  if (!match) return null;
  const [, underlying, yy, mm, dd, cp, strike] = match;
  return { underlying, expiration: `20${yy}-${mm}-${dd}`, type: cp === 'C' ? 'call' : 'put', strike: Number(strike) / 1000 };
}

function contractFields(record) {
  const underlying = upper(record.chain_symbol ?? record.underlying_symbol ?? record.symbol);
  const type = optionType(record.option_type) ?? optionType(record.type);
  const expiration = record.expiration_date ?? record.expiration;
  const strike = num(record.strike_price ?? record.strike, 'strike', 'contract');
  if (underlying && type && /^\d{4}-\d{2}-\d{2}$/.test(expiration ?? '') && strike !== null) {
    return { underlying, expiration, type, strike };
  }
  return parseOcc(record.occ_symbol) ?? null;
}

// ---- Building the snapshot. ----

function equityQuotes(files) {
  const bySymbol = new Map();
  for (const { name, data } of files) {
    for (const raw of records(data)) {
      const q = withQuote(raw);
      const symbol = upper(q.symbol);
      if (!symbol) throw new Error(`${name}: a stock quote has no symbol`);
      const prices = [
        { price: num(q.last_trade_price, `${symbol} last_trade_price`, name), at: q.venue_last_trade_time },
        { price: num(q.last_non_reg_trade_price, `${symbol} last_non_reg_trade_price`, name), at: q.venue_last_non_reg_trade_time }
      ].filter(item => item.price !== null && item.price > 0 && Number.isFinite(Date.parse(item.at)));
      let chosen = prices.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
      if (!chosen) {
        // No venue times in the reply: use the last trade price with the quote's own update time.
        chosen = { price: need(q.last_trade_price, `${symbol} last_trade_price`, name), at: stamp(q.updated_at, `${symbol} updated_at`, name) };
      }
      const quote = { symbol, last: chosen.price, asOf: String(chosen.at) };
      const prior = bySymbol.get(symbol);
      if (!prior || Date.parse(quote.asOf) > Date.parse(prior.asOf)) bySymbol.set(symbol, quote);
    }
  }
  return [...bySymbol.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function chainsOf(files) {
  const expirations = {};
  const chainSymbols = new Map();
  for (const { name, data } of files) {
    for (const chain of records(data)) {
      const symbol = upper(chain.symbol ?? chain.chain_symbol ?? chain.underlying_symbol);
      if (!symbol || !Array.isArray(chain.expiration_dates)) throw new Error(`${name}: an option chain has no symbol or expiration_dates`);
      expirations[symbol] = [...new Set([...(expirations[symbol] ?? []), ...chain.expiration_dates])].sort();
      if (chain.id) chainSymbols.set(String(chain.id), symbol);
    }
  }
  return { expirations, chainSymbols };
}

function instrumentsOf(files, chainSymbols, hints) {
  const byId = new Map(hints);
  for (const { name, data } of files) {
    for (const item of records(data)) {
      const id = item.id ?? idFromUrl(item.url);
      if (!id) throw new Error(`${name}: an option instrument has no id`);
      const fields = contractFields({ ...item, chain_symbol: item.chain_symbol ?? chainSymbols.get(String(item.chain_id)) });
      if (!fields) throw new Error(`${name}: instrument ${id} is missing its symbol, expiration_date, type, or strike_price`);
      byId.set(String(id), fields);
    }
  }
  return byId;
}

function instrumentFor(id, instruments, file, what) {
  const fields = instruments.get(String(id));
  if (!fields) {
    throw new Error(`${file}: ${what} refers to option instrument ${id}, but no saved get_option_instruments reply or proposal names it. Save get_option_instruments for it in the same capture.`);
  }
  return fields;
}

function optionsOf(files, instruments, warnings) {
  const bySymbol = new Map();
  for (const { name, data } of files) {
    for (const raw of records(data)) {
      const q = withQuote(raw);
      const id = q.instrument_id ?? idFromUrl(q.instrument) ?? raw.instrument_id ?? raw.id;
      if (!id) throw new Error(`${name}: an option quote has no instrument_id`);
      const fields = instrumentFor(id, instruments, name, 'an option quote');
      const label = occSymbol(fields.underlying, fields.expiration, fields.type, fields.strike);
      const bid = num(q.bid_price, `${label} bid_price`, name);
      const ask = num(q.ask_price, `${label} ask_price`, name);
      if (bid === null || ask === null) {
        warnings.push(`${label}: Robinhood returned no bid or ask; left out of the snapshot`);
        continue;
      }
      const greeks = {};
      for (const [key, source] of [['delta', 'delta'], ['gamma', 'gamma'], ['theta', 'theta'], ['vega', 'vega'],
        ['rho', 'rho'], ['impliedVolatility', 'implied_volatility']]) {
        const value = num(q[source], `${label} ${source}`, name);
        if (value !== null) greeks[key] = value;
      }
      bySymbol.set(label, {
        underlying: fields.underlying, expiration: fields.expiration, type: fields.type, strike: fields.strike,
        bid, ask, asOf: stamp(q.updated_at, `${label} updated_at`, name),
        openInterest: num(q.open_interest, `${label} open_interest`, name),
        volume: num(q.volume, `${label} volume`, name),
        instrumentId: String(id),
        ...(Object.keys(greeks).length ? { greeks } : {})
      });
    }
  }
  return [...bySymbol.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, option]) => option);
}

function barsOf(series, label, file) {
  if (!Array.isArray(series)) throw new Error(`${file}: ${label} has no historicals list`);
  return series.map(bar => {
    const date = String(bar.begins_at ?? bar.date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${file}: a ${label} bar has no begins_at date`);
    return { date, close: need(bar.close_price ?? bar.close, `${label} ${date} close_price`, file) };
  });
}

function historyOf(stockFiles, optionFiles, instruments) {
  const history = {};
  const add = (key, bars) => {
    const byDate = new Map((history[key] ?? []).map(bar => [bar.date, bar]));
    for (const bar of bars) byDate.set(bar.date, bar);
    history[key] = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  };
  for (const { name, data } of stockFiles) {
    for (const item of records(data)) {
      const symbol = upper(item.symbol);
      if (!symbol) throw new Error(`${name}: a price history has no symbol`);
      if (!blank(item.interval) && item.interval !== 'day') throw new Error(`${name}: ${symbol} history interval is ${item.interval}, not day`);
      add(symbol, barsOf(item.historicals ?? item.data_points ?? item.bars, symbol, name));
    }
  }
  for (const { name, data } of optionFiles) {
    for (const item of records(data)) {
      const id = item.instrument_id ?? idFromUrl(item.instrument) ?? item.id;
      const fields = parseOcc(item.occ_symbol) ?? (id ? instrumentFor(id, instruments, name, 'an option price history') : null);
      if (!fields) throw new Error(`${name}: an option price history has no instrument_id`);
      const contract = occSymbol(fields.underlying, fields.expiration, fields.type, fields.strike);
      add(contract, barsOf(item.data_points ?? item.historicals ?? item.bars, contract, name));
    }
  }
  return history;
}

/**
 * One buying-power figure. Robinhood sends it as a plain "1000.00", as a money object
 * { amount: "1000.00" }, or (the connector's get_portfolio) as
 * { buying_power: "1000.0000", unleveraged_buying_power: "1000.0000", display_currency }.
 * Options can't be bought on margin, so the smaller of those last two is used.
 */
function amountOf(raw, name) {
  if (typeof raw !== 'object') return need(raw, 'buying_power', name);
  if (!blank(raw.amount)) return need(raw.amount, 'buying_power', name);
  const values = [raw.buying_power, raw.unleveraged_buying_power].filter(value => !blank(value))
    .map(value => need(value, 'buying_power', name));
  if (!values.length) throw new Error(`${name}: buying_power is missing`);
  return Math.min(...values);
}

function buyingPowerOf(files, warnings) {
  const found = [];
  for (const { name, data } of files) {
    for (const item of records(data)) {
      for (const scope of [item, ...Object.values(item ?? {}).filter(value => value && typeof value === 'object' && !Array.isArray(value))]) {
        const raw = scope.option_buying_power ?? scope.buying_power ?? scope.buyingPower;
        if (blank(raw)) continue;
        found.push({ name, value: amountOf(raw, name) });
        break;
      }
    }
  }
  if (found.length > 1) throw new Error(`${found[0].name}: the portfolio reply shows more than one account; save get_portfolio for the Agentic account only`);
  if (!found.length) {
    if (files.length) warnings.push('get_portfolio reply has no buying power; entry tickets will refuse');
    return null;
  }
  return found[0].value;
}

function positionsOf(files, instruments) {
  const positions = [];
  for (const { name, data } of files) {
    for (const item of records(data)) {
      const quantity = need(item.quantity, 'position quantity', name);
      if (quantity === 0) continue;
      if (Array.isArray(item.legs) && item.legs.length > 1) {
        // A strategy-level position (such as a vertical spread): one position per leg.
        for (const part of item.legs) {
          const partId = part.option_id ?? idFromUrl(part.option);
          const fields = contractFields({ chain_symbol: item.chain_symbol, ...part }) ??
            (partId ? instrumentFor(partId, instruments, name, 'a position leg') : null);
          if (!fields) throw new Error(`${name}: a position leg has no contract details or option id`);
          const size = quantity * (num(part.ratio_quantity, 'position ratio_quantity', name) ?? 1);
          const short = String(part.position_type ?? part.side ?? '').toLowerCase() === 'short' ||
            String(part.side ?? '').toLowerCase() === 'sell';
          positions.push({ contract: occSymbol(fields.underlying, fields.expiration, fields.type, fields.strike),
            quantity: short ? -Math.abs(size) : Math.abs(size) });
        }
        continue;
      }
      const leg = Array.isArray(item.legs) && item.legs.length === 1 ? item.legs[0] : null;
      const id = item.option_id ?? idFromUrl(item.option) ?? (leg && (leg.option_id ?? idFromUrl(leg.option)));
      const fields = contractFields(item) ?? (leg && contractFields({ chain_symbol: item.chain_symbol, ...leg })) ??
        (id ? instrumentFor(id, instruments, name, 'a position') : null);
      if (!fields) throw new Error(`${name}: a position has no contract details or option id`);
      const short = String(item.type ?? leg?.position_type ?? '').toLowerCase() === 'short';
      positions.push({ contract: occSymbol(fields.underlying, fields.expiration, fields.type, fields.strike),
        quantity: short ? -Math.abs(quantity) : quantity });
    }
  }
  return positions;
}

/** Weighted average price and total quantity of a leg's executions, or null with none. */
function executed(leg, id, file) {
  const fills = (Array.isArray(leg.executions) ? leg.executions : []).map(entry => ({
    price: need(entry.price, `order ${id} execution price`, file),
    quantity: need(entry.quantity, `order ${id} execution quantity`, file)
  }));
  const total = fills.reduce((sum, entry) => sum + entry.quantity, 0);
  return total > 0 ? { price: fills.reduce((sum, entry) => sum + entry.price * entry.quantity, 0) / total, quantity: total } : null;
}

/**
 * Option orders, one leg or several. A spread is one order whose fill price is the net price
 * per spread: the bought legs' execution prices minus the sold legs' (or the processed premium
 * divided by quantity times 100 when executions are missing).
 */
function ordersOf(files, instruments) {
  const orders = [];
  for (const { name, data } of files) {
    for (const item of records(data)) {
      const id = item.id;
      if (blank(id)) throw new Error(`${name}: an option order has no id`);
      const rawLegs = Array.isArray(item.legs) && item.legs.length ? item.legs : [item];
      const legs = rawLegs.map(leg => {
        const optionId = leg.option_id ?? idFromUrl(leg.option);
        const fields = contractFields({ chain_symbol: item.chain_symbol, ...leg }) ??
          (optionId ? instrumentFor(optionId, instruments, name, `order ${id}`) : null);
        if (!fields) throw new Error(`${name}: order ${id} has a leg with no contract details or option id`);
        const ratio = num(leg.ratio_quantity, `order ${id} ratio_quantity`, name) ?? 1;
        return { contract: occSymbol(fields.underlying, fields.expiration, fields.type, fields.strike),
          side: String(leg.side ?? item.side ?? '').toLowerCase() || null,
          positionEffect: String(leg.position_effect ?? item.position_effect ?? '').toLowerCase() || null,
          ratio, fill: executed(leg, id, name) };
      });
      let filledQuantity = num(item.processed_quantity, `order ${id} processed_quantity`, name);
      let filledPrice = null;
      if (legs.every(leg => leg.fill)) {
        const net = legs.reduce((sum, leg) => sum + (leg.side === 'sell' ? -1 : 1) * leg.fill.price * leg.ratio, 0);
        filledPrice = Number(Math.abs(net).toFixed(4));
        filledQuantity ??= Math.min(...legs.map(leg => leg.fill.quantity / leg.ratio));
      } else {
        const premium = num(item.processed_premium, `order ${id} processed_premium`, name);
        if (premium !== null && filledQuantity > 0) filledPrice = Number((Math.abs(premium) / (filledQuantity * 100)).toFixed(4));
      }
      const direction = String(item.direction ?? '').toLowerCase();
      orders.push({ id: String(id), underlying: optionRoot(legs[0].contract),
        legs: legs.map(({ contract, side, positionEffect }) => ({ contract, side, positionEffect })),
        ...(direction ? { direction } : {}),
        ...(blank(item.created_at) ? {} : { createdAt: String(item.created_at) }),
        ...(blank(item.type) ? {} : { type: String(item.type).toLowerCase() }),
        ...(blank(item.price) ? {} : { limitPrice: num(item.price, `order ${id} price`, name) }),
        ...(blank(item.quantity) ? {} : { quantity: num(item.quantity, `order ${id} quantity`, name) }),
        status: String(item.state ?? item.status ?? ''), filledPrice, filledQuantity });
    }
  }
  return orders;
}

/**
 * The snapshot for one capture. `hints` maps instrument IDs to contracts from saved proposals,
 * for replies (such as a held contract's quote) that name only the instrument ID.
 */
export function buildSnapshotFromRaw({ files, captureId, capturedAt, hints = new Map() }) {
  const of = tool => files.filter(file => file.tool === tool);
  const warnings = [];
  const { expirations, chainSymbols } = chainsOf(of('get_option_chains'));
  const instruments = instrumentsOf(of('get_option_instruments'), chainSymbols, hints);
  const buyingPower = buyingPowerOf(of('get_portfolio'), warnings);
  const morePages = unreadPages(files);
  for (const tool of morePages) {
    warnings.push(`${tool} has more pages than the capture saved${tool === 'get_option_orders' ? '; if exit-check then says a trade\'s order is missing' : ''}: call it again with cursor set to the reply's next value, save that reply as the next number (-1, -2, ...), and build the snapshot again`);
  }
  return {
    source: 'robinhood-mcp',
    capturedAt,
    marketOpen: marketOpenAt(Date.parse(capturedAt)),
    rawCapture: captureId,
    rawFiles: files.map(({ name, sha256 }) => ({ name, sha256 })),
    ...(buyingPower === null ? {} : { buyingPower }),
    quotes: equityQuotes(of('get_equity_quotes')),
    options: optionsOf(of('get_option_quotes'), instruments, warnings),
    expirations,
    history: historyOf(of('get_equity_historicals'), of('get_option_historicals'), instruments),
    positions: positionsOf(of('get_option_positions'), instruments),
    orders: ordersOf(of('get_option_orders'), instruments),
    ...(morePages.length ? { morePages } : {}),
    warnings
  };
}

/** Instrument IDs from saved proposals and paper trades, mapped to their contracts. */
async function proposalHints(root) {
  const dir = join(root, 'state/swing-paper');
  const hints = new Map();
  let names = [];
  try {
    names = (await readdir(dir)).filter(name => /^proposal-.+\.json$/.test(name));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const name of names) {
    const plan = await readJson(join(dir, name));
    // Spread proposals name both legs; older single-option proposals name one contract.
    const legs = plan?.legs ? [plan.legs.long, plan.legs.short] : [plan];
    for (const leg of legs) {
      const fields = parseOcc(leg?.contract);
      if (leg?.instrumentId && fields) hints.set(String(leg.instrumentId), fields);
    }
  }
  for (const legs of [...[...await readTrades(root), ...await readBlocked(root)].map(trade => trade.legs), ...await realLegs(root)]) {
    for (const leg of Object.values(legs)) if (leg.instrumentId) hints.set(String(leg.instrumentId), parseOcc(leg.contract));
  }
  return hints;
}

export const capturePath = (root, captureId) => join(root, RAW_DIR, captureId);
export const snapshotPathFor = (root, captureId) => join(root, SNAPSHOT_DIR, `${captureId}.json`);

/** Builds (and, with write, saves) the snapshot for outputs/robinhood-raw/<captureId>/. */
export async function buildSnapshot({ root, captureId, capturedAt = new Date().toISOString(), write = true }) {
  const files = await readRawCapture(capturePath(root, captureId));
  const snapshot = buildSnapshotFromRaw({ files, captureId, capturedAt, hints: await proposalHints(root) });
  const path = snapshotPathFor(root, captureId);
  if (write) await writeJsonAtomic(path, snapshot);
  return { snapshot, path };
}

/**
 * Every snapshot must come from raw replies: rebuild it from its
 * capture and refuse it if any number differs from the file.
 */
export async function verifiedSnapshot({ root, snapshot }) {
  if (!snapshot?.rawCapture || typeof snapshot.rawCapture !== 'string') {
    throw new Error('This snapshot was not built from raw Robinhood replies. Save each reply in outputs/robinhood-raw/<capture-id>/ and run npm run swing -- snapshot <capture-id>');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(snapshot.rawCapture)) throw new Error('Snapshot rawCapture is not a valid capture ID');
  const { snapshot: rebuilt } = await buildSnapshot({ root, captureId: snapshot.rawCapture, capturedAt: snapshot.capturedAt, write: false });
  if (JSON.stringify(rebuilt) !== JSON.stringify(snapshot)) {
    throw new Error(`Snapshot does not match its raw Robinhood replies in ${RAW_DIR}/${snapshot.rawCapture}; rebuild it with npm run swing -- snapshot ${snapshot.rawCapture}`);
  }
  return rebuilt;
}
