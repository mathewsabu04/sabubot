#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from './storage/json-files.mjs';
import { buildSnapshotFromRaw, capturePath, easternClock, isSession, readRawCapture, sessionBefore } from './swing/robinhood-raw.mjs';
import { SYMBOLS, answerFor, dailyPath, readDailyResult, validateDailyResult, writeDailyResult } from './condor/daily-result.mjs';
import { levelsResult } from './condor/ta-levels.mjs';
import { condorAnswer } from './condor/ta-calm.mjs';
import { putSpreadAnswer } from './condor/ta-put-spread.mjs';
import { stillToOpen } from './condor/still-to-open.mjs';

const root = process.cwd();
const now = Date.now();
const { date } = easternClock(now);

/** Stops on a missing or mistyped setting, so a typo can never loosen a check. */
function checkSettings(settings) {
  const { calm, levels, putSpread: put } = settings ?? {};
  const numbers = [calm?.maxQuoteAgeMinutes, calm?.rsi5m?.min, calm?.rsi5m?.max, calm?.rsi1h?.min, calm?.rsi1h?.max,
    calm?.emaMaxGapPct, calm?.emaMaxSlopePct, calm?.freshCrossBars, calm?.vwapMaxPct,
    put?.dipLoosePct, put?.freshCrossBars, put?.rsiLow, put?.rsiRise, put?.rsiMax, put?.supportBreakPct];
  const counts = [calm?.emaSlopeBars, levels?.dailySessions, levels?.twoHourBars, levels?.pivotBars, levels?.linesPerSide,
    put?.signalsNeeded, put?.rsiLookbackBars, put?.supportSessions, put?.dailySessions, put?.pivotBars];
  if (settings?.schemaVersion !== 1 || !numbers.every(value => Number.isFinite(value) && value >= 0) ||
      typeof calm?.rsiDecides !== 'boolean' || !counts.every(value => Number.isInteger(value) && value > 0) ||
      !['strict', 'loose'].includes(put?.dipRule) || !Array.isArray(put?.requiredSignals) ||
      !put.requiredSignals.every(name => ['ema', 'rsi', 'dip'].includes(name)) ||
      !/^\d\d:\d\d$/.test(calm.startTime ?? '')) {
    throw new Error('config/condor-ta.json is missing a setting or has one it does not understand');
  }
  return settings;
}

async function capture(captureId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(captureId ?? '')) throw new Error('Supply a valid capture ID');
  const files = await readRawCapture(capturePath(root, captureId));
  const build = wanted => buildSnapshotFromRaw({ captureId, capturedAt: new Date(now).toISOString(), files: files.filter(file => wanted.includes(file.tool)) });
  try {
    return { files, snapshot: build(['get_equity_quotes', 'get_option_chains', 'get_option_instruments', 'get_option_quotes']) };
  } catch (error) {
    // Options only feed the priced-in move, so a bad options reply must not lose the levels.
    return { files, snapshot: build(['get_equity_quotes']), optionsError: error.message };
  }
}

/** Today's calm.json, or null when there is none. A damaged one stops the command. */
async function savedCalm() {
  const saved = await readJson(dailyPath(root, date, 'calm'));
  return saved ? validateDailyResult(saved, { check: 'calm', date }) : null;
}
const FIELDS = { putSpread: 'putSpread', condor: 'symbols' };
const NAMES = { putSpread: 'put spread', condor: 'condor' };
// How Action's commands spell each kind.
const KINDS = { putSpread: 'put_spread', condor: 'condor' };
const lines = (answers, name) => SYMBOLS.map(symbol => `${symbol} ${name}: ${answers[symbol].decision}. ${answers[symbol].reasons.map(reason => reason.text).join('; ')}`);
const failsInARow = 3;

/** What this check still has to answer: what Action could still open, without the skips that can't change today. */
async function toCheck(calm) {
  const left = await stillToOpen({ root, now });
  return left.filter(({ strategy, symbol }) => !calm?.[FIELDS[strategy]]?.[symbol]?.dayFinal).map(({ strategy, symbol }) => ({ strategy, symbol }));
}

/** The Robinhood replies those answers need, so a run fetches nothing else. */
function repliesFor(check) {
  const of = strategy => check.filter(item => item.strategy === strategy).map(item => item.symbol);
  const [puts, condors] = [of('putSpread'), of('condor')];
  const all = SYMBOLS.filter(symbol => puts.includes(symbol) || condors.includes(symbol));
  return { quotes: all, hour: all, ...(puts.length ? { day: puts } : {}), ...(condors.length ? { fiveMinute: condors, expectedMoveOptions: condors } : {}) };
}

async function due() {
  if (!isSession(date)) return { date, marketDay: false, check: [], next: 'Market closed. Stop and send nothing.' };
  const check = await toCheck(await savedCalm());
  if (!check.length) return { date, marketDay: true, check, next: 'Nothing left to check now. Stop and send nothing.' };
  const levels = await readDailyResult({ root, check: 'levels', now });
  const levelsMissing = check.some(({ strategy, symbol }) => strategy === 'condor' && ['NO_RESULT', 'DATA_MISSING'].includes(answerFor(levels, 'condor', symbol).reasons[0].code));
  return { date, marketDay: true, check, replies: repliesFor(check), levelsMissing,
    next: levelsMissing ? 'Do the 9:00 AM levels check first, then save the replies and run calm.' : 'Save the replies and run calm.' };
}

