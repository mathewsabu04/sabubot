import { checkTimes, easternClock, easternDate } from '../swing/robinhood-raw.mjs';
import { SYMBOLS } from './daily-result.mjs';

// The 8:30 AM reports must be out first, and Action opens the trade at about 9:50 AM.
export const WINDOW = Object.freeze({ from: 8 * 60 + 30, until: 9 * 60 + 45 });
const FINDINGS_AGE = 60 * 60_000;
const KIND_CODES = { fed: 'FED_DAY', inflation: 'INFLATION_REPORT', jobs: 'JOBS_REPORT' };
const MOODS = { '-2': 'strongly down', '-1': 'slightly down', 0: 'mixed', 1: 'slightly up', 2: 'strongly up' };
const clock = time => {
  const [hour, minute] = time.split(':').map(Number);
  return `${(hour + 11) % 12 + 1}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'} ET`;
};

/** What the calendar alone says about today. `skip` holds the reasons that rule out both symbols. */
export function marketDay({ config, now }) {
  const date = easternDate(now);
  const times = checkTimes(now);
  if (!times.marketDay) return { date, marketDay: false, events: [], skip: [{ code: 'MARKET_CLOSED', text: 'The stock market is closed today' }] };
  const skip = [];
  if (times.halfDay) skip.push({ code: 'HALF_DAY', text: 'The market closes at 1:00 PM ET today, too short for this trade' });
  const { from, through, events: all } = config.calendar;
  if (date < from || date > through) {
    skip.push({ code: 'NO_CALENDAR', text: `The saved event calendar covers ${from} to ${through}; add today's dates to config/premarket.json` });
  }
  const events = all.filter(event => event.date === date);
  for (const event of events.filter(item => config.skipKinds.includes(item.kind))) {
    skip.push({ code: KIND_CODES[event.kind], text: `${event.name} at ${clock(event.time)}` });
  }
  return { date, marketDay: true, halfDay: times.halfDay, events, skip };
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
        fail(`${where} needs affects with SPY, QQQ, or both`);
      }
    });
  }
  for (const symbol of SYMBOLS) {
    const item = findings.sentiment?.[symbol];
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

/**
 * The one answer for each symbol. An iron condor makes money when the market stays put, so a strong
 * mood in EITHER direction is a skip, not only a bad one. An earlier SKIP today is never undone.
 */
export function decidePremarket({ config, findings, previous, now }) {
  const day = marketDay({ config, now });
  if (!day.marketDay) throw new Error('The market is closed today; there is nothing to decide');
  const { minutes } = easternClock(now);
  if (minutes < WINDOW.from || minutes >= WINDOW.until) {
    throw new Error('Decide between 8:30 and 9:45 AM ET. With no result for today, nothing is traded');
  }
  // A day the calendar already rules out needs no findings.
  if (findings || !day.skip.length) validateFindings(findings, { config, now });
  const symbols = {};
  for (const symbol of SYMBOLS) {
    const mood = findings?.sentiment[symbol];
    const reasons = [...day.skip];
    for (const [list, code] of [['events', 'MAJOR_EVENT'], ['news', 'MAJOR_NEWS']]) {
      for (const item of findings?.[list] ?? []) {
        if (item.major && item.affects.includes(symbol)) reasons.push({ code, text: `${item.title}: ${item.why}` });
      }
    }
    if (mood && Math.abs(mood.score) === 2) reasons.push({ code: 'ONE_SIDED_MOOD', text: `Mood is ${MOODS[mood.score]}: ${mood.why}` });
    const move = mood?.premarketMovePct;
    if (Number.isFinite(move) && Math.abs(move) >= config.maxPremarketMovePct) {
      reasons.push({ code: 'BIG_PREMARKET_MOVE', text: `${symbol} is already ${move > 0 ? 'up' : 'down'} ${Math.abs(move)}% before the open` });
    }
    for (const reason of previous?.symbols?.[symbol]?.decision === 'SKIP' ? previous.symbols[symbol].reasons : []) {
      if (!reasons.some(item => item.code === reason.code && item.text === reason.text)) reasons.push(reason);
    }
    symbols[symbol] = {
      decision: reasons.length ? 'SKIP' : 'GO',
      reasons: reasons.length ? reasons : [{ code: 'CLEAR', text: `No major event or news; mood is ${MOODS[mood.score]}` }],
      ...(mood ? { sentiment: mood, notes: mood.premarketMovePct === null ? ['The move before the open could not be checked'] : [] } : {})
    };
  }
  return {
    schemaVersion: 1, check: 'research', date: day.date, createdAt: new Date(now).toISOString(), symbols,
    calendar: day.events, events: findings?.events ?? [], news: findings?.news ?? [], calendarSource: findings?.calendarSource ?? null
  };
}

/** The message Mathew gets, so the agent copies it instead of rewording a decision. */
export function premarketLines(result) {
  return SYMBOLS.map(symbol => {
    const { decision, reasons, notes = [] } = result.symbols[symbol];
    return `${symbol}: ${decision === 'GO' ? 'TRADE (if the chart check agrees)' : 'SKIP'}. ${[...reasons.map(reason => reason.text), ...notes].join('. ')}.`;
  });
}
