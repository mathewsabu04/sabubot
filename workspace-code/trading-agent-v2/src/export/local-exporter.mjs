import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { approvedPostColumns, approvedPostRow } from './approved-posts.mjs';

function tsvCell(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ');
}

export function createLocalExporter({ outputDirectory }) {
  return {
    async exportApproved(items, { runId }) {
      await mkdir(outputDirectory, { recursive: true });
      const rows = items.map(item => approvedPostRow(item, runId));
      const tsv = [approvedPostColumns, ...rows].map(row => row.map(tsvCell).join('\t')).join('\n') + '\n';
      await Promise.all([
        writeFile(join(outputDirectory, 'approved-posts.json'), `${JSON.stringify(items, null, 2)}\n`),
        writeFile(join(outputDirectory, 'approved-posts.tsv'), tsv)
      ]);
      return { appendedRows: items.length, local: true };
    }
  };
}
