/**
 * Whether today's checks let Action open a condor. A symbol trades only when research, levels and
 * calm all say GO today (daily-result.mjs turns a missing, old, or damaged file into SKIP) and TA
 * gave a usable support and resistance.
 */
import { CHECKS, readDailyResult } from './daily-result.mjs';

export const reason = (code, text) => ({ code, text });

/** Each symbol's go or skip, with the support and resistance its sold strikes must clear. */
export async function readGates({ root, symbols, now }) {
  const results = Object.fromEntries(await Promise.all(CHECKS.map(async check => [check, await readDailyResult({ root, check, now })])));
  return Object.fromEntries(symbols.map(symbol => {
    const reasons = CHECKS.flatMap(check => {
      const item = results[check].symbols[symbol];
      return item?.decision === 'GO' ? [] : (item?.reasons ?? [reason('NO_RESULT', `${check} has nothing for ${symbol}`)]).map(given => ({ check, ...given }));
    });
    const { decision, support, resistance } = results.levels.symbols[symbol] ?? {};
    if (decision === 'GO' && !(Number.isFinite(support) && Number.isFinite(resistance) && support > 0 && support < resistance)) {
      reasons.push(reason('NO_LEVELS', `TA gave no usable support and resistance for ${symbol}`));
    }
    return [symbol, reasons.length ? { decision: 'SKIP', reasons } : { decision: 'GO', reasons, support, resistance }];
  }));
}
