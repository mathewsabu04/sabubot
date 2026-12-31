/**
 * Real put credit spreads and same-day condors. Each kind is off until Mathew sets its realMoney in
 * config/condor.json.
 *
 * This code never sends an order. It builds a ticket, and gives out the fields for Robinhood's
 * place_option_order only once, after Robinhood's own preview accepted that ticket and it was
 * approved: by code where real.openApproval or real.closeApproval is "auto" (Mathew chose that for
 * both on 2026-12-30), and by his typed words where it is "ask".
 *
 * He also keeps Robinhood's Trade approvals off, so these checks are the last ones. The steps that
 * decide something run one at a time under a lock, an approval reads the account again, and anything
 * unclear stops new trades until he has looked. Closing never stops.
 *
 * Everything is in state/condor-real/, apart from the paper records. Each step of a ticket is one
 * small file written once: ticket, preview, approval, notplaced, placed, outcome. A real trade is
 * worked out from those files, so it exists only once Robinhood shows the entry filled, at the
 * price it filled.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { RAW_DIR, easternClock, easternDate, marketOpenAt, unwrap } from '../swing/robinhood-raw.mjs';
import { readGates, reason } from './action-gate.mjs';
import { entryTimeProblem } from './action-market.mjs';
import { STRATEGIES, exitPrices, exitSignal, isPaperOnly, maxLoss, minutesOf, pickCondor, pickPutSpread, profit, realSymbols, rulesFor, valueAtExpiration } from './action-rules.mjs';
import { buildTrade, limitProblem, trackerExit, weekStatus } from './action-trades.mjs';
import { createOnce, withLock } from './lock.mjs';

export const REAL_DIR = 'state/condor-real';
/**
 * How long Mathew has to approve a ticket, and how long an order may sit unfilled before it is
 * cancelled for a new price. A same-day condor moves faster and has to be closed by the afternoon.
 */
const MINUTES = { put_spread: { ticket: 15, unfilled: 10 }, condor: { ticket: 10, unfilled: 5 } };
/** An approved order that Robinhood doesn't list after this long was most likely never placed. */
const NOT_PLACED_MINUTES = 5;
/** What a stop, time, or asked-for close may pay above the price on offer, so a small move still fills. */
export const CLOSE_CUSHION = 0.05;
/** The most such a close may pay above the midpoint, so one bad quote can't set a terrible price. */
const MOST_OVER_MIDPOINT = 0.30;
/** An approval needs the account as it is now, and code approves only a ticket it priced just now. */
const ACCOUNT_MINUTES = 2;
const AUTO_TICKET_MINUTES = 5;
/** An automatic close is priced again quickly, because nobody has to approve the new price. */
const AUTO_CLOSE_UNFILLED_MINUTES = 2;
/** Robinhood's positions can lag a fill, so a difference this soon after one isn't a mismatch yet. */
const SETTLING_MINUTES = 2;

const EXIT_RULES = ['TAKE_PROFIT', 'STOP_LOSS', 'TIME'];
const STEPS = ['preview', 'approval', 'notplaced', 'placed', 'outcome'];
const KIND = { put_spread: 'put spread', condor: 'condor' };
const TICKET_ID = /^[0-9a-f-]{36}$/;
const iso = ms => new Date(ms).toISOString();
const cents = value => Math.round(Number((value * 100).toFixed(6))) / 100;
const locked = step => options => withLock(join(options.root, REAL_DIR), () => step(options));
const file = (root, kind, id) => join(root, REAL_DIR, `${kind}-${id}.json`);

async function writeOnce(root, kind, id, value, message) {
  await mkdir(join(root, REAL_DIR), { recursive: true });
  if (!await createOnce(file(root, kind, id), `${JSON.stringify(value, null, 2)}\n`)) throw new Error(message);
  return value;
}

