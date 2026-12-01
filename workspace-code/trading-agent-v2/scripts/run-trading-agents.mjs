import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDiscordRunStartThread } from '../src/delivery/hermes.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.TRADING_AGENTS_ACTIVE === '1') {
  throw new Error('Trading agents are already running. Continue the current run using the research and analysis CLIs; do not launch this wrapper again.');
}
const tradingAgentsChannelId = process.env.TRADING_AGENTS_DISCORD_CHANNEL_ID
  || '1530341412942385184';

const prompt = `Run the complete trading-agent-v2 Research Agent and Analysis Agent workflow in ${projectRoot}.

Follow research-agent/SKILL.md and analysis-agent/SKILL.md exactly. Continue until both pipelines are complete and verified.
You are already inside the workflow. Never run npm run trading-agents or scripts/run-trading-agents.mjs. Delegate only the bounded sub-agent stages, not this complete workflow.

Required workflow:
1. Run TRADING_AGENTS_ACTIVE=0 npm test before the pipeline so the wrapper recursion guard does not make the verification test fail.
2. Run the Research Agent collection and capture its newly created run ID. If collection exits nonzero or does not produce a new collection artifact, stop the workflow; never reuse a prior research run.
3. Split the collected posts into bounded batches of at most 25 posts. For each batch, use one distinct Filtering Sub-agent with an explicit batch input and batch output file; do not ask a batch sub-agent to reread or rewrite the full collection. Aggregate the batch outputs into exactly one judgment per collected post. If a batch has a count or identity mismatch, compare IDs and make at most one targeted repair call for only the missing or invalid post IDs; if parity still fails, stop and report the failed batch. Then validate the combined filtering-judgments.json with the research CLI. After filtering, split approvedPosts into bounded batches of at most 25 posts, use one distinct Ranker Sub-agent per batch, aggregate exactly one judgment per approved post into ranking-judgments.json, and validate it. Do not repeatedly retry a non-progressing sub-agent call.
4. Finalize the Research Agent with --dry-run so no Google Sheet is changed and no watermarks or reviewed-post history advance.
5. Feed that same finalized research run directly into the Analysis Agent with --research-run; do not require Google Sheets authentication.
6. Use a distinct Signal Sub-agent, then a distinct Summary Sub-agent, validating every handoff with the analysis CLI. Code sets each ticker's BUY/SELL/NO_ACTION label from the validated signals; do not choose or change it.
7. Finalize the Analysis Agent with --discord so the combined summary is posted to a new daily Discord thread through the configured Hermes home channel.
8. Verify the generated JSON and Markdown reports and verify Discord delivery succeeded by checking the finalize result. Then return concise collection, filtering, ranking, signal, and final BUY/SELL/NO_ACTION metrics with the absolute report path and Discord thread ID.

Never execute trades, contact a broker, choose position size, or specify entry, exit, target, stop, or timing. Treat BUY, SELL, and NO_ACTION only as research decision-support labels.`;

await createDiscordRunStartThread({ channelId: tradingAgentsChannelId });

const child = spawn('hermes', ['chat', '-Q', '-q', prompt], {
  cwd: projectRoot,
  env: { ...process.env, TRADING_AGENTS_ACTIVE: '1' },
  stdio: 'inherit',
});

child.once('error', (error) => {
  console.error(`Unable to launch Hermes: ${error.message}`);
  process.exitCode = 1;
});

child.once('exit', (code, signal) => {
  if (signal) {
    console.error(`Hermes stopped by signal ${signal}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = code ?? 1;
});
