import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { decodeBinarySampleDataToCSV } from './sample';

/** The user guide page that documents the recorded CSV. */
const fileFormatsPage = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../docs/user-guide/file-formats.md',
);

/** The page's "Recorded data" section, up to the next section of the same level. */
function recordedDataSection(markdown: string): string {
  const start = markdown.indexOf('## Recorded data');
  expect(start).toBeGreaterThanOrEqual(0);
  const next = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, next === -1 ? undefined : next);
}

/** The column names in the section's column table, in table order. */
function documentedColumns(section: string): string[] {
  return [...section.matchAll(/^\| `([a-z]+_[a-zA-Z]+)` \|/gm)].map((m) => m[1]);
}

/** The first line of the section's first example block. */
function exampleHeader(section: string): string {
  const m = /```text\n([^\n]*)\n/.exec(section);
  expect(m).not.toBeNull();
  return m![1];
}

describe('recorded CSV documentation', () => {
  behaviour(
    {
      id: 'docs.csv-columns-match-the-recording',
      covers: 'src/domain/sample.ts#decodeBinarySampleDataToCSV',
      given: "the user guide's description of a recorded test's CSV, and the header row the app writes when it saves one",
      expect: {
        'table-lists-the-header':
          "the guide's column table names the saved CSV's columns, units included, in the order they appear",
        'example-opens-with-the-header': "the guide's example opens with the same header row",
      },
      why: {
        'table-lists-the-header':
          'the column names carry the units, so a reader who follows the guide reads every value at the scale the machine recorded it',
      },
    },
    () => {
      const header = decodeBinarySampleDataToCSV(new Uint8Array(0)).trim();
      const section = recordedDataSection(readFileSync(fileFormatsPage, 'utf8'));

      expect(documentedColumns(section)).toEqual(header.split(','));
      expect(exampleHeader(section)).toBe(header);
    },
  );
});