/** Every real ticket with its steps so far, oldest first. */
export async function readTickets(root) {
  const names = await readdir(join(root, REAL_DIR)).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const tickets = await Promise.all(names.filter(name => /^ticket-[0-9a-f-]{36}\.json$/.test(name)).map(async name => {
    const ticket = await readJson(join(root, REAL_DIR, name));
    const steps = await Promise.all(STEPS.map(async step => [step, await readJson(file(root, step, ticket.id), null)]));
    return { ...ticket, ...Object.fromEntries(steps) };
  }));
  return tickets.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The option legs of every real ticket, so a later capture can match their instrument IDs. */
export const realLegs = async root => (await readTickets(root)).filter(ticket => ticket.side === 'open').map(ticket => ticket.trade.legs);

/**
 * Where a ticket stands. APPROVED means Mathew said yes but no order is recorded yet: one may be
 * live. TEST is a preview-only ticket that can never be approved.
 */
export function ticketState(ticket, now) {
  if (ticket.test) return 'TEST';
  if (ticket.outcome) return ticket.outcome.status === 'filled' ? 'FILLED' : 'ENDED';
  if (ticket.placed) return now - Date.parse(ticket.placed.placedAt) >= ticket.cancelAfterMinutes * 60_000 || now >= Date.parse(ticket.cancelAt) ? 'CANCEL_FIRST' : 'WORKING';
  if (ticket.notplaced || ticket.preview?.ok === false) return 'ENDED';
  if (ticket.approval) return 'APPROVED';
  // An automatic ticket nobody finished was left by a run that died, so the next run may start over.
  if (ticket.autoUntil && !ticket.preview?.alert && Date.parse(ticket.autoUntil) <= now) return 'EXPIRED';
  return Date.parse(ticket.expiresAt) > now ? 'WAITING_FOR_APPROVAL' : 'EXPIRED';
}
/** Tickets whose order may fill at any moment. */
const LIVE = ['APPROVED', 'WORKING', 'CANCEL_FIRST'];

function tradesFrom(tickets, manual) {
  return tickets.filter(ticket => ticket.side === 'open' && ticket.outcome?.status === 'filled').map(ticket => {
    const own = tickets.filter(item => item.tradeId === ticket.tradeId && item.placed);
    const credit = ticket.outcome.price;
    const trade = { ...ticket.trade, openedAt: ticket.outcome.at, credit, ...exitPrices(credit, ticket.trade),
      orders: own.map(item => ({ ticketId: item.id, orderId: item.placed.orderId, side: item.side, price: item.price,
        placedAt: item.placed.placedAt, status: item.outcome?.status ?? 'working' })) };
    const close = own.find(item => item.side === 'close' && item.outcome?.status === 'filled');
    const ended = close ? { closedAt: close.outcome.at, debit: close.outcome.price, reasons: [close.reason], fees: trade.fees.close }
      : manual.get(ticket.tradeId) ?? null;
    return { ...trade, maxLoss: maxLoss(trade), maxGain: profit(trade, 0, 0),
      exit: ended && { real: true, tradeId: trade.id, closedAt: ended.closedAt, debit: ended.debit, reasons: ended.reasons, profit: profit(trade, ended.debit, ended.fees) } };
  });
}

/**
 * `trades`: the real trades (filled entries only, each with `exit` null while open).
 * `pending`: tickets that are waiting, approved, or working, each with its `state` and its `trade`.
 */
export async function readRealState(root, now = Date.now()) {
  const tickets = await readTickets(root);
  const manual = new Map();
  for (const ticket of tickets.filter(item => item.side === 'open')) {
    const ended = await readJson(file(root, 'ended', ticket.id), null);
    if (ended) manual.set(ticket.tradeId, ended);
  }
  const trades = tradesFrom(tickets, manual);
  const pending = tickets.map(ticket => ({ ...ticket, state: ticketState(ticket, now), trade: ticket.trade ?? trades.find(trade => trade.id === ticket.tradeId) }))
    .filter(ticket => [...LIVE, 'WAITING_FOR_APPROVAL'].includes(ticket.state));
  // An entry that was approved but never seen at Robinhood could still turn up today, so it keeps its room.
  const uncertain = tickets.filter(ticket => ticket.side === 'open' && ticket.notplaced && !ticket.placed && easternDate(Date.parse(ticket.approval.at)) === easternDate(now));
  const refused = (await readdir(join(root, REAL_DIR)).catch(() => [])).map(name => /^refused-(.+)\.json$/.exec(name)?.[1]).filter(Boolean);
  return { tickets, trades, pending, uncertain, refused, stopped: await readJson(join(root, REAL_DIR, 'STOP.json'), null) };
}
export const readReal = async root => (await readRealState(root)).trades;

/** Filled trades, plus entries whose order may fill at any moment, plus entries in the `more` states. */
const counted = ({ trades, pending, uncertain }, more = []) => [...trades, ...uncertain.map(ticket => ({ ...ticket.trade, exit: null })),
  ...pending.filter(ticket => ticket.side === 'open' && [...LIVE, ...more].includes(ticket.state)).map(ticket => ({ ...ticket.trade, exit: null }))];

/** The paper settings with Mathew's real-money cap ($600 a week, 2026-12-30), which both kinds share. */
const realConfig = config => ({ ...config, weeklyLossLimit: config.real.weeklyLossLimit });
export const realLimits = (state, config, now) => weekStatus({ trades: counted(state), config: realConfig(config), date: easternDate(now) });

/** A capture that can't show the account as it is now must never lead to an order. */
function requireAccount(feed, tickets) {
  for (const tool of ['get_option_positions', 'get_option_orders']) {
    if (!feed.broker.replies?.includes(tool)) throw new Error(`The capture has no ${tool} reply, so what the account holds is unknown. Capture again`);
    if (feed.broker.morePages.includes(tool)) throw new Error(`${tool} has more pages than were saved. Save them all and build the snapshot again`);
  }
  const last = Math.max(0, ...tickets.flatMap(ticket => [ticket.approval?.at, ticket.placed?.placedAt].filter(Boolean).map(Date.parse)));
  if (!(feed.at > last)) throw new Error('This snapshot is from before the last approved order. Capture again');
}

async function positionsOf(feed) {
  const held = new Map();
  for (const { symbol, underlying, quantity } of await feed.broker.positions()) {
    held.set(symbol, { underlying, quantity: (held.get(symbol)?.quantity ?? 0) + quantity });
  }
  return held;
}
/** How many of each leg the account holds, on the side the trade recorded. */
const holdings = (held, trade) => Object.values(trade.legs).map(leg => (held.get(leg.contract)?.quantity ?? 0) * (leg.side === 'sell' ? -1 : 1));
const holdsAll = (held, trade) => holdings(held, trade).every(quantity => quantity >= trade.quantity);

const DEAD = ['canceled', 'expired', 'rejected'];
const isWorking = order => !DEAD.includes(order.status) && order.status !== 'filled';
const contractsOf = trade => Object.values(trade.legs).map(leg => leg.contract);
/** True for one order with exactly this trade's options, all opening or all closing. */
const sameOrder = (order, trade, effect) => order.contracts.length === contractsOf(trade).length &&
  contractsOf(trade).every(contract => order.contracts.includes(contract)) && order.legs.every(leg => leg.positionEffect === effect);

/** Robinhood's own field names for one order that opens or closes every leg together. */
function orderFields(trade, side, price) {
  const opening = side === 'open';
  return {
    legs: Object.values(trade.legs).map(leg => ({ option_id: String(leg.instrumentId), side: (leg.side === 'sell') === opening ? 'sell' : 'buy', position_effect: side, ratio_quantity: 1 })),
    direction: opening ? 'credit' : 'debit', type: 'limit', quantity: String(trade.quantity), price: price.toFixed(2), time_in_force: 'gfd', market_hours: 'regular_hours'
  };
}

const dayName = expiration => new Date(`${expiration}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/**
 * What Mathew types for this ticket: "close real SPY", with the kind added when he has two kinds of
 * SPY trades, and the expiration when he has two of that kind.
 */
function typed(ticket, state) {
  const trades = [...state.trades.filter(trade => !trade.exit), ...state.pending.map(item => item.trade)];
  const others = trades.filter(trade => trade.id !== ticket.tradeId && trade.symbol === ticket.symbol);
  const kind = others.length ? ` ${KIND[ticket.strategy]}` : '';
  const date = others.some(trade => trade.strategy === ticket.strategy) ? ` ${dayName(ticket.expiration)}` : '';
  return `${ticket.side === 'open' ? 'place' : 'close'} real ${ticket.symbol}${kind}${date}`;
}
const shown = (ticket, state, now) => ({ ticketId: ticket.id, side: ticket.side, tradeId: ticket.tradeId, strategy: ticket.strategy, symbol: ticket.symbol,
  state: ticketState(ticket, now), price: ticket.price,
  ...(ticket.trade ? { legs: Object.values(ticket.trade.legs).map(({ side, contract, strike }) => ({ side, contract, strike })), expiration: ticket.expiration, mostItCanLose: ticket.trade.maxLoss } : {}),
  ...(ticket.reason ? { reason: ticket.reason } : {}), ...(ticket.placed ? { orderId: ticket.placed.orderId } : {}),
  automatic: Boolean(ticket.autoUntil) && !ticket.preview?.alert,
  ...(ticket.test ? {} : { mathewTypes: typed(ticket, state), expiresAt: ticket.expiresAt }), previewed: ticket.preview?.ok === true });

async function saveTicket(root, { side, trade, price, extra = {}, auto = false, state, feed, now }) {
  const id = randomUUID();
  const ticket = { schemaVersion: 1, real: true, id, side, tradeId: trade.id, strategy: trade.strategy, symbol: trade.symbol, expiration: trade.expiration, price, ...extra, createdAt: iso(now),
    expiresAt: iso(now + MINUTES[trade.strategy].ticket * 60_000), cancelAfterMinutes: auto && side === 'close' ? AUTO_CLOSE_UNFILLED_MINUTES : MINUTES[trade.strategy].unfilled,
    ...(auto ? { autoUntil: iso(now + AUTO_TICKET_MINUTES * 60_000) } : {}),
    snapshot: feed.path, robinhoodOrder: orderFields(trade, side, price) };
  await writeOnce(root, 'ticket', id, ticket, 'That ticket already exists');
  return { ...shown(ticket, state, now), robinhoodPreview: { ...ticket.robinhoodOrder, chain_symbol: trade.symbol, underlying_type: 'equity' },
    savePreviewAs: join(RAW_DIR, id, 'review_option_order.json') };
}

const refuse = (...reasons) => ({ decision: 'SKIP', reasons });
const PICK = { put_spread: pickPutSpread, condor: pickCondor };
const nameTrade = (config, strategy, symbol) => {
  if (!STRATEGIES.includes(strategy)) throw new Error(`Name the trade first: ${STRATEGIES.join(' or ')}`);
  if (!config.symbols.includes(symbol)) throw new Error(`Name one of ${config.symbols.join(', ')}`);
};

/** The real trade the paper rules pick right now, priced as an order Robinhood could fill. */
async function pickReal({ config, strategy, symbol, gate, feed, now }) {
  const rules = rulesFor(config, strategy);
  const variant = strategy === 'condor' ? rules.variants.find(item => item.id === rules.realVariant) : rules.variants[0];
  // A real condor asks to close earlier than a paper one, to leave time for an approval.
  const own = strategy === 'condor' ? { ...config, timeExitMinutesBeforeClose: rules.realTimeExitMinutesBeforeClose } : config;
  const date = easternDate(now);
  const picked = PICK[strategy]({ symbol, date, options: await feed.options(symbol), quote: await feed.quote(symbol),
    support: gate.support, resistance: gate.resistance, expectedMove: gate.expectedMove, variant, config: own, now });
  if (!picked.ok) return picked;
  // Ask for the midpoint, rounded down a cent so it is easier to fill. Never less than what is on offer.
  const price = Math.max(picked.prices.credit, Math.floor(Number((picked.prices.mid * 100).toFixed(6))) / 100);
  const { order, blocked, blockedBy, ...paper } = buildTrade({ strategy, picked, symbol, date, variant, config: own, gate, snapshotPath: feed.path, snapshotAt: iso(feed.at), now });
  const trade = { ...paper, id: `${paper.id}-real`, group: `${paper.group}-real`, real: true, paper: false, credit: price, ...exitPrices(price, variant) };
  return { ok: true, price, trade: { ...trade, maxLoss: maxLoss(trade), maxGain: profit(trade, 0, 0) } };
}

/**
 * A ticket that can only be previewed, to learn whether Robinhood accepts this kind of order in the
 * account. It works with real money off and ignores Research, TA, and how well the trade pays, because
 * nothing can come of it.
 */
export async function testTicket({ root, config, strategy, symbol, feed, now }) {
  nameTrade(config, strategy, symbol);
  const last = (await feed.quote(symbol))?.last;
  const gate = { support: last - 0.01, resistance: last + 0.01, expectedMove: { low: last, high: last } };
  const anyPrice = { ...config, maxBidAskCost: config.width, putSpread: { ...config.putSpread, minCreditToRisk: 0 },
    condor: { ...config.condor, minCredit: 0, variants: config.condor.variants.map(variant => ({ ...variant, deltaTolerance: 0.1 })) } };
  const picked = await pickReal({ config: anyPrice, strategy, symbol, gate, feed, now });
  if (!picked.ok) return refuse(...picked.reasons);
  return { decision: 'PREVIEW_ONLY', ticket: await saveTicket(root, { side: 'open', trade: picked.trade, price: picked.price, extra: { test: true, trade: picked.trade }, state: null, feed, now }) };
}

const stoppedReason = state => reason('STOPPED', `All new real trades are stopped since ${state.stopped.at}: ${state.stopped.reason}. Only Mathew starts them again`);

/** When new trades stop today. An opening order still unfilled then is cancelled, so none fills in the afternoon. */
const entryEnd = (config, strategy, now) => iso(now + (minutesOf(rulesFor(config, strategy).entryWindow.to) - easternClock(now).minutes) * 60_000);

/** Why the account can't take this new trade right now, or null. */
async function openProblem({ state, trade, feed, ticketId }) {
  const unclear = state.pending.find(ticket => ticket.state === 'APPROVED');
  if (unclear) return reason('ORDER_UNCLEAR', `It isn't known yet whether the approved ${unclear.symbol} ${KIND[unclear.strategy]} order was placed. Run sync first`);
  const known = new Set(counted(state, ['WAITING_FOR_APPROVAL']).filter(item => !item.exit).flatMap(contractsOf));
  const ours = new Set(state.tickets.map(ticket => ticket.placed?.orderId).filter(Boolean));
  const strange = [...await positionsOf(feed)].some(([contract, { underlying, quantity }]) => quantity !== 0 && underlying === trade.symbol &&
    (!known.has(contract) || contractsOf(trade).includes(contract)));
  if (strange || (await feed.broker.orders()).some(order => order.underlying === trade.symbol && isWorking(order) && !ours.has(order.id))) {
    return reason('ACCOUNT_BUSY', `The account has ${trade.symbol} options or a working ${trade.symbol} order these records don't know. Run sync. If it stays, Mathew needs to look`);
  }
  // Robinhood's figure doesn't know about tickets that have no order yet, so their share comes off first.
  const collateral = item => Math.round((item.width - item.credit) * 100 * item.quantity);
  const promised = state.pending.filter(ticket => ticket.side === 'open' && !ticket.placed && ticket.id !== ticketId).reduce((total, ticket) => total + collateral(ticket.trade), 0);
  const power = await feed.broker.optionBuyingPower();
  if (power - promised >= collateral(trade)) return null;
  return reason('BUYING_POWER', `It needs $${collateral(trade)} of buying power. The account shows ${Number.isFinite(power) ? `$${power}` : 'none'}${promised ? `, and $${promised} of that is for trades still waiting` : ''}`);
}

/** Why closing this trade could do something else, such as open a new position, or null. */
async function closeProblem({ trade, feed }) {
  if (!holdsAll(await positionsOf(feed), trade)) {
    return reason('LEG_MISSING', "The account doesn't hold every option as recorded, so closing could open a new position. Run sync. If it still says so, Mathew needs to look in the Robinhood app");
  }
  if ((await feed.broker.orders()).some(order => isWorking(order) && order.contracts.some(contract => contractsOf(trade).includes(contract)))) {
    return reason('ORDER_WORKING', 'Robinhood already shows a working order for these options');
  }
  return null;
}

/** Refusals that end the day for a trade, so TA's checks stop asking for it. Any other can pass 5 minutes later. */
const FINAL_TODAY = ['WEEKLY_LIMIT', 'MAX_OPEN', 'SAME_EXPIRATION', 'BUYING_POWER'];
const refusalId = (strategy, symbol, now) => `${easternDate(now)}-${symbol}-${strategy}`;
/** Today's ticket that used up the one try: an approved order, or one Robinhood's preview refused. */
const usedUp = ({ tickets }, strategy, symbol, now) => tickets.find(ticket => ticket.side === 'open' && !ticket.test && ticket.symbol === symbol &&
  ticket.strategy === strategy && ticket.trade.date === easternDate(now) && (ticket.approval || ticket.preview?.ok === false));

/** Whether a real trade of this kind could still open today. False too while a ticket for it is waiting. */
export const realCanStillOpen = ({ state, config, strategy, symbol, now }) => rulesFor(config, strategy).realMoney === true && !isPaperOnly(config, symbol) && !state.stopped &&
  !state.refused.includes(refusalId(strategy, symbol, now)) && !usedUp(state, strategy, symbol, now) &&
  !state.pending.some(ticket => ticket.side === 'open' && ticket.symbol === symbol && ticket.strategy === strategy);

/** A ticket to open one real trade, under the paper rules plus the real limits. */
export const openTicket = locked(async options => {
  const result = await newOpenTicket(options);
  const final = result.reasons?.find(item => FINAL_TODAY.includes(item.code));
  if (final) await createOnce(file(options.root, 'refused', refusalId(options.strategy, options.symbol, options.now)), `${JSON.stringify({ at: iso(options.now), ...final })}\n`);
  return result;
});

async function newOpenTicket({ root, config, strategy, symbol, feed, watched, now }) {
  nameTrade(config, strategy, symbol);
  if (rulesFor(config, strategy).realMoney !== true) return refuse(reason('REAL_OFF', `Real money is off for ${KIND[strategy]}s. Only Mathew turns it on`));
  if (isPaperOnly(config, symbol)) return refuse(reason('PAPER_ONLY', `${symbol} trades on paper only. Only Mathew adds it to real.symbols`));
  if (!watched) return refuse(reason('NOT_WATCHED', 'This copy has no Tracker checks for real trades, so nothing real may open'));
  const state = await readRealState(root, now);
  if (state.stopped) return refuse(stoppedReason(state));
  const waiting = state.pending.find(ticket => ticket.side === 'open' && ticket.symbol === symbol && ticket.strategy === strategy);
  if (waiting) return { decision: 'ALREADY_ASKED', ticket: shown(waiting, state, now) };
  const date = easternDate(now);
  const timing = entryTimeProblem(config, strategy, now);
  const gate = (await readGates({ root, config, strategy, symbols: [symbol], now }))[symbol];
  const stop = [...(timing ? [timing] : []), ...gate.reasons];
  if (stop.length) return refuse(...stop);
  if (state.trades.some(trade => trade.symbol === symbol && trade.strategy === strategy && trade.date === date)) {
    return refuse(reason('ALREADY_TRADED', `A real ${symbol} ${KIND[strategy]} already opened today`));
  }
  // An order that wasn't filled or wasn't seen could still turn up, so a second one could double the trade.
  const used = usedUp(state, strategy, symbol, now);
  if (used) {
    return refuse(reason('ALREADY_TRIED', `A real ${symbol} ${KIND[strategy]} order was already ${used.approval ? 'approved' : 'refused by Robinhood'} today. There is no second try`));
  }
  requireAccount(feed, state.tickets);

  const picked = await pickReal({ config, strategy, symbol, gate, feed, now });
  if (!picked.ok) return refuse(...picked.reasons);
  const { trade, price } = picked;
  // Tickets still waiting for Mathew hold their room too, so he is never offered more than fits.
  const asked = counted(state, ['WAITING_FOR_APPROVAL']);
  const limit = limitProblem({ trades: asked, trade, config: realConfig(config), date });
  if (limit) return refuse(limit);
  if (asked.some(item => !item.exit && item.symbol === symbol && item.expiration === trade.expiration)) {
    return refuse(reason('SAME_EXPIRATION', `A real ${symbol} trade that expires ${dayName(trade.expiration)} is already open. Two could share an option, and Robinhood would show them as one`));
  }
  const problem = await openProblem({ state, trade, feed });
  if (problem) return refuse(problem);
  return { decision: 'PREVIEW', ticket: await saveTicket(root, { side: 'open', trade, price, extra: { trade, cancelAt: entryEnd(config, strategy, now) }, auto: config.real.openApproval === 'auto', state, feed, now }), limits: realLimits(state, config, now) };
}

/**
 * A ticket to close one real trade. It works even with realMoney off, so switching it off can't
 * strand an open trade. A stop or time exit the Tracker saw still stands. A take profit counts only
 * while the price is still there.
 */
export const closeTicket = locked(async ({ root, config, id, feed, asked = false, now }) => {
  const state = await readRealState(root, now);
  const trade = state.trades.find(item => item.id === id);
  if (!trade) throw new Error(`No filled real trade called ${id ?? '(nothing)'}`);
  if (trade.exit) return { decision: 'ALREADY_CLOSED', exit: trade.exit };
  const pending = state.pending.find(ticket => ticket.side === 'close' && ticket.tradeId === id);
  if (pending) return { decision: pending.state, ticket: shown(pending, state, now) };
  if (!marketOpenAt(now)) throw new Error('The market is closed. Ask again when it opens');
  requireAccount(feed, state.tickets);
  const problem = await closeProblem({ trade, feed });
  if (problem) return refuse(problem);

  const signal = exitSignal({ trade, options: await feed.options(trade.symbol, trade.expiration), quote: await feed.quote(trade.symbol), config, now });
  if (signal.action === 'NOT_CHECKED') throw new Error(`${signal.reasons[0].text}. Capture again`);
  const seen = await trackerExit(root, trade);
  const why = seen && seen.reason !== 'TAKE_PROFIT' ? reason(seen.reason, `The Tracker saw this exit at ${seen.at}`)
    : signal.action === 'CLOSE' ? signal.reasons[0] : asked ? reason('MATHEW_ASKED', 'Mathew asked to close it') : null;
  if (!why) return refuse(reason('NO_EXIT', `No exit rule is met now: buying it back costs $${Math.round(signal.buyback * 100)}`));
  const price = why.code === 'TAKE_PROFIT' ? trade.takeProfit : Math.max(0.01, Math.min(trade.width, cents(signal.buyback + CLOSE_CUSHION), cents(signal.mid + MOST_OVER_MIDPOINT)));
  return { decision: 'PREVIEW', resultAtThisPrice: profit(trade, price, trade.fees.close),
    ticket: await saveTicket(root, { side: 'close', trade, price, extra: { reason: why }, auto: config.real.closeApproval === 'auto' && EXIT_RULES.includes(why.code), state, feed, now }) };
});

function ticketIn(tickets, id) {
  if (!TICKET_ID.test(id ?? '')) throw new Error('Supply the ticket ID');
  const ticket = tickets.find(item => item.id === id);
  if (!ticket) throw new Error(`No real ticket ${id}`);
  return ticket;
}

/** What is wrong with a review_option_order reply for this ticket, or null. */
function previewProblem(reply, ticket) {
  if (reply?.isError === true || reply?.error) return `Robinhood refused it: ${JSON.stringify(reply.error ?? reply.content ?? reply)}`;
  const data = reply?.data ?? reply;
  const checks = data?.order_checks;
  if (!checks || typeof checks !== 'object') return "The reply has no order_checks, so it doesn't show whether Robinhood accepts the order";
  const order = ticket.robinhoodOrder;
  const legs = list => JSON.stringify((list ?? []).map(leg => [leg.option_id, leg.side, leg.position_effect].join(' ')).sort());
  if (legs(data.legs) !== legs(order.legs) || Number(data.price) !== Number(order.price) || data.direction !== order.direction || Number(data.quantity) !== Number(order.quantity)) {
    return "The preview is for a different order than this ticket";
  }
  if (data.collateral?.cash?.infinite === true) return 'Robinhood says this order could lose an unlimited amount, so it is not the spread we meant';
  // A warning stops a new trade. It never stops a close, because staying in could be worse.
  if (ticket.side === 'open' && Object.keys(checks).length) return `Robinhood raised an alert: ${JSON.stringify(checks)}`;
  return null;
}

/** Checks Robinhood's preview of this exact ticket. A refused preview ends the ticket for good. */
export const recordPreview = locked(async ({ root, config, id, now }) => {
  const state = await readRealState(root, now);
  const ticket = ticketIn(state.tickets, id);
  if (!['WAITING_FOR_APPROVAL', 'TEST'].includes(ticketState(ticket, now))) throw new Error('This ticket is no longer waiting. Make a new one');
  const path = join(RAW_DIR, id, 'review_option_order.json');
  const text = await readFile(join(root, path), 'utf8').catch(() => { throw new Error(`Save Robinhood's whole review_option_order reply as ${path} first`); });
  let reply;
  try { reply = JSON.parse(text); } catch { throw new Error(`${path} is not JSON. Save the reply exactly as it came back`); }
  // The connector may wrap the reply as text. An error's text isn't JSON, so an error stays as it is and is refused.
  if (reply?.isError !== true) try { reply = unwrap(reply, path); } catch { reply = { isError: true, content: reply.content }; }
  const problem = previewProblem(reply, ticket);
  const alert = !problem && Object.keys((reply?.data ?? reply).order_checks).length > 0;
  await writeOnce(root, 'preview', id, { at: iso(now), ok: !problem, ...(problem ? { problem } : {}), alert, file: path, sha256: createHash('sha256').update(text).digest('hex') }, 'This ticket was already previewed');
  const data = reply?.data ?? reply;
  return { ticketId: id, accepted: !problem, ...(problem ? { problem } : {}),
    ...(Object.keys(data?.order_checks ?? {}).length ? { robinhoodAlert: data.order_checks } : {}), collateral: data?.collateral?.cash ?? null,
    next: ticket.test ? 'This was a test. Tell Mathew the result. It can never be placed.'
      : problem ? 'Tell Mathew the exact problem and place nothing.'
        : autoProblem({ ...ticket, preview: { alert } }, config, now) === null ? `Automatic: capture the account again and run auto ${id}`
          : `Show Mathew the trade and wait for him to type: ${typed(ticket, state)}` };
});

/** Why code may not approve this ticket by itself, so that Mathew has to, or null. */
function autoProblem(ticket, config, now) {
  const opening = ticket.side === 'open';
  if (config.real[opening ? 'openApproval' : 'closeApproval'] !== 'auto') return `Mathew approves every real ${opening ? 'open' : 'close'}`;
  if (ticket.preview?.alert) return 'Robinhood raised an alert, so Mathew decides';
  if (!ticket.autoUntil) return 'No exit rule asks for this close, so Mathew approves it';
  if (now >= Date.parse(ticket.autoUntil)) return `Its price is over ${AUTO_TICKET_MINUTES} minutes old`;
  return null;
}

/**
 * The last check before an order, and the only source of the fields for place_option_order. It gives
 * them out once per ticket, and only if the account, read again after the preview, still fits.
 */
async function grant({ root, config, state, ticket, how, watched, feed, now }) {
  if (ticket.preview?.ok !== true) throw new Error("Robinhood hasn't accepted a preview of this ticket, so it can't be approved");
  if (!marketOpenAt(now)) throw new Error('The market is closed, so nothing was approved');
  requireAccount(feed, state.tickets);
  if (feed.at <= Date.parse(ticket.preview.at) || now - feed.at > ACCOUNT_MINUTES * 60_000) throw new Error('Capture get_portfolio, get_option_positions, and get_option_orders again, after the preview, then approve right away. Nothing was approved');
  const stop = text => { throw new Error(`${text}. Nothing was approved`); };
  const twins = state.tickets.filter(item => item.id !== ticket.id && item.side === ticket.side && item.tradeId === ticket.tradeId);
  let problem;
  if (ticket.side === 'open') {
    if (state.stopped) stop(stoppedReason(state).text);
    if (rulesFor(config, ticket.strategy).realMoney !== true || !watched) stop('Real money is off');
    if (isPaperOnly(config, ticket.symbol)) stop(`${ticket.symbol} trades on paper only`);
    if (twins.some(item => item.approval)) stop('An order for this trade was already approved today');
    const late = entryTimeProblem(config, ticket.strategy, now);
    if (late) stop(late.text);
    problem = limitProblem({ trades: counted(state, ['WAITING_FOR_APPROVAL']).filter(item => item.id !== ticket.tradeId), trade: ticket.trade, config: realConfig(config), date: easternDate(now) }) ??
      await openProblem({ state: { ...state, pending: state.pending.filter(item => item.id !== ticket.id) }, trade: ticket.trade, feed, ticketId: ticket.id });
  } else {
    if (twins.some(item => LIVE.includes(ticketState(item, now)))) stop('Another close of this trade is already on its way');
    const trade = state.trades.find(item => item.id === ticket.tradeId);
    if (trade.exit) stop('This trade is already closed');
    problem = await closeProblem({ trade, feed });
  }
  if (problem) stop(problem.text);
  await writeOnce(root, 'approval', ticket.id, { at: iso(now), ...how, snapshot: feed.path }, 'This ticket was already approved');
  return { ticketId: ticket.id, tradeId: ticket.tradeId, robinhoodPlace: { ...ticket.robinhoodOrder, ref_id: ticket.id },
    next: 'Call place_option_order now, once, with exactly robinhoodPlace. Then run placed with the order ID it returns.' };
}

/** Mathew's typed "place real SPY" or "close real SPY". It approves exactly one waiting ticket. */
export const approve = locked(async ({ root, config, words, watched, feed, now }) => {
  const match = /^(place|close) real ([a-z]{1,6})(?: (condor|put spread)(?: ([a-z]{3} \d{1,2}))?)?$/i.exec(words.join(' ').trim());
  if (!match) throw new Error('Only "place real SPY" or "close real SPY" (or QQQ) approves an order');
  const side = match[1].toLowerCase() === 'place' ? 'open' : 'close';
  const symbol = match[2].toUpperCase();
  const state = await readRealState(root, now);
  const found = state.pending.filter(ticket => ticket.side === side && ticket.symbol === symbol && ticket.state === 'WAITING_FOR_APPROVAL' &&
    (!match[3] || KIND[ticket.strategy] === match[3].toLowerCase()) && (!match[4] || dayName(ticket.expiration).toLowerCase() === match[4].toLowerCase()));
  if (!found.length) throw new Error(`No ${symbol} ticket is waiting to ${side}. Make a new one and show Mathew the price`);
  if (found.length > 1) throw new Error(`More than one is waiting. Ask Mathew which: ${found.map(item => typed(item, state)).join(', or ')}`);
  return grant({ root, config, state, ticket: found[0], how: { by: 'Mathew', words: words.join(' ') }, watched, feed, now });
});

/** Code's own approval, only where Mathew set that side to "auto", and only for a rule's exit. */
export const autoApprove = locked(async ({ root, config, id, watched, feed, now }) => {
  const state = await readRealState(root, now);
  const ticket = ticketIn(state.tickets, id);
  if (ticketState(ticket, now) !== 'WAITING_FOR_APPROVAL') throw new Error('This ticket is no longer waiting. Nothing was approved');
  const problem = autoProblem(ticket, config, now);
  if (problem) throw new Error(`${problem}. Nothing was approved`);
  return grant({ root, config, state, ticket, how: { by: 'automatic' }, watched, feed, now });
});

export const recordPlaced = locked(async ({ root, id, orderId, now }) => {
  const tickets = await readTickets(root);
  const ticket = ticketIn(tickets, id);
  if (!ticket.approval) throw new Error('This ticket was never approved. Run stop, and tell Mathew at once if an order went in');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(orderId ?? '')) throw new Error('Supply the Robinhood order ID');
  if (tickets.some(item => item.placed?.orderId === orderId)) throw new Error('That order ID is already recorded');
  await writeOnce(root, 'placed', id, { orderId, placedAt: iso(now) }, 'This ticket already has an order ID');
  return { ticketId: id, orderId, recorded: true, cancelAfterMinutes: ticket.cancelAfterMinutes };
});

