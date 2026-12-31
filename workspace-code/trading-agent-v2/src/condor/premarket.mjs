import { checkTimes, easternClock, easternDate } from '../swing/robinhood-raw.mjs';
import { STRATEGIES, SYMBOLS, answerFor } from './daily-result.mjs';

// The 8:30 AM reports must be out first, and Action opens trades after TA's 10:00 AM check.
export const WINDOW = Object.freeze({ from: 8 * 60 + 30, until: 10 * 60 });
const FINDINGS_AGE = 60 * 60_000;
const KIND_CODES = { fed: 'FED_DAY', inflation: 'INFLATION_REPORT', jobs: 'JOBS_REPORT' };
const MOODS = { '-2': 'strongly down', '-1': 'slightly down', 0: 'mixed', 1: 'slightly up', 2: 'strongly up' };
const clock = time => {
  const [hour, minute] = time.split(':').map(Number);
  return `${(hour + 11) % 12 + 1}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'} ET`;
};

/**
 * What the calendar alone says about today, for every symbol. `skip` rules out condors and
 * `putSpreadSkip` rules out new put spreads. A half day is too short only for a same-day condor.
 */
export function marketDay({ config, now }) {
  const date = easternDate(now);
  const times = checkTimes(now);
  if (!times.marketDay) {
    const closed = [{ code: 'MARKET_CLOSED', text: 'The stock market is closed today' }];
    return { date, marketDay: false, events: [], skip: closed, putSpreadSkip: closed, allSkipped: true };
  }
  const skip = [];
  const { from, through, events: all } = config.calendar;
  if (date < from || date > through) {
    skip.push({ code: 'NO_CALENDAR', text: `The saved event calendar covers ${from} to ${through}; add today's dates to config/premarket.json` });
  }
  const events = all.filter(event => event.date === date);
  for (const event of events.filter(item => config.skipKinds.includes(item.kind))) {
    skip.push({ code: KIND_CODES[event.kind], text: `${event.name} at ${clock(event.time)}` });
  }
  const halfDay = times.halfDay ? [{ code: 'HALF_DAY', text: 'The market closes at 1:00 PM ET today, too short for a same-day trade' }] : [];
  return { date, marketDay: true, halfDay: times.halfDay, events, skip: [...halfDay, ...skip], putSpreadSkip: skip, allSkipped: skip.length > 0 };
}

const text = value => typeof value === 'string' && value.trim().length > 0;
const link = value => {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
};

/** Throws on the first thing missing from what the Research Agent wrote. Nothing is filled in for it. */
export function validateFindings(findings, { config, now }) {
  const fail = message => { throw new Error(`findings.json: ${message}`); };
  if (!findings || typeof findings !== 'object') fail('not found or empty');
  const checked = Date.parse(findings.checkedAt);
  if (!Number.isFinite(checked) || checked > now + 60_000 || now - checked > FINDINGS_AGE) fail('checkedAt must be within the last hour');
  if (easternClock(checked).minutes < WINDOW.from) fail('check again after 8:30 AM ET, when the morning reports are out');
  if (!link(findings.calendarSource)) fail("calendarSource needs the link to today's economic calendar");
  for (const list of ['events', 'news']) {
    if (!Array.isArray(findings[list])) fail(`${list} must be a list (it may be empty)`);
    findings[list].forEach((item, index) => {
      const where = `${list}[${index}]`;
      if (!text(item?.title) || !link(item.url) || !text(item.why)) fail(`${where} needs title, url, and why`);
      if (typeof item.major !== 'boolean') fail(`${where} needs major true or false`);
      if (!Array.isArray(item.affects) || !item.affects.length || item.affects.some(symbol => !SYMBOLS.includes(symbol))) {
        fail(`${where} needs affects with one or more of ${SYMBOLS.join(', ')}`);
      }
    });
  }
  for (const symbol of SYMBOLS) {
    const item = findings.sentiment?.[symbol];
    // IWM was added later, so forgetting it skips IWM alone and never stops SPY and QQQ.
    if (item === undefined && symbol === 'IWM') continue;
    if (![-2, -1, 0, 1, 2].includes(item?.score)) fail(`sentiment ${symbol} needs a score from -2 to 2`);
    if (!text(item.why)) fail(`sentiment ${symbol} needs why`);
    const sources = Array.isArray(item.sources) ? new Set(item.sources.filter(link)) : new Set();
    if (sources.size < config.minimumSources) fail(`sentiment ${symbol} needs at least ${config.minimumSources} different source links`);
    if (item.premarketMovePct !== null && !Number.isFinite(item.premarketMovePct)) {
      fail(`sentiment ${symbol} needs premarketMovePct as a number, or null if no source shows it`);
    }
  }
  return findings;
}

