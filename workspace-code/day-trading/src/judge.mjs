/**
 * Asks Claude to judge one setup: call, put or skip.
 *
 * provider "cli" uses the Claude Code command and its own sign-in; "api" uses the Claude API with
 * ANTHROPIC_API_KEY. Any failure is an error, never a guessed answer, and the agent then skips.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { clockText } from './clock.mjs';

const Answer = z.object({ decision: z.enum(['call', 'put', 'skip']), reason: z.string() });

const { $schema, ...ANSWER_SCHEMA } = z.toJSONSchema(Answer);

export const INSTRUCTIONS = `You judge chart setups for a paper-trading simulation of quick day trades. No real money is involved.

The simulation follows one trader's method. A program watches the 5-minute chart and flags one of his setups when at least 2 reasons agree, counting the setup itself, usually in the last minute before the candle closes. secondsUntilCandleCloses says how long the newest bar still has; 0 means it has closed. The program buys about 15 seconds before the close, and only if the setup is still there, so judge the setup as if the candle closed where it is now. It only flags calls when the market is up today and puts when it is down. You decide whether the flagged setup is worth a simulated trade. Answer with the flagged direction, "call" or "put", to take it, or "skip". Never answer the opposite direction.

How he trades:
- Trades follow the market. Never take a call to catch the bottom of a fall, or a put to catch the top of a rise; if the move looks like it is turning against the setup, skip.
- He wants a strong candle that ends past a level, not one that only wicks through it.
- The 9 EMA above the 20 favors calls, below favors puts. When price is far from the 9 EMA he expects a pullback to it first.
- Volume RSI is not normal RSI: above 70 is strong buying, below 30 strong selling, 50 divides them. Above 70 does not mean overbought. volumeBarsOld says how many 5-minute bars old it is.
- Above the upper ATR trigger favors calls, below the lower one favors puts. In between he is cautious.
- He avoids buying calls into a double top or resistance, and puts into a double bottom or support.
- He expects the market to turn around 10:00 and 11:00 AM ET. The program already buys half as much before 10:00.
- No clean setup means no trade.

The simulated trade buys options 2 or 3 strikes out of the money, usually ones that expire today; option.expires gives the date. Same-day options swing hard and lose value by the hour, so the move has to come soon. The trade ends at a 20% gain, when the stock reaches nextLevel, when a 5-minute candle closes back past stopAt, at a hard loss cap, or shortly before the close. moveForTarget is roughly how far the stock must move for the 20% gain.

Weigh whether the chart really shows what was flagged, whether something stands in the way before the target, and whether the bars show a clean move or choppy back-and-forth. Bars are [time, open, high, low, close], oldest first. The newest ones are sampled every few seconds, so their highs and lows are approximate.

Skipping costs nothing. Give the reason in one or two plain sentences that name the deciding facts.`;

const round = value => (value === null || value === undefined ? null : Number(value.toFixed(2)));
const rounded = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, round(value)]));

export function describe({ symbol, now, price, setup, target, chart, bars, trend, levels, lines, untilClose, candleEnd, option }) {
  return JSON.stringify({
    symbol, time: clockText(now), price: round(price), minutesUntilClose: untilClose,
    secondsUntilCandleCloses: Math.max(0, Math.round((candleEnd - now) / 1000)),
    flagged: { direction: setup.direction, setup: setup.name, reasons: setup.reasons,
      stopAt: round(setup.stopAt), nextLevel: round(target) },
    twoHour: { trend: trend.direction, ema: rounded(trend.ema), levels: levels.map(level => ({ price: level.price, touches: level.touches })) },
    atrLines: { yesterdayClose: round(lines.close), lowerTrigger: lines.lowerTrigger, upperTrigger: lines.upperTrigger, all: lines.targets },
    option: option && { expires: option.expires, ask: option.ask, bid: option.bid, moveForTarget: round(option.moveForTarget) },
    fiveMinute: {
      ema: rounded(chart.ema), normalCandle: round(chart.atr), volumeRsi: round(chart.volume.rsi), volumeBarsOld: chart.volume.barsOld,
      busiestPrice: round(chart.volume.busiest),
      bars: bars.map(bar => [clockText(bar.t).replace(' ET', ''), round(bar.o), round(bar.h), round(bar.l), round(bar.c)])
    }
  });
}

function runCli(args, input, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs });
    let out = '';
    let err = '';
    child.stdout.on('data', part => { out += part; });
    child.stderr.on('data', part => { err += part; });
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error('The claude command is not installed') : error));
    child.on('close', (code, signal) => {
      if (signal) reject(new Error('Claude took too long to answer'));
      else if (!out) reject(new Error(`claude stopped with code ${code}: ${err.slice(0, 200)}`));
      else resolve(out);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export function parseCliReply(text) {
  const reply = JSON.parse(text);
  if (reply.is_error) throw new Error(`Claude: ${String(reply.result).slice(0, 200)}`);
  return Answer.parse(reply.structured_output);
}

export function createJudge({ provider, model, effort, timeoutSeconds }, { run = runCli, client } = {}) {
  const timeout = timeoutSeconds * 1000;
  if (provider === 'cli') {
    const args = ['-p', '--model', model, '--effort', effort, '--output-format', 'json',
      '--json-schema', JSON.stringify(ANSWER_SCHEMA), '--system-prompt', INSTRUCTIONS,
      // No tools, connectors or project settings: it only reads what is sent and answers.
      '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'];
    return async input => parseCliReply(await run(args, input, timeout));
  }
  if (provider === 'api') {
    const api = client ?? new Anthropic({ timeout, maxRetries: 1 });
    return async input => {
      const reply = await api.beta.messages.parse({
        model, max_tokens: 16000, system: INSTRUCTIONS,
        messages: [{ role: 'user', content: input }],
        output_config: { effort, format: betaZodOutputFormat(Answer) },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'
      });
      if (reply.stop_reason !== 'end_turn' || !reply.parsed_output) throw new Error(`Claude gave no usable answer (${reply.stop_reason})`);
      return Answer.parse(reply.parsed_output);
    };
  }
  throw new Error(`claude.provider in config.json must be "cli" or "api", not "${provider}"`);
}