/** Stops every new real trade, of both kinds. Anyone may stop. Closing still works. */
export const stop = locked(async ({ root, why, now }) => stopNow(root, why, now));
async function stopNow(root, why, now, about = []) {
  await mkdir(join(root, REAL_DIR), { recursive: true });
  const value = { at: iso(now), reason: why || 'Mathew asked', about };
  await createOnce(join(root, REAL_DIR, 'STOP.json'), `${JSON.stringify(value, null, 2)}\n`);
  return { stopped: true, note: 'No new real trade can open. Closing still works. Mathew types "resume real trades" to start again.' };
}

/** Only Mathew's typed words start real trades again. The old stop file is kept. */
export const resume = locked(async ({ root, words, now }) => {
  if (words.join(' ').trim().toLowerCase() !== 'resume real trades') throw new Error('Only Mathew\'s "resume real trades" starts them again');
  await rename(join(root, REAL_DIR, 'STOP.json'), join(root, REAL_DIR, `stopped-${now}.json`)).catch(error => {
    if (error.code === 'ENOENT') throw new Error('Real trades are not stopped');
    throw error;
  });
  return { stopped: false };
});

/** What earlier stops were about. Mathew has looked at those, so they don't stop trading twice. */
async function alreadySeen(root) {
  const names = (await readdir(join(root, REAL_DIR))).filter(name => /^stopped-\d+\.json$/.test(name));
  return new Set((await Promise.all(names.map(name => readJson(join(root, REAL_DIR, name))))).flatMap(item => item.about ?? []));
}

