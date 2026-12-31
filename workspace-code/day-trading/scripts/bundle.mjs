#!/usr/bin/env node
/** Packs this folder's committed files into one readable shell script, for a computer without access to the repository. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).trim().split('\n');
const mark = ['END', 'OF', 'DAY', 'TRADING', 'FILE'].join('_');
console.log(`#!/bin/sh
# Writes the paper day trading agent into /workspace/day-trading (or the folder given).
# It only writes the files below. It keeps data/ and .env, and runs nothing.
set -eu
to="\${1:-/workspace/day-trading}"
mkdir -p "$to"
cd "$to"`);
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  if (text.includes(mark) || !text.endsWith('\n')) throw new Error(`${file} can't be packed`);
  if (dirname(file) !== '.') console.log(`mkdir -p '${dirname(file)}'`);
  console.log(`cat > '${file}' <<'${mark}'\n${text}${mark}`);
}
console.log(`echo "Wrote ${files.length} files to $to"`);
