import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';

// One file per check in state/condor/<Eastern date>/. Each agent writes only its own; Action reads
// them all. Anything missing, old, or unreadable must end as SKIP, never as GO.
export const CHECKS = Object.freeze(['research', 'levels', 'calm']);
export const SYMBOLS = Object.freeze(['SPY', 'QQQ']);
const DECISIONS = ['GO', 'SKIP'];

export const dailyDir = (root, date) => join(root, 'state/condor', date);
export const dailyPath = (root, date, check) => join(dailyDir(root, date), `${check}.json`);

/** Throws, saying what is wrong, unless this is a complete result for that check and date. */
export function validateDailyResult(result, { check, date }) {
  const fail = message => { throw new Error(`${check} result for ${date}: ${message}`); };
  if (!CHECKS.includes(check)) throw new Error(`Unknown daily check: ${check}`);
  if (!result || typeof result !== 'object') fail('missing');
  if (result.schemaVersion !== 1) fail('unknown schemaVersion');
  if (result.check !== check) fail(`it says it is for ${result.check}`);
  if (result.date !== date) fail(`it is dated ${result.date}`);
  const created = Date.parse(result.createdAt);
  if (!Number.isFinite(created) || easternDate(created) !== date) fail('it was not created that day');
  for (const symbol of SYMBOLS) {
    const item = result.symbols?.[symbol];
    if (!DECISIONS.includes(item?.decision)) fail(`${symbol} has no GO or SKIP`);
    if (!Array.isArray(item.reasons) || !item.reasons.length ||
        item.reasons.some(reason => !/^[A-Z][A-Z0-9_]*$/.test(reason?.code ?? '') || typeof reason.text !== 'string' || !reason.text.trim())) {
      fail(`${symbol} needs reasons with a code and text`);
    }
  }
  return result;
}

export async function writeDailyResult({ root, result }) {
  validateDailyResult(result, result);
  const path = dailyPath(root, result.date, result.check);
  await writeJsonAtomic(path, result);
  return path;
}

/** Today's result of one check. A missing, old, or damaged file comes back as SKIP for both symbols. */
export async function readDailyResult({ root, check, now = Date.now() }) {
  const date = easternDate(now);
  try {
    return validateDailyResult(await readJson(dailyPath(root, date, check)), { check, date });
  } catch (error) {
    const skip = () => ({ decision: 'SKIP', reasons: [{ code: 'NO_RESULT', text: error.message }] });
    return { schemaVersion: 1, check, date, createdAt: null, symbols: Object.fromEntries(SYMBOLS.map(symbol => [symbol, skip()])) };
  }
}