/** True if Robinhood's order trades exactly this ticket's options, each on the right side. */
const isTicketOrder = (order, ticket, trade) => sameOrder(order, trade, ticket.side) && Object.values(trade.legs).every(leg =>
  order.legs.find(item => item.contract === leg.contract).side === ((leg.side === 'sell') === (ticket.side === 'open') ? 'sell' : 'buy'));

/** True if its price, size, and type are the approved ones too. */
const isAsApproved = (order, { robinhoodOrder: want }) => order.type === 'limit' && order.limit_price === Number(want.price) &&
  order.quantity === Number(want.quantity) && order.direction === want.direction;

/**
 * How a trade ended without one of our tickets: Mathew closed it in the app, or Robinhood closed it.
 * That can be one order or one per leg, but every option must be bought or sold back exactly once.
 */
function closedOutside(orders, recorded, trade) {
  const own = orders.filter(order => !recorded.has(order.id) && order.status === 'filled' && order.avg_fill_price >= 0 && order.exec_quantity === trade.quantity &&
    !(Date.parse(order.created_at) < Date.parse(trade.openedAt)) &&
    order.legs.every(leg => leg.positionEffect === 'close' && contractsOf(trade).includes(leg.contract)));
  const closed = own.flatMap(order => order.contracts);
  if (closed.length !== contractsOf(trade).length || new Set(closed).size !== closed.length) return null;
  const paid = order => ((order.direction ?? (order.legs[0].side === 'buy' ? 'debit' : 'credit')) === 'debit' ? 1 : -1) * order.avg_fill_price;
  return { ids: own.map(order => order.id), debit: cents(own.reduce((total, order) => total + paid(order), 0)) };
}

