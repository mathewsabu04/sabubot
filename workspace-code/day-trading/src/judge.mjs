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

A program watches the charts and flags a setup when several signals line up. You decide whether the flagged setup is worth a simulated trade: "call" if the price is likely to rise over roughly the next hour, "put" if it is likely to fall, "skip" if neither is clear.

The simulated trade buys one at-the-money option that expires in the next few days. It ends at a 20% gain, at a 10%, 15% or 20% loss, or shortly before the close. moveForTarget is roughly how far the stock must move for the 20% gain.

Weigh whether the trend on the 5-minute and 2-hour charts agrees with the setup, whether a 2-hour level or a longer EMA stands in the way before the target, whether RSI supports the move, and whether the bars show a clean pattern or choppy back-and-forth. Bars are [time, open, high, low, close], oldest first. The newest ones are sampled every few seconds, so their highs and lows are approximate. There is no volume.

Skipping costs nothing, and most flagged setups are ordinary noise. Give the reason in one or two plain sentences that name the deciding facts.`;

const round = value => (value === null || value === undefined ? null : Number(value.toFixed(2)));

export function describe({ symbol, now, price, setup, charts, trend, levels, untilClose, option }) {
  const bars = list => list.map(bar => [clockText(bar.t).replace(' ET', ''), round(bar.o), round(bar.h), round(bar.l), round(bar.c)]);
  const chart = ({ interval, ema, rsi, bars: list }) => ({
    interval: `${interval} minutes`,
    ema: Object.fromEntries(Object.entries(ema).map(([length, value]) => [length, round(value)])),
    rsiLastBars: rsi.map(round), bars: bars(list)
  });
  return JSON.stringify({
    symbol, time: clockText(now), price: round(price), minutesUntilClose: untilClose,
    flagged: { direction: setup.direction, chart: `${setup.interval} minutes`, reasons: setup.reasons },
    twoHour: {
      ema: Object.fromEntries(Object.entries(trend.ema).map(([length, value]) => [length, round(value)])),
      rsi: round(trend.rsi.at(-1)),
      levels: levels.map(level => ({ price: level.price, turns: level.touches }))
    },
    option: option && { ask: option.ask, bid: option.bid, moveForTarget: round(option.moveForTarget) },
    charts: charts.map(chart)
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
