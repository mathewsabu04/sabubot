import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runner = join(projectRoot, 'scripts/run-trading-agents.mjs');

test('one command launches Hermes with the complete safe trading-agent workflow', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'trading-agents-command-'));
  const fakeHermes = join(workspace, 'hermes');
  const invocationPath = join(workspace, 'invocation.json');
  const pythonInvocationPath = join(workspace, 'python-invocation.json');
  const installDirectory = join(workspace, 'hermes-install');
  const fakePython = join(installDirectory, 'venv', 'bin', 'python');

  await writeFile(fakeHermes, [
    '#!/usr/bin/env node',
    "const { existsSync, readFileSync, writeFileSync } = require('node:fs');",
    'const invocations = existsSync(process.env.INVOCATION_PATH)',
    "  ? JSON.parse(readFileSync(process.env.INVOCATION_PATH, 'utf8')) : [];",
    'const args = process.argv.slice(2);',
    'invocations.push({ args, cwd: process.cwd(), active: process.env.TRADING_AGENTS_ACTIVE });',
    'writeFileSync(process.env.INVOCATION_PATH, JSON.stringify(invocations));',
    "if (args[0] === '--version') process.stdout.write(`Install directory: ${process.env.HERMES_INSTALL_PATH}\\n`);",
    "if (args[0] === 'chat') process.stdout.write('workflow complete\\n');"
  ].join('\n'));
  await chmod(fakeHermes, 0o700);
  await mkdir(dirname(fakePython), { recursive: true });
  await writeFile(fakePython, [
    '#!/usr/bin/env node',
    "const { writeFileSync } = require('node:fs');",
    "writeFileSync(process.env.PYTHON_INVOCATION_PATH, JSON.stringify({ args: process.argv.slice(2) }));",
    "process.stdout.write(JSON.stringify({ success: true, parent_channel_id: '1530341412942385184', thread_id: '222' }));"
  ].join('\n'));
  await chmod(fakePython, 0o700);

  const result = await execFileAsync(process.execPath, [runner], {
    cwd: tmpdir(),
    env: {
      ...process.env,
      PATH: `${workspace}${delimiter}${process.env.PATH}`,
      HERMES_INSTALL_PATH: installDirectory,
      INVOCATION_PATH: invocationPath,
      PYTHON_INVOCATION_PATH: pythonInvocationPath
    }
  });

  assert.equal(result.stdout, 'workflow complete\n');
  const invocations = JSON.parse(await readFile(invocationPath, 'utf8'));
  assert.deepEqual(invocations.map(({ args }) => args[0]), ['--version', 'send', 'chat']);
  assert.deepEqual(invocations[1].args.slice(0, 3), [
    'send', '--to', 'discord:1530341412942385184:222'
  ]);
  const pythonInvocation = JSON.parse(await readFile(pythonInvocationPath, 'utf8'));
  assert.equal(pythonInvocation.args.at(-1), '1530341412942385184');
  const invocation = invocations[2];
  assert.deepEqual(invocation.args.slice(0, 3), ['chat', '-Q', '-q']);
  assert.equal(invocation.cwd, projectRoot);
  assert.equal(invocation.active, '1');
  const prompt = invocation.args[3];
  assert.match(prompt, /research-agent\/SKILL\.md/u);
  assert.match(prompt, /analysis-agent\/SKILL\.md/u);
  assert.match(prompt, /TRADING_AGENTS_ACTIVE=0 npm test/u);
  assert.match(prompt, /never reuse a prior research run/u);
  assert.match(prompt, /Filtering Sub-agent/u);
  assert.match(prompt, /Ranker Sub-agent/u);
  assert.match(prompt, /Signal Sub-agent/u);
  assert.doesNotMatch(prompt, /Conviction Sub-agent/u);
  assert.match(prompt, /Summary Sub-agent/u);
  assert.match(prompt, /Summary Sub-agent/u);
  assert.match(prompt, /finalize the Research Agent with --dry-run/iu);
  assert.match(prompt, /--research-run/u);
  assert.match(prompt, /finalize the Analysis Agent with --discord/iu);
  assert.match(prompt, /verify Discord delivery succeeded/iu);
  assert.match(prompt, /Never execute trades/u);
});

test('nested workflow exits before sending another Discord notification or launching Hermes', async () => {
  await assert.rejects(execFileAsync(process.execPath, [runner], {
    env: { ...process.env, TRADING_AGENTS_ACTIVE: '1', PATH: '' }
  }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /already running/u);
    return true;
  });
});