/**
 * Brings the records in line with what Robinhood shows: fills at their real price, orders that ended,
 * an approved ticket whose order was never recorded, and a trade that closed outside our tickets.
 */
export const sync = locked(async ({ root, config, feed, now }) => {
  const before = await readRealState(root, now);
  requireAccount(feed, before.tickets);
  const orders = await feed.broker.orders();
  const recorded = new Set(before.tickets.map(ticket => ticket.placed?.orderId).filter(Boolean));
  const tradeOf = ticket => ticket.trade ?? before.trades.find(item => item.id === ticket.tradeId);
  const changes = [];
  const problems = [];
  // Each has a key, so that one Mathew already looked at doesn't stop trading again. No key: it can't stop anything yet.
  const report = (text, key = null) => problems.push({ text, key });
  const note = (ticket, status, more = {}) => changes.push({ ticketId: ticket.id, tradeId: ticket.tradeId, side: ticket.side, status, ...more });

  // An order placed but never recorded, even one Mathew approved late in the Robinhood app. Newest ticket first.
  const working = before.tickets.filter(ticket => ticket.placed && !ticket.outcome);
  for (const ticket of before.tickets.filter(item => item.approval && !item.placed).reverse()) {
    const order = orders.find(item => !recorded.has(item.id) && !DEAD.includes(item.status) && isTicketOrder(item, ticket, tradeOf(ticket)) &&
      !(Date.parse(item.created_at) < Date.parse(ticket.approval.at)));
    if (order) {
      await writeOnce(root, 'placed', ticket.id, { orderId: order.id, placedAt: order.created_at ?? iso(now) }, 'This ticket already has an order ID');
      recorded.add(order.id);
      working.push({ ...ticket, placed: { orderId: order.id } });
      note(ticket, 'order_found', { orderId: order.id });
    } else if (!ticket.notplaced && now - Date.parse(ticket.approval.at) >= NOT_PLACED_MINUTES * 60_000) {
      await writeOnce(root, 'notplaced', ticket.id, { at: iso(now) }, 'This ticket already ended');
      note(ticket, 'not_placed');
      report(`The approved ${ticket.symbol} ${KIND[ticket.strategy]} order (${ticket.side}) never showed up at Robinhood`, `${ticket.id}:not_placed`);
    } else if (!ticket.notplaced) report(`The approved ${ticket.symbol} ${KIND[ticket.strategy]} order isn't at Robinhood yet. It may be waiting for Mathew in the Robinhood app. Sync again in a minute`);
  }

  for (const ticket of working) {
    const order = orders.find(item => item.id === ticket.placed.orderId);
    if (!order) { report(`Order ${ticket.placed.orderId} (${ticket.tradeId}) is not in Robinhood's list of orders`, `${ticket.placed.orderId}:missing`); continue; }
    if (!isTicketOrder(order, ticket, tradeOf(ticket))) {
      report(`Order ${order.id} is not the order that was approved for ${ticket.tradeId}`, `${order.id}:wrong`);
      continue;
    }
    // A wrong price is a mistake to stop for, but the trade is real, so it is still recorded and watched.
    if (!isAsApproved(order, ticket)) report(`Order ${order.id} doesn't have the approved price, size, or type`, `${order.id}:terms`);
    if (order.status === 'filled') {
      const { avg_fill_price: price } = order;
      if (!Number.isFinite(price) || price < 0 || price > tradeOf(ticket).width || order.exec_quantity !== tradeOf(ticket).quantity) {
        report(`Order ${order.id} shows filled without a usable price and quantity`, `${order.id}:fill`);
        continue;
      }
      if (ticket.side === 'open' ? price < ticket.price - 0.005 : price > ticket.price + 0.005) report(`Order ${order.id} filled at $${price}, worse than its $${ticket.price} limit`, `${order.id}:price`);
      await writeOnce(root, 'outcome', ticket.id, { status: 'filled', price, at: iso(now) }, 'This ticket already ended');
      note(ticket, 'filled', { price });
    } else if (order.exec_quantity > 0) report(`Order ${order.id} is only partly filled`, `${order.id}:partial`);
    else if (DEAD.includes(order.status)) {
      await writeOnce(root, 'outcome', ticket.id, { status: order.status, at: iso(now) }, 'This ticket already ended');
      note(ticket, order.status);
    }
  }

  // An opening order that no ticket allowed: a mistake, or Mathew's own trade. Either way, no more until he has looked.
  const since = Date.parse(before.tickets.find(ticket => !ticket.test)?.createdAt);
  for (const order of orders.filter(item => !recorded.has(item.id) && !DEAD.includes(item.status) && realSymbols(config).includes(item.underlying) &&
    item.legs.some(leg => leg.positionEffect !== 'close') && !(Date.parse(item.created_at) < since) && Number.isFinite(since))) {
    report(`Order ${order.id} opens ${order.underlying} options without a ticket`, `${order.id}:unknown`);
  }

  const held = await positionsOf(feed);
  const filled = await readRealState(root, now);
  const settling = filled.tickets.some(ticket => ticket.outcome?.status === 'filled' && now - Date.parse(ticket.outcome.at) < SETTLING_MINUTES * 60_000);
  for (const trade of filled.trades.filter(item => !item.exit && !holdsAll(held, item))) {
    const entry = before.tickets.find(ticket => ticket.side === 'open' && ticket.tradeId === trade.id && trade.orders.some(order => order.ticketId === ticket.id && order.status === 'filled'));
    const gone = holdings(held, trade).every(quantity => quantity === 0);
    const outside = gone ? closedOutside(orders, recorded, trade) : null;
    const touched = orders.some(order => !recorded.has(order.id) && order.status === 'filled' && order.legs.some(leg => leg.positionEffect === 'close' && contractsOf(trade).includes(leg.contract)));
    const bar = gone && !touched && easternDate(now) > trade.expiration && (feed.snapshot.history?.[trade.symbol] ?? []).find(item => item.date === trade.expiration);
    if (!outside && !bar) {
      const expired = gone && !touched && easternDate(now) > trade.expiration;
      report(expired ? `${trade.id} expired. Add daily get_equity_historicals to the capture and sync again` : `${trade.id}: Robinhood doesn't show every option as recorded`,
        expired || settling ? null : `${trade.id}:legs`);
      continue;
    }
    const ended = outside ? { debit: outside.debit, fees: trade.fees.close, reasons: [reason('CLOSED_OUTSIDE', `Closed by Robinhood order ${outside.ids.join(', ')}, not from a ticket`)] }
      : { debit: valueAtExpiration(trade, bar.close), fees: 0, reasons: [reason('EXPIRED', `${trade.symbol} closed at $${bar.close} on the day it expired`)] };
    await writeOnce(root, 'ended', entry.id, { closedAt: iso(now), ...ended }, 'This trade already ended');
    changes.push({ tradeId: trade.id, status: ended.reasons[0].code, price: ended.debit });
  }

  // Options Robinhood shows beyond our open trades and the entries still on their way.
  const after = await readRealState(root, now);
  const expected = new Map(counted(after).filter(trade => !trade.exit).flatMap(trade => contractsOf(trade).map(contract => [contract, trade.quantity])));
  const extra = [...held].filter(([contract, { underlying, quantity }]) => realSymbols(config).includes(underlying) && Math.abs(quantity) > (expected.get(contract) ?? 0));
  if (extra.length) report(`The account holds options these records don't have: ${extra.map(([contract]) => contract).join(', ')}`, settling ? null : `extra:${extra.map(([contract]) => contract).sort().join(',')}`);

  const seen = await alreadySeen(root);
  const fresh = problems.filter(item => item.key && !seen.has(item.key));
  const stopping = fresh.length > 0 && !after.stopped;
  if (stopping) await stopNow(root, fresh.map(item => item.text).join('. '), now, fresh.map(item => item.key));
  const state = stopping ? await readRealState(root, now) : after;
  return { changes, problems: problems.map(item => item.text), tellMathew: messages({ changes, state, stopping, problems }), ...summary(state, config, now) };
});