async function levelsCheck(captureId) {
  const calm = await savedCalm();
  if (calm && SYMBOLS.some(symbol => calm.symbols[symbol]?.checked)) {
    throw new Error('A calm check already used the levels for one symbol, so they stay as they are');
  }
  const { optionsError, ...saved } = await capture(captureId);
  const result = levelsResult({ ...saved, captureId, date, priorSession: sessionBefore(date), now, symbols: SYMBOLS, settings: (await readSettings()).levels });
  if (optionsError) result.optionsError = optionsError;
  const path = await writeDailyResult({ root, result });
  return { written: path.slice(root.length + 1), lines: lines(result.symbols, 'levels'), ...(optionsError ? { optionsError } : {}), symbols: result.symbols };
}

/**
 * One 5-minute check. Every answer is new, so an older GO never stays: what was not checked is SKIP.
 * Only a SKIP that can't change today is kept as it was.
 */
async function calmCheck(captureId) {
  const settings = await readSettings();
  const check = await toCheck(await savedCalm());
  if (!check.length) throw new Error('Nothing can open now, so there is nothing to check; nothing was written');
  const { files, snapshot, optionsError } = await capture(captureId);
  const levels = await readDailyResult({ root, check: 'levels', now });
  const common = { files, snapshot, captureId, date, priorSession: sessionBefore(date), now };
  // Read again just before writing, in case another run finished meanwhile.
  const before = await savedCalm();
  const pricesAt = snapshot.quotes.map(quote => quote.asOf).sort()[0] ?? null;
  if (before && !(pricesAt && Date.parse(pricesAt) >= Date.parse(before.pricesAt ?? before.createdAt))) {
    throw new Error('A newer check is already saved, so these older prices were not used');
  }
  const checkedAt = new Date(now).toISOString();
  const work = {
    putSpread: symbol => putSpreadAnswer({ ...common, symbol, settings: settings.putSpread, maxQuoteAgeMinutes: settings.calm.maxQuoteAgeMinutes }),
    condor: symbol => condorAnswer({ ...common, symbol, level: answerFor(levels, 'condor', symbol), settings: settings.calm })
  };
  const answer = (strategy, symbol) => {
    const last = before?.[FIELDS[strategy]]?.[symbol];
    if (last?.dayFinal) return last;
    if (!check.some(item => item.strategy === strategy && item.symbol === symbol)) {
      return { decision: 'SKIP', checked: false, dayFinal: false, reasons: [{ code: 'NOT_CHECKED', text: 'Nothing more can open here right now, so it was not checked' }], checkedAt, checks: last?.checks ?? 0, failed: 0 };
    }
    const fresh = work[strategy](symbol);
    // `checks` counts today's real readings for this trade, this one included, so results can be compared by entry time.
    const checks = (last?.checks ?? 0) + (fresh.checked && !(last?.checked && last.rawCapture === captureId) ? 1 : 0);
    return { ...fresh, checkedAt, checks, failed: fresh.checked ? 0 : (last?.failed ?? 0) + 1 };
  };
  const answers = strategy => Object.fromEntries(SYMBOLS.map(symbol => [symbol, answer(strategy, symbol)]));
  const result = { schemaVersion: 1, check: 'calm', date, createdAt: checkedAt, pricesAt,
    settings: { condor: settings.calm, putSpread: settings.putSpread }, putSpread: answers('putSpread'), symbols: answers('condor') };
  const path = await writeDailyResult({ root, result });
  await appendFile(path.replace(/calm\.json$/, 'calm-checks.jsonl'), `${JSON.stringify({ at: checkedAt, rawCapture: captureId, checked: check, putSpread: result.putSpread, condor: result.symbols })}\n`, { mode: 0o600 });

  const of = ({ strategy, symbol }) => result[FIELDS[strategy]][symbol];
  const go = check.filter(item => of(item).decision === 'GO');
  const stuck = check.filter(item => of(item).failed === failsInARow);
  return { written: path.slice(root.length + 1),
    tellAction: go.map(({ strategy, symbol }) => `Open: ${KINDS[strategy]} ${symbol}`),
    // Mathew hears the first check in full. After that Action tells him about trades, so only trouble is news.
    tell: [...(before ? [] : [...lines(result.putSpread, NAMES.putSpread), ...lines(result.symbols, NAMES.condor)]),
      ...(before ? stuck : []).map(item => `${item.symbol} ${NAMES[item.strategy]} could not be checked ${failsInARow} times in a row: ${of(item).reasons[0].text}`)],
    ...(optionsError ? { optionsError } : {}), putSpread: result.putSpread, condor: result.symbols };
}

const readSettings = async () => checkSettings(await readJson(join(root, 'config/condor-ta.json')));

async function main() {
  const [command, captureId, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error(`Too many words after ${command}`);
  await readSettings();
  if (command === 'day') {
    const marketDay = isSession(date);
    return { date, marketDay, next: marketDay ? 'Run the check that is due.' : 'Market closed. Stop and send nothing.' };
  }
  if (command === 'due') return due();
  if (command === 'show') {
    const [levels, calm] = await Promise.all(['levels', 'calm'].map(check => readDailyResult({ root, check, now })));
    return { levels, calm };
  }
  if (!['levels', 'calm'].includes(command)) throw new Error('Usage: npm run ta -- <day | levels <capture-id> | due | calm <capture-id> | show>');
  if (!isSession(date)) throw new Error(`The market is closed on ${date}; nothing to check`);
  return command === 'levels' ? levelsCheck(captureId) : calmCheck(captureId);
}

try {
  process.stdout.write(`${JSON.stringify(await main(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
