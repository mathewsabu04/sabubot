/** One step at a time: two runs that overlap can't both decide from the same old records. */
import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const WAIT_MS = 10_000;
/** Every step takes seconds, so a lock this old was left by a run that died, even if its process number lives on. */
const DEAD_MS = 10 * 60_000;

/**
 * Creates a file with all its text at once, or not at all. False if it was already there. A run that
 * dies halfway leaves only a stray .tmp file, never an empty lock or record that would block a close.
 */
export async function createOnce(path, text) {
  const draft = `${path}.${randomUUID()}.tmp`;
  await writeFile(draft, text, { flag: 'wx', mode: 0o600 });
  try {
    await link(draft, path);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(draft);
  }
}

const ownerOf = path => readFile(path, 'utf8').then(JSON.parse).catch(() => null);
const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** Runs `work` while holding the lock in `dir`. A lock left by a run that died is taken over once. */
export async function withLock(dir, work) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'lock.json');
  const own = { token: randomUUID(), pid: process.pid, at: Date.now() };
  const claim = (target, value) => createOnce(target, JSON.stringify(value));
  for (const started = performance.now(); !await claim(path, own); await wait(50)) {
    const owner = await ownerOf(path);
    // Only one run can ever claim a dead lock's token, so two can't both remove it.
    if (owner?.token && (!isAlive(owner.pid) || Math.abs(Date.now() - owner.at) > DEAD_MS) && await claim(join(dir, `dead-lock-${owner.token}.json`), own)) await unlink(path);
    if (performance.now() - started > WAIT_MS) throw new Error(`Another real-trade step is still running. Try again. If this repeats and nothing is running, Mathew can delete ${path}`);
  }
  try {
    return await work();
  } finally {
    if ((await ownerOf(path))?.token === own.token) await unlink(path);
  }
}