const money = value => `$${Math.abs(value).toFixed(2)}`;
const REASONS = { TAKE_PROFIT: 'it reached its profit', STOP_LOSS: 'it reached its loss limit', TIME: 'it was time to close', MATHEW_ASKED: 'you asked',
  CLOSED_OUTSIDE: 'it was closed outside our orders', EXPIRED: 'it expired' };

/** One line for Mathew about each thing that happened, so no real order goes by unmentioned. */
function messages({ changes, state, stopping, problems }) {
  const lines = changes.flatMap(({ tradeId, side, status, price, ticketId }) => {
    const trade = state.trades.find(item => item.id === tradeId);
    const ticket = state.tickets.find(item => item.id === ticketId);
    const name = `${(trade ?? ticket.trade).symbol} ${KIND[(trade ?? ticket.trade).strategy]}`;
    if (status === 'order_found') return [];
    if (status === 'filled' && side === 'open') {
      return [`REAL MONEY: opened a ${name} expiring ${dayName(trade.expiration)}. Collected ${money(price * 100)}, can lose ${money(trade.maxLoss)}. Closes at ${money(trade.takeProfit * 100)} for a profit or ${money(trade.stop * 100)} for a loss.`];
    }
    if (trade?.exit && (status === 'filled' || !side)) {
      return [`REAL MONEY: the ${name} is closed because ${REASONS[trade.exit.reasons[0].code] ?? 'an exit was hit'}. Result after fees: ${trade.exit.profit < 0 ? 'a loss' : 'a profit'} of ${money(trade.exit.profit)}.`];
    }
    const what = { canceled: 'was cancelled before it filled', expired: 'ended the day without filling', rejected: 'was rejected by Robinhood', not_placed: 'never showed up at Robinhood' }[status];
    return [`REAL MONEY: the order to ${side} the ${name} ${what}.${side === 'close' ? ' The trade is still open.' : ''}`];
  });
  if (stopping) lines.push(`REAL MONEY: I stopped opening new real trades. ${problems.filter(item => item.key).map(item => item.text).join('. ')}. Please look in the Robinhood app. Open trades still close by their rules. To start again, type: resume real trades`);
  return lines;
}

const summary = (state, config, now) => ({
  realMoney: { put_spread: config.putSpread.realMoney, condor: config.condor.realMoney }, realSymbols: realSymbols(config),
  approval: { open: config.real.openApproval, close: config.real.closeApproval }, stopped: state.stopped,
  open: state.trades.filter(trade => !trade.exit).map(({ id, strategy, credit, takeProfit, stop, closeBy, maxLoss: mostItCanLose }) => ({ id, strategy, credit, takeProfit, stop, closeBy, mostItCanLose })),
  pending: state.pending.map(ticket => shown(ticket, state, now)),
  closed: state.trades.filter(trade => trade.exit).map(({ id, exit }) => ({ id, reason: exit.reasons[0].code, profit: exit.profit })),
  limits: realLimits(state, config, now)
});
export const status = async ({ root, config, now }) => summary(await readRealState(root, now), config, now);
