/* global window, document, navigator, location, setTimeout, ErrorEvent, DOMException, fetch, AbortSignal, Buffer, URL, console */
/**
 * HIL-UI-WORKFLOWS: the app's own workflows on the real machine — profiles,
 * the test runner's imports, history and the run viewer, the data folder,
 * diagnostics and bug reports, About, and the app update — each behaviour of
 * e2e/hil/behaviours.json it covers judged on its own (one verdict per id).
 *
 *   HIL-UI-WORKFLOWS    Sample and motion profiles: names, collisions, delete,
 *                       imports (and the unsaved-changes question before one),
 *                       number fields, sets and moves, drag to reorder, saved
 *                       sets, the waveform readout (offline and against the
 *                       machine's limits); the crash panel with STOP; the
 *                       runner's imports and Preview on Control; the uncaught
 *                       error toast; a selected sample's limit lines on Control.
 *   HIL-UI-WORKFLOWS-2  Two real runs (a cyclic linear+dwell program and a sine
 *                       waveform) on the bench motor, a STOP and a download; the
 *                       GitHub token check (GitHub mocked); the bug report filed
 *                       from that clean session (its review, the download and
 *                       the prefilled issue with GitHub stubbed so nothing is
 *                       filed, what the bundle holds and must not hold); then
 *                       storage failures on Run, Download and both profile saves
 *                       and what the review discloses after them; the viewer's
 *                       Max Strain and Expected overlay; Export with the CSV
 *                       gone; a lost or corrupt run index; the previous session
 *                       after a reload; changing the data folder.
 *   HIL-UI-WORKFLOWS-3  About (the version; the docs links over the network);
 *                       the app as a published release is built and hosted
 *                       (`vite build` with a /app/v<version>/ base, a
 *                       versions.json beside it): the release picker, and an
 *                       update published while the page is connected to the
 *                       machine.
 *
 * What main (#344, protocol 4, two ports) changed here, read from the source:
 *   - the New test runner lives on Control (Control.tsx:236), which renders it
 *     only while connected (Control.tsx:96-103): every runner check is made
 *     connected, on #/control;
 *   - motion profiles are absolute positions in Sample coordinates; dwell and
 *     sine are moves of their own; a sine is one cycle per move, the set's
 *     executions are its cycles, and it runs from rest where the carriage is
 *     (testProfile.ts:233-258); old-format profiles are refused
 *     (legacyProfile.ts);
 *   - the profile editors say 'Saved "<name>" at <time>.' under their buttons
 *     (p.save-ok / p.run-error, Profiles.tsx:111, Create.tsx:116), their save
 *     buttons read 'Saved ✓' for 2.5 s (so they are found by test id), and
 *     both ask before an import or a load replaces unsaved edits
 *     (useUnsavedWork.ts:20);
 *   - every run whose sample asks more than the machine's 5 N Tensile Force
 *     Max opens 'Run past the limits?' (H.startRun answers it), and the
 *     runner says 'Test <name> finished.' when the machine does;
 *   - the waveform readout has no 3000 mm/s limit and no tooltip
 *     (Create.tsx:253-316);
 *   - a connect is not a reboot (the control port has no reset line).
 *
 * The bench (verify, don't assume): a P2-EVAL on the bench build of main
 * (protocol on P53/P55 through the FTDI at 0403:6001, bridged by
 * tools/hw-ws-bridge.mjs). A bare NEMA17 (6400 steps/mm) with a 2400 count/mm
 * encoder on its shaft, free spinning; a load cell reading about -1.18 N at
 * rest. The bench profile: Velocity Max 30 mm/s, Accel Max 200 mm/s^2,
 * Tensile Force Max 5 N, Position Max 100 mm.
 *
 * Motion: HIL-UI-WORKFLOWS-2 jogs 5 mm up at 2 mm/s, zeroes the length there,
 * then runs 3 x (to 4 mm at 4 mm/s, 0.5 s, back to 0 at 4 mm/s) and a move to
 * 1 mm at 2 mm/s followed by a 2 mm, 0.5 Hz sine, 3 cycles (1 to 5 mm; peak
 * 6.3 mm/s, 20 mm/s^2): everything within 10 mm of the start, at <= 6.3 mm/s.
 * Motion goes off in a finally on every path.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  awaitResponding,
  waitPageTime,
  applySampleProfile,
  installFakeSerial,
  installOpfsDataDir,
  chromium,
  BRIDGE_URL,
  PORT_USB,
  OPFS_DIR,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  CONTROL,
  REPO,
  INJECTED_STORAGE_ERROR,
  breakWrites,
  buildVersionedBundle,
  canvasTexts,
  dialogRecorder,
  downloadRecorder,
  errText,
  esc,
  fieldIn,
  fieldLabels,
  installCanvasCapture,
  installToastProbe,
  judge,
  makeBook,
  motionLines,
  motionOff,
  navTo,
  opfsJsonAll,
  opfsList,
  opfsRead,
  opfsRemove,
  opfsWrite,
  optionTexts,
  pageNow,
  panelTitled,
  parts,
  readPreview,
  readRefLines,
  remount,
  restoreWrites,
  runRow,
  runnerPanel,
  saveArtifact,
  say,
  selectByText,
  serveVersioned,
  storeView,
  toastsSince,
  until,
} from './ui-workflows-lib.mjs';
import { BenchStallError, clearStall, expectedOf, logNow, setupJog, stallBlocked, stallSince } from './ui-jog.mjs';

/** The Sample's size on the wire (SAMPLE_WIRE_SIZE), from the generated codec the dev server serves. */
function sampleWireSize() {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'protocol', 'generated', 'protoemb.ts');
  const m = readFileSync(file, 'utf8').match(/^export const SAMPLE_WIRE_SIZE = (\d+);$/m);
  if (!m) throw new Error(`SAMPLE_WIRE_SIZE not found in ${file}: run npm run generate:proto`);
  return Number(m[1]);
}

const RUN_WAIT_MS = 120_000;
const f2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : String(n));
const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));
const sleepPage = waitPageTime;
const fakeSerialArg = () => ({ url: BRIDGE_URL, usb: PORT_USB.split(':').map((hex) => Number.parseInt(hex, 16)) });
const PKG_VERSION = JSON.parse(readFileSync(join(CONTROL, 'package.json'), 'utf8')).version;
/** The control port as the app labels it (Connect.tsx portName): "USB 403:6001". */
const PORT_LABEL = `USB ${PORT_USB.split(':').map((h) => Number.parseInt(h, 16).toString(16)).join(':')}`;

// ── Screen helpers ──────────────────────────────────────────────────────────

/** A message line `<p class="save-ok|run-error|muted">` as { text, tone }. */
async function messageOf(locator) {
  if (!(await locator.count())) return { text: '', tone: null };
  const cls = (await locator.first().getAttribute('class')) ?? '';
  const text = ((await locator.first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
  return { text, tone: cls.includes('save-ok') ? 'ok' : cls.includes('run-error') ? 'error' : 'muted' };
}
/** The Sample profiles editor's message: the line under its buttons (Profiles.tsx:148-152). */
const profilesMsg = (page) => messageOf(panelTitled(page, 'Editor').locator(':scope > p'));
const profilesMessage = async (page) => (await profilesMsg(page)).text;
/** The Motion profiles panel's message line (Create.tsx, data-testid create-message). */
const createMsg = (page) => messageOf(page.getByTestId('create-message'));
const createMessage = async (page) => (await createMsg(page)).text;
/** 'Saved "<name>" at <time>.' (Profiles.tsx:111, Create.tsx:116). */
const savedAt = (name) => new RegExp(`^Saved "${esc(name)}" at .+\\.$`);
/** The confirm useUnsavedWork asks before an editor's contents are replaced (useUnsavedWork.ts:20). */
const discardQ = (what) => new RegExp(`^Your changes to this ${esc(what)} ".*" are not saved\\. Discard them\\?$`);
/** The Test runner's text (its message shares the row with its buttons). */
const runnerText = async (page) => ((await runnerPanel(page).innerText()) || '').replace(/\s+/g, ' ');

const saveSampleBtn = (page) => page.getByTestId('save-sample-profile');
const saveMotionBtn = (page) => page.getByTestId('save-motion-profile');
const unsavedBadge = (page) => page.getByTestId('unsaved-badge');

const setCard = (page, i) => page.locator('.set-card').nth(i);
const moveRow = (page, si, mi) => setCard(page, si).locator('.move-row').nth(mi);
const setNames = (page) => page.locator('.set-card').evaluateAll((cards) =>
  cards.map((c) => c.querySelector('label.field input')?.value ?? ''));
const createPreview = (page) => readPreview(page, panelTitled(page, 'Motion profile').getByRole('button', { name: 'Preview G-code' }));

/** Select-all then type, key by key, in a field (as a person types over it). */
async function typeInto(page, input, text) {
  await input.click();
  await page.keyboard.press('ControlOrMeta+A');
  if (text === '') await page.keyboard.press('Backspace');
  else await page.keyboard.type(text, { delay: 15 });
}

/** Dismiss every toast, so none covers what the scenario presses next (toasts sit over the page's lower right). */
function clearToasts(page) {
  return page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const st = useStore.getState();
      for (const n of st.notifications) st.dismissNotification(n.id);
    })
    .catch(() => {});
}

/** Forget the editors' unsaved-work flag, for steps that are not about the guard. */
function clearUnsaved(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
}

/** Save the sample profile in the editor under `name` (Sample profiles screen). */
async function saveSample(page, name, values = {}) {
  await navTo(page, 'profiles');
  for (const [label, value] of Object.entries(values)) await fieldIn(page, label).fill(String(value));
  await fieldIn(page, 'Sample name').fill(name);
  await press(saveSampleBtn(page));
}

// Moves in main's format (legacyProfile.ts refuses the old one): absolute
// positions in Sample coordinates; a sine is one cycle from rest where the
// carriage is, the set's executions its cycles.
const linear = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
const sine = (amplitude, frequency) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude, frequency },
});
/** A move in the OLD format, which main refuses. */
const oldLinear = (position, velocity) => ({
  moveType: 'linear',
  absoluteOrRelative: 'absolute',
  moveParameters: { position, velocity, distance: 0, time: 0 },
});

/** A saved sample profile entry, as the app writes one. */
const sampleEntry = (name, profile) => ({
  id: `uiw-${name}`,
  name,
  createdAt: new Date().toISOString(),
  profile: { maxForce: 0, maxVelocity: 0, maxDisplacement: 0, sampleWidth: 0, sampleThickness: 0, serial: name, ...profile },
});
/** A saved motion profile entry, as the app writes one. */
const motionEntry = (name, sets, description = '') => ({
  id: `uiw-${name}`,
  name,
  description,
  createdAt: new Date().toISOString(),
  profile: { name, description, sets },
});

/** A finished run's record (testRuns/<name>.json) as the TestRunner writes one (TestRunner.tsx run()). */
const runRecord = (testName) => ({
  id: `uiw-run-${testName}`,
  testName,
  sampleProfileId: 'uiw-S',
  motionProfileId: 'uiw-M',
  sampleProfile: { maxForce: 5, maxVelocity: 5, maxDisplacement: 5, sampleWidth: 4, sampleThickness: 1, serial: 'S' },
  motionProfile: { name: 'M', description: '', sets: [{ name: 'Set', executions: 1, moves: [linear(1, 1)] }] },
  gcode: ['G90', 'G1 X1 F1', 'G122'],
  gaugeLengthMm: 5,
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  status: 'completed',
});

/** The Motion profiles screen's waveform readout for move (si, mi). */
const waveReadout = (page, si = 0, mi = 0) => moveRow(page, si, mi).locator('span.muted', { hasText: 'mm/s' }).first();
async function readWave(page, si = 0, mi = 0) {
  const span = waveReadout(page, si, mi);
  return {
    text: ((await span.textContent()) ?? '').replace(/\s+/g, ' ').trim(),
    fault: await span.evaluate((el) => el.classList.contains('fault')),
    title: await span.getAttribute('title'),
  };
}

/** The crash fallback of the screen-level error boundary (src/App.tsx, ErrorBoundary.tsx). */
const crashPanel = (page) => page.locator('[role="alert"]', { has: page.locator('h1', { hasText: 'This screen hit an error' }) });

/** Press a sidebar link; answer 'Leave without saving' if the unsaved-changes guard asks. Returns whether it asked. */
async function sidebar(page, label) {
  await press(page.locator('nav.nav a', { hasText: new RegExp(`^${esc(label)}$`) }));
  const leave = page.getByTestId('unsaved-leave');
  const asked = await leave.waitFor({ timeout: 800 }).then(() => true, () => false);
  if (asked) await press(leave);
  return asked;
}

/** Every .md under `dir` (recursively). */
function markdownFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...markdownFiles(p));
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════════════

