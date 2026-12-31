import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';

// One file per check in state/condor/<Eastern date>/. Each agent writes only its own; Action reads
// them all. Anything missing, old, or unreadable must end as SKIP, never as GO.
export const CHECKS = Object.freeze(['research', 'levels', 'calm']);
export const SYMBOLS = Object.freeze(['SPY', 'QQQ', 'IWM']);
// IWM came later and is paper only, so a result without it still counts for the others. answerFor says SKIP for it.
const REQUIRED = ['SPY', 'QQQ'];
const DECISIONS = ['GO', 'SKIP'];
// Where each strategy's answers sit in a result. `symbols` was there first, so it stays the condor's.
const ANSWERS = Object.freeze({ condor: 'symbols', putSpread: 'putSpread' });
export const STRATEGIES = Object.freeze(Object.keys(ANSWERS));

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
  for (const field of Object.values(ANSWERS)) {
    // Only the condor answer is required: the levels file has none for put spreads.
    if (field !== 'symbols' && !Object.hasOwn(result, field)) continue;
    const where = field === 'symbols' ? '' : `${field} `;
    for (const symbol of SYMBOLS) {
      const item = result[field]?.[symbol];
      if (item === undefined && !REQUIRED.includes(symbol)) continue;
      if (!DECISIONS.includes(item?.decision)) fail(`${where}${symbol} has no GO or SKIP`);
      if (!Array.isArray(item.reasons) || !item.reasons.length ||
          item.reasons.some(reason => !/^[A-Z][A-Z0-9_]*$/.test(reason?.code ?? '') || typeof reason.text !== 'string' || !reason.text.trim())) {
        fail(`${where}${symbol} needs reasons with a code and text`);
      }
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

/** One strategy's answer for one symbol, from a result readDailyResult gave. No answer is a SKIP. */
export function answerFor(result, strategy, symbol) {
  if (!Object.hasOwn(ANSWERS, strategy)) throw new Error(`Unknown strategy: ${strategy} (use ${STRATEGIES.join(' or ')})`);
  if (!SYMBOLS.includes(symbol)) throw new Error(`Unknown symbol: ${symbol}`);
  return result[ANSWERS[strategy]]?.[symbol] ??
    { decision: 'SKIP', reasons: [{ code: 'NO_RESULT', text: `The ${result.check} result has no ${strategy} answer for ${symbol}` }] };
}

/** Today's result of one check. A missing, old, or damaged file comes back as SKIP for every trade. */
export async function readDailyResult({ root, check, now = Date.now() }) {
  const date = easternDate(now);
  try {
    return validateDailyResult(await readJson(dailyPath(root, date, check)), { check, date });
  } catch (error) {
    const skip = () => ({ decision: 'SKIP', reasons: [{ code: 'NO_RESULT', text: error.message }] });
    const all = () => Object.fromEntries(SYMBOLS.map(symbol => [symbol, skip()]));
    return { schemaVersion: 1, check, date, createdAt: null, symbols: all(), putSpread: all() };
  }
}
