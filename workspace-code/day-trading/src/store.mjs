/** Small files on disk, so a restart picks up where the last run stopped. */
import { appendFile, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA_DIR = process.env.DAY_TRADING_DATA ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Writes the whole file or nothing. */
export async function writeJson(file, value, mode = 0o644) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode });
  await rename(temporary, file);
}

export class Store {
  constructor(folder = DATA_DIR) {
    this.folder = folder;
  }

  loadState() { return readJson(join(this.folder, 'state.json')); }
  saveState(state) { return writeJson(join(this.folder, 'state.json'), state); }

  loadWatch(date) { return readJson(join(this.folder, `watch-${date}.json`)); }
  saveWatch(watch) { return writeJson(join(this.folder, `watch-${watch.date}.json`), watch); }

  async #append(name, record) {
    await mkdir(this.folder, { recursive: true });
    await appendFile(join(this.folder, name), `${JSON.stringify(record)}\n`);
  }

  addEvent(date, event) { return this.#append(`events-${date}.jsonl`, event); }
  addResult(result) { return this.#append('results.jsonl', result); }

  async #lines(name) {
    try {
      return (await readFile(join(this.folder, name), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  events(date) { return this.#lines(`events-${date}.jsonl`); }

  /** Closed paper trades. A crash can write one twice, so the first copy of each wins. Trades
   *  from before the FitToFlourish rules have no `cap` and are left out. */
  async results() {
    const seen = new Map();
    for (const result of await this.#lines('results.jsonl')) {
      if (result.cap === undefined) continue;
      const key = `${result.tradeId}|${result.cap}`;
      if (!seen.has(key)) seen.set(key, result);
    }
    return [...seen.values()];
  }

  /** Stops a second copy from running on the same data. Returns the function that lets go. */
  async lock() {
    await mkdir(this.folder, { recursive: true });
    const file = join(this.folder, 'agent.lock');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await open(file, 'wx');
        await handle.writeFile(String(process.pid));
        await handle.close();
        return () => rm(file, { force: true });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(await readFile(file, 'utf8').catch(() => ''));
        if (pid && isRunning(pid, basename(process.argv[1]))) throw new Error(`The agent is already running (process ${pid})`);
        await rm(file, { force: true });
      }
    }
    throw new Error('Could not take the lock on the data folder');
  }
}

/** Whether `pid` is alive and running `script`. A restarted computer gives old numbers to other
 *  programs, so on Linux the program's name is checked too. */
export function isRunning(pid, script) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return false;
  }
  if (process.platform !== 'linux') return true;
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(script);
  } catch {
    return false;
  }
}
