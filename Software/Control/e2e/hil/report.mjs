/**
 * The HIL pass/fail list: every behaviour of e2e/hil/behaviours.json with its
 * latest verdict from the HIL results (e2e/hil/verdicts.mjs), highest
 * priority first, plus the bugs the run found (e2e/hil/bugs.json).
 *
 *   node e2e/hil/report.mjs [results.jsonl] > e2e/hil/REPORT.md
 *
 * A behaviour with no verdict is listed as NOT RUN, so a hole in the run
 * shows instead of reading as covered.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const resultsFile = process.argv[2] || join(here, '..', 'artifacts', 'hil-results.jsonl');
const behaviours = JSON.parse(readFileSync(join(here, 'behaviours.json'), 'utf8'));
const bugsFile = join(here, 'bugs.json');
const bugs = existsSync(bugsFile) ? JSON.parse(readFileSync(bugsFile, 'utf8')) : [];
const dqFile = join(here, 'design-questions.json');
const questions = existsSync(dqFile) ? JSON.parse(readFileSync(dqFile, 'utf8')) : [];

/** The last verdict per behaviour id. */
const latest = new Map();
if (existsSync(resultsFile)) {
  for (const line of readFileSync(resultsFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    latest.set(row.id, row);
  }
}

// Verdicts reclassified after review (verdict-overrides.json), each with why.
for (const o of existsSync(join(here, 'verdict-overrides.json'))
  ? JSON.parse(readFileSync(join(here, 'verdict-overrides.json'), 'utf8'))
  : []) {
  const was = latest.get(o.id);
  latest.set(o.id, { ...was, id: o.id, status: o.status, note: `${o.note} (run verdict: ${was?.status ?? 'none'})`, scenario: was?.scenario ?? '' });
}

const ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };
const rows = [...behaviours].sort(
  (a, b) => ORDER[a.priority] - ORDER[b.priority] || a.area.localeCompare(b.area) || a.id.localeCompare(b.id),
);
const status = (b) => latest.get(b.id)?.status ?? 'NOT RUN';
const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const ICON = { PASS: '✅ PASS', FAIL: '❌ FAIL', BLOCKED: '⏸ BLOCKED', 'BENCH-LIMIT': '≈ BENCH-LIMIT', 'NOT RUN': '— NOT RUN' };

const count = (pred) => rows.filter(pred).length;
const out = [];
out.push('# MaD HIL behaviour report', '');
out.push(
  `${rows.length} behaviours of MaD Control + MaDCore, run on the real machine (E2E_ROUTE=hil). ` +
    `Results: \`${resultsFile.split('/').slice(-2).join('/')}\`.`,
  '',
);
out.push('| Priority | Total | Pass | Fail | Blocked | Bench limit | Not run |', '|---|---|---|---|---|---|---|');
for (const p of ['P0', 'P1', 'P2', 'P3']) {
  const of = (s) => count((b) => b.priority === p && status(b) === s);
  out.push(
    `| ${p} | ${count((b) => b.priority === p)} | ${of('PASS')} | ${of('FAIL')} | ${of('BLOCKED')} | ${of('BENCH-LIMIT')} | ${of('NOT RUN')} |`,
  );
}
out.push('');

if (bugs.length) {
  out.push('## Bugs found', '');
  out.push('| Bug | Severity | Component | Expected | Observed | Behaviours |', '|---|---|---|---|---|---|');
  for (const bug of bugs) {
    out.push(
      `| **${cell(bug.id)}** ${cell(bug.title)} | ${cell(bug.severity)} | ${cell(bug.component)} | ${cell(bug.expected)} | ${cell(bug.observed)} | ${cell((bug.behaviour_ids ?? []).join(', '))} |`,
    );
  }
  out.push('');
}

if (questions.length) {
  out.push('## Design questions', '', 'Behaviour the code means to have, worth a deliberate decision.', '');
  out.push('| Question | What happens | Risk | Resolution | Behaviours |', '|---|---|---|---|---|');
  for (const q of questions) {
    const resolution = q.resolution ? `${q.resolution.as === 'intended' ? 'as intended' : 'changed'} (${q.resolution.decided}): ${q.resolution.what}` : 'open';
    out.push(
      `| **${cell(q.id)}** ${cell(q.title)} | ${cell(q.what_happens)} | ${cell(q.risk)} | ${cell(resolution)} | ${cell((q.behaviour_ids ?? []).join(', '))} |`,
    );
  }
  out.push('');
}

for (const p of ['P0', 'P1', 'P2', 'P3']) {
  out.push(`## ${p}`, '');
  out.push('| ID | Behaviour | Expected | Result | Evidence |', '|---|---|---|---|---|');
  for (const b of rows.filter((r) => r.priority === p)) {
    const v = latest.get(b.id);
    out.push(
      `| ${b.id} | ${cell(b.title)}${b.kind === 'edge' ? ' *(edge)*' : ''} | ${cell(b.expected)} | ${ICON[status(b)]} | ${cell(v?.note).slice(0, 300)}${v ? ` *(${cell(v.scenario)})*` : ''} |`,
    );
  }
  out.push('');
}
process.stdout.write(`${out.join('\n')}\n`);
