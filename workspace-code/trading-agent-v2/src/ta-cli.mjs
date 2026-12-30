#!/usr/bin/env node
import { join } from 'node:path';
import { readJson } from './storage/json-files.mjs';
import { buildSnapshotFromRaw, capturePath, easternClock, isSession, readRawCapture, sessionBefore } from './swing/robinhood-raw.mjs';
import { SYMBOLS, dailyPath, readDailyResult, validateDailyResult, writeDailyResult } from './condor/daily-result.mjs';
import { levelsResult } from './condor/ta-levels.mjs';
import { condorAnswer } from './condor/ta-calm.mjs';
import { putSpreadAnswer } from './condor/ta-put-spread.mjs';

const root = process.cwd();
const now = Date.now();
const { date, minutes } = easternClock(now);
const minuteOf = text => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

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
      ![calm.startTime, calm.endTime].every(value => /^\d\d:\d\d$/.test(value ?? ''))) {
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
const settled = calm => calm !== null && SYMBOLS.every(symbol => calm.symbols[symbol].checked && calm.putSpread?.[symbol]?.checked);
const lines = (answers, name) => SYMBOLS.map(symbol => `${symbol} ${name}: ${answers[symbol].decision}. ${answers[symbol].reasons.map(reason => reason.text).join('; ')}`);

async function main() {
  const [command, captureId, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error(`Too many words after ${command}`);
  const settings = checkSettings(await readJson(join(root, 'config/condor-ta.json')));
  const start = minuteOf(settings.calm.startTime);
  const end = minuteOf(settings.calm.endTime);
  if (command === 'day') {
    const marketDay = isSession(date);
    return { date, marketDay, next: marketDay ? 'Run the check that is due.' : 'Market closed. Stop and send nothing.' };
  }
  if (command === 'show') {
    const [levels, calm] = await Promise.all(['levels', 'calm'].map(check => readDailyResult({ root, check, now })));
    return { levels, calm };
  }
  if (!['levels', 'calm'].includes(command)) throw new Error('Usage: npm run ta -- <day | levels <capture-id> | calm <capture-id> | show>');
  if (!isSession(date)) throw new Error(`The market is closed on ${date}; nothing to check`);
  const calm = await savedCalm();
  if (settled(calm)) throw new Error("Today's 10:00 AM check is done and stands for the day; nothing was changed");
  if (command === 'calm' && (minutes < start || minutes >= end)) {
    throw new Error(`The 10:00 AM check runs from ${settings.calm.startTime} to ${settings.calm.endTime} Eastern; nothing was written, so today counts as SKIP unless it runs in that time`);
  }
  const { files, snapshot, optionsError } = await capture(captureId);
  const common = { files, snapshot, captureId, date, priorSession: sessionBefore(date), now };
  if (command === 'levels') {
    if (calm && SYMBOLS.some(symbol => calm.symbols[symbol].checked)) {
      throw new Error('The 10:00 AM check already used the levels for one symbol, so they stay as they are');
    }
    const result = levelsResult({ ...common, symbols: SYMBOLS, settings: settings.levels });
    if (optionsError) result.optionsError = optionsError;
    const path = await writeDailyResult({ root, result });
    return { written: path.slice(root.length + 1), lines: lines(result.symbols, 'levels'), ...(optionsError ? { optionsError } : {}), symbols: result.symbols };
  }
  const levels = await readDailyResult({ root, check: 'levels', now });
  const answers = (previous, answer) => Object.fromEntries(SYMBOLS.map(symbol => [symbol, previous?.[symbol]?.checked ? previous[symbol] : answer(symbol)]));
  const result = {
    schemaVersion: 1, check: 'calm', date, createdAt: new Date(now).toISOString(), settings: { condor: settings.calm, putSpread: settings.putSpread },
    symbols: answers(calm?.symbols, symbol => condorAnswer({ ...common, symbol, level: levels.symbols[symbol], settings: settings.calm })),
    putSpread: answers(calm?.putSpread, symbol => putSpreadAnswer({ ...common, symbol, settings: settings.putSpread, maxQuoteAgeMinutes: settings.calm.maxQuoteAgeMinutes }))
  };
  const path = await writeDailyResult({ root, result });
  return { written: path.slice(root.length + 1), lines: [...lines(result.putSpread, 'put spread'), ...lines(result.symbols, 'condor')],
    ...(optionsError ? { optionsError } : {}), putSpread: result.putSpread, condor: result.symbols,
    next: settled(result) ? 'Done for today. Never run it again to get a different answer.'
      : `At least one answer could not be checked. Fix the cause above and run calm once more with a new capture before ${settings.calm.endTime} Eastern. Answers already given stay.` };
}

try {
  process.stdout.write(`${JSON.stringify(await main(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
