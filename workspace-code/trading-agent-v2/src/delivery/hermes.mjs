import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CREATE_THREAD_SCRIPT = `
import json
import sys
from hermes_cli.send_cmd import _load_hermes_env

_load_hermes_env()
from gateway.config import Platform, load_gateway_config
from tools.discord_tool import discord_core

requested_channel_id = sys.argv[2] if len(sys.argv) > 2 else None
home = load_gateway_config().get_home_channel(Platform.DISCORD)
if requested_channel_id:
    parent_channel_id = requested_channel_id
elif home is not None:
    parent_channel_id = str(home.chat_id)
else:
    print(json.dumps({"error": "Hermes Discord home channel is not configured"}))
    raise SystemExit(1)

result = json.loads(discord_core(
    action="create_thread",
    channel_id=parent_channel_id,
    name=sys.argv[1],
))
if not result.get("success"):
    print(json.dumps(result))
    raise SystemExit(1)
result["parent_channel_id"] = parent_channel_id
print(json.dumps(result))
`;

const RUN_START_MESSAGE = 'The trading agents are about to run. Research and analysis only — no trades will be executed.';

export async function createDiscordRunStartThread({
  channelId,
  now = new Date(),
  execute = execFileAsync
}) {
  if (!channelId) throw new Error('channelId is required');

  const installDirectory = await resolveHermesInstallDirectory(execute);
  const python = join(installDirectory, 'venv', 'bin', 'python');
  const childEnv = { ...process.env };
  delete childEnv.PYTHONHOME;
  delete childEnv.PYTHONPATH;
  const timestamp = now.toISOString().slice(0, 16).replace('T', ' ');
  const threadName = `Trading Agents Run — ${timestamp} UTC`.slice(0, 80);

  try {
    const created = await execute(python, ['-c', CREATE_THREAD_SCRIPT, threadName, channelId], {
      cwd: installDirectory,
      env: childEnv,
      maxBuffer: 1024 * 1024
    });
    const thread = parseThreadResult(created.stdout);
    await execute('hermes', [
      'send',
      '--to', `discord:${thread.parent_channel_id}:${thread.thread_id}`,
      RUN_START_MESSAGE,
      '--quiet'
    ], {
      maxBuffer: 1024 * 1024
    });
    return {
      thread_name: threadName,
      thread_id: thread.thread_id,
      parent_channel_id: thread.parent_channel_id
    };
  } catch (error) {
    const detail = String(error?.stderr || error?.stdout || error?.message || error).trim();
    throw new Error(`Hermes Discord run-start notification failed: ${detail}`, {
      cause: error
    });
  }
}

export async function sendDiscordDailySummary({
  reportPath,
  runId,
  execute = execFileAsync
}) {
  if (!reportPath) throw new Error('reportPath is required');
  if (!runId) throw new Error('runId is required');

  const installDirectory = await resolveHermesInstallDirectory(execute);
  const python = join(installDirectory, 'venv', 'bin', 'python');
  const childEnv = { ...process.env };
  delete childEnv.PYTHONHOME;
  delete childEnv.PYTHONPATH;
  const date = runId.slice(0, 10);
  const threadName = `Daily Trading Summary — ${date}`.slice(0, 80);
  let thread;
  try {
    const created = await execute(python, ['-c', CREATE_THREAD_SCRIPT, threadName], {
      cwd: installDirectory,
      env: childEnv,
      maxBuffer: 1024 * 1024
    });
    thread = parseThreadResult(created.stdout);
    await execute('hermes', [
      'send',
      '--to', `discord:${thread.parent_channel_id}:${thread.thread_id}`,
      '--file', reportPath,
      '--quiet'
    ], {
      maxBuffer: 1024 * 1024
    });
  } catch (error) {
    const detail = String(error?.stderr || error?.stdout || error?.message || error).trim();
    throw new Error(`Hermes Discord daily thread delivery failed for ${date}: ${detail}`, {
      cause: error
    });
  }

  return {
    date,
    thread_name: threadName,
    thread_id: thread.thread_id,
    report: reportPath
  };
}

async function resolveHermesInstallDirectory(execute) {
  try {
    const result = await execute('hermes', ['--version'], { maxBuffer: 1024 * 1024 });
    const match = String(result.stdout || '').match(/^Install directory:\s*(.+)$/mu);
    if (match) return match[1].trim();
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim();
    throw new Error(`Could not locate Hermes for Discord thread delivery: ${detail}`, {
      cause: error
    });
  }
  return join(homedir(), '.hermes', 'hermes-agent');
}

function parseThreadResult(stdout) {
  let result;
  try {
    result = JSON.parse(String(stdout || '').trim());
  } catch {
    throw new Error(`Hermes returned an invalid Discord thread result: ${String(stdout || '').trim()}`);
  }
  if (!result.success || !result.thread_id || !result.parent_channel_id) {
    throw new Error(result.error || 'Hermes did not return a Discord thread ID');
  }
  return result;
}
