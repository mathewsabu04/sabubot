/**
 * Whether today's checks let Action open a trade. Research and TA's 10:00 check each give a separate
 * answer for condors and for put spreads, and a trade needs GO from both. A missing, old, or damaged
 * answer comes back as SKIP (daily-result.mjs). A GO without the lines the strikes must clear is a
 * skip too.
 */
import { answerFor, readDailyResult } from './daily-result.mjs';

export const reason = (code, text) => ({ code, text });
const CHECKS = ['research', 'calm'];
const NAMES = { condor: 'condor', put_spread: 'putSpread' };
const positive = value => Number.isFinite(value) && value > 0;

function linesProblem(strategy, answer, symbol) {
  if (strategy === 'put_spread') return positive(answer.support) ? null : `TA gave no usable support for ${symbol}`;
  const { support, resistance, expectedMove } = answer;
  if (!(positive(support) && positive(resistance) && support < resistance)) return `TA gave no usable support and resistance for ${symbol}`;
  if (!(positive(expectedMove?.low) && positive(expectedMove?.high) && expectedMove.low < expectedMove.high)) return `TA gave no usable expected move for ${symbol}`;
  return null;
}

/** One trade type's go or skip for each symbol, with TA's lines and signals when it is a go. */
export async function readGates({ root, strategy, symbols, now }) {
  const results = Object.fromEntries(await Promise.all(CHECKS.map(async check => [check, await readDailyResult({ root, check, now })])));
  return Object.fromEntries(symbols.map(symbol => {
    const answers = CHECKS.map(check => ({ check, ...answerFor(results[check], NAMES[strategy], symbol) }));
    const reasons = answers.filter(answer => answer.decision !== 'GO').flatMap(({ check, reasons: given }) => given.map(item => ({ check, ...item })));
    const ta = results.calm[strategy === 'condor' ? 'symbols' : 'putSpread']?.[symbol] ?? {};
    const problem = answers[1].decision === 'GO' ? linesProblem(strategy, ta, symbol) : null;
    if (problem) reasons.push({ check: 'calm', ...reason('NO_LEVELS', problem) });
    if (reasons.length) return [symbol, { decision: 'SKIP', reasons }];
    const { support, resistance = null, expectedMove = null, signals = {} } = ta;
    return [symbol, { decision: 'GO', reasons, support, resistance, expectedMove, signals }];
  }));
}
