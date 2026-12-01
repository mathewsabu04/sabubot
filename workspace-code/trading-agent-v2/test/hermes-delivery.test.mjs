import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDiscordRunStartThread,
  sendDiscordDailySummary
} from '../src/delivery/hermes.mjs';

test('creates a trading-agents thread and posts a start notice before a run', async () => {
  const calls = [];
  const execute = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'hermes' && args[0] === '--version') {
      return { stdout: 'Install directory: /opt/hermes-agent\n' };
    }
    if (command === '/opt/hermes-agent/venv/bin/python') {
      return {
        stdout: JSON.stringify({
          success: true,
          parent_channel_id: '1530341412942385184',
          thread_id: '222'
        })
      };
    }
    return { stdout: '' };
  };

  const result = await createDiscordRunStartThread({
    channelId: '1530341412942385184',
    now: new Date('2026-09-14T19:20:00Z'),
    execute
  });

  assert.deepEqual(result, {
    thread_name: 'Trading Agents Run — 2026-09-14 19:20 UTC',
    thread_id: '222',
    parent_channel_id: '1530341412942385184'
  });
  assert.equal(calls[1].args.at(-2), 'Trading Agents Run — 2026-09-14 19:20 UTC');
  assert.equal(calls[1].args.at(-1), '1530341412942385184');
  assert.deepEqual(calls[2].args, [
    'send',
    '--to', 'discord:1530341412942385184:222',
    'The trading agents are about to run. Research and analysis only — no trades will be executed.',
    '--quiet'
  ]);
});

test('creates one daily Discord thread and sends the combined report through Hermes', async () => {
  const calls = [];
  const execute = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === 'hermes' && args[0] === '--version') {
      return { stdout: 'Hermes Agent v0.20.5\nInstall directory: /opt/hermes-agent\n' };
    }
    if (command === '/opt/hermes-agent/venv/bin/python') {
      return {
        stdout: JSON.stringify({
          success: true,
          parent_channel_id: '999',
          thread_id: '111'
        })
      };
    }
    return { stdout: '' };
  };

  const result = await sendDiscordDailySummary({
    runId: '2026-08-27T19-41-21-114Z-bf986926',
    reportPath: '/tmp/analysis-report.md',
    execute
  });

  assert.deepEqual(result, {
    date: '2026-08-27',
    thread_name: 'Daily Trading Summary — 2026-08-27',
    thread_id: '111',
    report: '/tmp/analysis-report.md'
  });
  assert.equal(calls.filter(call => call.command.endsWith('/python')).length, 1);
  assert.deepEqual(calls.filter(call => call.args[0] === 'send').map(call => call.args), [
    ['send', '--to', 'discord:999:111', '--file', '/tmp/analysis-report.md', '--quiet']
  ]);
  assert.equal(calls[1].args.at(-1), 'Daily Trading Summary — 2026-08-27');
});

test('reports the date when Hermes daily thread creation fails', async () => {
  const execute = async (command, args) => {
    if (command === 'hermes' && args[0] === '--version') {
      return { stdout: 'Install directory: /opt/hermes-agent\n' };
    }
    const error = new Error('command failed');
    error.stdout = '{"error":"Missing CREATE_PUBLIC_THREADS"}';
    throw error;
  };

  await assert.rejects(
    sendDiscordDailySummary({
      runId: '2026-08-27-run',
      reportPath: '/tmp/analysis-report.md',
      execute
    }),
    /Hermes Discord daily thread delivery failed for 2026-08-27.*CREATE_PUBLIC_THREADS/su
  );
});