export default function scenarios(H) {
  // ───────────────────────────── HIL-UI-WORKFLOWS ─────────────────────────────
  const IDS_1 = [
    'HIL-PROF-02', 'HIL-PROF-07', 'HIL-PROF-09', 'HIL-PROF-10', 'HIL-PROF-08', 'HIL-PROF-04', 'HIL-PROF-06',
    'HIL-PROF-14', 'HIL-PROF-15', 'HIL-PROF-16', 'HIL-PROF-17', 'HIL-PROF-11', 'HIL-PROF-12', 'HIL-PROF-13',
    'HIL-DIAG-02', 'HIL-TEST-24', 'HIL-DIAG-04', 'HIL-PROF-18',
  ];

  const s1 = {
    id: 'HIL-UI-WORKFLOWS',
    name: 'Sample and motion profiles (names, collisions, delete, imports, number fields, sets, drag, saved sets, waveform readout); crash panel with STOP; runner imports + Preview on Control; error toast; Control limit lines',
    async run() {
      const v = H.verdicts('HIL-UI-WORKFLOWS');
      const book = makeBook(v, IDS_1);
      const { browser, page, errors } = await newSilPage();
      const dialogs = dialogRecorder(page);
      let fatal = '';
      try {
        await navTo(page, 'profiles');
        await installToastProbe(page);
        const sampleFiles = () => opfsList(page, 'sampleProfiles');
        const sampleRows = () => panelTitled(page, 'Saved sample profiles').locator('tbody tr td:first-child').allTextContents();

        // ── HIL-PROF-02: a sample profile needs a name ──
        await judge(book, 'HIL-PROF-02', async (p) => {
          const before = await sampleFiles();
          for (const typed of ['', '   ']) {
            await fieldIn(page, 'Sample name').fill(typed);
            await press(saveSampleBtn(page));
            await sleepPage(page, 300);
            const m = await profilesMsg(page);
            p.expect(
              m.text === 'Enter a sample name before saving.' && m.tone === 'error',
              `name ${JSON.stringify(typed)}: "${m.text}" (run-error)`,
              `name ${JSON.stringify(typed)} showed "${m.text}" (${m.tone}), not 'Enter a sample name before saving.' (run-error)`,
            );
          }
          const after = await sampleFiles();
          p.expect(after.length === before.length, `no file written (sampleProfiles holds ${after.length})`,
            `a file was written: sampleProfiles ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
          p.expect((await sampleRows()).length === 0, 'no row added', `rows: ${JSON.stringify(await sampleRows())}`);
        });

        // ── HIL-PROF-07: saving over a name asks; distinct names never collide ──
        await judge(book, 'HIL-PROF-07', async (p) => {
          dialogs.clearPlan();
          dialogs.plan('accept', 'accept', 'accept');
          await saveSample(page, 'HIL-AL-01', { 'Max force (N)': 10 });
          await until(page, 'first save', async () => savedAt('HIL-AL-01').test(await profilesMessage(page)));
          const d0 = dialogs.count;
          await fieldIn(page, 'Max force (N)').fill('20');
          await press(saveSampleBtn(page));
          await sleepPage(page, 800);
          const asked = dialogs.since(d0);
          const now = JSON.parse((await opfsRead(page, 'sampleProfiles/HIL-AL-01.json')) ?? 'null');
          p.expect(asked.length > 0, `re-saving "HIL-AL-01" asked first ("${asked[0]?.message}")`,
            `BUG-46: re-saving "HIL-AL-01" asked nothing: no dialog, and sampleProfiles/HIL-AL-01.json now holds maxForce ${now?.profile?.maxForce} ` +
              '(was 10): the saved profile was replaced silently (Profiles.tsx:98 saves with overwrite=true)');
          const d1 = dialogs.count;
          await saveSample(page, 'AL 1', { 'Max force (N)': 1 });
          await until(page, "'AL 1' saved", async () => savedAt('AL 1').test(await profilesMessage(page)), { timeoutMs: 5000 }).catch(() => null);
          await saveSample(page, 'AL_1', { 'Max force (N)': 2 });
          await until(page, "'AL_1' saved", async () => savedAt('AL_1').test(await profilesMessage(page)), { timeoutMs: 5000 }).catch(() => null);
          await sleepPage(page, 500);
          const rows = await sampleRows();
          const files = await sampleFiles();
          const both = rows.includes('AL 1') && rows.includes('AL_1');
          p.expect(both, `'AL 1' and 'AL_1' are both kept (${JSON.stringify(rows)})`,
            `BUG-46: 'AL 1' then 'AL_1' left rows ${JSON.stringify(rows)} and files ${JSON.stringify(files)}` +
              `${dialogs.since(d1).length ? ` after asking "${dialogs.since(d1)[0].message}"` : ' with no question asked'}: ` +
              'both names sanitise to AL_1.json (DataStore.ts:65-67), so the second overwrote the first');
        });
        dialogs.clearPlan();

        // ── HIL-PROF-09: import a .sp ──
        await judge(book, 'HIL-PROF-09', async (p) => {
          await navTo(page, 'profiles');
          const input = page.locator('label.filebtn', { hasText: 'Import .sp' }).locator('input[type=file]');
          const editor = async () => ({
            force: await fieldIn(page, 'Max force (N)').inputValue(),
            vel: await fieldIn(page, 'Max velocity (mm/s)').inputValue(),
            disp: await fieldIn(page, 'Max displacement (mm)').inputValue(),
            width: await fieldIn(page, 'Sample width (mm)').inputValue(),
            thick: await fieldIn(page, 'Sample thickness (mm)').inputValue(),
            name: await fieldIn(page, 'Sample name').inputValue(),
          });
          const put = async (name, text) => {
            await input.setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
            await sleepPage(page, 600);
            return { msg: await profilesMsg(page), ed: await editor() };
          };
          const full = { maxForce: 500, maxVelocity: 10, maxDisplacement: 20, sampleWidth: 4, sampleThickness: 1.5, serial: 'AL-6061-01' };
          // With unsaved edits the import asks first; Cancel leaves the editor alone.
          await fieldIn(page, 'Max force (N)').fill('99');
          const dirty = (await unsavedBadge(page).count()) > 0;
          const d0 = dialogs.count;
          dialogs.clearPlan();
          dialogs.plan('dismiss');
          let r = await put('AL-6061-01.sp', JSON.stringify(full));
          const q = dialogs.since(d0)[0]?.message;
          p.expect(dirty && discardQ('sample profile').test(q ?? '') && r.ed.force === '99',
            `with unsaved edits it asked "${q}"; Cancel kept the editor (force ${r.ed.force})`,
            `with unsaved edits (badge ${dirty}): asked ${JSON.stringify(q)}, editor after Cancel ${JSON.stringify(r.ed)}`);
          dialogs.clearPlan();
          dialogs.plan('accept');
          r = await put('AL-6061-01.sp', JSON.stringify(full));
          dialogs.clearPlan();
          p.expect(r.msg.text === 'Imported AL-6061-01.sp and saved it to the data folder.' && r.msg.tone === 'ok',
            `valid (after OK): "${r.msg.text}" (save-ok)`, `valid file: message "${r.msg.text}" (${r.msg.tone})`);
          p.expect(r.ed.force === '500' && r.ed.vel === '10' && r.ed.disp === '20' && r.ed.width === '4' && r.ed.thick === '1.5' && r.ed.name === 'AL-6061-01',
            'valid: editor filled', `valid: editor shows ${JSON.stringify(r.ed)}`);
          p.expect((await sampleFiles()).includes('AL-6061-01.json'), 'valid: saved as sampleProfiles/AL-6061-01.json', `valid: not saved (${JSON.stringify(await sampleFiles())})`);
          r = await put('partial.sp', JSON.stringify({ maxForce: 42 }));
          p.expect(r.ed.force === '42' && r.ed.vel === '0' && r.ed.disp === '0' && r.ed.width === '0' && r.ed.thick === '0',
            'partial: missing numbers set to 0', `partial {maxForce:42}: editor shows ${JSON.stringify(r.ed)}`);
          r = await put('entry.sp', JSON.stringify({ id: 'x', name: 'E-1', profile: { maxForce: 7, maxDisplacement: 3 } }));
          p.expect(r.ed.force === '7' && r.ed.disp === '3' && /^Imported entry\.sp/.test(r.msg.text), 'entry-shaped JSON accepted',
            `entry-shaped JSON: "${r.msg.text}", editor ${JSON.stringify(r.ed)}`);
          for (const [name, text] of [['notjson.sp', 'maxForce=5\n'], ['array.sp', '[{"maxForce":5}]']]) {
            r = await put(name, text);
            p.expect(r.msg.text === 'Failed to import sample profile (.sp must be JSON).' && r.msg.tone === 'error', `${name}: refused (run-error)`,
              `${name}: "${r.msg.text}" (${r.msg.tone})`);
          }
          // With no data folder: the editor only. The DataStore's folder handle is
          // taken away in the page (as when the folder is gone), then put back.
          const files0 = await sampleFiles();
          await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            window.__uiwRoot = dataStore.root;
            dataStore.root = null;
          });
          try {
            r = await put('NOFOLDER-1.sp', JSON.stringify({ maxForce: 3 }));
          } finally {
            await page.evaluate(async () => {
              const { dataStore } = await import('/src/storage/DataStore.ts');
              dataStore.root = window.__uiwRoot;
            });
          }
          const files1 = await sampleFiles();
          p.expect(r.msg.text === 'Imported NOFOLDER-1.sp into the editor (not saved: no data folder).' && r.ed.force === '3' && files1.length === files0.length,
            `no data folder: "${r.msg.text}", nothing written`, `no data folder: "${r.msg.text}", editor ${JSON.stringify(r.ed)}, files ${JSON.stringify(files0)} -> ${JSON.stringify(files1)}`);
          await clearUnsaved(page);
        });

        // ── HIL-PROF-10: number fields take numbers only and settle on blur ──
        await judge(book, 'HIL-PROF-10', async (p) => {
          await remount(page, 'profiles');
          const force = fieldIn(page, 'Max force (N)');
          const seen = {};
          await typeInto(page, force, '');
          await page.keyboard.type('abc', { delay: 15 });
          seen.letters = await force.inputValue();
          await page.keyboard.press('Tab');
          seen.lettersBlur = await force.inputValue();
          await typeInto(page, force, '1e5');
          seen.sci = await force.inputValue();
          await typeInto(page, force, '12.5.3');
          seen.dots = await force.inputValue();
          await typeInto(page, force, '-');
          seen.minus = await force.inputValue();
          await page.keyboard.press('Tab');
          seen.minusBlur = await force.inputValue();
          p.expect(seen.letters === '' && seen.lettersBlur === '0', `letters ignored ('abc' -> "${seen.letters}"), a cleared field settles to 0`,
            `'abc' in a cleared field -> "${seen.letters}", on blur "${seen.lettersBlur}" (wanted "" then "0")`);
          p.expect(!/e/i.test(seen.sci) && /^-?\d*\.?\d*$/.test(seen.sci), `'1e5' -> "${seen.sci}" (the e is dropped)`, `'1e5' left "${seen.sci}"`);
          p.expect((seen.dots.match(/\./g) ?? []).length <= 1 && /^-?\d*\.?\d*$/.test(seen.dots), `'12.5.3' -> "${seen.dots}" (the second point is dropped)`, `'12.5.3' left "${seen.dots}"`);
          p.expect(seen.minus === '-' && seen.minusBlur === '0', "a lone '-' settles to 0", `'-' -> "${seen.minus}", on blur "${seen.minusBlur}"`);
          await clearUnsaved(page);
          await navTo(page, 'create');
          const exe = fieldIn(setCard(page, 0), 'Executions');
          await typeInto(page, exe, '1.5');
          const exeTyped = await exe.inputValue();
          await typeInto(page, exe, '0');
          const zeroTyped = await exe.inputValue();
          await page.keyboard.press('Tab');
          const zeroBlur = await exe.inputValue();
          p.expect(!exeTyped.includes('.'), `Executions refuses '1.5' (-> "${exeTyped}")`, `Executions took '1.5' as "${exeTyped}"`);
          p.expect(zeroBlur === '1', `Executions '0' ("${zeroTyped}" while typing) becomes 1 on blur`, `Executions '0' -> "${zeroBlur}" on blur (minimum 1)`);
          const gcode = await createPreview(page);
          p.expect(/; Set 1: Set 1 \(1 executions\)/.test(gcode), 'Preview runs the set once', `Preview after Executions '0': ${gcode.split('\n').find((l) => /executions/.test(l))}`);
          await clearUnsaved(page);
        });

        // ── HIL-PROF-04: a motion profile needs a name ──
        await judge(book, 'HIL-PROF-04', async (p) => {
          await remount(page, 'create');
          const before = await opfsList(page, 'motionProfiles');
          await fieldIn(page, 'Name').fill('');
          await press(saveMotionBtn(page));
          await sleepPage(page, 400);
          const m = await createMsg(page);
          p.expect(m.text === 'Enter a motion profile name before saving.' && m.tone === 'error', `"${m.text}" (run-error)`, `message "${m.text}" (${m.tone})`);
          const after = await opfsList(page, 'motionProfiles');
          p.expect(after.length === before.length, 'nothing written', `motionProfiles ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
        });

        // ── HIL-PROF-06 (offline half): the waveform readout ──
        // Sine: ~2πfA mm/s · (2πf)²A mm/s² peak · 1/f s per cycle. Chirp: judged at
        // its faster end, whole cycles of the mean frequency (testProfile.ts:65-70).
        // Sigmoid: its own velocity and acceleration (planSigmoid).
        const WAVE = {
          sine1: '~6.3 mm/s · 39 mm/s² peak · 1.00 s per cycle',
          sine10: '~62.8 mm/s · 395 mm/s² peak · 1.00 s per cycle',
          sine1000: '~6283.2 mm/s · 39478 mm/s² peak · 1.00 s per cycle',
          sineHalf: '~3.1 mm/s · 20 mm/s² peak · 1.00 s per cycle',
          // A 1 mm chirp 0.5 -> 5 Hz over 10 s: 28 cycles of 2.75 Hz in 10.18 s, peak at 5 Hz.
          chirp: '~31.4 mm/s · 987 mm/s² peak · 10.18 s · 28 cycles',
          // A sigmoid to 10 mm at 10 mm/s, 300 mm/s²: cruises at 10, 1.05 s.
          sigmoid: '~10.0 mm/s · 300 mm/s² peak · 1.05 s',
        };
        const setChirp = async (row) => {
          await row.locator('select').nth(1).selectOption('chirp');
          await fieldIn(row, 'Amplitude (mm)').fill('1');
          await fieldIn(row, 'Start (Hz)').fill('0.5');
          await fieldIn(row, 'End (Hz)').fill('5');
          await fieldIn(row, 'Duration (s)').fill('10');
        };
        const setSigmoid = async (row) => {
          await row.locator('select').nth(1).selectOption('sigmoid');
          await fieldIn(row, 'Position (mm)').fill('10');
          await fieldIn(row, 'Velocity (mm/s)').fill('10');
          await fieldIn(row, 'Acceleration (mm/s²)').fill('300');
        };
        const p06 = parts();
        try {
          await remount(page, 'create');
          const cfg = (await storeView(page)).config;
          p06.expect(cfg === null, 'offline (no machine configuration known)', `the store holds a configuration while offline: ${JSON.stringify(cfg)?.slice(0, 80)}`);
          const row = moveRow(page, 0, 0);
          await row.locator('select').first().selectOption('math');
          await fieldIn(row, 'Frequency (Hz)').fill('1');
          const amp = fieldIn(row, 'Amplitude (mm)');
          await typeInto(page, amp, '1');
          const one = await readWave(page);
          await page.keyboard.type('0', { delay: 15 }); // "10", still focused
          const ten = await readWave(page);
          p06.expect(one.text === WAVE.sine1 && ten.text === WAVE.sine10,
            `updates live as typed ("${one.text}" -> "${ten.text}")`, `typing A=1 then 10 at 1 Hz read "${one.text}" then "${ten.text}"`);
          p06.expect(!ten.fault && !/over machine max/.test(ten.text) && !ten.title,
            'offline: 62.8 mm/s, 395 mm/s² carries no machine warning', `offline: "${ten.text}" fault=${ten.fault} title=${ten.title}`);
          await typeInto(page, amp, '1000');
          const fast = await readWave(page);
          p06.expect(fast.text === WAVE.sine1000 && !fast.fault && !fast.title,
            `no 3000 mm/s limit any more: "${fast.text}", not red, no tooltip`, `A=1000 mm at 1 Hz offline: "${fast.text}" fault=${fast.fault} title=${fast.title}`);
          await setChirp(row);
          const chirp = await readWave(page);
          p06.expect(chirp.text === WAVE.chirp && !chirp.fault, `chirp: "${chirp.text}"`, `chirp 1 mm 0.5->5 Hz 10 s offline: "${chirp.text}" fault=${chirp.fault} (want "${WAVE.chirp}")`);
          await setSigmoid(row);
          const sig = await readWave(page);
          p06.expect(sig.text === WAVE.sigmoid && !sig.fault, `sigmoid: "${sig.text}"`, `sigmoid to 10 mm at 10 mm/s, 300 mm/s² offline: "${sig.text}" fault=${sig.fault} (want "${WAVE.sigmoid}")`);
        } catch (err) {
          p06.bad(`offline half stopped: ${errText(err)}`);
        }
        await clearUnsaved(page);

        // ── HIL-PROF-14: sets and moves ──
        await judge(book, 'HIL-PROF-14', async (p) => {
          await remount(page, 'create');
          let g = motionLines(await createPreview(page));
          // A new move defaults to Velocity 5 (BUG-39 fixed: an F0 move cannot run).
          p.expect(JSON.stringify(g) === JSON.stringify(['G90', 'G1 X0 F5']), 'a new profile: Set 1 with one linear move (G1 X0 F5)', `new profile previews ${JSON.stringify(g)}`);
          p.expect((await unsavedBadge(page).count()) === 0, 'a new profile is not unsaved', "a blank profile shows 'Unsaved changes'");
          const m0 = moveRow(page, 0, 0);
          const lin = { fields: await fieldLabels(m0), selects: await m0.locator('select').count() };
          p.expect(JSON.stringify(lin.fields) === JSON.stringify(['Position (mm)', 'Velocity (mm/s)']) && lin.selects === 1,
            'Linear: Position, Velocity, one select (no Absolute/Relative)', `Linear shows ${JSON.stringify(lin)}`);
          await fieldIn(m0, 'Position (mm)').fill('5');
          await fieldIn(m0, 'Velocity (mm/s)').fill('2');
          p.expect((await unsavedBadge(page).count()) === 1 && /Unsaved changes/.test((await unsavedBadge(page).textContent()) ?? ''),
            "editing shows 'Unsaved changes'", "no 'Unsaved changes' after an edit");
          g = motionLines(await createPreview(page));
          p.expect(JSON.stringify(g) === JSON.stringify(['G90', 'G1 X5 F2']), 'Preview: G1 X5 F2', `after Position 5, Velocity 2: ${JSON.stringify(g)}`);
          await press(setCard(page, 0).getByRole('button', { name: '+ Add move' }));
          const m1 = moveRow(page, 0, 1);
          const added = { type: await m1.locator('select').nth(0).inputValue(), selects: await m1.locator('select').count(), fields: await fieldLabels(m1) };
          p.expect(added.type === 'linear' && added.selects === 1 && added.fields.join() === 'Position (mm),Velocity (mm/s)',
            '+ Add move appends a linear move (Position, Velocity, the type select only)', `+ Add move appended ${JSON.stringify(added)}`);
          await m1.locator('select').nth(0).selectOption('dwell');
          const dw = { fields: await fieldLabels(m1), selects: await m1.locator('select').count() };
          p.expect(dw.fields.join() === 'Time (ms)' && dw.selects === 1, 'Dwell: Time (ms)', `Dwell shows ${JSON.stringify(dw)}`);
          await fieldIn(m1, 'Time (ms)').fill('500');
          await press(setCard(page, 0).getByRole('button', { name: '+ Add move' }));
          const m2 = moveRow(page, 0, 2);
          await m2.locator('select').nth(0).selectOption('math');
          const wave = { fields: await fieldLabels(m2), fns: await optionTexts(m2.locator('select').nth(1)) };
          p.expect(JSON.stringify(wave.fields) === JSON.stringify(['Waveform', 'Amplitude (mm)', 'Frequency (Hz)']) && JSON.stringify(wave.fns) === JSON.stringify(['Sine', 'Sigmoid', 'Chirp']),
            'Waveform: a Waveform select (Sine, Sigmoid, Chirp); Sine shows Amplitude, Frequency', `Waveform shows ${JSON.stringify(wave)}`);
          await fieldIn(m2, 'Amplitude (mm)').fill('1');
          await fieldIn(m2, 'Frequency (Hz)').fill('0.5');
          g = motionLines(await createPreview(page));
          p.expect(g.includes('G4 P500') && g.includes('G123 A1 F0.5 C1 W0'), 'Preview: G4 P500 and G123 A1 F0.5 C1 W0', `three moves preview ${JSON.stringify(g)}`);
          await m2.locator('select').nth(1).selectOption('chirp');
          const chirpF = await fieldLabels(m2);
          p.expect(JSON.stringify(chirpF) === JSON.stringify(['Waveform', 'Amplitude (mm)', 'Start (Hz)', 'End (Hz)', 'Duration (s)']),
            'Chirp: Amplitude, Start (Hz), End (Hz), Duration (s)', `Chirp shows ${JSON.stringify(chirpF)}`);
          g = motionLines(await createPreview(page));
          p.expect(g.some((l) => /^G123 A1 F0\.5 C\d+ W0 E1$/.test(l)), `Preview: the chirp as ${g.find((l) => l.startsWith('G123'))}`, `chirp preview ${JSON.stringify(g)}`);
          await m2.locator('select').nth(1).selectOption('sigmoid');
          const sigF = await fieldLabels(m2);
          p.expect(JSON.stringify(sigF) === JSON.stringify(['Waveform', 'Position (mm)', 'Velocity (mm/s)', 'Acceleration (mm/s²)']),
            'Sigmoid: Position, Velocity, Acceleration (mm/s²)', `Sigmoid shows ${JSON.stringify(sigF)}`);
          await m2.locator('select').nth(1).selectOption('sine');
          await press(m1.getByRole('button', { name: '✕' }));
          g = motionLines(await createPreview(page));
          p.expect(!g.includes('G4 P500') && (await setCard(page, 0).locator('.move-row').count()) === 2, '✕ removes the dwell (and its G4)', `after ✕: ${JSON.stringify(g)}`);
          await fieldIn(setCard(page, 0), 'Executions').fill('2');
          let full = await createPreview(page);
          p.expect(/; Set 1: Set 1 \(2 executions\)/.test(full) && (full.match(/G1 X5 F2/g) ?? []).length === 2, 'Executions 2 repeats the set', 'Executions 2 not reflected in Preview');
          await press(page.getByRole('button', { name: '+ Add set' }));
          const names = await setNames(page);
          full = await createPreview(page);
          p.expect(JSON.stringify(names) === JSON.stringify(['Set 1', 'Set 2']) && /; Set 2: Set 2 \(1 executions\)/.test(full), '+ Add set appends Set 2',
            `after + Add set: ${JSON.stringify(names)}`);
          await press(setCard(page, 1).getByRole('button', { name: 'Delete set' }));
          full = await createPreview(page);
          p.expect((await page.locator('.set-card').count()) === 1 && !/; Set 2:/.test(full), 'Delete set removes it', `after Delete set: ${await page.locator('.set-card').count()} sets`);
        });
        await clearUnsaved(page);

        // ── HIL-PROF-15: drag to reorder ──
        await judge(book, 'HIL-PROF-15', async (p) => {
          await remount(page, 'create');
          const m = (si, mi) => moveRow(page, si, mi);
          await fieldIn(m(0, 0), 'Position (mm)').fill('1');
          await fieldIn(m(0, 0), 'Velocity (mm/s)').fill('1');
          for (const x of [2, 3]) {
            await press(setCard(page, 0).getByRole('button', { name: '+ Add move' }));
            const row = m(0, x - 1);
            await fieldIn(row, 'Position (mm)').fill(String(x));
            await fieldIn(row, 'Velocity (mm/s)').fill(String(x));
          }
          await fieldIn(setCard(page, 0), 'Set name').fill('A');
          await press(page.getByRole('button', { name: '+ Add set' }));
          await fieldIn(setCard(page, 1), 'Set name').fill('B');
          await fieldIn(m(1, 0), 'Position (mm)').fill('9');
          await fieldIn(m(1, 0), 'Velocity (mm/s)').fill('9');
          const drag = async (handle, target, { beforeUp } = {}) => {
            const a = await handle.boundingBox();
            const b = await target.boundingBox();
            await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
            await page.mouse.down();
            await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
            const during = beforeUp ? await beforeUp() : null;
            await page.mouse.up();
            await sleepPage(page, 200);
            return during;
          };
          const setHandle = (i) => setCard(page, i).locator(':scope > .row .drag-handle').first();
          const overClass = await drag(setHandle(1), setCard(page, 0), {
            beforeUp: () => page.locator('.sortable-row.drag-over').count(),
          });
          p.expect(overClass > 0, 'the drop target shows the drag-over style', 'no .sortable-row.drag-over while dragging over the target');
          p.expect(JSON.stringify(await setNames(page)) === JSON.stringify(['B', 'A']), 'set B dragged above A', `sets after the drag: ${JSON.stringify(await setNames(page))}`);
          let full = await createPreview(page);
          p.expect(full.indexOf('; Set 1: B') >= 0 && full.indexOf('; Set 2: A') > full.indexOf('; Set 1: B'), 'Preview follows the set order', 'Preview set order did not follow');
          // Set A is now card 1: drag its third move (X3) onto its first.
          await drag(m(1, 2).locator('.drag-handle'), m(1, 0));
          let g = motionLines(await createPreview(page)).filter((l) => l.startsWith('G1'));
          p.expect(JSON.stringify(g) === JSON.stringify(['G1 X9 F9', 'G1 X3 F3', 'G1 X1 F1', 'G1 X2 F2']), 'move X3 dragged to the top of A',
            `moves after dragging X3 onto X1: ${JSON.stringify(g)}`);
          // A move dragged onto the other set's card stays in its own set.
          await drag(m(1, 0).locator('.drag-handle'), setCard(page, 0));
          g = motionLines(await createPreview(page)).filter((l) => l.startsWith('G1'));
          const counts = [await setCard(page, 0).locator('.move-row').count(), await setCard(page, 1).locator('.move-row').count()];
          p.expect(g[0] === 'G1 X9 F9' && counts[0] === 1 && counts[1] === 3, `a move dragged onto set B stays in A (${JSON.stringify(g)})`,
            `a move dragged across sets: moves ${JSON.stringify(g)}, rows per set ${JSON.stringify(counts)}`);
          const pos = fieldIn(m(1, 1), 'Position (mm)');
          await pos.click();
          await page.keyboard.press('ControlOrMeta+A');
          await page.keyboard.type('7.5');
          full = await createPreview(page);
          p.expect(/G1 X7\.5 F/.test(full), 'inputs in a dragged row stay editable', `typing 7.5 into a moved row: ${motionLines(full).join(' ')}`);
        });
        await clearUnsaved(page);

        // ── HIL-PROF-16: save and load a set ──
        await judge(book, 'HIL-PROF-16', async (p) => {
          await remount(page, 'create');
          await press(setCard(page, 0).getByRole('button', { name: 'Load set' }));
          const modal = page.locator('.modal', { has: page.locator('h2', { hasText: 'Load set' }) });
          await modal.waitFor({ timeout: DEVICE_WAIT_MS });
          p.expect(/No saved sets\./.test(await modal.innerText()), "nothing saved: 'No saved sets.'", `empty Load set modal: "${(await modal.innerText()).slice(0, 80)}"`);
          await page.keyboard.press('Escape');
          await modal.waitFor({ state: 'detached', timeout: 5000 });
          await fieldIn(setCard(page, 0), 'Set name').fill('Ramp');
          await fieldIn(moveRow(page, 0, 0), 'Position (mm)').fill('4');
          await fieldIn(moveRow(page, 0, 0), 'Velocity (mm/s)').fill('2');
          await press(setCard(page, 0).getByRole('button', { name: 'Save set' }));
          await until(page, 'set saved', async () => (await createMessage(page)) === 'Set "Ramp" saved.', { timeoutMs: 5000 }).catch(() => null);
          p.expect((await createMessage(page)) === 'Set "Ramp" saved.' && (await opfsList(page, 'sets')).includes('Ramp.json'),
            `'Set "Ramp" saved.' (sets/Ramp.json)`, `Save set: "${await createMessage(page)}", sets ${JSON.stringify(await opfsList(page, 'sets'))}`);
          const d0 = dialogs.count;
          dialogs.clearPlan();
          dialogs.plan('accept');
          await press(setCard(page, 0).getByRole('button', { name: 'Save set' }));
          await sleepPage(page, 500);
          const q = dialogs.since(d0)[0]?.message;
          p.expect(q === 'A set "Ramp" is already saved. Replace it?', `a collision asks ("${q}")`, `saving "Ramp" again asked ${JSON.stringify(q)}`);
          dialogs.clearPlan();
          await press(page.getByRole('button', { name: '+ Add set' }));
          await press(setCard(page, 1).getByRole('button', { name: 'Load set' }));
          await modal.waitFor({ timeout: DEVICE_WAIT_MS });
          const head = await modal.locator('thead th').allTextContents();
          const cells = await modal.locator('tbody tr').first().locator('td').allTextContents();
          p.expect(JSON.stringify(head.slice(0, 3)) === JSON.stringify(['Name', 'Moves', 'Executions']) && cells[0] === 'Ramp' && cells[1] === '1' && cells[2] === '1',
            'the modal lists Name/Moves/Executions: Ramp, 1, 1', `modal head ${JSON.stringify(head)}, first row ${JSON.stringify(cells)}`);
          const deletable = await modal.getByRole('button', { name: /delete/i }).count();
          await press(modal.locator('tbody tr').first().getByRole('button', { name: 'Load' }));
          await modal.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
          const names = await setNames(page);
          const g = motionLines(await createPreview(page));
          p.expect(JSON.stringify(names) === JSON.stringify(['Ramp', 'Ramp']) && g.filter((l) => l === 'G1 X4 F2').length === 2,
            'Load replaced Set 2 with Ramp', `after Load: sets ${JSON.stringify(names)}, moves ${JSON.stringify(g)}`);
          p.ok(deletable === 0 ? 'gap noted: a saved set cannot be deleted from the UI (no control in Load set)' : 'Load set offers a delete');
        });
        await clearUnsaved(page);

        // ── HIL-PROF-17: new sets get unique names ──
        await judge(book, 'HIL-PROF-17', async (p) => {
          await remount(page, 'create');
          await press(page.getByRole('button', { name: '+ Add set' }));
          await press(setCard(page, 1).getByRole('button', { name: 'Save set' }));
          await sleepPage(page, 400);
          await press(setCard(page, 0).getByRole('button', { name: 'Delete set' }));
          await press(page.getByRole('button', { name: '+ Add set' }));
          const names = await setNames(page);
          const unique = new Set(names).size === names.length;
          const d0 = dialogs.count;
          await press(setCard(page, 1).getByRole('button', { name: 'Save set' }));
          await sleepPage(page, 500);
          const q = dialogs.since(d0)[0]?.message;
          p.expect(unique, `new set named ${JSON.stringify(names[1])}, unique (${JSON.stringify(names)})`,
            `BUG-61: with sets [Set 1, Set 2], deleting Set 1 and pressing + Add set gave ${JSON.stringify(names)}: the name comes from the count (Create.tsx:432)` +
              `${q ? `, and its Save set collided ("${q}")` : ''}`);
        });
        await clearUnsaved(page);

        // ── HIL-PROF-11: saving over a motion profile asks ──
        await judge(book, 'HIL-PROF-11', async (p) => {
          await remount(page, 'create');
          const t0 = await pageNow(page);
          const savedToasts = async () => (await toastsSince(page, t0)).filter((x) => x.msg === 'Motion profile saved.' && x.type === 'SUCCESS');
          await fieldIn(page, 'Name').fill('HIL-M1');
          await fieldIn(page, 'Description').fill('first');
          await press(saveMotionBtn(page));
          await until(page, 'saved', async () => savedAt('HIL-M1').test(await createMessage(page)), { timeoutMs: 5000 });
          await fieldIn(page, 'Description').fill('second');
          const d0 = dialogs.count;
          dialogs.clearPlan();
          dialogs.plan('dismiss');
          await press(saveMotionBtn(page));
          await sleepPage(page, 600);
          const q = dialogs.since(d0)[0]?.message;
          p.expect(q === 'A motion profile "HIL-M1" is already saved. Replace it?', `asks "${q}"`, `saving over HIL-M1 asked ${JSON.stringify(q)}`);
          let file = JSON.parse((await opfsRead(page, 'motionProfiles/HIL-M1.json')) ?? 'null');
          const afterCancel = (await savedToasts()).length;
          p.expect(file?.description === 'first' && afterCancel === 1, 'Cancel keeps the old content (no second save toast)',
            `after Cancel the file says ${JSON.stringify(file?.description)}, ${afterCancel} save toast(s)`);
          dialogs.plan('accept');
          await press(saveMotionBtn(page));
          await sleepPage(page, 800);
          dialogs.clearPlan();
          file = JSON.parse((await opfsRead(page, 'motionProfiles/HIL-M1.json')) ?? 'null');
          const msg = await createMsg(page);
          const toasts = await savedToasts();
          p.expect(file?.description === 'second' && savedAt('HIL-M1').test(msg.text) && msg.tone === 'ok' && toasts.length === 2,
            `OK replaces it: "${msg.text}" and the toast 'Motion profile saved.'`,
            `after OK: file ${JSON.stringify(file?.description)}, message "${msg.text}" (${msg.tone}), ${toasts.length} save toast(s) in all`);
        });
        dialogs.clearPlan();
        await clearUnsaved(page);

        // ── HIL-PROF-13 (offline half): import an .mp ──
        const p13 = parts();
        const mpInput = () => panelTitled(page, 'Motion profile').locator('label.filebtn', { hasText: 'Import .mp' }).locator('input[type=file]');
        try {
          await remount(page, 'create');
          const putMp = async (name, text, answer = null) => {
            const d0 = dialogs.count;
            dialogs.clearPlan();
            if (answer) dialogs.plan(answer);
            await mpInput().setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
            await sleepPage(page, 500);
            dialogs.clearPlan();
            return { msg: await createMsg(page), asked: dialogs.since(d0)[0]?.message ?? null, name: await fieldIn(page, 'Name').inputValue() };
          };
          const good = { name: 'Imported', description: 'imp', sets: [{ name: 'S', executions: 1, moves: [linear(2, 1)] }] };
          let r = await putMp('good.mp', JSON.stringify(good));
          p13.expect(r.msg.text === 'Motion profile imported (not yet saved).' && r.name === 'Imported' && (await unsavedBadge(page).count()) === 1,
            `valid: "${r.msg.text}", name 'Imported', 'Unsaved changes' shown`, `valid .mp: "${r.msg.text}", name "${r.name}", unsaved badge ${await unsavedBadge(page).count()}`);
          // The editor now holds unsaved work: the next import asks first.
          r = await putMp('bad.mp', 'G1 X5 F1\n', 'dismiss');
          p13.expect(discardQ('motion profile').test(r.asked ?? '') && r.name === 'Imported' && r.msg.text === 'Motion profile imported (not yet saved).',
            `with unsaved edits it asked "${r.asked}"; Cancel left the editor alone`, `with unsaved edits: asked ${JSON.stringify(r.asked)}, then name "${r.name}", message "${r.msg.text}"`);
          for (const [name, text, why] of [
            ['bad.mp', 'G1 X5 F1\n', 'motion profile is not JSON'],
            ['empty.mp', '{}', 'motion profile is missing its list of sets'],
          ]) {
            r = await putMp(name, text, 'accept');
            const want = `Motion profile not imported: ${why}`;
            p13.expect(r.msg.text === want && r.msg.tone === 'error' && r.name === 'Imported', `${name}: "${want}" (run-error), editor untouched`,
              `${name}: "${r.msg.text}" (${r.msg.tone}), name now "${r.name}" (want "${want}")`);
          }
          const old = { name: 'Old', description: '', sets: [{ name: 'S', executions: 1, moves: [oldLinear(2, 1)] }] };
          r = await putMp('old.mp', JSON.stringify(old), 'accept');
          p13.expect(
            r.msg.text.startsWith('Motion profile not imported: set 1, move 1 uses "absoluteOrRelative", from the old motion-profile format.') && r.msg.tone === 'error' && r.name === 'Imported',
            `old format: "${r.msg.text.slice(0, 110)}…", editor untouched`, `old-format .mp: "${r.msg.text}" (${r.msg.tone}), name now "${r.name}"`);
        } catch (err) {
          p13.bad(`offline half stopped: ${errText(err)}`);
        }
        dialogs.clearPlan();
        await clearUnsaved(page);

        // ── HIL-DIAG-04: uncaught errors become a throttled toast ──
        await judge(book, 'HIL-DIAG-04', async (p) => {
          await navTo(page, 'about');
          const reject = () => page.evaluate(() => {
            setTimeout(() => {
              void Promise.reject(new Error('hil-diag-04 unhandled'));
            }, 0);
          });
          const count = async (t0) => (await toastsSince(page, t0)).filter((x) => x.msg === 'Unexpected error: hil-diag-04 unhandled');
          const t0 = await pageNow(page);
          await reject();
          await sleepPage(page, 300);
          await reject();
          await sleepPage(page, 800);
          const two = await count(t0);
          p.expect(two.length === 1 && two[0].type === 'ERROR', "two rejections 0.3 s apart: one ERROR toast 'Unexpected error: hil-diag-04 unhandled'",
            `two rejections 0.3 s apart raised ${two.length} toast(s): ${JSON.stringify(two.map((x) => x.type))}`);
          await sleepPage(page, 3000);
          await reject();
          await sleepPage(page, 800);
          p.expect((await count(t0)).length === 2, 'a repeat after 3 s toasts again', `after 3 s: ${(await count(t0)).length} toast(s) in all`);
          const t1 = await pageNow(page);
          await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' })));
          await sleepPage(page, 800);
          const noise = (await toastsSince(page, t1)).filter((x) => /ResizeObserver/.test(x.msg));
          p.expect(noise.length === 0, 'ResizeObserver noise ignored', `ResizeObserver noise toasted: ${JSON.stringify(noise)}`);
        });

        // ════════ Connected from here: the machine's limits, the runner on Control, STOP ════════
        await connectToSil(page);
        await installToastProbe(page);

        // ── HIL-PROF-06 (connected half) ──
        await judge(book, 'HIL-PROF-06', async (p) => {
          await remount(page, 'create');
          const cfg = await until(page, 'machine configuration', async () => (await storeView(page)).config);
          const vMax = Number(cfg['Velocity Max (mm/s)']);
          const aMax = Number(cfg['Acceleration Max (mm/s^2)']);
          const overV = ` · over machine max ${vMax} mm/s`;
          const overA = ` · over machine max ${aMax} mm/s²`;
          const row = moveRow(page, 0, 0);
          await row.locator('select').first().selectOption('math');
          await fieldIn(row, 'Frequency (Hz)').fill('1');
          await fieldIn(row, 'Amplitude (mm)').fill('10');
          const over = await readWave(page);
          p.expect(over.fault && over.text === `${WAVE.sine10}${overV}${overA}` && !over.title,
            `connected (${vMax} mm/s, ${aMax} mm/s²): "${over.text}", 'fault' class, no tooltip`,
            `connected, A=10 at 1 Hz (62.8 mm/s, 395 mm/s²) against ${vMax}/${aMax}: "${over.text}" fault=${over.fault} title=${over.title}`);
          await fieldIn(row, 'Amplitude (mm)').fill('0.5');
          const under = await readWave(page);
          p.expect(!under.fault && under.text === WAVE.sineHalf, `under the limits: "${under.text}", no warning`, `A=0.5 at 1 Hz: "${under.text}" fault=${under.fault}`);
          await setChirp(row);
          const chirp = await readWave(page);
          p.expect(chirp.fault && chirp.text === `${WAVE.chirp}${overV}${overA}`,
            `chirp judged at its faster end (5 Hz): "${chirp.text}"`, `chirp 1 mm 0.5->5 Hz: "${chirp.text}" fault=${chirp.fault} (5 Hz gives 31.4 mm/s, 987 mm/s²)`);
          await setSigmoid(row);
          const sig = await readWave(page);
          p.expect(sig.fault && sig.text === `${WAVE.sigmoid}${overA}`,
            `sigmoid judged on its own numbers: "${sig.text}" (acceleration only)`, `sigmoid 10 mm/s, 300 mm/s²: "${sig.text}" fault=${sig.fault}`);
        }, p06);
        await clearUnsaved(page);

        // ── HIL-PROF-08: delete a sample profile (the New test select is on Control) ──
        await judge(book, 'HIL-PROF-08', async (p) => {
          await remount(page, 'control');
          const sel = runnerPanel(page).locator('select').nth(0);
          await sel.locator('option', { hasText: 'HIL-AL-01' }).first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => null);
          const before = await optionTexts(sel);
          p.expect(before.some((t) => t.startsWith('HIL-AL-01 ')), 'listed in New test (Control) before', `not in the New test select before: ${JSON.stringify(before)}`);
          await navTo(page, 'profiles');
          const row = panelTitled(page, 'Saved sample profiles').locator('tbody tr', { has: page.locator('td:first-child', { hasText: /^HIL-AL-01$/ }) });
          await row.waitFor({ timeout: DEVICE_WAIT_MS });
          await clearToasts(page);
          // Delete asks first, in the app's own dialog (DQ-15); Cancel keeps the profile.
          const dialog = page.getByRole('dialog', { name: 'Delete sample profile?' });
          await press(row.getByRole('button', { name: 'Delete' }));
          const asked = await dialog.waitFor({ timeout: DEVICE_WAIT_MS }).then(() => true, () => false);
          const askText = asked ? ((await dialog.innerText()) ?? '').replace(/\s+/g, ' ') : '';
          p.expect(asked && /HIL-AL-01/.test(askText) && /cannot be undone/.test(askText), 'Delete asked first, naming the profile',
            asked ? `the dialog reads "${askText}"` : 'Delete opened no confirmation');
          p.expect((await row.count()) === 1 && (await sampleFiles()).includes('HIL-AL-01.json'), 'nothing deleted while asking', 'the profile went before the confirmation');
          if (asked) {
            await press(dialog.getByRole('button', { name: 'Cancel' }));
            await dialog.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
            p.expect((await row.count()) === 1 && (await sampleFiles()).includes('HIL-AL-01.json'), 'Cancel kept it', 'Cancel deleted the profile');
            await press(row.getByRole('button', { name: 'Delete' }));
            await press(dialog.getByTestId('confirm-delete'));
          }
          await row.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
          p.ok('the row went once confirmed');
          p.expect(!(await sampleFiles()).includes('HIL-AL-01.json'), 'sampleProfiles/HIL-AL-01.json removed', 'the file is still there');
          await remount(page, 'control');
          const sel2 = runnerPanel(page).locator('select').nth(0);
          await sel2.locator('option').nth(1).waitFor({ state: 'attached', timeout: 5000 }).catch(() => null);
          const after = await optionTexts(sel2);
          p.expect(!after.some((t) => t.startsWith('HIL-AL-01 ')), 'gone from the New test select', `still in the New test select: ${JSON.stringify(after)}`);
        });

        // ── HIL-PROF-12: load and delete, plain and after a re-save ──
        await judge(book, 'HIL-PROF-12', async (p) => {
          await opfsWrite(page, 'motionProfiles/HIL-M0.json', JSON.stringify(motionEntry('HIL-M0', [], 'no sets')));
          await opfsWrite(page, 'motionProfiles/HIL-M2.json', JSON.stringify(motionEntry('HIL-M2', [{ name: 'Two', executions: 3, moves: [linear(2, 1)] }], 'plain')));
          await opfsWrite(page, 'motionProfiles/HIL-M3.json', JSON.stringify(motionEntry('HIL-M3', [{ name: 'Three', executions: 1, moves: [linear(3, 1)] }], 'one')));
          await opfsWrite(page, 'motionProfiles/HIL-MOLD.json', JSON.stringify(motionEntry('HIL-MOLD', [{ name: 'Old', executions: 1, moves: [oldLinear(3, 1)] }], 'old')));
          await remount(page, 'create');
          const sel = panelTitled(page, 'Motion profile').locator(':scope > .row select').first();
          await selectByText(sel, 'HIL-M0');
          p.expect((await fieldIn(page, 'Name').inputValue()) === 'HIL-M0' && JSON.stringify(await setNames(page)) === JSON.stringify(['Set 1']),
            'zero sets load as a default Set 1', `HIL-M0 loaded name "${await fieldIn(page, 'Name').inputValue()}", sets ${JSON.stringify(await setNames(page))}`);
          await selectByText(sel, 'HIL-M2');
          const loaded = { name: await fieldIn(page, 'Name').inputValue(), desc: await fieldIn(page, 'Description').inputValue(), sets: await setNames(page), exe: await fieldIn(setCard(page, 0), 'Executions').inputValue() };
          p.expect(loaded.name === 'HIL-M2' && loaded.desc === 'plain' && loaded.sets.join() === 'Two' && loaded.exe === '3', 'select fills name, description and sets',
            `HIL-M2 loaded ${JSON.stringify(loaded)}`);
          // Unsaved edits: selecting another asks first; Cancel keeps them.
          await fieldIn(page, 'Description').fill('plain, edited');
          let d0 = dialogs.count;
          dialogs.clearPlan();
          dialogs.plan('dismiss');
          await selectByText(sel, 'HIL-M0');
          await sleepPage(page, 400);
          const q = dialogs.since(d0)[0]?.message;
          p.expect(q === 'Your changes to this motion profile "HIL-M2" are not saved. Discard them?' && (await fieldIn(page, 'Name').inputValue()) === 'HIL-M2'
            && (await fieldIn(page, 'Description').inputValue()) === 'plain, edited',
            `with unsaved edits a select asks "${q}"; Cancel keeps them`, `with unsaved edits, selecting HIL-M0 asked ${JSON.stringify(q)}, editor now "${await fieldIn(page, 'Name').inputValue()}"`);
          // An old-format profile is not opened.
          dialogs.clearPlan();
          dialogs.plan('accept');
          await selectByText(sel, 'HIL-MOLD');
          await sleepPage(page, 400);
          dialogs.clearPlan();
          const oldMsg = await createMsg(page);
          p.expect(oldMsg.text.startsWith('Motion profile not opened: set 1, move 1 uses "absoluteOrRelative"') && oldMsg.tone === 'error'
            && (await fieldIn(page, 'Name').inputValue()) === 'HIL-M2',
            `old format refused: "${oldMsg.text.slice(0, 90)}…"`, `selecting the old-format HIL-MOLD: "${oldMsg.text}" (${oldMsg.tone}), editor "${await fieldIn(page, 'Name').inputValue()}"`);
          d0 = dialogs.count;
          await press(panelTitled(page, 'Motion profile').getByRole('button', { name: 'Delete', exact: true }));
          await sleepPage(page, 600);
          const createOpts = await optionTexts(sel);
          p.expect(!createOpts.some((t) => t.startsWith('HIL-M2')) && !(await opfsList(page, 'motionProfiles')).includes('HIL-M2.json'),
            'Delete removes it (select and file)', `after Delete: options ${JSON.stringify(createOpts)}`);
          p.ok(dialogs.since(d0).length === 0 ? 'no delete confirmation (as the behaviour notes)' : `asked "${dialogs.since(d0)[0].message}"`);
          await clearUnsaved(page);
          await remount(page, 'control');
          const runSel = runnerPanel(page).locator('select').nth(1);
          await runSel.locator('option', { hasText: 'HIL-M3' }).first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => null);
          const runOpts = await optionTexts(runSel);
          p.expect(!runOpts.some((t) => t.startsWith('HIL-M2')) && runOpts.some((t) => t.startsWith('HIL-M3')), 'and from the New test select on Control', `New test lists ${JSON.stringify(runOpts)}`);
          // The re-save case: select, edit, save (replace), delete.
          await navTo(page, 'create');
          const sel2 = panelTitled(page, 'Motion profile').locator(':scope > .row select').first();
          await selectByText(sel2, 'HIL-M3');
          await fieldIn(page, 'Description').fill('two');
          dialogs.clearPlan();
          dialogs.plan('accept');
          await press(saveMotionBtn(page));
          await until(page, 're-saved', async () => savedAt('HIL-M3').test(await createMessage(page)), { timeoutMs: 5000 });
          dialogs.clearPlan();
          await press(panelTitled(page, 'Motion profile').getByRole('button', { name: 'Delete', exact: true }));
          await sleepPage(page, 800);
          const files = await opfsList(page, 'motionProfiles');
          const opts = await optionTexts(sel2);
          p.expect(!files.includes('HIL-M3.json') && !opts.some((t) => t.startsWith('HIL-M3')), 'after select, edit, re-save, Delete removes it',
            `BUG-60: select HIL-M3, edit, Save (replace), Delete: still in the folder (${files.includes('HIL-M3.json') ? 'HIL-M3.json kept' : 'file gone'}) ` +
              `and the select (${opts.filter((t) => t.startsWith('HIL-M3')).join(', ') || 'gone'}); the save wrote a new id (Create.tsx:98) while the selection kept the old one, ` +
              'so Delete matched nothing and said nothing (Create.tsx:449, DataStore.ts:409-419)');
        });
        dialogs.clearPlan();
        await clearUnsaved(page);

        // ── HIL-PROF-13 (a set without moves) ──
        await remount(page, 'create');
        const noMoves = { name: 'NoMoves', description: '', sets: [{ name: 'S', executions: 1 }] };
        await mpInput().setInputFiles({ name: 'nomoves.mp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(noMoves)) });
        await sleepPage(page, 600);
        const crashed = (await crashPanel(page).count()) > 0;
        const crashMsg = crashed ? ((await crashPanel(page).locator('pre').first().textContent()) ?? '').trim() : '';
        await judge(book, 'HIL-PROF-13', async (p) => {
          const want = 'Motion profile not imported: set 1 is missing a moves array';
          const said = crashed ? '' : await createMessage(page);
          p.expect(!crashed && said === want, `a set without moves: "${want}"`,
            crashed
              ? `BUG-59: a set without moves crashed the screen ("This screen hit an error": ${crashMsg}) instead of being refused`
              : `a set without moves: "${said}" (want "${want}")`);
        }, p13);
        await clearUnsaved(page);

        // ── HIL-DIAG-02 (the crash panel keeps STOP) ──
        // The parser now refuses every malformed profile (BUG-59 fixed), so
        // the crash is provoked directly: Control reads the machine
        // configuration while it renders (the runner's limits, the chart's
        // limit lines), and a configuration whose every read throws crashes
        // that screen, and only it (the status bar and STOP never read it;
        // the store reads it only on a Write). The real one is put back
        // before leaving.
        await remount(page, 'control');
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          globalThis.__hilRealConfig = useStore.getState().config;
          const boom = new Proxy({}, { get: () => { throw new Error('HIL-DIAG-02: injected render fault'); } });
          useStore.setState({ config: boom });
        });
        const restoreConfig = () =>
          page.evaluate(async () => {
            if (!('__hilRealConfig' in globalThis)) return;
            const { useStore } = await import('/src/store/useStore.ts');
            useStore.setState({ config: globalThis.__hilRealConfig });
            delete globalThis.__hilRealConfig;
          });
        try {
          await crashPanel(page).waitFor({ timeout: 5000 }).catch(() => {});
          await judge(book, 'HIL-DIAG-02', async (p) => {
            if (!(await crashPanel(page).count())) throw new Error('HARNESS: the injected configuration fault did not crash Control, so there was no crash panel to check');
            const panel = crashPanel(page);
            p.ok(`Control crashed on purpose: "${((await panel.locator('pre').first().textContent()) ?? '').trim().slice(0, 80)}"`);
            p.expect(await panel.getByRole('button', { name: 'Try again' }).isVisible(), "'Try again'", "no 'Try again'");
            p.expect(await panel.getByTestId('crash-report-bug').isVisible(), "'Report bug' (crash-report-bug)", 'no crash-report-bug');
            p.ok((await panel.getByRole('button', { name: 'Reload app' }).count()) === 0
              ? "no 'Reload app' here: by design only the full-page fallback offers it (ErrorBoundary.tsx:67)"
              : "'Reload app' shown");
            const status = (await page.locator('.statusbar').innerText()).replace(/\s+/g, ' ');
            p.expect(/Connected/.test(status) && /Responding/.test(status), 'the status bar stays (Connected, Responding)', `status bar: "${status}"`);
            const t0 = await pageNow(page);
            await press(page.getByTestId('estop'));
            const ack = await until(page, 'STOP acknowledged', async () =>
              (await H.appLogEntries(page)).find((e) => e.t >= t0 && e.tag === 'estop-result'), { timeoutMs: 5000 }).catch(() => null);
            p.expect(ack?.data?.acknowledged === true, 'STOP is usable on the crashed screen (acknowledged)', `STOP pressed on the crashed screen: ${JSON.stringify(ack?.data ?? 'no estop-result')}`);
            await restoreConfig();
            const asked = await sidebar(page, 'About');
            await page.locator('h1', { hasText: /^About$/ }).waitFor({ timeout: DEVICE_WAIT_MS });
            p.expect((await crashPanel(page).count()) === 0, `a sidebar link works and navigating away clears it${asked ? " (after the unsaved-changes guard's 'Leave without saving')" : ''}`,
              'the crash panel stayed after navigating');
          });
        } finally {
          await restoreConfig();
        }
        await clearUnsaved(page);

        // ── HIL-TEST-24: the runner's imports, and Preview (New test on Control) ──
        await judge(book, 'HIL-TEST-24', async (p) => {
          await remount(page, 'control');
          const runner = runnerPanel(page);
          await runner.waitFor({ timeout: DEVICE_WAIT_MS });
          const spIn = runner.locator('label.filebtn', { hasText: 'Import .sp' }).locator('input[type=file]');
          const mpIn = runner.locator('label.filebtn', { hasText: 'Import .mp' }).locator('input[type=file]');
          const [ss, ms] = [runner.locator('select').nth(0), runner.locator('select').nth(1)];
          const chosen = async (sel) => (await sel.locator('option:checked').textContent())?.trim() ?? '';
          await spIn.setInputFiles({ name: 'TS-1.sp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ maxForce: 40, maxDisplacement: 8 })) });
          await sleepPage(page, 600);
          p.expect((await chosen(ss)).startsWith('TS-1 ') && (await opfsList(page, 'sampleProfiles')).includes('TS-1.json'), `valid .sp saved and selected ("${await chosen(ss)}")`,
            `valid .sp: selected "${await chosen(ss)}"`);
          const tm = { name: 'TM-1', description: '', sets: [{ name: 'S', executions: 1, moves: [dwell(500)] }] };
          await mpIn.setInputFiles({ name: 'TM-1.mp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tm)) });
          await sleepPage(page, 600);
          p.expect((await chosen(ms)).startsWith('TM-1') && (await opfsList(page, 'motionProfiles')).includes('TM-1.json'), `valid .mp saved and selected ("${await chosen(ms)}")`,
            `valid .mp: selected "${await chosen(ms)}"`);
          const gc = motionLines(await readPreview(page, runner.getByRole('button', { name: 'Preview G-code' })));
          p.expect(gc.includes('G4 P500'), 'Preview of the valid pair', `Preview: ${JSON.stringify(gc)}`);
          await spIn.setInputFiles({ name: 'bad.sp', mimeType: 'application/json', buffer: Buffer.from('not json') });
          await sleepPage(page, 400);
          p.expect((await runnerText(page)).includes('Failed to import sample profile.'), 'non-JSON .sp refused', `non-JSON .sp: "${await runnerText(page)}"`);
          await mpIn.setInputFiles({ name: 'bad.mp', mimeType: 'application/json', buffer: Buffer.from('not json') });
          await sleepPage(page, 400);
          p.expect((await runnerText(page)).includes('Motion profile not imported: motion profile is not JSON'), "non-JSON .mp: 'Motion profile not imported: motion profile is not JSON'", `non-JSON .mp: "${await runnerText(page)}"`);
          const oldBefore = await opfsList(page, 'motionProfiles');
          const old = { name: 'TM-OLD', description: '', sets: [{ name: 'S', executions: 1, moves: [oldLinear(2, 1)] }] };
          await mpIn.setInputFiles({ name: 'TM-OLD.mp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(old)) });
          await sleepPage(page, 500);
          const oldAfter = await opfsList(page, 'motionProfiles');
          const oldText = await runnerText(page);
          p.expect(oldText.includes('Motion profile not imported: set 1, move 1 uses "absoluteOrRelative", from the old motion-profile format.') && oldAfter.length === oldBefore.length,
            'an old-format .mp: "Motion profile not imported: set 1, move 1 uses "absoluteOrRelative"…", not saved',
            `an old-format .mp: runner "${oldText.slice(0, 200)}", motionProfiles ${JSON.stringify(oldBefore)} -> ${JSON.stringify(oldAfter)}`);
          const filesBefore = await opfsList(page, 'motionProfiles');
          await mpIn.setInputFiles({ name: 'empty.mp', mimeType: 'application/json', buffer: Buffer.from('{}') });
          await sleepPage(page, 800);
          const filesAfter = await opfsList(page, 'motionProfiles');
          const savedEmpty = filesAfter.filter((f) => !filesBefore.includes(f));
          const crash = (await crashPanel(page).count()) ? ((await crashPanel(page).locator('pre').first().textContent()) ?? '').trim() : '';
          const sel = crash ? '(the screen crashed)' : await chosen(ms);
          p.expect(savedEmpty.length === 0 && !crash, "an .mp of '{}' is refused at import",
            `BUG-59: an .mp of '{}' was accepted: saved (${savedEmpty.join(', ') || 'no new file'}) and selected ${JSON.stringify(sel)}, ` +
              `${crash ? `and with TS-1 selected the Control screen crashed at once, before Preview ("This screen hit an error": ${crash}; checkTestLimits iterates profile.sets, testLimits.ts:73)` : 'no crash'} ` +
              '(TestRunner.tsx:135-155 does not validate the profile)');
          if (crash) await sidebar(page, 'About');
          for (const f of savedEmpty) await opfsRemove(page, `motionProfiles/${f}`);
        });

        // ── HIL-PROF-18: the Sample-mode limit lines are the machine's sample profile ──
        await judge(book, 'HIL-PROF-18', async (p) => {
          const cfg = (await storeView(page)).config;
          const tensile = Number(cfg?.['Tensile Force Max (N)']);
          const posMax = Number(cfg?.['Position Max (mm)']);
          // 50 N and 10 mm; the bench's 5 N Tensile Force Max is lower, so the force line is drawn at 5 N.
          const LIM = { maxForce: 50, maxVelocity: 10, maxDisplacement: 10, sampleWidth: 4, sampleThickness: 1.5 };
          const want = { force: Math.min(LIM.maxForce, tensile), pos: Math.min(LIM.maxDisplacement, posMax) };
          await opfsWrite(page, 'sampleProfiles/HIL-LIM.json', JSON.stringify(sampleEntry('HIL-LIM', LIM)));
          await opfsWrite(page, 'motionProfiles/HIL-LIM-M.json', JSON.stringify(motionEntry('HIL-LIM-M', [{ name: 'S', executions: 1, moves: [linear(1, 1)] }])));
          await remount(page, 'control');
          await installCanvasCapture(page);
          const chart = page.getByTestId('live-combined-chart');
          await chart.waitFor({ timeout: DEVICE_WAIT_MS });
          const read = async (what) => until(page, `${what} limit lines drawn`, () => readRefLines(page, ['Max Force', 'Max Position']), { timeoutMs: 8000 });
          const near = (got, w, perPx) => Math.abs(got - w) <= Math.max(3 * perPx, 0.02 * Math.abs(w));
          const machine = await read('Machine mode');
          p.expect(near(machine['Max Force'].right, tensile, machine['Max Force'].rightPerPx) && near(machine['Max Position'].left, posMax, machine['Max Position'].leftPerPx),
            `Machine mode: ${f2(machine['Max Force'].right)} N, ${f2(machine['Max Position'].left)} mm (the machine's ${tensile} N, ${posMax} mm)`,
            `Machine mode lines at ${f2(machine['Max Force'].right)} N, ${f2(machine['Max Position'].left)} mm; machine limits ${tensile} N, ${posMax} mm`);

          // Chosen in New test: the runner warns, and nothing reaches the machine.
          await selectByText(runnerPanel(page).locator('select').nth(0), 'HIL-LIM');
          await selectByText(runnerPanel(page).locator('select').nth(1), 'HIL-LIM-M');
          const warnings = runnerPanel(page).getByTestId('limit-warnings');
          const warnText = (await warnings.count()) ? ((await warnings.innerText()) ?? '').replace(/\s+/g, ' ') : '';
          const wantWarn = `Sample profile force of ${LIM.maxForce} N exceeds machine limit of ${tensile} N.`;
          p.expect(warnText.includes(wantWarn), `the runner warns "${wantWarn}"`, `limit warnings: "${warnText}" (want "${wantWarn}")`);
          const onMachine = await page.evaluate(async () => {
            const { deviceClient } = await import('/src/device/session.ts');
            return deviceClient.readSampleProfile();
          });
          p.expect(onMachine && Number(onMachine.maxForce) !== LIM.maxForce && Number(onMachine.maxDisplacement) !== LIM.maxDisplacement,
            `choosing it sends nothing (the machine holds ${onMachine?.maxForce} N / ${onMachine?.maxDisplacement} mm)`,
            `choosing it put its limits on the machine: ${JSON.stringify(onMachine)}`);

          // Applied: the Sample-mode lines move to its limits, lowered to the machine's.
          await applySampleProfile(page, 'HIL-LIM');
          await installCanvasCapture(page);
          await chart.waitFor({ timeout: DEVICE_WAIT_MS });
          await press(chart.locator('.toggle button', { hasText: /^Sample$/ }));
          await sleepPage(page, 500);
          const sample = await read('Sample mode');
          const sf = sample['Max Force'].right;
          const sp = sample['Max Position'].left;
          p.expect(near(sf, want.force, sample['Max Force'].rightPerPx) && near(sp, want.pos, sample['Max Position'].leftPerPx),
            `applied, Sample mode draws ${f2(sf)} N and ${f2(sp)} mm for the ${LIM.maxForce} N / ${LIM.maxDisplacement} mm sample (force lowered to the machine's ${tensile} N)`,
            `applied, Sample mode lines at ${f2(sf)} N, ${f2(sp)} mm; the sample is ${LIM.maxForce} N / ${LIM.maxDisplacement} mm, the machine ${tensile} N / ${posMax} mm (want ${want.force} N, ${want.pos} mm)`);
        });
      } catch (err) {
        fatal = errText(err);
        console.log(`    ! stopped: ${fatal}`);
      } finally {
        await motionOff(page);
        book.finish(fatal);
        saveArtifact('HIL-UI-WORKFLOWS-trace', { dialogs: dialogs.seen, errors });
        await browser.close();
      }
      v.settle();
    },
  };

  // ──────────────────────────── HIL-UI-WORKFLOWS-2 ────────────────────────────
  const IDS_2 = [
    'HIL-SET-04', 'HIL-VIEW-03', 'HIL-VIEW-04', 'HIL-HIST-04', 'HIL-HIST-07', 'HIL-DIAG-10',
    'HIL-DIAG-05', 'HIL-DIAG-06', 'HIL-DIAG-07', 'HIL-DIAG-08', 'HIL-DIAG-09', 'HIL-SET-03',
  ];

  const s2 = {
    id: 'HIL-UI-WORKFLOWS-2',
    name: 'Two real runs; the bug report from that clean session (review, download + issue, bundle contents, typed names); storage failures on Run, Download, both profile saves; the viewer (Max Strain, Expected overlay); Export without its CSV; a lost index; GitHub token check; the previous session; changing the data folder',
    async run() {
      const v = H.verdicts('HIL-UI-WORKFLOWS-2');
      const book = makeBook(v, IDS_2);
      const { browser, page, errors } = await newSilPage();
      const ctx = page.context();
      const dialogs = dialogRecorder(page);
      const downloads = downloadRecorder(page);
      const popups = [];
      ctx.on('page', (pg) => popups.push(pg));
      // Nothing reaches GitHub: the issue form and the API answer from here.
      let githubApi = 'unauthorized';
      const githubCalls = [];
      await ctx.route('https://github.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>HIL stub of the GitHub issue form</body></html>' }));
      await ctx.route('https://api.github.com/**', (route) => {
        githubCalls.push({ url: route.request().url(), mode: githubApi });
        if (githubApi === 'network') return route.abort('internetdisconnected');
        return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'Bad credentials' }) });
      });
      let fatal = '';
      let stalled = null;
      let fatalStall = null;
      const trace = {};
      const SECRET_SAMPLE = 'HILSECRET123';
      const SECRET_DESC = 'HILSECRET456';
      const p05 = parts();
      try {
        await connectToSil(page);
        await installToastProbe(page);
        const cfg = H.machine().config ?? {};
        const aMax = Number(cfg['Acceleration Max (mm/s^2)']) || 200;

        // The sample profile and a cyclic linear+dwell motion, typed as a person would:
        // 3 x (to 4 mm at 4 mm/s, 0.5 s, back to 0 at 4 mm/s) = 7.5 s, absolute in Sample coordinates.
        await saveSample(page, SECRET_SAMPLE, {
          'Max force (N)': 50, 'Max velocity (mm/s)': 25, 'Max displacement (mm)': 20, 'Sample width (mm)': 4, 'Sample thickness (mm)': 1.5,
        });
        await until(page, 'sample saved', async () => savedAt(SECRET_SAMPLE).test(await profilesMessage(page)));
        await navTo(page, 'create');
        await fieldIn(page, 'Name').fill('HIL-LIN');
        await fieldIn(page, 'Description').fill(SECRET_DESC);
        await fieldIn(setCard(page, 0), 'Executions').fill('3');
        await fieldIn(moveRow(page, 0, 0), 'Position (mm)').fill('4');
        await fieldIn(moveRow(page, 0, 0), 'Velocity (mm/s)').fill('4');
        await press(setCard(page, 0).getByRole('button', { name: '+ Add move' }));
        await moveRow(page, 0, 1).locator('select').first().selectOption('dwell');
        await fieldIn(moveRow(page, 0, 1), 'Time (ms)').fill('500');
        await press(setCard(page, 0).getByRole('button', { name: '+ Add move' }));
        await fieldIn(moveRow(page, 0, 2), 'Position (mm)').fill('0');
        await fieldIn(moveRow(page, 0, 2), 'Velocity (mm/s)').fill('4');
        await press(saveMotionBtn(page));
        await until(page, 'motion saved', async () => savedAt('HIL-LIN').test(await createMessage(page)));
        // The waveform: to 1 mm at 2 mm/s, then a 2 mm sine at 0.5 Hz, 3 cycles (6 s): from rest at 1 mm up to 5 mm and back.
        await opfsWrite(page, 'motionProfiles/HIL-WAVE.json', JSON.stringify(motionEntry('HIL-WAVE', [
          { name: 'approach', executions: 1, moves: [linear(1, 2)] },
          { name: 'wave', executions: 3, moves: [sine(2, 0.5)] },
        ])));

        const bench = [];
        trace.bench = bench;

        const selectRun = async (motion) => {
          await remount(page, 'control');
          const r = runnerPanel(page);
          await selectByText(r.locator('select').nth(0), SECRET_SAMPLE);
          await selectByText(r.locator('select').nth(1), motion);
        };
        const machinePos = async () => (await storeView(page)).latest?.['Machine Position (mm)'];
        const startRun = async () => {
          // The name from the store: until the new run is followed the runner
          // still shows the previous run's text.
          const { prevRunName } = await H.startRun(page);
          const r = await H.awaitRunName(page, prevRunName);
          if (!r.name) throw new Error(`the run did not start: "${r.message}"`);
          await until(page, `test ${r.name} started`, async () => (await runnerText(page)).match(new RegExp(`Test ${r.name} (started|finished)\\.`)), { timeoutMs: DEVICE_WAIT_MS });
          return { name: r.name };
        };
        /** Wait on Control for 'Test <name> finished.', or fail at once with the firmware's own words. */
        const awaitFinished = async (name) => {
          const abort = page.locator('.toast').getByText(/Test aborted/i).first();
          const done = runnerPanel(page).getByText(new RegExp(`Test ${name} finished\\.`)).waitFor({ timeout: RUN_WAIT_MS });
          const early = abort.waitFor({ timeout: RUN_WAIT_MS }).then(async () => `the firmware ended ${name} early: ${(await abort.textContent())?.trim()}`, () => null);
          const why = await Promise.race([done.then(() => null), early]);
          if (why) throw new Error(why);
          await done;
        };
        /** Download run `name` from Test runs; fails with the app's own words (its ERROR toast), keeping the log tail in the trace. */
        const download = async (name) => {
          await navTo(page, 'runs');
          await clearToasts(page);
          const row = runRow(page, name);
          const t0 = await pageNow(page);
          await press(row.getByRole('button', { name: /Download data/ }), { timeout: DEVICE_WAIT_MS });
          const failed = async () => (await toastsSince(page, t0)).find((x) => x.type === 'ERROR' && x.msg.includes(name));
          const done = await until(page, `${name} downloaded`, async () =>
            ((await row.locator('.badge.downloaded').count()) ? 'downloaded' : (await failed()) ? 'failed' : null), { timeoutMs: RUN_WAIT_MS }).catch(() => 'timeout');
          if (done !== 'downloaded') {
            const log = await H.appLogEntries(page).catch(() => []);
            trace.downloadFailure = { name, done, toast: (await failed())?.msg ?? null, badge: (await row.locator('.badge').first().textContent().catch(() => null))?.trim(), log: log.slice(-250) };
            throw new Error(`download of ${name}: ${done === 'failed' ? `"${trace.downloadFailure.toast}"` : `not downloaded within ${RUN_WAIT_MS} ms (badge ${trace.downloadFailure.badge})`}`);
          }
        };

        /** Select, run and wait for the end of `motion`; a run a spontaneous SERVO_STALL ended (see ui-jog.mjs) is noted, cleared and run once more. */
        const runProfile = async (motion, label) => {
          for (let attempt = 1; ; attempt += 1) {
            await selectRun(motion);
            const t0 = await logNow(page);
            const run = await startRun();
            say(`run ${label} ${run.name} started`);
            try {
              await awaitFinished(run.name);
              await sleepPage(page, 1200); // the 1 Hz state poll reports a fault
              if (await stallSince(H, page, t0)) throw new Error('SERVO_STALL latched during the run');
              return run;
            } catch (err) {
              await sleepPage(page, 1500); // the 1 Hz state poll reports the fault
              await remount(page, 'control');
              if (!(await stallSince(H, page, t0))) throw err;
              if (attempt > 1) throw new BenchStallError(`run ${label} (${run.name}, ${motion}) ended with SERVO_STALL latched again`, bench);
              bench.push(`bench: run ${label} (${run.name}, ${motion}) ended early with SERVO_STALL latched (${errText(err)}); cleared and run again`);
              say(bench[bench.length - 1]);
              await clearStall(page);
            }
          }
        };
        // A gauge length (5 mm up, then Zero length there), run A (linear+dwell, kept on the machine
        // for now) and run B (the waveform, downloaded). An axis that keeps latching SERVO_STALL
        // (ui-jog.mjs) blocks what needs the runs; the rest goes on.
        let runA = null;
        let runB = null;
        try {
          await H.prepareManualControl(page);
          const at = await setupJog(H, page, { mm: 5, speed: 2, fieldOf: (label) => fieldIn(page, label), notes: bench });
          await press(page.getByRole('button', { name: 'Zero length' }));
          await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.02 });
          trace.gaugeAt = at;
          say(`gauge length set at machine ${f3(at)} mm`);
          runA = await runProfile('HIL-LIN', 'A');
          runB = await runProfile('HIL-WAVE', 'B');
          await download(runB.name);
        } catch (err) {
          if (!(err instanceof BenchStallError)) throw err;
          stalled = err;
          say(`the runs were not made: ${err.message}`);
          runA = null;
          runB = null;
          // The runner's selects as a person makes them (what HIL-DIAG-08 looks for), and the axis cleared.
          await selectRun('HIL-LIN');
          if (await stallSince(H, page, 0)) await clearStall(page).catch(() => {});
        }
        trace.runs = { A: runA?.name ?? null, B: runB?.name ?? null };
        /** BLOCKED when the runs could not be made; true when it did so. */
        const needRuns = (id) => {
          if (runA && runB) return false;
          book.blocked(id, stallBlocked(stalled, expectedOf(id)));
          return true;
        };
        // A STOP.
        await H.prepareManualControl(page);
        await press(page.getByTestId('estop'));
        await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });

        // ── HIL-DIAG-10: connecting GitHub verifies the token (GitHub mocked) ──
        await judge(book, 'HIL-DIAG-10', async (p) => {
          await navTo(page, 'settings');
          const input = page.getByTestId('github-token-input');
          const save = page.getByTestId('github-token-save');
          await input.waitFor({ timeout: DEVICE_WAIT_MS });
          p.expect(await save.isDisabled(), 'Connect disabled while empty', 'Connect enabled with no token');
          // A made-up value: every request to api.github.com is answered here.
          await input.fill(`ghp_${'0'.repeat(36)}`);
          githubApi = 'unauthorized';
          await press(save);
          const e1 = await until(page, 'rejected', async () => (await page.getByTestId('github-token-error').allTextContents())[0], { timeoutMs: 8000 }).catch(() => null);
          p.expect(e1 === 'GitHub rejected that token. It may be expired, revoked, or mistyped.', `401: "${e1}"`, `401 showed ${JSON.stringify(e1)}`);
          githubApi = 'network';
          await press(save);
          const e2 = await until(page, 'unreachable', async () => {
            const t = (await page.getByTestId('github-token-error').allTextContents())[0];
            return t && t !== e1 ? t : null;
          }, { timeoutMs: 8000 }).catch(() => null);
          p.expect(e2 === 'Could not reach GitHub. Check your connection and try again.', `no network: "${e2}"`, `no network showed ${JSON.stringify(e2)}`);
          const settings = await opfsRead(page, 'settings.json');
          p.expect(!settings || !/githubToken/.test(settings), 'no token saved', `settings.json holds a token: ${settings}`);
          await input.fill('');
        });
        await clearUnsaved(page);

        // The live sample rate, counted here, to hold the bundle's figure against.
        await navTo(page, 'control');
        const c0 = await page.evaluate(() => globalThis.__madLive?.count() ?? null);
        const tc0 = await pageNow(page);
        await sleepPage(page, 3000);
        const c1 = await page.evaluate(() => globalThis.__madLive?.count() ?? null);
        const liveHz = c0 === null || c1 === null ? null : ((c1 - c0) / ((await pageNow(page)) - tc0)) * 1000;
        trace.liveHz = liveHz;

        // ── HIL-DIAG-05 (clean session): the review shows what will be sent ──
        let preview = null;
        try {
          await navTo(page, 'about');
          const summary = page.getByTestId('report-summary');
          const review = page.getByTestId('report-review');
          await summary.waitFor({ timeout: DEVICE_WAIT_MS });
          p05.expect(await review.isDisabled(), 'Review disabled while empty', 'Review enabled with no summary');
          await summary.fill('   ');
          p05.expect(await review.isDisabled(), 'and for whitespace', 'Review enabled for whitespace');
          await summary.fill('HIL report: jog after a test');
          p05.expect(await review.isEnabled(), 'enabled once it has text', 'still disabled with text');
          await press(review);
          const box = page.getByTestId('report-preview');
          await box.waitFor({ timeout: DEVICE_WAIT_MS });
          const triage = (await page.getByTestId('report-triage').innerText()).trim();
          const included = await box.locator('ul').first().locator('li').allTextContents();
          const disclosures = await page.getByTestId('report-disclosures').locator('li').allTextContents();
          preview = { triage, included, disclosures };
          trace.preview = preview;
          p05.expect(/Link: connected, device responded/.test(triage), `triage: "${triage.split('\n').slice(0, 3).join(' / ')}"`, `triage: ${JSON.stringify(triage)}`);
          p05.expect(included.some((x) => /^\d+ log entries \(\d+s session\)$/.test(x)) && included.some((x) => /^Your last \d+ steps/.test(x))
            && included.some((x) => x.startsWith(`App version ${PKG_VERSION} (`) && x.endsWith(`firmware ${H.machine().firmware}`)),
            'Included: log entries, last steps, app and firmware version', `Included: ${JSON.stringify(included)}`);
          p05.expect(disclosures.some((x) => /^Your browser and OS version \(Chrome \d+ on .+\)$/.test(x))
            && disclosures.some((x) => new RegExp(`^The serial adapter's USB id \\(.*${esc(PORT_LABEL.replace('USB ', ''))}.*\\)$`, 'i').test(x))
            && disclosures.includes(`Data folder name: ${OPFS_DIR}`),
            `Disclosures: browser/OS, the adapter's USB id (${PORT_LABEL}), "Data folder name: ${OPFS_DIR}"`, `Disclosures: ${JSON.stringify(disclosures)}`);
          await press(page.getByTestId('report-cancel'));
          await box.waitFor({ state: 'detached', timeout: 5000 });
          p05.ok('Cancel hides it');
          // The user-facing docs (the MkDocs site, docs/) must not send people to a 'Download diagnostics' button.
          const stale = markdownFiles(join(REPO, 'docs')).filter((f) => /Download diagnostics/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(REPO.length + 1));
          const uiHas = (await page.getByRole('button', { name: /Download diagnostics/i }).count()) > 0;
          p05.expect(stale.length === 0 || uiHas, "the user guide no longer describes a 'Download diagnostics' button (docs/ has none; the app has none)",
            `BUG-70: ${stale.join(', ')} describe a 'Download diagnostics' button the app does not have; the bundle is saved by 'Review report' -> 'Download and open issue'`);
        } catch (err) {
          p05.bad(`the review stopped: ${errText(err)}`);
        }

        // ── HIL-DIAG-06: Download and open issue (GitHub stubbed; nothing is submitted) ──
        let bundle = null;
        let bundleText = '';
        await judge(book, 'HIL-DIAG-06', async (p) => {
          await navTo(page, 'about');
          await page.getByTestId('report-summary').fill('HIL report: jog after a test');
          await press(page.getByTestId('report-review'));
          await page.getByTestId('report-preview').waitFor({ timeout: DEVICE_WAIT_MS });
          const n0 = downloads.count;
          const pop0 = popups.length;
          const submit = page.getByTestId('report-submit');
          p.expect((await submit.innerText()).trim() === 'Download and open issue', "the button reads 'Download and open issue' (no token)", `button: "${await submit.innerText()}"`);
          await press(submit);
          await until(page, 'bundle download', async () => downloads.since(n0).find((d) => d.text !== null), { timeoutMs: 15_000 });
          await until(page, 'issue tab', async () => popups.length > pop0, { timeoutMs: 15_000 });
          const file = downloads.since(n0)[0];
          const tab = popups[pop0];
          await tab.waitForLoadState('domcontentloaded').catch(() => {});
          const url = new URL(tab.url());
          await tab.close();
          bundleText = file.text;
          bundle = JSON.parse(file.text);
          saveArtifact('HIL-UI-WORKFLOWS-2-bundle', file.text);
          p.expect(/^mad-diagnostics-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(file.name), `downloaded ${file.name}`, `downloaded ${JSON.stringify(file.name)}`);
          p.expect(url.origin === 'https://github.com' && url.pathname === '/RileyMcCarthy/MaD/issues/new' && url.searchParams.get('template') === 'app-bug.yml'
            && url.searchParams.get('attachment') === file.name, `opened ${url.origin}${url.pathname}?template=app-bug.yml (attachment ${file.name}); closed unsubmitted`,
            `the tab opened ${url.href.slice(0, 160)}`);
          const filed = (await page.getByTestId('report-filed').innerText()).replace(/\s+/g, ' ');
          p.expect(filed.startsWith(`Saved ${file.name} — attach it to the issue that just opened.`), `"${filed.slice(0, 90)}…"`, `the form says "${filed}"`);
        });

        // ── HIL-DIAG-07: the bundle captures this session ──
        if (!needRuns('HIL-DIAG-07')) await judge(book, 'HIL-DIAG-07', async (p) => {
          if (bench.length) p.ok(bench.join('; '));
          if (!bundle) throw new Error('no bundle was downloaded (HIL-DIAG-06)');
          const e = bundle.log.entries;
          const has = (cat, tag) => e.filter((x) => x.cat === cat && x.tag === tag);
          p.expect(bundle.device.firmwareVersion === H.machine().firmware && bundle.device.connection === 'connected',
            `device: fw ${bundle.device.firmwareVersion}, ${bundle.device.connection}`, `device: ${JSON.stringify(bundle.device)}`);
          const w = bundle.worker ?? {};
          p.expect(['timeouts', 'nacks', 'bytesOut'].every((k) => typeof w[k] === 'number') && w.bytesOut > 0,
            `worker counters: ${w.timeouts} timeouts, ${w.nacks} NACKs, ${w.bytesOut} bytes out`, `worker: ${JSON.stringify(w).slice(0, 200)}`);
          const clicks = new Set(has('ui', 'click').map((x) => x.data?.testId).filter(Boolean));
          p.expect(clicks.has('run-test') && clicks.has('estop'), 'clicks run-test and estop recorded', `click test ids: ${JSON.stringify([...clicks])}`);
          const proto = ['test-program', 'test-started', 'download-done'].map((tag) => [tag, has('proto', tag).length]);
          p.expect(proto.every(([, n]) => n > 0), `protocol: ${proto.map(([k, n]) => `${k} x${n}`).join(', ')}`,
            `protocol entries: ${JSON.stringify(proto)} (log ${e.length} entries, ${bundle.log.dropped} dropped)`);
          const rx = Buffer.concat((bundle.serialTail?.chunks ?? []).filter((c) => c.dir === 'rx').map((c) => Buffer.from(c.b64, 'base64')));
          // A READ_SAMPLE reply: type 2, a 16-bit little-endian length of
          // the Sample (SAMPLE_WIRE_SIZE in the generated codec; 24 B since
          // protocol 5 widened it).
          const sampleSize = sampleWireSize();
          const sampleReply = Buffer.from([0x55, 0x02, 0x00, sampleSize & 0xff, sampleSize >> 8]);
          const replyHex = [...sampleReply].map((b) => b.toString(16).padStart(2, '0')).join(' ');
          p.expect(rx.indexOf(sampleReply) >= 0, `serialTail (the raw serial window, ticked by default): ${bundle.serialTail?.chunks.length} chunks with READ_SAMPLE replies (${replyHex})`,
            `serialTail ${bundle.serialTail ? `${bundle.serialTail.chunks.length} chunks, ${rx.length} rx bytes, no READ_SAMPLE reply ${replyHex}` : 'absent'}`);
          const csv = (await opfsRead(page, `testRuns/${runB.name}.csv`)) ?? '';
          const rows = csv.trim().split('\n').slice(50, 55);
          const leaked = rows.filter((r) => r.length > 8 && bundleText.includes(r));
          p.expect(!/time_us,force_mN/.test(bundleText) && leaked.length === 0 && rows.length === 5, 'no CSV data (header or rows of the downloaded run)',
            `CSV data in the bundle: ${JSON.stringify(leaked)}`);
          p.expect(!/ghp_|github_pat_|githubToken/.test(bundleText), 'no token', 'a token-shaped string is in the bundle');
          const t = bundle.triage;
          const errs = e.filter((x) => x.level === 'error');
          const rate = t.lastSampleRateHz;
          const rateTrue = liveHz !== null && Number.isFinite(rate) && Math.abs(rate - liveHz) <= 0.2 * liveHz;
          trace.triage = { headline: t.headline, flags: t.flags, rate, liveHz, errors: errs.map((x) => `${x.cat}/${x.tag} ${x.msg}`) };
          p.expect(t.everConnected && t.everResponded && t.flags.length === 0 && errs.length === 0 && t.headline === 'No errors recorded this session.',
            `triage healthy: "${t.headline}"`,
            `triage: ${JSON.stringify({ headline: t.headline, flags: t.flags, errors: errs.map((x) => `${x.cat}/${x.tag} ${String(x.msg ?? '').slice(0, 100)}`) })}`);
          if (p.failed) return;
          if (Math.abs(rate - 100) <= 10) {
            p.ok(`last sample rate ${rate} Hz (${f2(liveHz)} Hz counted live)`);
            return;
          }
          if (!rateTrue) {
            p.bad(`the triage's last sample rate ${rate} Hz is not what the page received (${f2(liveHz)} Hz counted live)`);
            return;
          }
          const rtts = e.filter((x) => x.cat === 'proto' && x.tag === 'rtt' && Number.isFinite(x.data?.durMs)).map((x) => x.data.durMs).sort((a, b) => a - b);
          const rtt = rtts.length ? `; the requests' logged round trips have a median of ${rtts[Math.floor(rtts.length / 2)]} ms` : '';
          const held = ['device', 'worker counters', 'clicks run-test/estop', `protocol ${proto.map(([k, n]) => `${k} x${n}`).join(', ')}`, 'serialTail with READ_SAMPLE replies', 'no CSV data', 'no token', `triage "${t.headline}"`];
          book.benchLimit('HIL-DIAG-07',
            `the bundle holds this session (${held.join('; ')}) and its triage is true to it: connected, responded, no flags, no errors, ` +
              `last rate ${rate} Hz against ${f2(liveHz)} Hz counted live. Not ~100 Hz because of the bench link: the 10 ms sample poll ` +
              '(MSG_SAMPLE_PERIOD_MS) keeps one request in flight, and through this bench\'s WebSocket bridge (tools/hw-ws-bridge.mjs, node serialport) ' +
              `and FTDI each READ_SAMPLE comes back in ~${(1000 / liveHz).toFixed(0)} ms${rtt}`);
        });

        // ── HIL-DIAG-08: typed names never appear in a report ──
        await judge(book, 'HIL-DIAG-08', async (p) => {
          if (!bundle) throw new Error('no bundle was downloaded (HIL-DIAG-06)');
          const where = (s) => bundle.log.entries.filter((x) => JSON.stringify(x).includes(s));
          const brief = (x) => `${x.cat}/${x.tag} ${JSON.stringify(x.data ?? x.msg).slice(0, 100)}`;
          const a = where(SECRET_SAMPLE);
          const b = where(SECRET_DESC);
          const viaToast = [...a, ...b].filter((x) => x.cat === 'store' && x.tag === 'toast');
          const viaSelect = [...a, ...b].filter((x) => x.cat === 'ui');
          trace.diag08 = { sample: a.map(brief), desc: b.map(brief) };
          p.expect(!bundleText.includes(SECRET_SAMPLE), `the sample name "${SECRET_SAMPLE}" is absent`,
            `the sample name "${SECRET_SAMPLE}" is in the bundle ${a.length} time(s): ${[...new Set(a.map((x) => `${x.cat}/${x.tag}`))].join(', ')}, e.g. ${a[0] ? brief(a[0]) : ''}` +
              `${viaSelect.length ? ' (BUG-44: actions.ts:40 logs a select\'s option text, and the runner\'s options read "<name> — …")' : ''}` +
              `${viaToast.some((x) => JSON.stringify(x).includes(SECRET_SAMPLE)) ? ' (and the save toast \'Sample profile "<name>" saved.\' is logged as store/toast, useStore.ts:872-876)' : ''}`);
          p.expect(!bundleText.includes(SECRET_DESC), `the motion description "${SECRET_DESC}" is absent`,
            `the motion description "${SECRET_DESC}" is in the bundle ${b.length} time(s), e.g. ${b[0] ? brief(b[0]) : ''} (BUG-44: the runner's motion options read "<name> — <description>")`);
          p.expect((preview?.disclosures ?? []).some((x) => x.startsWith('Data folder name') && x.includes(OPFS_DIR)), 'the data folder name is disclosed', `disclosures: ${JSON.stringify(preview?.disclosures)}`);
        });

        // ── HIL-SET-04: storage failures are shown, not lost ──
        await judge(book, 'HIL-SET-04', async (p) => {
          try {
            await selectRun('HIL-LIN');
            const before = await machinePos();
            await breakWrites(page);
            const t0 = await pageNow(page);
            await H.startRun(page);
            await until(page, 'the failed start settles', async () => (await runnerText(page)).includes(INJECTED_STORAGE_ERROR), { timeoutMs: 8000 }).catch(() => null);
            await sleepPage(page, 2000);
            const text = await runnerText(page);
            const log = (await H.appLogEntries(page)).filter((x) => x.t >= t0);
            const touched = log.filter((x) => x.cat === 'proto' && (x.tag === 'test-program' || x.tag === 'test-started' || (x.tag === 'op-start' && /runTest|setMotionEnabled|writeSampleProfile/.test(String(x.msg)))));
            const after = await machinePos();
            const st = await storeView(page);
            p.expect(text.includes(INJECTED_STORAGE_ERROR), 'Run test with a failing folder shows the storage error', `Run test with a failing folder: runner reads "${text.slice(0, 160)}"`);
            p.expect(touched.length === 0 && !st.machineState?.testRunning && Math.abs((after ?? 0) - (before ?? 0)) < 0.01,
              `and does not start the machine (no motion/test ops; encoder ${f3(before)} -> ${f3(after)} mm)`,
              `the machine was touched: ${JSON.stringify(touched.map((x) => `${x.tag} ${x.msg ?? ''}`))}, testRunning ${st.machineState?.testRunning}, encoder ${f3(before)} -> ${f3(after)} mm`);
          } finally {
            await restoreWrites(page);
          }
          if (runA) try {
            await navTo(page, 'runs');
            await clearToasts(page);
            await breakWrites(page);
            const t0 = await pageNow(page);
            const row = runRow(page, runA.name);
            await press(row.getByRole('button', { name: /Download data/ }), { timeout: DEVICE_WAIT_MS });
            const toast = await until(page, 'download failure toast', async () =>
              (await toastsSince(page, t0)).find((x) => x.type === 'ERROR' && x.msg.startsWith(`Download of ${runA.name} failed:`)), { timeoutMs: 60_000 }).catch(() => null);
            await sleepPage(page, 1000);
            const badge = (await row.locator('.badge').first().textContent())?.trim();
            const button = row.getByRole('button', { name: /Download data/ });
            const stays = (await button.count()) > 0 && (await button.isEnabled());
            p.expect(toast && toast.msg === `Download of ${runA.name} failed: ${INJECTED_STORAGE_ERROR}`, `Download shows "${toast?.msg}"`, `Download with a failing folder: toast ${JSON.stringify(toast)}`);
            p.expect(badge === 'completed' && stays, 'the row stays downloadable (completed, Download data enabled)', `after the failed download the row reads ${badge}, Download data ${stays ? 'enabled' : 'missing or disabled'}`);
          } finally {
            await restoreWrites(page);
          }
          if (runA) {
            await download(runA.name);
            p.ok('the same row then downloaded once the folder worked');
          }
          try {
            await navTo(page, 'profiles');
            await fieldIn(page, 'Sample name').fill('HIL-SAVEFAIL');
            await breakWrites(page);
            const t0 = await pageNow(page);
            await press(saveSampleBtn(page));
            await sleepPage(page, 1500);
            const toasts = (await toastsSince(page, t0)).filter((x) => x.type === 'ERROR');
            const msg = await profilesMsg(page);
            const wantMsg = `Not saved: ${INJECTED_STORAGE_ERROR}.`;
            const wantToast = `The sample profile was not saved: ${INJECTED_STORAGE_ERROR}.`;
            p.expect(msg.text === wantMsg && msg.tone === 'error' && toasts.some((x) => x.msg === wantToast),
              `a failed sample save: "${msg.text}" and the ERROR toast "${wantToast}"`,
              `a failed sample save: message "${msg.text}" (${msg.tone}), ERROR toasts ${JSON.stringify(toasts.map((x) => x.msg))}`);
          } finally {
            await restoreWrites(page);
          }
          await clearUnsaved(page);
          try {
            await remount(page, 'create');
            await fieldIn(page, 'Name').fill('HIL-MSAVEFAIL');
            await breakWrites(page);
            const t0 = await pageNow(page);
            dialogs.clearPlan();
            const d0 = dialogs.count;
            await press(saveMotionBtn(page));
            await sleepPage(page, 1500);
            const toasts = (await toastsSince(page, t0)).filter((x) => x.type === 'ERROR');
            const msg = await createMsg(page);
            const wantMsg = `Not saved: ${INJECTED_STORAGE_ERROR}`;
            const wantToast = `The motion profile was not saved: ${INJECTED_STORAGE_ERROR}`;
            p.expect(msg.text === wantMsg && msg.tone === 'error' && toasts.some((x) => x.msg === wantToast) && dialogs.since(d0).length === 0,
              `a failed motion save: "${msg.text}" and the ERROR toast "${wantToast}"`,
              `a failed motion save: message "${msg.text}" (${msg.tone}), ERROR toasts ${JSON.stringify(toasts.map((x) => x.msg))}, dialogs ${JSON.stringify(dialogs.since(d0).map((x) => x.message))}`);
          } finally {
            await restoreWrites(page);
          }
          await clearUnsaved(page);
          // What the failed writes left in the folder (getFileHandle creates the file before createWritable throws).
          const left = [];
          for (const f of ['sampleProfiles/HIL-SAVEFAIL.json', 'motionProfiles/HIL-MSAVEFAIL.json']) if ((await opfsRead(page, f)) === '') left.push(f);
          for (const [n, j] of Object.entries(await opfsJsonAll(page, 'testRuns'))) {
            if (j === null && (await opfsRead(page, `testRuns/${n}`)) === '') left.push(`testRuns/${n}`);
          }
          if (left.length) p.ok(`observed: the failed writes left 0-byte ${left.join(', ')} behind (the app then skips them as corrupt JSON)`);
          await opfsRemove(page, 'sampleProfiles/HIL-SAVEFAIL.json');
          await opfsRemove(page, 'motionProfiles/HIL-MSAVEFAIL.json');
          // Without a run on the machine the Download half was not checked: blocked, unless a checked part failed.
          if (!runA && !p.failed) {
            book.blocked('HIL-SET-04', stallBlocked(stalled, `${expectedOf('HIL-SET-04')} [held without the Download half: Run test with a failing folder and both profile saves]`));
          }
        });

        // ── HIL-DIAG-05 (after those storage failures): what the review now discloses ──
        try {
          await navTo(page, 'about');
          await page.getByTestId('report-summary').fill('after a storage failure');
          await press(page.getByTestId('report-review'));
          await page.getByTestId('report-preview').waitFor({ timeout: DEVICE_WAIT_MS });
          const disclosures = await page.getByTestId('report-disclosures').locator('li').allTextContents();
          const folders = disclosures.find((x) => x.startsWith('Data folder name')) ?? '';
          trace.disclosuresAfterFailure = disclosures;
          p05.expect(folders === `Data folder name: ${OPFS_DIR}`, 'after a storage failure the disclosures still name only the data folder',
            `BUG-63: after a storage failure the review discloses "${folders}": report.ts:99-106 lists the data.name of every fs log entry, ` +
              "and DataStore.run (DataStore.ts:100-102) logs a failed operation's exception name under that key, so 'QuotaExceededError' is shown as a data folder name");
          await press(page.getByTestId('report-cancel'));
        } catch (err) {
          p05.bad(`the second review stopped: ${errText(err)}`);
        }
        p05.record(book, 'HIL-DIAG-05');

        /** A run as the viewer computes it (TestRunViewer.tsx, with the app's own domain functions). */
        const viewerMath = (name) => page.evaluate(async (testName) => {
          const { dataStore } = await import('/src/storage/DataStore.ts');
          const d = await import('/src/domain/index.ts');
          const run = await dataStore.getTestRun(testName);
          const csv = await dataStore.readTestCsv(testName);
          const pts = d.parseTestCSV(csv ?? '');
          const times = pts.map((x) => x.timeS);
          const initial = pts[0]?.positionMm ?? pts[0]?.setpointMm ?? 0;
          const { useStore } = await import('/src/store/useStore.ts');
          const machine = useStore.getState().bootConfig ?? useStore.getState().config;
          const accelMmPerS2 = machine?.['Acceleration Max (mm/s^2)'];
          const encoderStepsPerMM = machine?.['Encoder (step/mm)'];
          const setOffAt = encoderStepsPerMM > 0 ? d.setOffFromRecord(pts, encoderStepsPerMM) : undefined;
          const model = run?.gcode?.length && pts.length
            ? d.generateExpectedMotion(run.gcode, initial, { accelMmPerS2, setOffAt })
            : null;
          const expected = model ? d.interpolateExpected(model, times) : null;
          const ss = run?.sampleProfile && pts.length ? d.computeStressStrain(pts, run.sampleProfile, run.gaugeLengthMm ?? 1) : null;
          return {
            gauge: run?.gaugeLengthMm ?? null,
            sample: run?.sampleProfile ?? null,
            gcode: run?.gcode ?? [],
            n: pts.length,
            first: pts[0] ?? null,
            maxStrain: ss?.maxStrain ?? null,
            dataMaxStrain: ss?.data?.length ? Math.max(...ss.data.map((q) => q.x)) : null,
            times,
            actual: pts.map((x) => x.positionMm),
            setpoint: pts.map((x) => x.setpointMm),
            expected,
            breakpoints: model,
          };
        }, name);

        // ── HIL-VIEW-03: Max Strain uses the gauge length ──
        if (!needRuns('HIL-VIEW-03')) await judge(book, 'HIL-VIEW-03', async (p) => {
          if (bench.length) p.ok(bench.join('; '));
          const r = await viewerMath(runA.name);
          await installCanvasCapture(page);
          await navTo(page, `view/${runA.name}`);
          await page.getByTestId('chart-stress-strain').waitFor({ timeout: DEVICE_WAIT_MS });
          await sleepPage(page, 800);
          const drawn = (await canvasTexts(page)).includes('Max Strain');
          const want = (r.sample.maxDisplacement / r.gauge) * 100;
          const ok = Number.isFinite(r.maxStrain) && Math.abs(r.maxStrain - want) <= 0.005 * want;
          // The viewer's axes fit the data (HIL-VIEW-01): the line is drawn
          // when the run's strain reaches it, and left out when it is above
          // the data. Where it is reached it must be drawn.
          const reached = Number.isFinite(r.dataMaxStrain) && Number.isFinite(r.maxStrain) && r.dataMaxStrain >= r.maxStrain;
          const drawnOk = reached ? drawn : true;
          const where = reached
            ? `the data reach it (max ${f2(r.dataMaxStrain)} %)${drawn ? ', drawn' : ', NOT drawn'}`
            : `above the data (max ${f2(r.dataMaxStrain)} %), so ${drawn ? 'drawn anyway' : 'not drawn, as the fitted axis intends'}`;
          p.expect(r.gauge > 1, `gauge length ${f3(r.gauge)} mm recorded`, `gauge length ${r.gauge}`);
          p.expect(ok && drawnOk, `Max Strain ${f2(r.maxStrain)} % = D/G = ${r.sample.maxDisplacement}/${f3(r.gauge)} x 100 (${where})`,
            `${ok ? '' : 'BUG-45: '}Max Strain is ${r.maxStrain === null ? 'missing' : `${f2(r.maxStrain)} %`} (${where}), expected D/G x 100 = ` +
              `${r.sample.maxDisplacement}/${f3(r.gauge)} x 100 = ${f2(want)} %` +
              (ok ? '' : `: analysis.ts divides by something other than the gauge length (first sample at ${f3(r.first?.positionMm)} mm in the sample frame)`));
        });

        // ── HIL-VIEW-04: the Expected (G-code) overlay ──
        if (!needRuns('HIL-VIEW-04')) await judge(book, 'HIL-VIEW-04', async (p) => {
          if (bench.length) p.ok(bench.join('; '));
          const maxAbs = (a, b) => a.reduce((m, x, i) => (Number.isFinite(x) && Number.isFinite(b[i]) ? Math.max(m, Math.abs(x - b[i])) : m), 0);
          const range = (a) => Math.max(...a.filter(Number.isFinite)) - Math.min(...a.filter(Number.isFinite));
          const A = await viewerMath(runA.name);
          if (!A.expected) throw new Error(`no Expected curve for the linear run ${runA.name}`);
          const track = maxAbs(A.setpoint, A.actual);
          const expAct = maxAbs(A.expected, A.actual);
          const vMax = Math.max(...A.gcode.map((l) => Number((l.match(/^G1\s.*F([\d.]+)/) ?? [])[1])).filter(Number.isFinite));
          // A constant-velocity model may miss each acceleration corner by v^2/2a; nothing else excuses a gap beyond the servo's own.
          const tol = track + (vMax * vMax) / (2 * aMax);
          // How far ahead of the commanded trajectory the Expected line is at the middle of each ramp
          // of the program (the model's own breakpoints), from the recorded setpoint's crossing there.
          const leads = [];
          const bp = A.breakpoints ?? { time: [], position: [] };
          let cursor = 1;
          for (let k = 0; k + 1 < bp.time.length; k++) {
            const [p0, p1] = [bp.position[k], bp.position[k + 1]];
            if (Math.abs(p1 - p0) < 0.5) continue;
            const mid = (p0 + p1) / 2;
            const te = (bp.time[k] + bp.time[k + 1]) / 2;
            const up = p1 > p0;
            let n = cursor;
            while (n < A.setpoint.length && !(up ? A.setpoint[n - 1] < mid && A.setpoint[n] >= mid : A.setpoint[n - 1] > mid && A.setpoint[n] <= mid)) n += 1;
            if (n >= A.setpoint.length) break;
            leads.push(Math.round((A.times[n] - te) * 1000));
            cursor = n + 1;
          }
          trace.view04A = { track, expAct, tol, vMax, aMax, leads };
          const every = (arr, k = 5) => (arr ?? []).filter((_, i) => i % k === 0).map((x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : x));
          const B = await viewerMath(runB.name);
          saveArtifact('HIL-UI-WORKFLOWS-2-view04', {
            A: { name: runA.name, gcode: A.gcode, t: every(A.times), actual: every(A.actual), setpoint: every(A.setpoint), expected: every(A.expected) },
            B: { name: runB.name, gcode: B.gcode, t: every(B.times), actual: every(B.actual), setpoint: every(B.setpoint), expected: every(B.expected) },
          });
          p.expect(expAct <= tol,
            `linear+dwell ${runA.name}: Expected within ${f3(expAct)} mm of Actual (servo tracking ${f3(track)} mm + v²/2a ${f3(tol - track)} mm)`,
            `linear+dwell ${runA.name} (3 x to 4 mm/dwell/back to 0 at ${vMax} mm/s): Expected is up to ${f3(expAct)} mm from Actual, against ` +
              `${f3(tol)} mm (servo tracking ${f3(track)} mm + v²/2a = ${f3(tol - track)} mm); it runs ahead of the commanded trajectory by ` +
              `${leads.join(', ')} ms at successive ramps: generateExpectedMotion (analysis.ts:25-111) models neither the acceleration ramps nor ` +
              "the firmware's arrival before the next move, so the lead grows with every move (BUG-58's triage called this linear drift by design)");
          // The waveform: the approach to 1 mm, then a cosine from rest there rising 2A = 4 mm, 3 whole cycles.
          await navTo(page, `view/${runB.name}`);
          await page.getByTestId('chart-position').getByText('Expected (G-code)').first().waitFor({ timeout: 5000 }).catch(() => null);
          const legend = (await page.getByTestId('chart-position').innerText()).replace(/\s+/g, ' ');
          if (!B.expected) {
            p.bad(`waveform ${runB.name}: no Expected curve at all (gcode ${JSON.stringify(B.gcode.filter((l) => /^G/.test(l)))})`);
            return;
          }
          const A2 = 2;
          // The wave's rest point: where Expected first reaches the G1 approach's target.
          const approach = Number(B.gcode.find((l) => /^G1 X/.test(l))?.match(/X(-?[\d.]+)/)?.[1]);
          const restIdx = B.breakpoints.position.findIndex((x) => Math.abs(x - approach) < 1e-3);
          const startAt = restIdx >= 0 ? B.breakpoints.position[restIdx] : NaN;
          const waveFrom = restIdx >= 0 ? B.breakpoints.time[restIdx] : 0;
          const inWave = B.times.map((t) => t >= waveFrom);
          const expWave = B.expected.filter((_, i) => inWave[i]);
          const actWave = B.actual.filter((_, i) => inWave[i]);
          const peaks = (arr) => {
            let n = 0;
            for (let i = 1; i + 1 < arr.length; i++) if (arr[i] >= arr[i - 1] && arr[i] > arr[i + 1] && arr[i] > Math.min(...arr) + 1.5 * A2) n += 1;
            return n;
          };
          const shape = {
            restAt: startAt,
            expMin: Math.min(...expWave),
            expMax: Math.max(...expWave),
            expPeaks: peaks(expWave),
            actRange: range(actWave),
            expEnd: expWave[expWave.length - 1],
            drawn: /Expected/.test(legend),
          };
          trace.view04B = { ...shape, gcode: B.gcode.filter((l) => /^G/.test(l)) };
          p.expect(Math.abs(shape.restAt - 1) <= 0.01 && Math.abs(shape.expMin - shape.restAt) <= 0.02 && Math.abs(shape.expMax - (shape.restAt + 2 * A2)) <= 0.05
            && shape.expPeaks === 3 && Math.abs(shape.expEnd - shape.restAt) <= 0.05 && Math.abs(shape.actRange - 2 * A2) <= 0.1 * 2 * A2 && shape.drawn,
            `waveform ${runB.name}: Expected draws the wave from rest at ${f3(shape.restAt)} mm up 2A to ${f3(shape.expMax)} mm, ${shape.expPeaks} whole cycles back to ${f3(shape.expEnd)} mm ` +
              `(Actual swings ${f3(shape.actRange)} mm), drawn as 'Expected (G-code)'`,
            `waveform ${runB.name} (to 1 mm, then G123 A2 F0.5 C3): Expected ${JSON.stringify(shape)} — want rest 1 mm, min 1, max 5, 3 peaks, end 1, Actual range ~4 mm, drawn`);
        });

        // ── HIL-HIST-04: Export CSV with the data file gone ──
        if (!needRuns('HIL-HIST-04')) await judge(book, 'HIL-HIST-04', async (p) => {
          await navTo(page, 'runs');
          await clearToasts(page);
          const n0 = downloads.count;
          await press(runRow(page, runB.name).getByRole('button', { name: 'Export CSV' }));
          await until(page, 'export download', async () => downloads.count > n0, { timeoutMs: 5000 }).catch(() => null);
          const control = downloads.since(n0)[0];
          p.expect(control?.name === `${runB.name}_export.csv`, `control: Export of ${runB.name} downloads ${control?.name}`, `control: Export of ${runB.name} gave ${JSON.stringify(control?.name)}`);
          p.expect(await opfsRemove(page, `testRuns/${runA.name}.csv`), `testRuns/${runA.name}.csv deleted`, 'the CSV was not there to delete');
          const n1 = downloads.count;
          const t0 = await pageNow(page);
          await press(runRow(page, runA.name).getByRole('button', { name: 'Export CSV' }));
          await sleepPage(page, 3000);
          const told = (await toastsSince(page, t0)).filter((x) => x.type === 'ERROR' || x.type === 'WARN');
          const offered = await runRow(page, runA.name).getByRole('button', { name: /Download data/ }).count();
          p.expect(told.length > 0 || offered > 0, `told: ${told[0]?.msg ?? 'offered Download data'}`,
            `BUG-62: Export CSV of ${runA.name} with its CSV gone did nothing: no download (${downloads.count - n1}), no toast, no message, no Download data offered ` +
              '(Runs.tsx:81 exports only `if (run && csv)`)');
        });

        // ── HIL-HIST-07: a lost or corrupt index loses no runs ──
        await judge(book, 'HIL-HIST-07', async (p) => {
          if (!runA || !runB) {
            // No runs were made (the stalling axis): two run records as the app writes them stand in; the index is what is judged.
            for (const name of ['000801', '000802']) await opfsWrite(page, `testRuns/${name}.json`, JSON.stringify(runRecord(name)));
            p.ok('two run records written as the app writes them (no run could be made on the stalling axis)');
          }
          const runs = Object.entries(await opfsJsonAll(page, 'testRuns')).filter(([n, j]) => n !== 'index.json' && j?.id && j?.testName);
          const want = runs.map(([, j]) => j.testName).sort();
          const shown = async () => (await page.locator('tbody tr td:first-child').allTextContents()).map((s) => s.trim()).sort();
          p.expect(await opfsRemove(page, 'testRuns/index.json'), 'index.json deleted', 'no index.json to delete');
          await remount(page, 'runs');
          await page.locator('tbody tr').first().waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => null);
          let rows = await shown();
          p.expect(JSON.stringify(rows) === JSON.stringify(want), `index deleted: all ${want.length} runs listed (${want.join(', ')})`,
            `index deleted: History lists ${JSON.stringify(rows)}, the folder holds ${JSON.stringify(want)}`);
          await opfsWrite(page, 'testRuns/index.json', '{"rows": [ garbage');
          await press(panelTitled(page, 'History').getByRole('button', { name: 'Refresh' }));
          await sleepPage(page, 800);
          rows = await shown();
          p.expect(JSON.stringify(rows) === JSON.stringify(want), `index garbage: all ${want.length} runs listed`, `index garbage: History lists ${JSON.stringify(rows)}`);
          await navTo(page, 'settings');
          await press(page.getByRole('button', { name: 'Rescan folder' }));
          const msg = await until(page, 'rescan', async () =>
            (await page.getByText(/^Rescanned folder: \d+ test run\(s\) found\.$/).allTextContents())[0], { timeoutMs: 8000 });
          p.expect(msg === `Rescanned folder: ${want.length} test run(s) found.`, `"${msg}"`, `Rescan said "${msg}" for ${want.length} run files`);
        });
        await clearUnsaved(page);

        // ── HIL-DIAG-09: the previous session after a reload ──
        await judge(book, 'HIL-DIAG-09', async (p) => {
          await navTo(page, 'about');
          await clearUnsaved(page);
          await sleepPage(page, 6000); // the log is persisted every 5 s
          await page.reload();
          await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
          await navTo(page, 'about');
          await page.getByTestId('report-summary').fill('after a reload');
          await press(page.getByTestId('report-review'));
          const box = page.getByTestId('report-preview');
          await box.waitFor({ timeout: DEVICE_WAIT_MS });
          const included = await box.locator('ul').first().locator('li').allTextContents();
          const prev = included.find((x) => x.startsWith("The previous session's log"));
          p.expect(/^The previous session's log \(\d+ entries, ended unexpectedly\)$/.test(prev ?? '') && Number(prev.match(/\((\d+)/)[1]) > 0,
            `"${prev}"`, `after a reload, Included: ${JSON.stringify(included)}`);
          await press(page.getByTestId('report-cancel'));
        });

        // ── HIL-SET-03: show, change and rescan the data folder ──
        await judge(book, 'HIL-SET-03', async (p) => {
          const ALT = `${OPFS_DIR}-alt`;
          await page.evaluate(async (alt) => {
            const root = await navigator.storage.getDirectory();
            try {
              await root.removeEntry(alt, { recursive: true });
            } catch {
              /* not there */
            }
          }, ALT);
          await opfsWrite(page, 'sampleProfiles/ALT-ONLY.json', JSON.stringify(sampleEntry('ALT-ONLY', { maxForce: 11 })), ALT);
          const runJson = (runB && JSON.parse((await opfsRead(page, `testRuns/${runB.name}.json`)) ?? 'null')) || runRecord('000900');
          await opfsWrite(page, 'testRuns/000900.json', JSON.stringify({ ...runJson, id: 'alt-run', testName: '000900' }), ALT);
          await remount(page, 'settings');
          const panel = panelTitled(page, 'Data folder');
          const text0 = (await panel.innerText()).replace(/\s+/g, ' ');
          p.expect(text0.includes(`Current: ${OPFS_DIR}`) && (await panel.getByRole('button', { name: 'Change data folder' }).count()) === 1,
            `shows "Current: ${OPFS_DIR}" and 'Change data folder'`, `the panel reads "${text0}"`);
          await page.evaluate(() => {
            window.__uiwPicker ??= window.showDirectoryPicker;
            window.showDirectoryPicker = async () => {
              throw new DOMException('The user aborted a request.', 'AbortError');
            };
          });
          await press(panel.getByRole('button', { name: 'Change data folder' }));
          await sleepPage(page, 600);
          const text1 = (await panel.innerText()).replace(/\s+/g, ' ');
          p.expect(text1 === text0, 'a cancelled picker shows nothing', `after a cancelled picker the panel reads "${text1}"`);
          await page.evaluate((alt) => {
            window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(alt, { create: true });
          }, ALT);
          await press(panel.getByRole('button', { name: 'Change data folder' }));
          await page.getByText('Data folder set.').waitFor({ timeout: DEVICE_WAIT_MS });
          p.expect((await panel.innerText()).includes(`Current: ${ALT}`), `'Data folder set.', now "Current: ${ALT}"`, `after the change: "${(await panel.innerText()).replace(/\s+/g, ' ')}"`);
          await clearUnsaved(page);
          await navTo(page, 'profiles');
          const samplesCell = panelTitled(page, 'Saved sample profiles').locator('tbody tr td:first-child');
          await samplesCell.first().waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => null);
          const samples = await samplesCell.allTextContents();
          p.expect(JSON.stringify(samples) === JSON.stringify(['ALT-ONLY']), 'Profiles follows the new folder', `Profiles lists ${JSON.stringify(samples)}`);
          await navTo(page, 'runs');
          await page.locator('tbody tr').first().waitFor({ timeout: DEVICE_WAIT_MS }).catch(() => null);
          const runs = await page.locator('tbody tr td:first-child').allTextContents();
          p.expect(JSON.stringify(runs) === JSON.stringify(['000900']), 'History follows the new folder', `History lists ${JSON.stringify(runs)}`);
          await navTo(page, 'settings');
          await press(page.getByRole('button', { name: 'Rescan folder' }));
          const msg = await until(page, 'rescan', async () => (await page.getByText(/^Rescanned folder:/).allTextContents())[0], { timeoutMs: 8000 });
          p.expect(msg === 'Rescanned folder: 1 test run(s) found.', `"${msg}"`, `Rescan said "${msg}"`);
        });
      } catch (err) {
        fatal = errText(err);
        console.log(`    ! stopped: ${fatal}`);
        if (err instanceof BenchStallError) fatalStall = err;
        else if (!book.has('HIL-DIAG-05') && p05.failed) p05.record(book, 'HIL-DIAG-05');
      } finally {
        await restoreWrites(page);
        await motionOff(page);
        // Every behaviour here rides on the two runs: an axis that will not make them blocks what is left.
        if (fatalStall) for (const id of IDS_2) if (!book.has(id)) book.blocked(id, stallBlocked(fatalStall, expectedOf(id)));
        book.finish(fatal);
        saveArtifact('HIL-UI-WORKFLOWS-2-trace', { ...trace, dialogs: dialogs.seen, githubCalls, errors, downloads: downloads.seen.map((d) => d.name) });
        await browser.close();
      }
      v.settle();
    },
  };

  // ──────────────────────────── HIL-UI-WORKFLOWS-3 ────────────────────────────
  const IDS_3 = ['HIL-ABOUT-01', 'HIL-ABOUT-02', 'HIL-SET-07'];

  const s3 = {
    id: 'HIL-UI-WORKFLOWS-3',
    name: 'About (version, docs links); the app built and hosted as a release: the release picker, and an update published while connected',
    async run() {
      const v = H.verdicts('HIL-UI-WORKFLOWS-3');
      const book = makeBook(v, IDS_3);
      let fatal = '';
      const p01 = parts();
      let srv = null;
      let relBrowser = null;
      let page2 = null;
      const trace = {};
      try {
        // ── HIL-ABOUT-01 (dev server half) and HIL-ABOUT-02 ──
        const { browser, page } = await newSilPage();
        try {
          await navTo(page, 'about');
          const shown = ((await page.getByTestId('app-version').textContent()) ?? '').trim();
          const m = shown.match(/^(\S+)(?: \(([0-9a-f]{7,40})(-dirty)?\))?$/);
          let commit = false;
          try {
            commit = m?.[2] ? execFileSync('git', ['cat-file', '-t', m[2]], { cwd: CONTROL, encoding: 'utf8' }).trim() === 'commit' : false;
          } catch {
            commit = false;
          }
          p01.expect(m && m[1] === PKG_VERSION && commit, `dev server: "${shown}" (package.json ${PKG_VERSION}; ${m?.[2]} is a commit)`,
            `dev server shows "${shown}"; package.json says ${PKG_VERSION}`);
          p01.expect(await page.getByText('Development build — not a published release.').isVisible(), "dev server: 'Development build — not a published release.'",
            'the dev server does not say it is a development build');

          await judge(book, 'HIL-ABOUT-02', async (p) => {
            const links = await page.evaluate(() => {
              const pick = (a) => ({ text: a.textContent.trim(), href: a.href, target: a.target, rel: a.rel });
              const docs = [...document.querySelectorAll('[data-testid="docs-links"] a')].map(pick);
              const all = [...document.querySelectorAll('main a')].map(pick);
              return { docs, guide: all.find((a) => a.text === 'user guide'), source: all.find((a) => a.text === 'Source on GitHub') };
            });
            // The behaviour's five guides; main lists 'Theory of operation' after them (docsLinks.ts:12-19), checked the same way.
            const want = ['Getting started', 'Connecting', 'Running a test', 'Settings & data', 'Troubleshooting'];
            const titles = links.docs.map((l) => l.text);
            p.expect(want.every((w) => titles.includes(w)), `the guides are listed: ${titles.join(', ')}`, `guides: ${JSON.stringify(titles)} (want at least ${JSON.stringify(want)})`);
            const every = [...links.docs, links.guide, links.source].filter(Boolean);
            p.expect(every.length === links.docs.length + 2 && every.every((l) => l.target === '_blank'), `all ${every.length} open in a new tab`, `targets: ${JSON.stringify(every.map((l) => [l.text, l.target]))}`);
            p.expect([...links.docs, links.guide].every((l) => l?.href?.startsWith('https://rileymccarthy.github.io/MaD/')), 'docs at https://rileymccarthy.github.io/MaD/<path>',
              `hrefs: ${JSON.stringify([...links.docs, links.guide].map((l) => l?.href))}`);
            const status = [];
            let reachable = true;
            for (const l of every) {
              try {
                const res = await fetch(l.href, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
                status.push([l.href.replace('https://', ''), res.status]);
              } catch (err) {
                status.push([l.href.replace('https://', ''), errText(err)]);
                reachable = false;
              }
            }
            trace.docs = status;
            if (!reachable && status.every(([, s]) => typeof s !== 'number')) {
              book.blocked('HIL-ABOUT-02', `the network is down from this host (${status[0][1]}); someone must run it with internet access — expected: each of the ${every.length} links returns HTTP 200`);
              return;
            }
            p.expect(status.every(([, s]) => s === 200), `all 200 (${status.map(([u]) => u.replace('rileymccarthy.github.io/MaD/', '')).join(', ')})`,
              `statuses: ${JSON.stringify(status)}`);
          });
        } finally {
          await browser.close();
        }

        // ── The app as a release: built with a /app/v<version>/ base, hosted with versions.json ──
        const built = buildVersionedBundle(PKG_VERSION);
        say(`release bundle: ${built.note}`);
        const versions = {
          latest: PKG_VERSION,
          versions: [
            { version: PKG_VERSION, publishedAt: '2026-11-06T00:00:00Z' },
            { version: '0.4.2', publishedAt: '2026-10-28T00:00:00Z' },
          ],
        };
        srv = await serveVersioned(built.dir, PKG_VERSION, versions);
        const release = `${srv.origin}${built.base}`;
        relBrowser = await chromium.launch({ channel: 'chrome', headless: true });
        const context = await relBrowser.newContext();
        // The control port only: this page never flashes, so it is never granted J1.
        await context.addInitScript(installFakeSerial, fakeSerialArg());
        await context.addInitScript(installOpfsDataDir, OPFS_DIR);
        page2 = await context.newPage();
        await page2.goto(`${release}#/about`);
        await page2.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });

        // ── HIL-ABOUT-01 (release half) ──
        try {
          const shown = ((await page2.getByTestId('app-version').textContent()) ?? '').trim();
          p01.expect(shown.startsWith(`${PKG_VERSION} (`), `release build: "${shown}"`, `release build shows "${shown}"`);
          const picker = page2.getByTestId('version-picker');
          await picker.waitFor({ timeout: DEVICE_WAIT_MS });
          const label = ((await page2.locator('label.field', { has: picker }).textContent()) ?? '').replace(/\s+/g, ' ');
          const opts = await optionTexts(picker);
          p01.expect(label.startsWith('Open another release') && (await picker.inputValue()) === PKG_VERSION && opts.length === 2 && opts[0].startsWith(`${PKG_VERSION} (latest)`),
            `release build with 2 hosted versions: 'Open another release' ${JSON.stringify(opts)}`, `picker: label "${label}", options ${JSON.stringify(opts)}`);
          p01.expect((await page2.getByText('Development build').count()) === 0, 'and no development-build note', 'the release build says it is a development build');
        } catch (err) {
          p01.bad(`release half stopped: ${errText(err)}`);
        }
        p01.record(book, 'HIL-ABOUT-01');

        // ── HIL-SET-07: an update published while connected waits for disconnect ──
        await judge(book, 'HIL-SET-07', async (p) => {
          await page2.evaluate(() => navigator.serviceWorker.ready.then(() => true));
          await page2.reload();
          await page2.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
          const controlled = await page2.evaluate(() => Boolean(navigator.serviceWorker.controller));
          p.expect(controlled, 'the release runs under its service worker', 'the page is not controlled by the service worker after a reload');
          await page2.evaluate(() => {
            location.hash = '#/connect';
          });
          await press(page2.getByTestId('connect-device'));
          await page2.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
          await awaitResponding(page2);
          p.ok('connected to the machine');
          // A new release is published; the open page finds it (as on any navigation or periodic check).
          srv.publish();
          await page2.evaluate(async () => {
            const r = await navigator.serviceWorker.getRegistration();
            await r?.update();
          });
          const apply = page2.getByTestId('apply-update');
          await apply.waitFor({ timeout: 30_000 });
          p.expect((await apply.innerText()).trim() === 'Update ready', "the status bar shows 'Update ready'", `the status bar shows "${await apply.innerText()}"`);
          await page2.evaluate(() => {
            window.__uiwSamePage = true;
          });
          await press(apply);
          await page2.waitForTimeout(2500);
          const notes = await page2.evaluate(() =>
            [...document.querySelectorAll('.toast')].map((t) => ({ cls: t.className, text: t.textContent.trim() })));
          const same = await page2.evaluate(() => window.__uiwSamePage === true).catch(() => false);
          const warn = notes.find((n) => /WARN/.test(n.cls) && n.text === 'Disconnect the device before updating.');
          p.expect(warn && same && (await page2.locator('.dot.connected').count()) === 1,
            "pressed while connected: WARN 'Disconnect the device before updating.', no reload, still connected",
            `pressed while connected: toasts ${JSON.stringify(notes)}, same page ${same}`);
          await press(page2.getByRole('button', { name: /^Disconnect$/ }));
          await page2.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
          const reloaded = page2.waitForEvent('load', { timeout: 20_000 }).then(() => true, () => false);
          await press(apply);
          const didReload = await reloaded;
          await page2.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
          const after = await page2.evaluate(() => ({ same: window.__uiwSamePage === true, controlled: Boolean(navigator.serviceWorker.controller) }));
          trace.swFetches = srv.swFetches;
          p.expect(didReload && !after.same && after.controlled && (await page2.getByTestId('apply-update').count()) === 0,
            'once disconnected it reloads into the new version (Update ready gone)',
            `after disconnecting and pressing it: reloaded ${didReload}, ${JSON.stringify(after)}, Update ready ${await page2.getByTestId('apply-update').count()}`);
        });
      } catch (err) {
        fatal = errText(err);
        console.log(`    ! stopped: ${fatal}`);
        if (!book.has('HIL-ABOUT-01') && p01.failed) p01.record(book, 'HIL-ABOUT-01');
      } finally {
        if (page2) await motionOff(page2);
        await relBrowser?.close().catch(() => {});
        await srv?.close();
        book.finish(fatal);
        saveArtifact('HIL-UI-WORKFLOWS-3-trace', trace);
      }
      v.settle();
    },
  };

  return [s1, s2, s3];
}
