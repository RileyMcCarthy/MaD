/**
 * The HIL pass/fail list as one self-contained HTML page: the same data as
 * report.mjs (behaviours.json + the HIL results + bugs.json +
 * design-questions.json), with filters.
 *
 *   node e2e/hil/report-html.mjs [results.jsonl] > hil-report.html
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const resultsFile = process.argv[2] || join(here, '..', 'artifacts', 'hil-results.jsonl');
const read = (name, fallback) => (existsSync(join(here, name)) ? JSON.parse(readFileSync(join(here, name), 'utf8')) : fallback);
const behaviours = read('behaviours.json', []);
const bugs = read('bugs.json', []);
const questions = read('design-questions.json', []);
const meta = read('report-meta.json', {});

const latest = new Map();
if (existsSync(resultsFile)) {
  for (const line of readFileSync(resultsFile, 'utf8').split('\n')) {
    if (line.trim()) {
      const row = JSON.parse(line);
      latest.set(row.id, row);
    }
  }
}

// Verdicts reclassified after review (verdict-overrides.json), each with why.
for (const o of existsSync(join(here, 'verdict-overrides.json'))
  ? JSON.parse(readFileSync(join(here, 'verdict-overrides.json'), 'utf8'))
  : []) {
  const was = latest.get(o.id);
  latest.set(o.id, { ...was, id: o.id, status: o.status, note: `${o.note} (run verdict: ${was?.status ?? 'none'})`, scenario: was?.scenario ?? '' });
}

const bugsByBehaviour = new Map();
for (const bug of bugs) {
  for (const id of bug.behaviour_ids ?? []) {
    if (!bugsByBehaviour.has(id)) bugsByBehaviour.set(id, []);
    bugsByBehaviour.get(id).push(bug.id);
  }
}

const rows = behaviours.map((b) => {
  const v = latest.get(b.id);
  return {
    id: b.id,
    p: b.priority,
    area: b.area,
    kind: b.kind,
    title: b.title,
    expected: b.expected,
    status: v?.status ?? 'NOT RUN',
    note: v?.note ?? '',
    scenario: v?.scenario ?? '',
    bugs: bugsByBehaviour.get(b.id) ?? [],
  };
});

// Escaped so the page is plain ASCII where it matters: '<' cannot close the
// script, and a replacement character from a raw serial dump stays an escape.
const data = JSON.stringify({ rows, bugs, questions, meta })
  .replace(/</g, '\\u003c')
  .replace(/\uFFFD/g, '\\ufffd');

process.stdout.write(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MaD HIL Behaviour Report</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
/* Layout: a test-bench log sheet. Summary strip, then bugs, then the full behaviour ledger. */
:root {
  --bg: #f6f7f5;
  --panel: #ffffff;
  --ink: #1d2320;
  --muted: #5f6b65;
  --line: #d9dfdb;
  --accent: #1f6f5c;
  --pass: #1d7a45;
  --fail: #b3261e;
  --blocked: #8a6100;
  --limit: #3c5fa8;
  --notrun: #7a7f7c;
  --chip-bg: #eef1ef;
  --font-body: 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #121614; --panel: #1a1f1c; --ink: #e5ebe7; --muted: #9aa69f; --line: #2c3430;
    --accent: #5fc2a6; --pass: #5cc98a; --fail: #f2847b; --blocked: #e0b44f; --limit: #8fb0f0; --notrun: #8d938f; --chip-bg: #242b27;
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #121614; --panel: #1a1f1c; --ink: #e5ebe7; --muted: #9aa69f; --line: #2c3430;
  --accent: #5fc2a6; --pass: #5cc98a; --fail: #f2847b; --blocked: #e0b44f; --limit: #8fb0f0; --notrun: #8d938f; --chip-bg: #242b27;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--bg); color: var(--ink); font: 15px/1.5 var(--font-body); }
main { max-width: 1240px; margin: 0 auto; padding: 28px 20px 64px; display: grid; gap: 28px; }
h1 { font-size: 26px; margin: 0; font-weight: 600; text-wrap: balance; }
h2 { font-size: 18px; margin: 0 0 10px; font-weight: 600; }
.lede { color: var(--muted); max-width: 72ch; margin: 6px 0 0; }
.mono { font-family: var(--font-mono); font-size: 13px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; display: grid; gap: 8px; }
.tile .p { font-weight: 600; display: flex; justify-content: space-between; }
.bar { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--chip-bg); }
.bar span { display: block; }
.counts { display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
.counts b { color: var(--ink); font-weight: 600; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: 1px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 16px; }
.controls { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; margin-bottom: 12px; }
.controls label { font-size: 13px; color: var(--muted); display: flex; gap: 6px; align-items: center; }
select, input[type="search"] { font: inherit; font-size: 14px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
input[type="search"] { min-width: 220px; }
select:focus-visible, input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th { text-align: left; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); border-bottom: 1px solid var(--line); padding: 8px; position: sticky; top: 0; background: var(--panel); }
td { border-bottom: 1px solid var(--line); padding: 8px; vertical-align: top; }
td.id { white-space: nowrap; font-family: var(--font-mono); font-size: 12.5px; }
td.ev { color: var(--muted); font-size: 13px; max-width: 46ch; }
.chip { display: inline-block; font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px; white-space: nowrap; border: 1px solid currentColor; }
.s-PASS { color: var(--pass); } .s-FAIL { color: var(--fail); } .s-BLOCKED { color: var(--blocked); }
.s-BENCH-LIMIT { color: var(--limit); } .s-NOT-RUN { color: var(--notrun); }
.sev { font-family: var(--font-mono); font-size: 12px; font-weight: 500; padding: 1px 6px; border-radius: 4px; background: var(--chip-bg); }
.sev.P0, .sev.P1 { color: var(--fail); } .sev.P2 { color: var(--blocked); } .sev.P3 { color: var(--muted); }
.comp { font-size: 12px; color: var(--muted); }
.buglink { font-family: var(--font-mono); font-size: 12px; color: var(--fail); white-space: nowrap; }
.edge { font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; margin-left: 4px; }
details summary { cursor: pointer; }
.empty { color: var(--muted); padding: 12px 8px; }
footer { color: var(--muted); font-size: 13px; }
@media (max-width: 640px) { td.ev, th.ev { display: none; } input[type="search"] { min-width: 0; width: 100%; } }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
<main>
<header>
  <h1>MaD HIL behaviour report</h1>
  <p class="lede" id="lede"></p>
</header>
<section class="tiles" id="tiles" aria-label="Results by priority"></section>
<section class="panel" aria-labelledby="bugs-h">
  <h2 id="bugs-h">Bugs found</h2>
  <div class="controls">
    <label for="bug-sev">Severity <select id="bug-sev"><option value="">All</option><option>P0</option><option>P1</option><option>P2</option><option>P3</option></select></label>
    <label for="bug-comp">Component <select id="bug-comp"><option value="">All</option><option>firmware</option><option>protocol</option><option>app</option><option>docs</option></select></label>
  </div>
  <div class="scroll"><table><thead><tr><th>Bug</th><th>Sev</th><th>What should happen</th><th>What the bench showed</th><th>Cause</th></tr></thead><tbody id="bug-rows"></tbody></table></div>
</section>
<section class="panel" aria-labelledby="dq-h">
  <h2 id="dq-h">Design questions</h2>
  <p class="lede">Behaviour the code means to have, but worth a deliberate decision.</p>
  <div class="scroll"><table><thead><tr><th>Question</th><th>What happens</th><th>Risk</th></tr></thead><tbody id="dq-rows"></tbody></table></div>
</section>
<section class="panel" aria-labelledby="beh-h">
  <h2 id="beh-h">Every behaviour</h2>
  <div class="controls">
    <label for="f-p">Priority <select id="f-p"><option value="">All</option><option>P0</option><option>P1</option><option>P2</option><option>P3</option></select></label>
    <label for="f-s">Result <select id="f-s"><option value="">All</option><option>PASS</option><option>FAIL</option><option>BLOCKED</option><option>BENCH-LIMIT</option><option>NOT RUN</option></select></label>
    <label for="f-q">Search <input type="search" id="f-q" placeholder="id, area, words"></label>
    <span class="comp" id="f-count"></span>
  </div>
  <div class="scroll"><table><thead><tr><th>ID</th><th>Behaviour</th><th>Expected</th><th>Result</th><th class="ev">Evidence</th></tr></thead><tbody id="beh-rows"></tbody></table></div>
</section>
<footer id="foot"></footer>
</main>
<script>
const DATA = ${data};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const STAT = ['PASS', 'FAIL', 'BLOCKED', 'BENCH-LIMIT', 'NOT RUN'];
const VAR = { PASS: '--pass', FAIL: '--fail', BLOCKED: '--blocked', 'BENCH-LIMIT': '--limit', 'NOT RUN': '--notrun' };
const cls = (s) => 's-' + s.replace(' ', '-');
const rows = DATA.rows;
const by = (p, s) => rows.filter((r) => (!p || r.p === p) && (!s || r.status === s)).length;
const m = DATA.meta || {};
document.getElementById('lede').textContent =
  rows.length + ' behaviours of MaD Control and MaDCore, each run on the real machine with the app driven by its own buttons. ' +
  (m.bench ? m.bench + ' ' : '') + (m.when ? 'Run ' + m.when + '.' : '');
document.getElementById('tiles').innerHTML = ['P0', 'P1', 'P2', 'P3', ''].map((p) => {
  const total = by(p);
  const seg = STAT.map((s) => { const n = by(p, s); return n ? '<span style="width:' + (100 * n / total) + '%;background:var(' + VAR[s] + ')"></span>' : ''; }).join('');
  const counts = STAT.map((s) => { const n = by(p, s); return n ? '<span><i class="dot" style="background:var(' + VAR[s] + ')"></i><b>' + n + '</b> ' + s.toLowerCase() + '</span>' : ''; }).join('');
  return '<div class="tile"><div class="p"><span>' + (p || 'All') + '</span><span class="mono">' + total + '</span></div><div class="bar">' + seg + '</div><div class="counts">' + counts + '</div></div>';
}).join('');
function drawBugs() {
  const sev = document.getElementById('bug-sev').value, comp = document.getElementById('bug-comp').value;
  const list = DATA.bugs.filter((b) => (!sev || b.severity === sev) && (!comp || b.component === comp));
  document.getElementById('bug-rows').innerHTML = list.map((b) =>
    '<tr id="' + esc(b.id) + '"><td class="id">' + esc(b.id) + '<br><span class="comp">' + esc(b.component) + '</span></td><td><span class="sev ' + esc(b.severity) + '">' + esc(b.severity) + '</span></td>' +
    '<td><b>' + esc(b.title) + '</b><br>' + esc(b.expected) + '</td><td class="ev">' + esc(b.observed) + '</td><td class="ev mono">' + esc(b.suspected_cause) + '</td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No bugs match.</td></tr>';
}
document.getElementById('dq-rows').innerHTML = DATA.questions.map((q) =>
  '<tr><td><span class="mono">' + esc(q.id) + '</span><br><b>' + esc(q.title) + '</b></td><td>' + esc(q.what_happens) + '</td><td class="ev">' + esc(q.risk) + (q.resolution ? '<br><b>Resolved' + (q.resolution.as === 'intended' ? ' as intended' : '') + ' (' + esc(q.resolution.decided) + '):</b> ' + esc(q.resolution.what) : '') + '</td></tr>').join('');
function drawRows() {
  const p = document.getElementById('f-p').value, s = document.getElementById('f-s').value, q = document.getElementById('f-q').value.trim().toLowerCase();
  const list = rows.filter((r) => (!p || r.p === p) && (!s || r.status === s) &&
    (!q || (r.id + ' ' + r.area + ' ' + r.title + ' ' + r.expected + ' ' + r.note).toLowerCase().includes(q)));
  document.getElementById('f-count').textContent = list.length + ' shown';
  document.getElementById('beh-rows').innerHTML = list.map((r) =>
    '<tr><td class="id">' + esc(r.id) + '<br><span class="sev ' + r.p + '">' + r.p + '</span></td>' +
    '<td>' + esc(r.title) + (r.kind === 'edge' ? '<span class="edge">edge</span>' : '') + '<br><span class="comp">' + esc(r.area) + '</span></td>' +
    '<td>' + esc(r.expected) + '</td>' +
    '<td><span class="chip ' + cls(r.status) + '">' + esc(r.status) + '</span>' + r.bugs.map((b) => '<br><a class="buglink" href="#' + esc(b) + '">' + esc(b) + '</a>').join('') + '</td>' +
    '<td class="ev">' + esc(r.note).slice(0, 600) + (r.scenario ? ' <span class="mono">(' + esc(r.scenario) + ')</span>' : '') + '</td></tr>').join('') ||
    '<tr><td colspan="5" class="empty">No behaviours match.</td></tr>';
}
['bug-sev', 'bug-comp'].forEach((id) => document.getElementById(id).addEventListener('change', drawBugs));
['f-p', 'f-s'].forEach((id) => document.getElementById(id).addEventListener('change', drawRows));
document.getElementById('f-q').addEventListener('input', drawRows);
document.getElementById('foot').textContent = m.howToRun || '';
drawBugs();
drawRows();
</script>
</body>
</html>
`);
