/**
 * Whether today's checks let Action open a trade. Research and TA's check each give a separate
 * answer for condors and for put spreads, and a trade needs GO from both. TA checks every 5 minutes from
 * 9:50 AM to noon (Mathew's call, 2026-12-30), and only its latest answer counts. A missing, old, or damaged
 * answer comes back as SKIP (daily-result.mjs). A GO without the lines the strikes must clear is a
 * skip too.
 */
import { easternClock } from '../swing/robinhood-raw.mjs';
import { minutesOf, rulesFor } from './action-rules.mjs';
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

/** Why TA's answer is not recent enough for this trade, or null. `checkedAt` is that answer's own time. */
function ageProblem({ config, strategy, checkedAt, now }) {
  const made = Date.parse(checkedAt);
  if (!Number.isFinite(made) || made > now + 60_000) return reason('NO_CHECK_TIME', "TA's answer has no usable time, so its age is unknown");
  const { from } = rulesFor(config, strategy).entryWindow;
  if (easternClock(made).minutes < minutesOf(from)) return reason('TA_TOO_EARLY', `TA's last check was before ${from}, and this trade needs one from ${from} or later`);
  if (now - made > config.maxTaAgeMinutes * 60_000) return reason('TA_TOO_OLD', `TA's last check is over ${config.maxTaAgeMinutes} minutes old`);
  return null;
}

/** One trade type's go or skip for each symbol, with TA's lines and signals when it is a go. */
export async function readGates({ root, config, strategy, symbols, now }) {
  const results = Object.fromEntries(await Promise.all(CHECKS.map(async check => [check, await readDailyResult({ root, check, now })])));
  return Object.fromEntries(symbols.map(symbol => {
    const answers = CHECKS.map(check => ({ check, ...answerFor(results[check], NAMES[strategy], symbol) }));
    const reasons = answers.filter(answer => answer.decision !== 'GO').flatMap(({ check, reasons: given }) => given.map(item => ({ check, ...item })));
    const ta = results.calm[strategy === 'condor' ? 'symbols' : 'putSpread']?.[symbol] ?? {};
    const problem = answers[1].decision === 'GO' ? linesProblem(strategy, ta, symbol) : null;
    const stale = answers[1].decision === 'GO' ? ageProblem({ config, strategy, checkedAt: ta.checkedAt, now }) : null;
    if (stale) reasons.push({ check: 'calm', ...stale });
    if (problem) reasons.push({ check: 'calm', ...reason('NO_LEVELS', problem) });
    if (reasons.length) return [symbol, { decision: 'SKIP', reasons }];
    const { support, resistance = null, expectedMove = null, signals = {}, checks } = ta;
    return [symbol, { decision: 'GO', reasons, support, resistance, expectedMove, signals,
      // How many checks came before this one, so results can be compared by it. TA's count includes this one.
      checksBefore: Number.isInteger(checks) && checks > 0 ? checks - 1 : null }];
  }));
}