/** What rules out each strategy, beyond the calendar and major news, which count for both. */
const MOOD_RULES = {
  // A condor needs the market to stay put, so a strong mood or a big move EITHER way is a skip.
  condor: { mood: score => Math.abs(score) === 2, move: (pct, limit) => Math.abs(pct) >= limit },
  // A put spread makes money when the market holds or rises, so only the way down is a skip. A
  // slightly down mood is fine: these are often opened on a dip, and TA checks that support holds.
  putSpread: { mood: score => score === -2, move: (pct, limit) => pct <= -limit }
};

function answer({ strategy, symbol, config, findings, skip, previous }) {
  const rules = MOOD_RULES[strategy];
  const mood = findings?.sentiment[symbol];
  const reasons = [...skip];
  for (const [list, code] of [['events', 'MAJOR_EVENT'], ['news', 'MAJOR_NEWS']]) {
    for (const item of findings?.[list] ?? []) {
      if (item.major && item.affects.includes(symbol)) reasons.push({ code, text: `${item.title}: ${item.why}` });
    }
  }
  if (findings && !mood) reasons.push({ code: 'NOT_JUDGED', text: `Research gave no mood for ${symbol}` });
  if (mood && rules.mood(mood.score)) reasons.push({ code: 'ONE_SIDED_MOOD', text: `Mood is ${MOODS[mood.score]}: ${mood.why}` });
  const move = mood?.premarketMovePct;
  if (Number.isFinite(move) && rules.move(move, config.maxPremarketMovePct)) {
    reasons.push({ code: 'BIG_PREMARKET_MOVE', text: `${symbol} is already ${move > 0 ? 'up' : 'down'} ${Math.abs(move)}% before the open` });
  }
  for (const reason of previous?.decision === 'SKIP' ? previous.reasons : []) {
    if (!reasons.some(item => item.code === reason.code && item.text === reason.text)) reasons.push(reason);
  }
  return {
    decision: reasons.length ? 'SKIP' : 'GO',
    reasons: reasons.length ? reasons : [{ code: 'CLEAR', text: `No major event or news; mood is ${MOODS[mood.score]}` }],
    ...(mood ? { sentiment: mood, notes: mood.premarketMovePct === null ? ['The move before the open could not be checked'] : [] } : {})
  };
}

const daysAfter = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The saved events after today. Information only: a 2-week trade nearly always spans one, so none skips. */
export function upcomingEvents({ config, date }) {
  const through = daysAfter(date, config.upcomingDays);
  return { through, complete: date >= config.calendar.from && through <= config.calendar.through,
    events: config.calendar.events.filter(event => event.date > date && event.date <= through)
      .map(({ date: day, time, kind, name }) => ({ date: day, time, kind, name })) };
}

/** One answer per strategy and symbol. An earlier SKIP today is never undone. */
export function decidePremarket({ config, findings, previous, now }) {
  const day = marketDay({ config, now });
  if (!day.marketDay) throw new Error('The market is closed today; there is nothing to decide');
  const { minutes } = easternClock(now);
  if (minutes < WINDOW.from || minutes >= WINDOW.until) {
    throw new Error('Decide between 8:30 and 10:00 AM ET. With no result for today, nothing is traded');
  }
  // A day the calendar already rules out for both strategies needs no findings.
  if (findings || !day.allSkipped) validateFindings(findings, { config, now });
  const answers = (strategy, skip) => Object.fromEntries(SYMBOLS.map(symbol => [symbol, answer({
    strategy, symbol, config, findings, skip, previous: previous && answerFor(previous, strategy, symbol) })]));
  return {
    schemaVersion: 1, check: 'research', date: day.date, createdAt: new Date(now).toISOString(),
    symbols: answers('condor', day.skip), putSpread: answers('putSpread', day.putSpreadSkip),
    calendar: day.events, upcoming: upcomingEvents({ config, date: day.date }),
    events: findings?.events ?? [], news: findings?.news ?? [], calendarSource: findings?.calendarSource ?? null
  };
}

const NAMES = { condor: 'Iron condor', putSpread: 'Put spread' };
const shortDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/** The message Mathew gets, so the agent copies it instead of rewording a decision. */
export function premarketLines(result) {
  const lines = STRATEGIES.flatMap(strategy => SYMBOLS.map(symbol => {
    const { decision, reasons, notes = [] } = answerFor(result, strategy, symbol);
    return `${NAMES[strategy]}, ${symbol}: ${decision === 'GO' ? 'TRADE (if the chart check agrees)' : 'SKIP'}. ${[...reasons.map(reason => reason.text), ...notes].join('. ')}.`;
  }));
  if (SYMBOLS.some(symbol => answerFor(result, 'putSpread', symbol).decision === 'GO')) {
    const { events, complete } = result.upcoming;
    const soon = events.filter(event => event.date <= daysAfter(result.date, 14))
      .map(event => `${event.name} (${shortDay.format(Date.parse(event.date))})`);
    lines.push(`In the next 2 weeks, while a new put spread would be open: ${soon.length ? soon.join(', ') : 'nothing on the saved calendar'}.${complete ? '' : ' The saved calendar ends before then, so this list may be missing dates.'}`);
  }
  return lines;
}
