/* global window, document, performance, setTimeout, sessionStorage, Buffer, console, URL */
/**
 * HIL-GAPS-DATA: behaviours an existing scenario only partly asserted, each
 * re-run here in full on the real machine (e2e/hil/behaviours.json, `audit`).
 *
 *   HIL-GAPS-DATA      Settings and the profile write    HIL-CFG-04, HIL-CFG-05, HIL-NOTIF-01
 *   HIL-GAPS-DATA-RUN  one bench run, start to viewer    HIL-REC-01, HIL-REC-02, HIL-HIST-03, HIL-VIEW-01, HIL-VIEW-02
 *   HIL-GAPS-DATA-CAL  motor calibration + benchmark     HIL-CAL-01, HIL-CAL-08
 *   HIL-GAPS-DATA-UI   profiles and History              HIL-PROF-01, HIL-PROF-03, HIL-PROF-05, HIL-HIST-06, HIL-HIST-05
 *
 * Main (#344, #347, #350): a Settings write says 'Written to the machine at
 * <time>.' and opens the Reboot needed prompt, which the firmware's 'saved to
 * SD Card, please reboot' notification also opens instead of a toast; a
 * reboot is the reboot command (H.reboot / 'Reboot now'), proved by the boot
 * fingerprint, since the control port has no reset line; motor calibration is
 * two routines, 'Run check' and 'Run motion calibration'; the runner is on
 * Control; the run viewer's charts fit their y axes to the data.
 *
 * The bench: a bare NEMA17 (6400 steps/mm) with a 2400 count/mm encoder on
 * its shaft, free spinning, no endstops, a load cell reading about -1.18 N at
 * rest, and an SD card. Read from the source, not assumed:
 *
 *   - The profile write (app_messageSlave.c) copies the profile into RAM,
 *     hands the save to the LOGGER cog and queues the SUCCESS notification
 *     "Machine profile saved to SD Card, please reboot\n". The ACK goes out
 *     at once; the notification on the COMMUNICATION cog's next pass. So on
 *     the wire the notification follows the ACK. HIL-NOTIF-01 needs it
 *     between the request and the reply: the page's link (runs-probes.mjs,
 *     installAckHold) holds the firmware's own ACK back until its own
 *     notification has passed.
 *   - A recording opens when the test enters RUNNING, writes a row when the
 *     gauge's sample index advances, and keeps writing for 100 ms after the
 *     test ends. A move ends when the encoder is inside the In-Position
 *     Window (2 counts on the bench at its default 1 um) with the profile
 *     wound down.
 */
import { readFileSync } from 'node:fs';
import {
  APP_URL,
  DEVICE_WAIT_MS,
  newSilPage,
  connectToSil,
  press,
  chooseDataFolder,
  awaitResponding,
  waitPageTime,
  markAppLog,
} from '../fixtures.mjs';
import { inPosition, readProfile, writeProfile, profileDiff } from '../hil-profile.mjs';
import {
  installPickerCounter,
  writeFolder,
  readFolder,
  esc,
  configPanel,
  fieldIn,
  readConfigForm,
  formDiff,
  settledValue,
  wallMs,
  maxNotificationId,
  notificationsSince,
  safeStop,
  book,
  f3,
} from './gaps-data-probes.mjs';
import { installWatchers, installAckHold } from './runs-probes.mjs';
import { keep, selectProfiles, startRun, gotoRuns, jog, zeroLength, lin, dwell, sine, set } from './runs-ui.mjs';

/** The firmware's SUCCESS text for a profile write (now the Reboot needed prompt, not a toast). */
const SAVED_NOTICE = 'Machine profile saved to SD Card, please reboot';
/** The Settings save's own toast (Config.tsx). */
const WRITTEN_TOAST = 'Machine configuration written to the machine.';
/** WRITE_MACHINE_CONFIGURATION's id (Protocol/MaDProtocol.yaml). */
const MSG_WRITE_MACHINE_CONFIGURATION = 0;
/** StoredSample on the wire (protoemb.ts STOREDSAMPLE_WIRE_SIZE). */
const STORED_SAMPLE_BYTES = 16;
/** The app's download request size (DeviceSession.worker.ts, downloadTestFile). */
const SAMPLES_PER_REQUEST = 100;

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (err) => (err instanceof Error ? err.message : String(err));

/** Log entries (H.appLogEntries) at or after wall time `since`, with category and tag. */
const entriesSince = (entries, since, cat, tag) =>
  entries.filter((e) => e.t >= since && e.cat === cat && (tag === undefined || e.tag === tag));

/** Poll `fn` until it returns a truthy value (host time). */
async function until(fn, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100, what = 'the condition' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await fn();
    if (last) return last;
    await hostSleep(pollMs);
  }
  throw new Error(`${what} never held within ${timeoutMs} ms`);
}

const urlEndsWith = (page, suffix) =>
  until(async () => page.url().endsWith(suffix), { what: `the URL ending ${suffix} (at ${page.url()})` });

/** Type into the Machine configuration form: `{ label: value }`, Drive Enable Active Low as the select. */
async function typeConfig(page, fields) {
  const panel = configPanel(page);
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'Drive Enable Active Low') await fieldIn(panel, 'Drive enable').selectOption(value ? 'low' : 'high');
    else if (key === 'Drive Ready Input') await panel.getByTestId('drive-ready-input').selectOption(String(value));
    else await fieldIn(panel, key).fill(String(value));
  }
}

/** Drop the app's unsaved-work guard (an editor this scenario left on purpose). */
const dropGuard = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });

// ═════════════════════════ HIL-GAPS-DATA: Settings ═════════════════════════

function cfgScenario(H) {
  const ID = 'HIL-GAPS-DATA';
  const IDS = ['HIL-CFG-04', 'HIL-CFG-05', 'HIL-NOTIF-01'];
  return {
    id: ID,
    name: 'Settings reads the profile on connect; a write is acknowledged, prompts a reboot, reads back and survives one; a notification between request and ACK',
    async run() {
      const { assert } = H;
      const bench = H.machine().config;
      if (!bench) throw new Error('the runner has not read the bench profile (hilPreflight)');
      const { browser, page, errors } = await newSilPage();
      const b = book(H, ID, IDS, errors);
      await page.addInitScript(installWatchers);
      await page.addInitScript(installAckHold, { port: new URL(H.BRIDGE_URL).port });
      let crash = null;
      let dirty = false; // the machine may hold a profile other than the bench's
      let naturalOrder = '(no write logged)';
      try {
        // ── HIL-CFG-04 ──
        await b.check('HIL-CFG-04', async () => {
          await page.goto(`${APP_URL}#/settings`);
          const panel = configPanel(page);
          await panel.getByText('Connect a device to read its configuration.', { exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
          // Connect, then straight to Settings by the sidebar.
          await page.goto(`${APP_URL}#/connect`);
          await markAppLog(page, `scenario ${ID}`);
          await press(page.getByTestId('connect-device'));
          await press(page.locator('nav.nav a', { hasText: 'Settings' }));
          await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
          await awaitResponding(page);
          await fieldIn(panel, 'Name').waitFor({ timeout: DEVICE_WAIT_MS });
          await settledValue(page, fieldIn(panel, 'Name'));
          const seen = await page.evaluate(() => window.__w.cfg);
          const at = (k) => seen.findIndex((s) => s[k]);
          const trail = seen.map((s) => `${s.t}:${s.connect ? 'connect' : ''}${s.reading ? 'reading' : ''}${s.name ? 'form' : ''}`).join(' ');
          assert(at('connect') >= 0, `the disconnected text was never recorded (${trail})`);
          assert(at('reading') > at('connect'), `'Reading configuration…' was never shown after connecting (${trail})`);
          assert(at('name') > at('reading'), `the form did not come after 'Reading configuration…' (${trail})`);
          const readingMs = seen[at('name')].t - seen[at('reading')].t;
          const form = await readConfigForm(page);
          const off = formDiff(form, bench);
          assert(off.length === 0, `Settings does not show the bench profile: ${off.join('; ')}`);
          const numeric = Object.keys(bench).filter((k) => typeof bench[k] === 'number');
          // Every number the machine stores but the name and the drive-enable flag (a checkbox).
          const stored = await page.evaluate(async () => {
            const codec = await import('/src/protocol/generated/protoemb.ts');
            const zero = codec.decodeMachineConfiguration(new Uint8Array(codec.MACHINECONFIGURATION_WIRE_SIZE));
            return Object.keys(zero).filter((k) => k !== 'name' && k !== 'servoEnableActiveLow').length;
          });
          assert(numeric.length === stored, `the bench profile has ${numeric.length} numeric fields, the machine stores ${stored}`);
          // Drive Ready Input is a choice: a select, whose value is the stored number.
          const missing = numeric.filter((k) =>
            k === 'Drive Ready Input' ? typeof form[k]?.value !== 'string' : typeof form[k] !== 'string');
          assert(missing.length === 0, `no input for ${missing.join(', ')}`);
          assert(form['Encoder (step/mm)'] === '2400' && form['Servo (step/mm)'] === '6400',
            `Encoder ${form['Encoder (step/mm)']}, Servo ${form['Servo (step/mm)']} (the bench is 2400 / 6400)`);
          const drive = form['Drive enable'];
          assert(drive?.value === 'low' && drive?.text === 'Low enables (most stepper drivers)', `Drive enable reads ${JSON.stringify(drive)}`);
          return `disconnected: 'Connect a device to read its configuration.'; connected: 'Reading configuration…' for ${readingMs} ms, then Name "${form.Name}", ${stored} numeric fields and Drive enable equal to the bench profile (Encoder 2400, Servo 6400, '${drive.text}')`;
        });
        if ((await page.locator('.dot.connected').count()) === 0) await connectToSil(page);

        // ── HIL-CFG-05 ──
        const target = { ...bench, Name: 'HIL-ROUNDTRIP-012345', 'Jaw Offset (mm)': 13, 'Tensile Force Max (N)': 4.567 };
        await b.check('HIL-CFG-05', async () => {
          assert(target.Name.length === 20, 'the test name is not 20 characters');
          await page.goto(`${APP_URL}#/settings`);
          const panel = configPanel(page);
          await settledValue(page, fieldIn(panel, 'Name'));
          await typeConfig(page, { Name: target.Name, 'Jaw Offset (mm)': 13, 'Tensile Force Max (N)': 4.567 });
          const typed = formDiff(await readConfigForm(page), target);
          assert(typed.length === 0, `the edits did not stick before Write: ${typed.join('; ')}`);
          await page.evaluate(() => {
            window.__w.cfg = [];
          });
          const mark = await wallMs(page);
          const notes = await maxNotificationId(page);
          await press(page.getByTestId('save-machine-config'));
          dirty = true;
          const msgEl = panel.locator('p.save-ok, p.run-error');
          await msgEl.waitFor({ timeout: DEVICE_WAIT_MS });
          const saidText = ((await msgEl.textContent()) ?? '').trim();
          const saidClass = await msgEl.getAttribute('class');
          const prompt = page.getByRole('dialog', { name: 'Reboot needed' });
          const prompted = await prompt.waitFor({ timeout: 5000 }).then(() => true, () => false);
          await waitPageTime(page, 1500); // the firmware's notice lands after the ACK
          const states = await page.evaluate(() => window.__w.cfg);
          const buttons = states.map((s) => s.button).filter((x, i, a) => i === 0 || x !== a[i - 1]);
          const iWriting = buttons.indexOf('Writing…');
          const iSaved = buttons.indexOf('Saved ✓');
          const fresh = await notificationsSince(page, notes);
          const log = await H.appLogEntries(page);
          const rebootLog = entriesSince(log, mark, 'store', 'reboot-needed');
          assert(/^Written to the machine at .+\.$/.test(saidText) && /\bsave-ok\b/.test(saidClass ?? ''), `after Write the panel says ${JSON.stringify(saidText)} (${saidClass})`);
          assert(iWriting >= 0 && iSaved > iWriting, `the Write button read ${JSON.stringify(buttons)} (want 'Writing…' then 'Saved ✓')`);
          assert(fresh.some((n) => n.type === 'SUCCESS' && n.msg.trim() === WRITTEN_TOAST), `no SUCCESS toast '${WRITTEN_TOAST}' (notifications ${JSON.stringify(fresh)})`);
          assert(!fresh.some((n) => n.msg.trim().startsWith(SAVED_NOTICE)), `the firmware's '${SAVED_NOTICE}' was shown as a toast (${JSON.stringify(fresh)})`);
          assert(prompted && rebootLog.length >= 1, `the Reboot needed prompt ${prompted ? 'opened' : 'never opened'}; store reboot-needed logged ${rebootLog.length}×`);
          await H.dismissRebootPrompt(page);
          // 'Saved ✓' lasts about 2.5 s.
          const tSaved = states.find((s) => s.button === 'Saved ✓')?.t;
          const tBack = states.find((s, i) => i > states.findIndex((x) => x.button === 'Saved ✓') && s.button === 'Write to device')?.t;
          const savedMs = tSaved && tBack ? tBack - tSaved : null;
          // Read from device shows the new values at once.
          await press(panel.getByRole('button', { name: 'Read from device' }));
          await waitPageTime(page, 800);
          naturalOrder = entriesSince(await H.appLogEntries(page), mark, 'proto')
            .filter((e) => ((e.tag === 'ack' || e.tag === 'tx') && String(e.msg).startsWith('WRITE_MACHINE_CONFIGURATION')) || (e.tag === 'notification' && String(e.msg ?? '').startsWith(SAVED_NOTICE)))
            .map((e) => e.tag)
            .join(' → ');
          const read = formDiff(await readConfigForm(page), target);
          assert(read.length === 0, `Read from device right after the write: ${read.join('; ')}`);
          // A reboot, proved by the boot fingerprint.
          await waitPageTime(page, 2000);
          const rb = await H.reboot(page, { via: 'prompt' });
          const device = await readProfile(page);
          assert(device, 'the machine never answered Read from device after the reboot');
          await settledValue(page, fieldIn(configPanel(page), 'Name'));
          const form = await readConfigForm(page);
          const off = formDiff(form, target, { 'Tensile Force Max (N)': 0.0005 });
          assert(off.length === 0, `after the reboot Settings reads: ${off.join('; ')}`);
          const storeOff = profileDiff(target, device);
          assert(storeOff.length === 0, `the device's answer after the reboot differs: ${storeOff.join(', ')}`);
          return `'Writing…' then 'Saved ✓' (${savedMs === null ? 'back to Write' : `${savedMs} ms`}), '${saidText}' (save-ok), toast '${WRITTEN_TOAST}', ` +
            `no toast for the firmware's notice: it opened the Reboot needed prompt (store reboot-needed); Read from device at once, and after 'Reboot now' ` +
            `(${rb.used}, boot marker gone: ${JSON.stringify(rb.fingerprint)}), every field as written: Name "${form.Name}" (20 chars), Jaw Offset ${form['Jaw Offset (mm)']}, ` +
            `Tensile Force Max ${form['Tensile Force Max (N)']}, the other 14 unchanged`;
        });

        // ── HIL-NOTIF-01: the bench profile back, its ACK held until its notification passed ──
        await b.check('HIL-NOTIF-01', async () => {
          await page.goto(`${APP_URL}#/about`);
          await page.goto(`${APP_URL}#/settings`);
          const panel = configPanel(page);
          await settledValue(page, fieldIn(panel, 'Name'));
          const now = await readConfigForm(page);
          const back = {};
          for (const [k, v] of Object.entries(bench)) {
            if (formDiff(now, { [k]: v }).length) back[k] = v;
          }
          await typeConfig(page, back);
          const mark = await wallMs(page);
          const notes = await maxNotificationId(page);
          await page.evaluate((cmd) => window.__ackHold.arm(cmd), MSG_WRITE_MACHINE_CONFIGURATION);
          await press(page.getByTestId('save-machine-config'));
          dirty = true;
          const msgEl = panel.locator('p.save-ok, p.run-error');
          await msgEl.waitFor({ timeout: DEVICE_WAIT_MS });
          const saidText = ((await msgEl.textContent()) ?? '').trim();
          const prompted = await page.getByRole('dialog', { name: 'Reboot needed' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
          await waitPageTime(page, 1000);
          const hold = await page.evaluate(() => {
            const s = window.__ackHold;
            return { events: s.events, frames: s.frames, crcFail: s.crcFail, junk: s.junk, sockets: s.sockets, armed: s.armed, nacks: s.nacks };
          });
          const log = entriesSince(await H.appLogEntries(page), mark, 'proto');
          const storeLog = entriesSince(await H.appLogEntries(page), mark, 'store', 'reboot-needed');
          const isWrite = (e) => String(e.msg ?? '').startsWith('WRITE_MACHINE_CONFIGURATION');
          const tx = log.filter((e) => e.tag === 'tx' && isWrite(e));
          const acks = log.filter((e) => e.tag === 'ack' && isWrite(e));
          const nacks = log.filter((e) => e.tag === 'nack' && isWrite(e));
          const notifs = log.filter((e) => e.tag === 'notification' && String(e.msg ?? '').startsWith(SAVED_NOTICE));
          const trouble = log.filter((e) => ['timeout', 'tx-failed', 'error'].includes(e.tag));
          const fresh = await notificationsSince(page, notes);
          const ev = hold.events.slice(hold.events.findLastIndex((e) => e.what === 'armed'));
          const heldAt = ev.find((e) => e.what === 'held');
          const released = ev.find((e) => e.what === 'released');
          assert(hold.sockets >= 1 && hold.frames > 0, `HARNESS: the link shim saw no frames (${JSON.stringify(hold)})`);
          assert(heldAt, `HARNESS: the ACK was never seen to hold (events ${JSON.stringify(ev)}, crc failures ${hold.crcFail})`);
          assert(released?.how === 'after-notification',
            `HARNESS: the held ACK went on ${released ? `by ${released.how}` : 'never'}: no notification came within 1.5 s (events ${JSON.stringify(ev)})`);
          assert(/^Written to the machine at .+\.$/.test(saidText), `the write resolved as ${JSON.stringify(saidText)}`);
          assert(fresh.some((n) => n.type === 'SUCCESS' && n.msg.trim() === WRITTEN_TOAST), `no SUCCESS toast '${WRITTEN_TOAST}' (${JSON.stringify(fresh)})`);
          assert(!fresh.some((n) => n.msg.trim().startsWith(SAVED_NOTICE)), `the firmware's notice became a toast: ${JSON.stringify(fresh)}`);
          assert(prompted && storeLog.length >= 1, `the notice did not open the Reboot needed prompt (prompt ${prompted}, store reboot-needed ${storeLog.length})`);
          assert(tx.length === 1, `${tx.length} WRITE_MACHINE_CONFIGURATION requests went out`);
          assert(acks.length === 1 && nacks.length === 0, `${acks.length} ACK(s) and ${nacks.length} NACK(s) for the write`);
          assert(notifs.length === 1, `${notifs.length} save notifications logged`);
          assert(tx[0].t <= notifs[0].t && notifs[0].t <= acks[0].t && log.indexOf(notifs[0]) < log.indexOf(acks[0]),
            `the app logged the write ${log.map((e) => e.tag).join(' → ')}: the notification was not between request and ACK`);
          assert(trouble.length === 0, `protocol trouble during the write: ${trouble.map((e) => `${e.tag} ${e.msg ?? ''}`).join('; ')}`);
          await H.dismissRebootPrompt(page);
          return `request → notification → ACK (the shim held the ACK ${(released.t - heldAt.t).toFixed(1)} ms until the notification passed): ` +
            `the write resolved ACKed ('${saidText}'), no timeout or NACK; the notice set the Reboot needed prompt (store reboot-needed), no toast for it; ` +
            `the save's own SUCCESS toast '${WRITTEN_TOAST}'. Unheld (the CFG-05 write) the app logged ${naturalOrder || '(nothing)'}`;
        });
        // Housekeeping: the bench profile must be what the machine boots.
        await waitPageTime(page, 2000);
        await H.reboot(page, { via: 'prompt' });
        const back = await readProfile(page);
        if (back && profileDiff(bench, back).length === 0) dirty = false;
      } catch (err) {
        crash = err;
      } finally {
        if (dirty) {
          try {
            await writeProfile(page, bench);
            dirty = false;
          } catch (err) {
            console.log(`    (restore on this page failed: ${msg(err)}; trying a fresh page)`);
          }
        }
        await browser.close();
        if (dirty) {
          await hostSleep(1000);
          const again = await newSilPage();
          try {
            await connectToSil(again.page);
            await writeProfile(again.page, bench);
          } catch (err) {
            crash ??= new Error(`could not put the bench profile back: ${msg(err)}`);
          } finally {
            await again.browser.close();
          }
        }
      }
      b.finish(crash);
    },
  };
}

// ═══════════════════════ HIL-GAPS-DATA-RUN: one bench run ═══════════════════════

const LIFE_SAMPLE = { serial: 'Life-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };
const PEAK_MM = 15;
const LIFE_MOVES = [lin(PEAK_MM, 5), dwell(300), lin(0, 10)];

/** A trapezoid's duration: `d` mm at `v` mm/s with acceleration `a`. */
function moveSeconds(d, v, a) {
  const ta = v / a;
  const da = v * ta;
  return da >= d ? 2 * Math.sqrt(d / a) : 2 * ta + (d - da) / v;
}

/** A downloaded CSV, parsed and measured (positions in nm, times in us). */
function analyseCsv(text, windowCounts, encoderPerMm) {
  const lines = text.split('\n').filter((l) => l.length > 0);
  const header = lines[0];
  const rows = lines.slice(1).map((l) => l.split(',').map(Number));
  const bad = rows.filter((r) => r.length !== 4 || r.some((n) => !Number.isFinite(n))).length;
  const t = rows.map((r) => r[0]);
  const f = rows.map((r) => r[1]);
  const p = rows.map((r) => r[2]);
  const s = rows.map((r) => r[3]);
  const n = rows.length;
  let notIncreasing = 0;
  const dts = [];
  for (let i = 1; i < n; i += 1) {
    if (!(t[i] > t[i - 1])) notIncreasing += 1;
    dts.push(t[i] - t[i - 1]);
  }
  const sorted = [...dts].sort((a, c) => a - c);
  const medianDt = sorted[Math.floor(sorted.length / 2)];
  const maxDt = sorted[sorted.length - 1];
  const durS = (t[n - 1] - t[0]) / 1e6;
  const s0 = s[0];
  const sEnd = s[n - 1];
  const moved = (i) => Math.abs(s[i] - s0) > 1000;
  let i0 = 0;
  while (i0 < n && !moved(i0)) i0 += 1;
  let i1 = n - 1;
  while (i1 > 0 && Math.abs(s[i1] - sEnd) <= 1000) i1 -= 1;
  i1 = Math.min(n - 1, i1 + 1);
  const windowNm = (windowCounts / encoderPerMm) * 1e6;
  let iArrive = i1;
  while (iArrive < n && Math.abs(p[iArrive] - sEnd) > windowNm) iArrive += 1;
  return {
    header,
    n,
    bad,
    t0Us: t[0],
    notIncreasing,
    medianDtUs: medianDt,
    maxDtUs: maxDt,
    durS,
    leadInS: (t[i0] - t[0]) / 1e6,
    trajS: (t[i1] - t[i0]) / 1e6,
    arriveS: iArrive < n ? (t[iArrive] - t[i1]) / 1e6 : null,
    tailS: iArrive < n ? (t[n - 1] - t[iArrive]) / 1e6 : null,
    peakSetMm: (Math.max(...s) - s0) / 1e6,
    peakPosMm: (Math.max(...p) - p[0]) / 1e6,
    setDriftUm: (sEnd - s0) / 1000,
    endErrUm: (p[n - 1] - sEnd) / 1000,
    windowUm: windowNm / 1000,
    forceMeanN: f.reduce((a, c) => a + c, 0) / n / 1000,
  };
}

/** The run's machine configuration as the export writes it: name=value; …, the drive ready input by name. */
const DRIVE_READY_NAMES = ['NOT_WIRED', 'READY_WHEN_HIGH', 'READY_WHEN_LOW'];
const configLine = (config) =>
  Object.entries(config)
    .map(([k, v]) => `${k}=${k === 'Drive Ready Input' ? DRIVE_READY_NAMES[v] : String(v)}`)
    .join('; ');

function runScenario(H) {
  const ID = 'HIL-GAPS-DATA-RUN';
  const IDS = ['HIL-REC-01', 'HIL-REC-02', 'HIL-HIST-03', 'HIL-VIEW-01', 'HIL-VIEW-02'];
  return {
    id: ID,
    name: 'A 4.9 s bench run: download with progress, a well-formed recording, Export CSV, the viewer, and its missing-data explanations',
    async run() {
      const { assert } = H;
      const bench = H.machine().config;
      if (!bench) throw new Error('the runner has not read the bench profile (hilPreflight)');
      const enc = Number(bench['Encoder (step/mm)']);
      const accel = Number(bench['Acceleration Max (mm/s^2)']);
      const windowCounts = inPosition(bench).counts;
      const { browser, page, errors } = await newSilPage();
      const b = book(H, ID, IDS, errors);
      await page.addInitScript(installWatchers);
      let crash = null;
      try {
        await connectToSil(page);
        await H.reboot(page);
        await chooseDataFolder(page);
        await awaitResponding(page);
        // A gauge length, as a real test has one: Zero length at Machine 10.
        await jog(page, H, 10, 10);
        await zeroLength(page, H);
        const nowIso = new Date().toISOString();
        const older = (min) => new Date(Date.now() - min * 60_000).toISOString();
        const seeded = (testName, extra) => ({
          id: `seed-${testName}`,
          testName,
          sampleProfileId: '',
          motionProfileId: '',
          motionProfile: { name: `Mot-${testName}`, description: '', sets: [] },
          gcode: ['G90', 'G1 X1 F1', 'G122'],
          startedAt: older(60),
          status: 'completed',
          dataFilePath: `testRuns/${testName}.csv`,
          downloadedAt: older(59),
          ...extra,
        });
        const zeroCsv = ['time_us,force_mN,position_nm,setpoint_nm'];
        for (let i = 0; i < 10; i += 1) zeroCsv.push(`${i * 10000},${1000 + i * 500},${i * 20000},${i * 20000}`);
        await writeFolder(page, {
          'sampleProfiles/Life-Sample.json': { id: 's-Life-Sample', name: 'Life-Sample', createdAt: nowIso, profile: LIFE_SAMPLE },
          'motionProfiles/Life-Motion.json': {
            id: 'm-Life-Motion', name: 'Life-Motion', description: '', createdAt: nowIso,
            profile: { name: 'Life-Motion', description: '', sets: [{ name: 'Set', executions: 1, moves: LIFE_MOVES }] },
          },
          // Downloaded, never completed, no gauge length: its export has no Completed / Gauge length lines.
          'testRuns/E2EEXP.json': seeded('E2EEXP', {
            sampleProfile: { maxForce: 100, maxVelocity: 0, maxDisplacement: 10, sampleWidth: 2, sampleThickness: 1, serial: 'Smp-E2EEXP' },
          }),
          'testRuns/E2EEXP.csv': 'time_us,force_mN,position_nm,setpoint_nm\n0,0,0,0\n',
          // Zero width: no stress-strain. Its data never reaches its limits (100 N, 10 mm).
          // It has a gauge length, so the viewer's reason is the width (a run with
          // none says 'No strain: this run recorded no gauge length.' first).
          'testRuns/ZEROW.json': seeded('ZEROW', {
            startedAt: older(61),
            gaugeLengthMm: 10,
            sampleProfile: { maxForce: 100, maxVelocity: 0, maxDisplacement: 10, sampleWidth: 0, sampleThickness: 1, serial: 'Smp-ZEROW' },
          }),
          'testRuns/ZEROW.csv': `${zeroCsv.join('\n')}\n`,
          // The same data against limits it reaches: 4 N and 0.1 mm.
          'testRuns/REACH.json': seeded('REACH', {
            startedAt: older(62),
            gaugeLengthMm: 10,
            sampleProfile: { maxForce: 4, maxVelocity: 0, maxDisplacement: 0.1, sampleWidth: 2, sampleThickness: 1, serial: 'Smp-REACH' },
          }),
          'testRuns/REACH.csv': `${zeroCsv.join('\n')}\n`,
        });
        await gotoRuns(page, { remount: true });
        const history = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'History', exact: true }) });
        const rowOf = (name) => history.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^${esc(name)}$`) }) });
        await rowOf('E2EEXP').waitFor({ timeout: DEVICE_WAIT_MS });
        await rowOf('ZEROW').waitFor({ timeout: DEVICE_WAIT_MS });
        // The run, from Control.
        await selectProfiles(page, 'Life-Sample', 'Life-Motion');
        const liveRec = page.evaluate(async () => {
          const out = [];
          let last = -1;
          window.__liveStop = false;
          const t0 = performance.now();
          while (!window.__liveStop && performance.now() - t0 < 120_000) {
            const c = globalThis.__madLive?.count?.() ?? 0;
            if (c !== last) {
              last = c;
              const s = globalThis.__madLive.latest();
              if (s) out.push([Date.now(), s.machinePosition, s.machineSetpoint, s.machineCommanded]);
            }
            await new Promise((r) => setTimeout(r, 2));
          }
          return out;
        });
        const runMark = await wallMs(page);
        const notesBase = await maxNotificationId(page);
        const r = await startRun(page);
        if (!r.started) throw new Error(`the bench run did not start: ${r.error}`);
        const name = r.name;
        await gotoRuns(page);
        const row = rowOf(name);
        const abortToast = page.locator('.toast').getByText(/Test (aborted|stopped)/).first();
        const outcome = await Promise.race([
          row.locator('.badge.completed').waitFor({ timeout: H.RUN_WAIT_MS }).then(() => 'completed'),
          abortToast.waitFor({ timeout: H.RUN_WAIT_MS }).then(async () => `ended early: ${(await abortToast.textContent())?.trim()}`),
        ]);
        await page.evaluate(() => {
          window.__liveStop = true;
        });
        const live = await liveRec;
        keep(`${ID}-live.json`, JSON.stringify(live));
        assert(outcome === 'completed', `run ${name} ${outcome}`);
        await waitPageTime(page, 500);
        const runLog = await H.appLogEntries(page);
        const started = entriesSince(runLog, runMark, 'proto', 'test-started').find((e) => e.msg === name);
        const complete = entriesSince(runLog, runMark, 'proto', 'notification').find((e) => String(e.msg).trim() === 'Test Complete!');

        const buttons = async () => ({
          view: await row.getByRole('button', { name: 'View', exact: true }).count(),
          exportCsv: await row.getByRole('button', { name: 'Export CSV', exact: true }).count(),
          download: await row.getByRole('button', { name: 'Download data', exact: true }).count(),
          badge: ((await row.locator('.badge').first().textContent()) ?? '').trim(),
          downloaded: await row.locator('.badge.downloaded').count(),
        });
        const before = await buttons();

        // HIL-VIEW-02 on the bench: a completed run not yet downloaded.
        const view02 = {};
        await page.goto(`${APP_URL}#/view/${name}`);
        await page.locator('.panel.fault').waitFor({ timeout: DEVICE_WAIT_MS });
        view02.noData = ((await page.locator('.panel.fault').textContent()) ?? '').trim();
        view02.noDataBack = await page.getByRole('button', { name: '← Back' }).isVisible();
        await press(page.getByRole('button', { name: '← Back' }));
        await urlEndsWith(page, '#/runs');

        // Download.
        await row.waitFor({ timeout: DEVICE_WAIT_MS });
        await page.evaluate(() => {
          window.__w.dl = [];
        });
        const dlMark = await wallMs(page);
        const base = await maxNotificationId(page);
        await press(row.getByRole('button', { name: 'Download data', exact: true }));
        const dlOutcome = await Promise.race([
          row.locator('.badge.downloaded').waitFor({ timeout: H.RUN_WAIT_MS }).then(() => 'downloaded'),
          row.locator('.badge.error').waitFor({ timeout: H.RUN_WAIT_MS }).then(() => 'error (no data)'),
          until(async () => (await notificationsSince(page, base)).find((x) => /^Download of .* failed/.test(x.msg)), { timeoutMs: H.RUN_WAIT_MS, pollMs: 250 })
            .then((x) => x.msg, () => 'no outcome'),
        ]);
        await waitPageTime(page, 4500); // the panel's own 2.5 s, after the save
        const dl = await page.evaluate(() => window.__w.dl);
        const after = await buttons();
        const csv = await readFolder(page, `testRuns/${name}.csv`);
        if (csv) keep(`${ID}.csv`, csv);
        const runJsonText = await readFolder(page, `testRuns/${name}.json`);
        const runJson = runJsonText ? JSON.parse(runJsonText) : null;
        const dlLog = await H.appLogEntries(page);
        const done = entriesSince(dlLog, dlMark, 'proto', 'download-done').find((e) => e.msg === name);
        const notes = await notificationsSince(page, notesBase);

        // ── HIL-REC-01 ──
        await b.check('HIL-REC-01', async () => {
          assert(dlOutcome === 'downloaded', `Download data of ${name}: ${dlOutcome} (BUG-14 when a truncated reply desyncs the host)`);
          assert(before.badge === 'completed', `before the download the row reads ${before.badge}`);
          assert(before.view === 0 && before.exportCsv === 0 && before.download === 1,
            `before the download the row has View ${before.view}, Export CSV ${before.exportCsv}, Download data ${before.download}`);
          assert(csv !== null, `testRuns/${name}.csv is not in the data folder`);
          const rows = csv.split('\n').filter((l) => l.length > 0).length - 1;
          const bytes = rows * STORED_SAMPLE_BYTES;
          const progressRe = new RegExp(`^Downloading ${esc(name)}… (\\d+) KB$`);
          const doneRe = new RegExp(`^${esc(name)}: downloaded (\\d+) KB$`);
          const progress = dl.filter((e) => progressRe.test(e.label ?? ''));
          const iDone = dl.findIndex((e) => doneRe.test(e.label ?? ''));
          const iGone = dl.findIndex((e, i) => i > iDone && e.gone);
          const trail = dl.map((e) => (e.gone ? `${e.t}:gone` : `${e.t}:${e.label}${e.bar ? '+bar' : ''}`)).join(' | ');
          assert(progress.length > 0 && progress.every((e) => e.bar), `no 'Downloading ${name}… N KB' with a progress bar (${trail})`);
          const kbSeen = progress.map((e) => Number(progressRe.exec(e.label)[1]));
          assert(kbSeen.every((k, i) => i === 0 || k >= kbSeen[i - 1]), `the KB count went backwards: ${kbSeen.join(', ')}`);
          assert(iDone >= 0, `no '${name}: downloaded N KB' (${trail})`);
          const kb = Number(doneRe.exec(dl[iDone].label)[1]);
          assert(kb === Math.round(bytes / 1024), `the panel says ${kb} KB; the file holds ${rows} samples = ${bytes} bytes`);
          assert(iGone > iDone, `the panel never hid (${trail})`);
          const shownMs = dl[iGone].t - dl[iDone].t;
          assert(shownMs >= 2400 && shownMs <= 4000, `the complete text stayed ${shownMs} ms (2.5 s after the save)`);
          // Downloading keeps how the run ended (DQ-13): still completed, now also downloaded.
          assert(after.badge === 'completed' && after.downloaded === 1 && after.view === 1 && after.exportCsv === 1 && after.download === 0,
            `after the download the row is ${JSON.stringify(after)}`);
          assert(runJson?.status === 'completed' && runJson?.dataFilePath === `testRuns/${name}.csv` && /^\d{4}-\d\d-\d\dT/.test(runJson?.downloadedAt ?? ''),
            `${name}.json has status ${runJson?.status}, dataFilePath ${runJson?.dataFilePath}, downloadedAt ${runJson?.downloadedAt}`);
          assert(done, 'the worker never logged download-done');
          const d = done.data ?? {};
          assert(d.bytes === bytes, `download-done says ${d.bytes} bytes; the CSV has ${rows} rows (${bytes} bytes)`);
          const wantRequests = Math.floor(rows / SAMPLES_PER_REQUEST) + 1 + (d.nackRetries ?? 0);
          assert(d.requests === wantRequests,
            `${d.requests} requests for ${rows} samples at ${SAMPLES_PER_REQUEST} a request (+${d.nackRetries} retries): every chunk but the last full, EOF on a short one, wanted ${wantRequests}`);
          const failed = notes.filter((x) => /^Download of/.test(x.msg));
          assert(failed.length === 0, `download notifications: ${JSON.stringify(failed)}`);
          return `before: completed, no View/Export CSV; ${progress.length} progress states 'Downloading ${name}… 0..${kbSeen.at(-1)} KB' with the bar, then '${dl[iDone].label}' for ${shownMs} ms, then hidden; row still completed, now downloaded, with View + Export CSV; testRuns/${name}.csv (${rows} rows), ${name}.json status completed, downloaded at ${runJson.downloadedAt}; ${d.requests} requests of ${SAMPLES_PER_REQUEST} (${d.nackRetries} NACK retries), ${d.bytes} bytes, EOF on the short last chunk, ${d.durMs} ms`;
        });

        // ── HIL-REC-02 ──
        let series = null;
        await b.check('HIL-REC-02', async () => {
          assert(csv, 'no CSV to read');
          const a = analyseCsv(csv, windowCounts, enc);
          series = a;
          const planned = moveSeconds(PEAK_MM, 5, accel) + 0.3 + moveSeconds(PEAK_MM, 10, accel);
          const hostS = started && complete ? (complete.t - started.t) / 1000 : null;
          const drops = notes.filter((x) => /^Recording incomplete/.test(x.msg));
          assert(a.header === 'time_us,force_mN,position_nm,setpoint_nm', `header ${JSON.stringify(a.header)}`);
          assert(a.bad === 0, `${a.bad} rows that are not four numbers`);
          assert(a.t0Us >= 0 && a.t0Us < 20_000, `time_us starts at ${a.t0Us}`);
          assert(a.notIncreasing === 0, `time_us does not strictly increase at ${a.notIncreasing} rows`);
          assert(a.leadInS >= 0 && a.leadInS < 0.1, `the motion starts ${a.leadInS.toFixed(3)} s into the recording`);
          assert(a.tailS !== null, 'the machine never arrived on the final setpoint inside the In-Position Window');
          const windowMm = a.windowUm / 1000;
          const finalSet = live.length ? live.at(-1)[2] : NaN;
          let k = live.length - 1;
          while (k > 0 && Math.abs(live[k - 1][3] - finalSet) < 0.001) k -= 1;
          while (k < live.length && Math.abs(live[k][1] - finalSet) > windowMm) k += 1;
          assert(complete && k < live.length, `no live arrival or 'Test Complete!' (live ${live.length} samples, complete ${Boolean(complete)})`);
          const endLagS = (complete.t - live[k][0]) / 1000;
          const tailAfterEndS = a.tailS - endLagS;
          assert(tailAfterEndS >= 0.05 && tailAfterEndS <= 0.15,
            `the recording runs ${tailAfterEndS.toFixed(3)} s past the test's end (${a.tailS.toFixed(3)} s past the last arrival, which the end followed by ${endLagS.toFixed(3)} s); the firmware's tail is 100 ms`);
          assert(Math.abs(a.trajS - planned) < 0.25, `the trajectory took ${a.trajS.toFixed(3)} s, the profile ${planned.toFixed(3)} s`);
          const expectedRows = a.durS / (a.medianDtUs / 1e6) + 1;
          assert(Math.abs(a.n - expectedRows) / a.n < 0.05, `${a.n} rows over ${a.durS.toFixed(3)} s at a median ${a.medianDtUs} us: ${expectedRows.toFixed(0)} expected`);
          assert(a.maxDtUs <= 3 * a.medianDtUs, `a ${a.maxDtUs} us gap (median ${a.medianDtUs} us): rows were dropped`);
          assert(Math.abs(a.peakSetMm - PEAK_MM) < 0.01 && Math.abs(a.peakPosMm - PEAK_MM) < 0.1,
            `the recorded peak is setpoint ${f3(a.peakSetMm)} / position ${f3(a.peakPosMm)} mm, commanded ${PEAK_MM}`);
          assert(Math.abs(a.setDriftUm) < 1, `the commanded end is ${a.setDriftUm.toFixed(2)} um from the start`);
          assert(Math.abs(a.endErrUm) <= a.windowUm + 0.01, `the last row sits ${a.endErrUm.toFixed(2)} um from its setpoint (In-Position Window ${a.windowUm.toFixed(2)} um)`);
          assert(drops.length === 0, `drop notifications: ${JSON.stringify(drops)}`);
          return `header exact; ${a.n} rows, time_us from ${a.t0Us} us strictly increasing; ${a.durS.toFixed(3)} s = lead-in ${a.leadInS.toFixed(3)} s + trajectory ${a.trajS.toFixed(3)} s (profile ${planned.toFixed(3)} s) + arrival ${a.arriveS.toFixed(3)} s + ${a.tailS.toFixed(3)} s to the last row, of which ${endLagS.toFixed(3)} s until 'Test Complete!' and ${tailAfterEndS.toFixed(3)} s of tail after it${hostS !== null ? ` (TEST_RUN ACK to 'Test Complete!' ${hostS.toFixed(3)} s on the host)` : ''}; median ${a.medianDtUs} us a row (${(1e6 / a.medianDtUs).toFixed(0)} Hz, the gauge's rate), max gap ${a.maxDtUs} us; peak ${f3(a.peakSetMm)} mm, end ${a.endErrUm.toFixed(2)} um from the commanded end (In-Position Window ${a.windowUm.toFixed(2)} um); no drop notification. Not shown here: 'no gauge, no rows' (unplugging the ADS122U04 faults the machine first)`;
        });

        // ── HIL-HIST-03 ──
        await b.check('HIL-HIST-03', async () => {
          assert(runJson && csv, 'no run record or CSV');
          await gotoRuns(page, { remount: true });
          await row.waitFor({ timeout: DEVICE_WAIT_MS });
          const exportOf = async (rr) => {
            const [d] = await Promise.all([
              page.waitForEvent('download', { timeout: DEVICE_WAIT_MS }),
              press(rr.getByRole('button', { name: 'Export CSV', exact: true })),
            ]);
            return { file: d.suggestedFilename(), text: readFileSync(await d.path(), 'utf8') };
          };
          const real = await exportOf(row);
          const sp = LIFE_SAMPLE;
          const header = [
            `# Test: ${name}`,
            '# Status: completed',
            `# Downloaded: ${runJson.downloadedAt}`,
            `# Started: ${runJson.startedAt}`,
            `# Completed: ${runJson.completedAt}`,
            '# Motion profile: Life-Motion',
            `# Sample profile: ${sp.serial} (maxForce=${sp.maxForce}N, maxDisp=${sp.maxDisplacement}mm, w×t=${sp.sampleWidth}×${sp.sampleThickness}mm)`,
            `# Gauge length (mm): ${runJson.gaugeLengthMm}`,
            `# Machine configuration: ${configLine(bench)}`,
            '',
          ];
          assert(runJson.completedAt && runJson.gaugeLengthMm !== undefined, `the bench run has completedAt ${runJson.completedAt}, gaugeLengthMm ${runJson.gaugeLengthMm}`);
          assert(real.file === `${name}_export.csv`, `the export is named ${real.file}`);
          const realLines = real.text.split('\n');
          for (let i = 0; i < header.length; i += 1) {
            assert(realLines[i] === header[i], `line ${i + 1} of ${real.file} is ${JSON.stringify(realLines[i])}, wanted ${JSON.stringify(header[i])}`);
          }
          const body = realLines.slice(header.length).join('\n');
          assert(body === csv, `the body after the blank line is not testRuns/${name}.csv (${body.length} vs ${csv.length} chars)`);
          const exp = await exportOf(rowOf('E2EEXP'));
          const expJson = JSON.parse(await readFolder(page, 'testRuns/E2EEXP.json'));
          const expWant = [
            '# Test: E2EEXP',
            '# Status: completed',
            `# Downloaded: ${expJson.downloadedAt}`,
            `# Started: ${expJson.startedAt}`,
            '# Motion profile: Mot-E2EEXP',
            '# Sample profile: Smp-E2EEXP (maxForce=100N, maxDisp=10mm, w×t=2×1mm)',
            '',
            'time_us,force_mN,position_nm,setpoint_nm',
            '0,0,0,0',
            '',
          ].join('\n');
          assert(exp.file === 'E2EEXP_export.csv', `the seeded export is named ${exp.file}`);
          assert(exp.text === expWant, `the seeded export (no completedAt, no gauge length) reads ${JSON.stringify(exp.text)}`);
          return `${real.file}: '# Test', '# Status: completed', '# Downloaded: ${runJson.downloadedAt}', '# Started', '# Completed', '# Motion profile: Life-Motion', '# Sample profile: Life-Sample (maxForce=500N, maxDisp=100mm, w×t=4×1.5mm)', '# Gauge length (mm): ${runJson.gaugeLengthMm}', '# Machine configuration:' with the bench profile the machine ran, a blank line, then the ${csv.length}-char CSV byte for byte; E2EEXP_export.csv (no completedAt / gauge length) has 6 header lines, no Completed or Gauge length`;
        });

        // ── HIL-VIEW-01 ──
        await b.check('HIL-VIEW-01', async () => {
          assert(series && runJson, 'no run to view');
          const viewOf = async (testName) => {
            await gotoRuns(page, { remount: true });
            await rowOf(testName).waitFor({ timeout: DEVICE_WAIT_MS });
            await page.evaluate(() => {
              window.__w.drawn = [];
            });
            await press(rowOf(testName).getByRole('button', { name: 'View', exact: true }));
            await urlEndsWith(page, `#/view/${testName}`);
            await page.getByRole('heading', { name: testName, exact: true, level: 1 }).waitFor({ timeout: DEVICE_WAIT_MS });
            for (const id of ['chart-force', 'chart-position', 'chart-stress-strain']) {
              await page.locator(`[data-testid="${id}"] canvas`).first().waitFor({ timeout: DEVICE_WAIT_MS });
            }
            await waitPageTime(page, 600);
            return page.evaluate(() => {
              const h1 = [...document.querySelectorAll('h1')].find((h) => h.closest('.row'));
              const badge = h1?.parentElement?.querySelector('.badge');
              const cells = {};
              for (const tr of document.querySelectorAll('.main table tr')) {
                const td = tr.querySelectorAll('td');
                if (td.length === 2) cells[td[0].textContent.trim()] = td[1].textContent.trim();
              }
              const legend = (id) => document.querySelector(`[data-testid="${id}"] .u-legend`)?.textContent ?? '';
              const zoom = (id) => {
                const b = document.querySelector(`[data-testid="${id}"] [data-testid="chart-reset-zoom"]`);
                return b ? { text: (b.textContent ?? '').trim(), disabled: b.disabled } : null;
              };
              return {
                badge: badge ? { cls: badge.className, text: badge.textContent } : null,
                cells,
                legends: { force: legend('chart-force'), position: legend('chart-position') },
                zoom: { force: zoom('chart-force'), position: zoom('chart-position'), ss: zoom('chart-stress-strain') },
                drawn: window.__w.drawn,
              };
            });
          };
          const seen = await viewOf(name);
          const local = await page.evaluate(({ s, c }) => ({ started: new Date(s).toLocaleString(), completed: new Date(c).toLocaleString() }), { s: runJson.startedAt, c: runJson.completedAt });
          const want = {
            'Max Force': '500 N',
            'Max Displacement': '100 mm',
            'Width × Thickness': '4 × 1.5 mm',
            'Motion profile': 'Life-Motion',
            Started: local.started,
            Completed: local.completed,
            'Data points': String(series.n),
            'Gauge length': `${Number(runJson.gaugeLengthMm).toFixed(3)} mm`,
          };
          const off = Object.entries(want).filter(([k, v]) => seen.cells[k] !== v).map(([k, v]) => `${k} ${JSON.stringify(seen.cells[k])} (wanted ${JSON.stringify(v)})`);
          assert(seen.badge && /\bcompleted\b/.test(seen.badge.cls) && seen.badge.text === 'completed', `the status badge is ${JSON.stringify(seen.badge)}`);
          assert(off.length === 0, `the cards: ${off.join('; ')}`);
          assert(seen.legends.force.includes('Force'), `the force chart's legend reads ${JSON.stringify(seen.legends.force)}`);
          for (const s of ['Actual', 'Setpoint', 'Expected (G-code)']) assert(seen.legends.position.includes(s), `the position chart's legend has no ${s}: ${JSON.stringify(seen.legends.position)}`);
          const zooms = Object.values(seen.zoom);
          assert(zooms.length === 3 && zooms.every((z) => z && z.text === 'Reset zoom'), `zoom strips ${JSON.stringify(seen.zoom)} (want 'Reset zoom' over each chart)`);
          // Unzoomed, each chart shows all of its data: 'Reset zoom' is offered only once zoomed in (ChartZoomBar).
          let ssReset = '';
          if (seen.zoom.ss && !seen.zoom.ss.disabled) {
            await page.evaluate(() => {
              window.__w.drawn = [];
            });
            await press(page.getByTestId('chart-stress-strain').getByTestId('chart-reset-zoom'));
            await waitPageTime(page, 400);
            const after = await page.evaluate(() => ({
              disabled: document.querySelector('[data-testid="chart-stress-strain"] [data-testid="chart-reset-zoom"]')?.disabled,
              ticks: window.__w.drawn.filter((x) => /^-?[\d.,]+$/.test(x)),
            }));
            ssReset = `the Stress–Strain chart opened with 'Reset zoom' already enabled, before any zoom; pressing it redrew the x axis ` +
              `with ticks ${JSON.stringify(after.ticks.slice(0, 12))} and disabled it (${after.disabled}): it opened on a narrower x range than its data. ` +
              'StaticScatterChart.tsx gives uPlot unsorted x (strain out and back) and uPlot takes the x range from the first and last ' +
              'point, so an out-and-back run opens cropped near the start and end strain';
          }
          const zoomProblem = ssReset
            ? `NEW BUG: ${ssReset} (strain 0 → ${(PEAK_MM / Number(runJson.gaugeLengthMm) * 100).toFixed(0)} % → 0 on gauge ${Number(runJson.gaugeLengthMm).toFixed(3)} mm)`
            : zooms.every((z) => z.disabled) ? '' : `zoom strips ${JSON.stringify(seen.zoom)} (want 'Reset zoom' disabled until zoomed)`;
          // The y axes fit the data: the bench run (about -1.2 N, 0-15 mm) never reaches 500 N or 100 mm.
          assert(!seen.drawn.includes('Max Force') && !seen.drawn.includes('Max Displacement'),
            `limit lines drawn outside the data's range: ${JSON.stringify(seen.drawn.filter((x) => /^Max /.test(x)))}`);
          await press(page.getByRole('button', { name: '← Back' }));
          await urlEndsWith(page, '#/runs');
          // The same chart for a run whose data reach its limits (4 N, 0.1 mm): the lines are drawn.
          const reach = await viewOf('REACH');
          assert(reach.drawn.includes('Max Force') && reach.drawn.includes('Max Displacement'),
            `REACH (data 1-5.5 N, 0-0.18 mm against 4 N, 0.1 mm): drawn ${JSON.stringify(reach.drawn.filter((x) => /^Max /.test(x)))}`);
          await press(page.getByRole('button', { name: '← Back' }));
          await urlEndsWith(page, '#/runs');
          assert(!zoomProblem, `${zoomProblem} [held: the cards, the three charts and their legends, the limit lines only where the data reach them (REACH), ← Back]`);
          return `View → #/view/${name}: heading, badge 'completed'; Max Force 500 N, Max Displacement 100 mm, W×T 4 × 1.5 mm; Motion Life-Motion, Started/Completed local, Data points ${series.n}, Gauge length ${want['Gauge length']}; ` +
            `Force, Actual / Setpoint / Expected (G-code) and Stress–Strain charts, each under a zoom strip with 'Reset zoom'; no Max Force / Max Displacement line ` +
            `(the data never reach 500 N or 100 mm), while REACH's data reach its 4 N / 0.1 mm and both lines are drawn; ← Back → #/runs`;
        });

        // ── HIL-VIEW-02 ──
        await b.check('HIL-VIEW-02', async () => {
          await page.goto(`${APP_URL}#/view/999999`);
          await page.locator('.panel.fault').waitFor({ timeout: DEVICE_WAIT_MS });
          const missing = ((await page.locator('.panel.fault').textContent()) ?? '').trim();
          const missingBack = await page.getByRole('button', { name: '← Back' }).isVisible();
          await page.goto(`${APP_URL}#/runs`);
          await page.goto(`${APP_URL}#/view/ZEROW`);
          await page.getByRole('heading', { name: 'ZEROW', exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
          await page.locator('[data-testid="chart-force"] canvas').first().waitFor({ timeout: DEVICE_WAIT_MS });
          const ss = page.getByTestId('chart-stress-strain');
          const ssText = ((await ss.textContent()) ?? '').trim();
          const ssCanvas = await ss.locator('canvas').count();
          assert(missing === 'Test run not found.' && missingBack, `#/view/999999 shows ${JSON.stringify(missing)} (← Back ${missingBack})`);
          assert(view02.noData === 'No data file — download the run first.' && view02.noDataBack,
            `the bench run, completed and not downloaded, showed ${JSON.stringify(view02.noData)} (← Back ${view02.noDataBack})`);
          assert(ssText.includes('No valid stress–strain data (needs sample width × thickness).') && ssCanvas === 0,
            `zero width: the stress-strain panel reads ${JSON.stringify(ssText)} with ${ssCanvas} canvas(es)`);
          return `#/view/999999: 'Test run not found.' + ← Back; bench run ${name} completed, not downloaded: '${view02.noData}' + ← Back (which returned to #/runs); ZEROW (width 0): '${ssText.slice(-70)}', no stress-strain canvas, the force chart drawn`;
        });
      } catch (err) {
        crash = err;
      } finally {
        await safeStop(page);
        await browser.close();
      }
      b.finish(crash);
    },
  };
}

// ═════════════════════ HIL-GAPS-DATA-CAL: motor calibration ═════════════════════

/** Settings → the Motor calibration panel. */
const calPanel = (page) => page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Motor calibration', exact: true }) });

/**
 * Press one calibration button ('check' or 'motion') and wait for it to read
 * its idle label again. `stopAt`: press the global STOP 150 ms after the
 * button first reads that text. Returns the label trail and the report.
 */
async function runCal(page, which, { stopAt = null, timeoutMs = 150_000 } = {}) {
  const panel = calPanel(page);
  const idle = which === 'check' ? 'Run check' : 'Run motion calibration';
  const button = panel.locator('button.primary').nth(which === 'check' ? 0 : 1);
  await button.waitFor({ timeout: DEVICE_WAIT_MS });
  await until(async () => (await button.textContent()) === idle && (await button.isEnabled()), { what: `${idle} enabled`, timeoutMs: 10_000 });
  await page.evaluate(() => {
    window.__w.cal = [];
  });
  await press(button);
  let stopped = null;
  if (stopAt) {
    await page.waitForFunction((t) => window.__w.cal.some((e) => e.text === t), stopAt, { timeout: timeoutMs, polling: 20 });
    await waitPageTime(page, 150);
    await press(page.getByTestId('estop'));
    stopped = Date.now();
  }
  await page.waitForFunction(
    ({ w, idleText }) => window.__w.cal.filter((e) => e.which === w).some((e) => e.text !== idleText) &&
      window.__w.cal.filter((e) => e.which === w).at(-1)?.text === idleText,
    { w: which, idleText: idle },
    { timeout: timeoutMs, polling: 100 },
  );
  const texts = (await page.evaluate(() => window.__w.cal)).filter((e) => e.which === which);
  const id = which === 'check' ? 'calibration-result' : 'motion-result';
  const result = panel.getByTestId(id);
  await result.waitFor({ timeout: DEVICE_WAIT_MS });
  const text = (await result.innerText()).replace(/\s+/g, ' ').trim();
  const one = async (tid) => {
    const l = panel.getByTestId(tid);
    return (await l.count()) ? ((await l.innerText()) ?? '').trim() : null;
  };
  const report = {
    text,
    headline: ((await result.locator('.badge').first().textContent()) ?? '').trim(),
    measured: await one('measured-counts'),
    expected: await one('expected-counts'),
    lost: await one('lost-motion'),
    tracking: await one('tracking-summary'),
    gains: await one('suggested-gains'),
    accel: await one('acceleration-verdict'),
    rows: [],
  };
  if (which === 'motion') {
    const summary = result.locator('summary', { hasText: 'Each move' });
    if (await summary.count()) {
      await press(summary);
      report.rows = await result.locator('details table tbody tr').evaluateAll((trs) =>
        trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())),
      );
    }
  }
  const hint = await panel.locator('p.muted').allTextContents();
  return { texts, report, stopped, hint: hint.map((x) => x.trim()) };
}

/** The motion calibration button's state and the hint under it. */
async function motionGate(page) {
  const panel = calPanel(page);
  const button = panel.locator('button.primary').nth(1);
  const hints = (await panel.locator('p.muted').allTextContents()).map((x) => x.trim());
  return { disabled: await button.isDisabled(), text: ((await button.textContent()) ?? '').trim(), hints };
}

/** The machine's encoder position, after it has held still (5 um) for 0.5 s. */
async function restPosition(page) {
  return page.evaluate(async () => {
    const win = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 15_000) {
      const s = globalThis.__madLive?.latest();
      if (s) win.push([performance.now(), s.machinePosition]);
      while (win.length && performance.now() - win[0][0] > 500) win.shift();
      if (win.length > 10 && performance.now() - t0 > 600) {
        const xs = win.map((w) => w[1]);
        if (Math.max(...xs) - Math.min(...xs) < 0.005) return xs.at(-1);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    return null;
  });
}

const PASSED_UNSAVED = 'The check passed on steps/mm the machine has not saved. Write them to the device, restart the machine, and run the check again.';
const CHECK_FIRST = 'Run the drive and encoder check first: this moves closed loop on the steps/mm saved on the machine.';

function calScenario(H) {
  const ID = 'HIL-GAPS-DATA-CAL';
  const IDS = ['HIL-CAL-01', 'HIL-CAL-08'];
  return {
    id: ID,
    name: 'Motor calibration on the bench: the check, the gate, the 19-move motion calibration, gains, no stall, no jump, nothing written; STOP mid-run',
    async run() {
      const { assert } = H;
      const bench = H.machine().config;
      if (!bench) throw new Error('the runner has not read the bench profile (hilPreflight)');
      const enc = Number(bench['Encoder (step/mm)']);
      const servo = Number(bench['Servo (step/mm)']);
      const vMax = Number(bench['Velocity Max (mm/s)']);
      const aMax = Number(bench['Acceleration Max (mm/s^2)']);
      const pMax = Number(bench['Position Max (mm)']);
      const { browser, page, errors } = await newSilPage();
      const b = book(H, ID, IDS, errors);
      await page.addInitScript(installWatchers);
      let crash = null;
      const k = {};
      try {
        await connectToSil(page);
        await H.reboot(page);
        const sessionMark = await wallMs(page);
        k.before = await readProfile(page);
        await H.prepareManualControl(page);
        // The reboot made this the power-up point: until the first Home the
        // travel is 0 (here) to Position Max, and the check's back leg and the
        // calibration's -L legs go below their start. Park at Machine 10 mm
        // first, so every leg stays inside the travel (5..15 mm).
        k.parkFrom = (await restPosition(page)) ?? NaN;
        if (!(k.parkFrom >= 10 - 0.5 && k.parkFrom <= 10 + 0.5)) {
          const d = 10 - k.parkFrom;
          if (!Number.isFinite(d) || Math.abs(d) > 60) throw new Error(`HARNESS: machine position ${k.parkFrom} mm; not parking at 10 mm from there`);
          const ok = await page.evaluate(async (mm) => {
            const { useStore } = await import('/src/store/useStore.ts');
            return (await useStore.getState().manualMove(mm, 10)).outcome === 'accepted';
          }, Math.round(d * 1000) / 1000);
          const at = await restPosition(page);
          if (!ok || !(Math.abs(at - 10) <= 0.05)) throw new Error(`HARNESS: parking at Machine 10 mm from ${f3(k.parkFrom)} mm ended at ${at} (jog ${ok ? 'accepted' : 'refused'})`);
        }
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          window.__faults = [];
          let last = useStore.getState().machineState?.faultedReason ?? null;
          window.__faultOff = useStore.subscribe((s) => {
            const f = s.machineState?.faultedReason ?? null;
            if (f !== last) {
              last = f;
              window.__faults.push({ t: Date.now(), f, motion: s.machineState?.motionEnabled ?? null });
            }
          });
        });
        await page.goto(`${APP_URL}#/settings`);
        const cfg = configPanel(page);
        const panel = calPanel(page);
        await panel.waitFor({ timeout: DEVICE_WAIT_MS });
        await settledValue(page, fieldIn(cfg, 'Name'));
        k.panelText = (await panel.innerText()).replace(/\s+/g, ' ');
        k.fields = await panel.locator('label.field').allTextContents();
        k.gate0 = await motionGate(page);
        // The gate: steps/mm typed but not written; then a mismatch.
        await fieldIn(cfg, 'Encoder (step/mm)').fill(String(enc + 1));
        k.checkUnsaved = await runCal(page, 'check');
        k.gateUnsaved = await motionGate(page);
        await fieldIn(cfg, 'Encoder (step/mm)').fill(String(Math.round(enc * 1.25)));
        k.checkBad = await runCal(page, 'check');
        k.gateBad = await motionGate(page);
        await fieldIn(cfg, 'Encoder (step/mm)').fill(String(enc));
        k.encoderBack = await fieldIn(cfg, 'Encoder (step/mm)').inputValue();
        // The check on the saved steps/mm.
        k.posBefore = await restPosition(page);
        k.check = await runCal(page, 'check');
        k.gateOk = await motionGate(page);
        // The first closed-loop move after the open-loop (G124) legs: a 1 mm jog, watched from here.
        k.jog = await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          const out = [];
          const t0 = performance.now();
          const rec = (async () => {
            while (performance.now() - t0 < 2500) {
              const s = globalThis.__madLive?.latest();
              if (s) out.push([Math.round(performance.now() - t0), s.machinePosition]);
              await new Promise((r) => setTimeout(r, 20));
            }
          })();
          await new Promise((r) => setTimeout(r, 100));
          const ok = (await useStore.getState().manualMove(1, 5)).outcome === 'accepted';
          await rec;
          const start = out[0][1];
          const d = out.map((p) => p[1] - start);
          const tail = d.slice(-10);
          return { ok, samples: out.length, minMm: Math.min(...d), maxMm: Math.max(...d), endMm: tail.reduce((a, c) => a + c, 0) / tail.length };
        });
        await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          await useStore.getState().manualMove(-1, 5);
        });
        await restPosition(page);
        // Motion calibration.
        k.trackStart = await restPosition(page);
        k.motion = await runCal(page, 'motion');
        k.posAfter = await restPosition(page);
        k.faults = await page.evaluate(() => {
          window.__faultOff?.();
          return window.__faults;
        });
        // STOP during motion calibration (the check stays passed in this session).
        k.stop = await runCal(page, 'motion', { stopAt: 'Move 3 of 19…' });
        k.motionAfterStop = await page.evaluate(async () => {
          const { useStore } = await import('/src/store/useStore.ts');
          return useStore.getState().machineState?.motionEnabled ?? null;
        });
        await dropGuard(page);
        k.after = await readProfile(page);
        k.writes = entriesSince(await H.appLogEntries(page), sessionMark, 'proto', 'tx').filter((e) => String(e.msg ?? '').startsWith('WRITE_MACHINE_CONFIGURATION')).length;
        const c = k.check.report;
        const m = k.motion.report;
        const checkTexts = k.check.texts.map((e) => e.text).filter((t, i, all) => t !== 'Starting…' && (i === 0 || t !== all[i - 1]));
        const motionTexts = k.motion.texts.map((e) => e.text).filter((t, i, all) => t !== 'Starting…' && (i === 0 || t !== all[i - 1]));
        const lagMs = Number(/drive lag (-?[\d.]+) ms/.exec(c.text)?.[1] ?? NaN);

        // ── HIL-CAL-01 ──
        await b.check('HIL-CAL-01', async () => {
          const wantCheck = ['taking up slack…', 'driving forward…', 'taking up slack…', 'driving back…', 'Run check'];
          const wantMotion = [...Array.from({ length: 19 }, (_, i) => `Move ${i + 1} of 19…`), 'Run motion calibration'];
          assert(/5 mm each way at\s*1 mm\/s/.test(k.panelText), `the panel does not say the check is 5 mm each way at 1 mm/s: ${k.panelText.slice(0, 300)}`);
          assert(!k.fields.some((x) => /Check distance|Check speed/.test(x)), `the Check distance / speed fields are still there: ${JSON.stringify(k.fields)}`);
          assert(JSON.stringify(checkTexts) === JSON.stringify(wantCheck), `the Run check button read ${JSON.stringify(checkTexts)}`);
          assert(c.headline === 'pass' && c.text.includes('Calibration passed'), `the check: ${c.text.slice(0, 300)}`);
          const pulses = Number(/Sent (\d+) pulses each way/.exec(c.text)?.[1] ?? NaN);
          const expected = Math.round(pulses * (enc / servo));
          assert(pulses === Math.round(5 * servo) && pulses === 32000, `sent ${pulses} pulses for 5 mm at ${servo}/mm (want 32000)`);
          assert(Number(c.expected) === expected && expected === 12000, `expected-counts ${c.expected}, ${pulses} × ${enc}/${servo} = ${expected}`);
          const measured = Number(c.measured);
          assert(Math.abs(measured / expected - 1) < 0.02, `the encoder moved ${measured} counts, ${expected} expected`);
          assert(c.lost && c.lost !== '—' && /^-?\d+ counts? \(-?[\d.]+ µm\)$/.test(c.lost), `lost motion reads ${JSON.stringify(c.lost)}`);
          assert(Number.isFinite(lagMs), `no drive lag in: ${c.text.slice(0, 300)}`);
          assert(k.gateOk.disabled === false, `'Run motion calibration' did not unlock after the check passed (${JSON.stringify(k.gateOk)})`);
          assert(JSON.stringify(motionTexts) === JSON.stringify(wantMotion), `the Run motion calibration button read ${JSON.stringify(motionTexts)}`);
          const stopUm = Number(/Stops within ±([\d.]+) µm/.exec(m.tracking ?? '')?.[1] ?? NaN);
          assert(stopUm < 5, `tracking: ${m.tracking}`);
          assert(/^(pass|too high)/.test(m.accel ?? ''), `no acceleration verdict: ${JSON.stringify(m.accel)}`);
          assert(/^Servo Kp [\d.]+ \/s, Servo Ki [\d.]+ \/s²/.test(m.gains ?? ''), `suggested gains: ${JSON.stringify(m.gains)}`);
          const faults = k.faults.filter((x) => x.f !== 0 && x.f !== null);
          assert(faults.length === 0, `faults during the runs: ${JSON.stringify(faults)}`);
          const j = k.jog;
          assert(j.ok && j.samples > 20, `the jog after the check: ack ${j.ok}, ${j.samples} live samples`);
          assert(j.minMm >= -0.02 && j.maxMm <= 1.1 && Math.abs(j.endMm - 1) <= 0.05,
            `the jog after the open-loop legs went ${f3(j.minMm)}..${f3(j.maxMm)} mm and ended at ${f3(j.endMm)} mm (wanted +1)`);
          const changed = profileDiff(k.before, k.after);
          assert(k.after && changed.length === 0, `the profile changed: ${changed.join(', ')}`);
          assert(k.writes === 0, `${k.writes} WRITE_MACHINE_CONFIGURATION requests in the session`);
          if (lagMs < 0) {
            throw new Error(`BUG-72: the check reported a negative drive lag (${lagMs} ms); everything else held: 'pass' ${pulses} pulses → ${measured} counts`);
          }
          return `'5 mm each way at 1 mm/s', no Check distance/speed fields; Run check read ${checkTexts.join(' / ')}; 'pass': ${pulses} pulses → ${measured} counts ` +
            `(expected ${expected}, ${((measured / expected - 1) * 100).toFixed(2)}%), lost motion ${c.lost}, drive lag ${lagMs} ms; Run motion calibration unlocked, read Move 1..19 of 19; ` +
            `${m.tracking}; ${m.accel.slice(0, 60)}…; ${m.gains}; no fault; the next closed-loop jog after G124: ${f3(j.minMm)}..${f3(j.maxMm)} mm, ended +${f3(j.endMm)} mm; profile identical before/after, 0 profile writes`;
        });

        // ── HIL-CAL-08 ──
        await b.check('HIL-CAL-08', async () => {
          assert(k.encoderBack === String(enc), `the Encoder field was left at ${k.encoderBack}`);
          assert(k.gate0.disabled && k.gate0.hints.includes(CHECK_FIRST), `before any check: ${JSON.stringify(k.gate0)}`);
          const cu = k.checkUnsaved.report;
          assert(cu.headline === 'pass' && k.gateUnsaved.disabled && k.gateUnsaved.hints.includes(PASSED_UNSAVED),
            `Encoder ${enc + 1} typed, not written: check '${cu.headline}', motion ${JSON.stringify(k.gateUnsaved)}`);
          assert(k.checkBad.report.headline !== 'pass' && k.gateBad.disabled && k.gateBad.hints.includes(CHECK_FIRST),
            `Encoder ${Math.round(enc * 1.25)} typed: check '${k.checkBad.report.headline}' (${k.checkBad.report.text.slice(0, 120)}), motion ${JSON.stringify(k.gateBad)}`);
          const L = Math.round(0.1 * pMax * 500) / 500;
          const vSlow = Math.round(Math.min(1, 0.05 * vMax) * 1000) / 1000;
          const labels = [];
          for (const share of [0.25, 0.5, 0.75, 1]) {
            const v = Math.round(share * vMax * 1000) / 1000;
            labels.push(`+${L / 2} mm at ${v} mm/s`, `−${L} mm at ${v} mm/s`, `+${L / 2} mm at ${v} mm/s`);
          }
          labels.push(`+1 mm at ${vSlow} mm/s`, `−1 mm at ${vSlow} mm/s`, '+0.1 mm', '+0.1 mm (same way)', '−0.2 mm', '+0.01 mm', '−0.01 mm');
          const rows = m.rows;
          assert(rows.length === 19, `${rows.length} rows under 'Each move'`);
          const badRows = rows.filter((r, i) =>
            r[0] !== labels[i] || [r[1], r[2], r[3]].some((x) => !Number.isFinite(Number(x)) || x === '') ||
            !(r[4] === '—' || r[4] === '< 15' || Number.isFinite(Number(r[4]))));
          assert(badRows.length === 0, `move rows ${JSON.stringify(badRows)} (labels wanted ${JSON.stringify(labels)})`);
          assert(Number.isFinite(k.trackStart) && Number.isFinite(k.posAfter) && Math.abs(k.posAfter - k.trackStart) <= 0.01,
            `motion calibration started at ${f3(k.trackStart)} and ended at ${f3(k.posAfter)} mm`);
          const kp = Number(/Servo Kp ([\d.]+) \/s/.exec(m.gains ?? '')?.[1] ?? NaN);
          const ki = Number(/Servo Ki ([\d.]+) \/s²/.exec(m.gains ?? '')?.[1] ?? NaN);
          const env = aMax / vMax;
          const capAt = (lag) => Math.round(Math.max(2, Math.min(env, 0.5 / (lag / 1000))) * 100) / 100;
          const [kpLo, kpHi] = Number.isFinite(lagMs) && lagMs > 0 ? [capAt(lagMs + 0.05), capAt(Math.max(0.001, lagMs - 0.05))] : [Math.round(Math.max(2, env) * 100) / 100, Math.round(Math.max(2, env) * 100) / 100];
          assert(kp >= 2 && kp >= kpLo - 0.005 && kp <= kpHi + 0.005, `Kp ${kp}: wanted max(2, min(Amax/Vmax ${env.toFixed(3)}, 0.5/lag ${lagMs} ms)) = ${kpLo}..${kpHi}`);
          const biasOn = /Moves end [\d.]+ µm (short|past) on average/.test(m.text);
          const biasOff = m.text.includes('Moves end on target without a steady bias');
          assert(biasOn !== biasOff, `the gains' notes say neither or both of bias / no bias: ${m.text.slice(-500)}`);
          const kiWant = biasOn ? Math.round(((kp * kp) / 8) * 100) / 100 : 0;
          assert(Math.abs(ki - kiWant) <= 0.011, `Ki ${ki}, wanted ${kiWant} (${biasOn ? 'bias noted' : 'no bias'})`);
          const s = k.stop.report;
          assert(s.text.includes('Stopped: motion was disabled.'), `STOP during move 3: ${s.text.slice(0, 500)}`);
          assert(k.motionAfterStop === false, `motion after STOP: ${k.motionAfterStop}`);
          return `gate: before any check '${CHECK_FIRST.slice(0, 40)}…'; Encoder ${enc + 1} typed → check passed but '${PASSED_UNSAVED.slice(0, 45)}…', disabled; ` +
            `Encoder ${Math.round(enc * 1.25)} → check '${k.checkBad.report.headline}', disabled; run: 19 moves ${labels.slice(0, 3).join(', ')} … ${labels.slice(-1)} ` +
            `(L ${L} = 10% of ${pMax}), each with stop error, peak following, overshoot, settle; ${f3(k.trackStart)} → ${f3(k.posAfter)} mm; ` +
            `${(m.accel ?? '').slice(0, 50)}…; Kp ${kp} = max(2, min(${aMax}/${vMax}, 0.5/${lagMs} ms)), Ki ${ki} (${biasOn ? 'bias' : 'no bias'}); ` +
            `STOP at move 3 → 'Stopped: motion was disabled.', motion off. Not provokable here: the +2 mm overtravel stop and a refused move`;
        });
      } catch (err) {
        crash = err;
      } finally {
        await dropGuard(page).catch(() => {});
        await safeStop(page);
        await browser.close();
      }
      b.finish(crash);
    },
  };
}

// ═══════════════════ HIL-GAPS-DATA-UI: profiles and History ═══════════════════

function uiScenario(H) {
  const ID = 'HIL-GAPS-DATA-UI';
  const IDS = ['HIL-PROF-01', 'HIL-PROF-03', 'HIL-PROF-05', 'HIL-HIST-06', 'HIL-HIST-05'];
  return {
    id: ID,
    name: 'Sample and motion profiles saved, reloaded and loaded; the G-code preview; History paging, refresh, empty folder and delete confirmation',
    async run() {
      const { assert } = H;
      const { browser, page, errors } = await newSilPage();
      const b = book(H, ID, IDS, errors);
      await page.addInitScript(installPickerCounter);
      let crash = null;
      const nav = (label) => page.locator('nav.nav a', { hasText: label });
      const panelOf = (heading) => page.locator('.panel').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
      try {
        // Connected (no motion): the New test runner is on Control and only there while connected.
        await connectToSil(page);
        await page.goto(`${APP_URL}#/profiles`);
        await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });

        // ── HIL-PROF-01 ──
        await b.check('HIL-PROF-01', async () => {
          const editor = panelOf('Editor');
          const saved = panelOf('Saved sample profiles');
          await editor.waitFor({ timeout: DEVICE_WAIT_MS });
          const fields = [
            ['Max force (N)', '4'],
            ['Max velocity (mm/s)', '10'],
            ['Max displacement (mm)', '20'],
            ['Sample width (mm)', '6.5'],
            ['Sample thickness (mm)', '2'],
            ['Sample name', 'HIL-AL-01'],
          ];
          for (const [label, value] of fields) {
            const input = fieldIn(editor, label);
            await input.click();
            await page.keyboard.press('ControlOrMeta+A');
            await page.keyboard.type(value);
          }
          const notes = await maxNotificationId(page);
          const saveBtn = page.getByTestId('save-sample-profile');
          await press(saveBtn);
          const flash = await until(async () => (((await saveBtn.textContent()) ?? '').trim() === 'Saved ✓' ? Date.now() : null), { timeoutMs: 2000, pollMs: 30 }).catch(() => null);
          const said = editor.locator('p.save-ok');
          await said.waitFor({ timeout: DEVICE_WAIT_MS });
          const message = ((await said.textContent()) ?? '').trim();
          const back = flash ? await until(async () => (((await saveBtn.textContent()) ?? '').trim() === 'Save sample profile' ? Date.now() : null), { timeoutMs: 5000, pollMs: 50 }).catch(() => null) : null;
          const toasts = (await notificationsSince(page, notes)).map((n) => `${n.type} ${n.msg}`);
          const row = saved.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: /^HIL-AL-01$/ }) });
          await row.waitFor({ timeout: DEVICE_WAIT_MS });
          const cells = (await row.locator('td').allTextContents()).map((s) => s.trim());
          let file = null;
          const dir = await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            return (await dataStore.getSampleProfiles()).find((p) => p.name === 'HIL-AL-01') ?? null;
          });
          file = dir;
          const local = await page.evaluate((iso) => new Date(iso).toLocaleString(), file?.createdAt);
          assert(/^Saved "HIL-AL-01" at .+\.$/.test(message), `the editor says ${JSON.stringify(message)}`);
          assert(flash && back && back - flash >= 2000 && back - flash <= 3500, `'Saved ✓' ${flash ? `lasted ${back ? back - flash : '>5000'} ms` : 'never showed'}`);
          assert(toasts.includes('SUCCESS Sample profile saved.'), `toasts ${JSON.stringify(toasts)}`);
          assert(cells[1] === '4 N', `Max Force cell ${JSON.stringify(cells[1])}`);
          assert(file && Math.abs(Date.now() - Date.parse(file.createdAt)) < 120_000 && cells[2] === local, `Created ${JSON.stringify(cells[2])}, file createdAt ${file?.createdAt} (local ${local})`);
          const wantProfile = { maxForce: 4, maxVelocity: 10, maxDisplacement: 20, sampleWidth: 6.5, sampleThickness: 2, serial: 'HIL-AL-01' };
          assert(JSON.stringify(file.profile) === JSON.stringify(wantProfile), `the saved file holds ${JSON.stringify(file.profile)}`);
          // Reload: the folder comes back from IndexedDB, not from a new pick (which would empty it).
          const picks = () => page.evaluate(() => Number(sessionStorage.getItem('__picks') || 0));
          const picksBefore = await picks();
          await dropGuard(page);
          await page.reload();
          await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
          await press(nav('Sample profiles'));
          await row.waitFor({ timeout: DEVICE_WAIT_MS });
          const gate = await page.getByTestId('data-folder-gate').count();
          const picksAfter = await picks();
          const empty = [];
          for (const [label] of fields) empty.push(await fieldIn(editor, label).inputValue());
          const cellsAfter = (await row.locator('td').allTextContents()).map((s) => s.trim());
          assert(gate === 0 && picksAfter === picksBefore, `after the reload the gate is ${gate ? 'up' : 'down'}, the picker ran ${picksAfter - picksBefore} more time(s)`);
          assert(cellsAfter[1] === '4 N', `after the reload the row reads ${JSON.stringify(cellsAfter)}`);
          await press(row.getByRole('button', { name: 'Load', exact: true }));
          const want = JSON.stringify(fields.map((f) => f[1]));
          let loaded = [];
          const t0 = Date.now();
          while (Date.now() - t0 < 3000) {
            loaded = [];
            for (const [label] of fields) loaded.push(await fieldIn(editor, label).inputValue());
            if (JSON.stringify(loaded) === want) break;
            await waitPageTime(page, 100);
          }
          assert(JSON.stringify(loaded) === want, `3 s after Load the editor reads ${JSON.stringify(loaded)}`);
          return `'Saved ✓' for ${back - flash} ms, '${message}' (save-ok), toast 'Sample profile saved.'; row HIL-AL-01 | 4 N | ${cells[2]}; the file holds the five values; ` +
            `after a reload (no new folder pick) the editor reads ${JSON.stringify(empty)} and the row is still listed; Load fills 4, 10, 20, 6.5, 2, HIL-AL-01`;
        });

        // ── HIL-PROF-03 ──
        const motionPanel = panelOf('Motion profile');
        await b.check('HIL-PROF-03', async () => {
          await press(nav('Motion profiles'));
          await motionPanel.waitFor({ timeout: DEVICE_WAIT_MS });
          await fieldIn(motionPanel, 'Name').fill('HIL-M1');
          await fieldIn(motionPanel, 'Description').fill('ramp');
          const move = motionPanel.locator('.move-row').first();
          await fieldIn(move, 'Position (mm)').fill('5');
          await fieldIn(move, 'Velocity (mm/s)').fill('2');
          const notes = await maxNotificationId(page);
          const saveBtn = page.getByTestId('save-motion-profile');
          await press(saveBtn);
          const flashed = await until(async () => ((await saveBtn.textContent()) ?? '').trim() === 'Saved ✓', { timeoutMs: 2000, pollMs: 30 }).catch(() => false);
          const said = page.getByTestId('create-message');
          await said.waitFor({ timeout: DEVICE_WAIT_MS });
          const message = ((await said.textContent()) ?? '').trim();
          const cls = await said.getAttribute('class');
          const toasts = (await notificationsSince(page, notes)).map((n) => `${n.type} ${n.msg}`);
          const loadSelect = motionPanel.locator('select').filter({ has: page.locator('option', { hasText: 'Load saved profile…' }) });
          await loadSelect.locator('option', { hasText: /^HIL-M1 — ramp$/ }).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
          const loadOptions = (await loadSelect.locator('option').allTextContents()).map((s) => s.trim());
          await press(nav('Control'));
          const runner = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'New test', exact: true }) });
          const motionSelect = runner.locator('select').filter({ has: page.locator('option', { hasText: 'Select motion profile…' }) });
          const opt = motionSelect.locator('option', { hasText: /^HIL-M1 — ramp$/ });
          await opt.waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
          await motionSelect.selectOption(await opt.getAttribute('value'));
          const selected = await motionSelect.inputValue();
          await press(nav('Motion profiles'));
          await motionPanel.waitFor({ timeout: DEVICE_WAIT_MS });
          const mp = { name: 'Imported-MP', description: '', sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: 250 } }] }] };
          await page.locator('input[accept*=".mp"]').setInputFiles({ name: 'Imported-MP.mp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mp)) });
          await until(async () => (await fieldIn(motionPanel, 'Name').inputValue()) === 'Imported-MP', { what: 'the import filling Name' });
          const importMsg = ((await said.textContent()) ?? '').trim();
          const time = await fieldIn(motionPanel.locator('.move-row').first(), 'Time (ms)').inputValue();
          // An old-format .mp is refused.
          // The editor holds the unsaved import: replacing it asks first (window.confirm), and the operator agrees.
          page.once('dialog', (d) => d.accept());
          const old = { name: 'Old-MP', description: '', sets: [{ name: 'S', executions: 1, moves: [{ moveType: 'linear', absoluteOrRelative: 'relative', moveParameters: { position: 0, velocity: 2, distance: 5, time: 0 } }] }] };
          await page.locator('input[accept*=".mp"]').setInputFiles({ name: 'Old-MP.mp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(old)) });
          const oldMsg = await until(async () => {
            const t = ((await said.textContent()) ?? '').trim();
            return t.startsWith('Motion profile not imported') ? t : null;
          }, { timeoutMs: 3000 }).catch(async () => ((await said.textContent()) ?? '').trim());
          await dropGuard(page);
          assert(/^Saved "HIL-M1" at .+\.$/.test(message) && /\bsave-ok\b/.test(cls ?? ''), `Save says ${JSON.stringify(message)} (${cls})`);
          assert(flashed, "the Save button never read 'Saved ✓'");
          assert(toasts.includes('SUCCESS Motion profile saved.'), `toasts ${JSON.stringify(toasts)}`);
          assert(loadOptions.includes('HIL-M1 — ramp'), `Load saved profile… lists ${JSON.stringify(loadOptions)}`);
          assert(selected !== '', 'the New test motion select took no value');
          assert(importMsg === 'Motion profile imported (not yet saved).' && time === '250', `after the import: ${JSON.stringify(importMsg)}, Time (ms) ${time}`);
          assert(/^Motion profile not imported: set 1, move 1 uses "absoluteOrRelative"/.test(oldMsg), `an old-format .mp: ${JSON.stringify(oldMsg)}`);
          return `'Saved ✓', '${message}' (save-ok), toast 'Motion profile saved.'; 'HIL-M1 — ramp' in Load saved profile… and in New test on Control (selected); ` +
            `Imported-MP.mp → Name 'Imported-MP', 'Motion profile imported (not yet saved).', Time (ms) 250; Old-MP.mp → '${oldMsg.slice(0, 90)}…'`;
        });

        // ── HIL-PROF-05 ──
        await b.check('HIL-PROF-05', async () => {
          // A profile with every move type, loaded into the editor.
          await writeFolder(page, {
            'motionProfiles/HIL-GC.json': {
              id: 'm-HIL-GC', name: 'HIL-GC', description: '', createdAt: new Date().toISOString(),
              profile: {
                name: 'HIL-GC', description: '',
                sets: [
                  set('Lines', 2, [lin(5, 2), lin(0, 2), dwell(500)]),
                  set('Sine', 2, [sine(1, 0.5)]),
                  set('Shapes', 1, [
                    { moveType: 'math', moveParameters: { position: 3, velocity: 2, time: 0, waveform: 'sigmoid', acceleration: 50 } },
                    { moveType: 'math', moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'chirp', amplitude: 0.5, frequency: 0.5, endFrequency: 1, duration: 4 } },
                  ]),
                ],
              },
            },
          });
          // Leave the editor (it lists saved profiles at mount) and come back. PROF-03 left the
          // import unsaved and the editor re-arms the unsaved-work guard on render, so answer
          // 'Leave' when it asks; the route must really change or the list stays stale.
          const leaveTo = async (label, route) => {
            await dropGuard(page);
            await press(nav(label));
            const leave = page.getByTestId('unsaved-leave');
            if (await leave.isVisible().catch(() => false)) await press(leave);
            await until(async () => page.evaluate(() => window.location.hash).then((h) => h.startsWith(`#/${route}`)), { what: `route #/${route}` });
          };
          await leaveTo('Sample profiles', 'profiles');
          await leaveTo('Motion profiles', 'create');
          await motionPanel.waitFor({ timeout: DEVICE_WAIT_MS });
          const load = motionPanel.locator('select').filter({ has: page.locator('option', { hasText: 'Load saved profile…' }) });
          await load.locator('option[value="m-HIL-GC"]').waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
          await load.selectOption('m-HIL-GC');
          await until(async () => (await fieldIn(motionPanel, 'Name').inputValue()) === 'HIL-GC', { what: 'HIL-GC loaded' });
          const preview = motionPanel.getByRole('button', { name: 'Preview G-code' });
          await press(preview);
          const modal = page.locator('.modal');
          await modal.waitFor({ timeout: DEVICE_WAIT_MS });
          const lines = ((await modal.locator('.code-block').textContent()) ?? '').split('\n');
          const g = lines.filter((l) => /^G\d/.test(l)).map((l) => l.split(';')[0].trim());
          const exec = ['G1 X5 F2', 'G1 X0 F2', 'G4 P500'];
          const iSig = lines.findIndex((l) => l.startsWith('; sigmoid to 3 mm at 2 mm/s, 50 mm/s2'));
          const iChirp = g.findIndex((l) => /^G123 A0\.5 F0\.5 C\d+ W0 E1$/.test(l));
          const iSine = g.indexOf('G123 A1 F0.5 C2 W0');
          const sigChain = lines.slice(iSig + 1).filter((l) => /^G/.test(l)).findIndex((l) => !/^G1 X[\d.]+ F[\d.]+$/.test(l));
          // A set with Executions N > 1 is written once inside 'O<n> REPEAT [N]' ... 'O<n> ENDREPEAT'.
          const iRep = lines.indexOf('O1 REPEAT [2]');
          const repBody = iRep >= 0 ? lines.slice(iRep + 1, iRep + 1 + exec.length + 1).map((l) => l.split(';')[0].trim()) : [];
          const setComments = lines.filter((l) => /^; Set \d+: /.test(l));
          const chart = await modal.evaluate((m) => {
            const h = [...m.querySelectorAll('h2')].some((x) => x.textContent === 'Distance vs Time');
            const c = m.querySelector('.uplot canvas');
            return { heading: h, canvas: c ? c.width : 0, shown: c ? c.getBoundingClientRect().width : 0 };
          });
          assert(lines[0] === '; Test Profile: HIL-GC', `the first line is ${JSON.stringify(lines[0])}`);
          assert(lines.filter((l) => l === 'G90 ; Set absolute positioning').length === 1 && !g.some((l) => l.startsWith('G91')), `G90 once, no G91: ${JSON.stringify(g.filter((l) => /^G9[01]/.test(l)))}`);
          assert(JSON.stringify(g.slice(1, 4)) === JSON.stringify(exec), `the linear moves and dwells: ${JSON.stringify(g.slice(1, 4))} (want ${JSON.stringify(exec)} once)`);
          assert(JSON.stringify(repBody) === JSON.stringify([...exec, 'O1 ENDREPEAT']) && lines.filter((l) => /^O\d+ (END)?REPEAT/.test(l)).length === 2,
            `set 1 (2 executions) as one repeated block: ${JSON.stringify(lines.filter((l) => /^O\d/.test(l)))}, body ${JSON.stringify(repBody)} (want 'O1 REPEAT [2]', ${exec.join(', ')}, 'O1 ENDREPEAT')`);
          assert(iSine === 4 && !/ [HLS][\d.]/.test(g[iSine]), `the sine: ${JSON.stringify(g[4])} (want 'G123 A1 F0.5 C2 W0' right after, no ramp, no H/L/S)`);
          assert(iSig > 0 && sigChain !== 0, `the sigmoid: comment at ${iSig}, then ${JSON.stringify(lines.slice(iSig + 1, iSig + 4))}`);
          assert(iChirp > iSine, `the chirp: ${JSON.stringify(g.filter((l) => l.startsWith('G123')))}`);
          assert(JSON.stringify(setComments) === JSON.stringify(['; Set 1: Lines (2 executions)', '; Set 2: Sine (2 executions)', '; Set 3: Shapes (1 executions)']),
            `set comments ${JSON.stringify(setComments)}`);
          const lastLine = lines.filter((l) => l.trim() !== '').at(-1);
          assert(lastLine === 'G122 ; Stop - signal test complete' && lines.filter((l) => l.startsWith('G122')).length === 1, `the program ends ${JSON.stringify(lastLine)}`);
          assert(chart.heading && chart.canvas > 0 && chart.shown > 0, `the Distance vs Time chart: ${JSON.stringify(chart)}`);
          const overlay = page.locator('.modal-overlay');
          const closed = async (how) => {
            await overlay.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
            assert((await overlay.count()) === 0, `${how} did not close the preview`);
          };
          await press(modal.getByRole('button', { name: 'Close' }));
          await closed('✕ (Close)');
          await press(preview);
          await modal.waitFor({ timeout: DEVICE_WAIT_MS });
          await page.keyboard.press('Escape');
          await closed('Escape');
          await press(preview);
          await modal.waitFor({ timeout: DEVICE_WAIT_MS });
          const hit = await page.evaluate(() => document.elementFromPoint(5, 5)?.className ?? null);
          assert(hit === 'modal-overlay', `(5, 5) is ${hit}, not the overlay`);
          await page.mouse.click(5, 5);
          await closed('a click on the overlay');
          await dropGuard(page);
          return `'; Test Profile: HIL-GC' first; 'G90 ; Set absolute positioning' once, no G91; G1 X5 F2, G1 X0 F2, G4 P500 once inside 'O1 REPEAT [2]' ... 'O1 ENDREPEAT'; '${g[iSine]}' (no ramp, no H/L/S); ` +
            `'${lines[iSig]}' then a G1 chain; '${g[iChirp]}'; set comments ${setComments.length}; 'G122 ; Stop - signal test complete' last and once; Distance vs Time drawn; ✕, Escape and the overlay each close it`;
        });

        // ── HIL-HIST-06 ──
        await b.check('HIL-HIST-06', async () => {
          const base = Date.now() - 2 * 3600_000;
          const runs = Array.from({ length: 12 }, (_, i) => {
            const n = i + 1;
            const testName = `HRUN${String(n).padStart(2, '0')}`;
            return {
              id: `h-${testName}`, testName, sampleProfileId: '', motionProfileId: '',
              sampleProfile: { maxForce: 10, maxVelocity: 0, maxDisplacement: 5, sampleWidth: 1, sampleThickness: 1, serial: n === 5 ? '' : `Smp-${testName}` },
              motionProfile: { name: `Mot-${testName}`, description: '', sets: [] },
              gcode: ['G90', 'G122'],
              startedAt: new Date(base + n * 60_000).toISOString(),
              status: 'completed',
            };
          });
          await chooseDataFolder(page);
          // No index.json: History rebuilds it from the run files.
          await writeFolder(page, Object.fromEntries(runs.map((r) => [`testRuns/${r.testName}.json`, r])));
          await press(nav('Test runs'));
          const history = panelOf('History');
          const trs = history.locator('tbody tr');
          await until(async () => (await trs.count()) === 10, { what: '10 History rows' });
          const read = () => trs.evaluateAll((rows) => rows.map((tr) => [...tr.querySelectorAll('td')].slice(0, 4).map((td) => td.textContent.trim())));
          const shown = await read();
          const byName = Object.fromEntries(runs.map((r) => [r.testName, r]));
          const locals = await page.evaluate((iso) => iso.map((x) => new Date(x).toLocaleString()), runs.map((r) => r.startedAt));
          const localOf = Object.fromEntries(runs.map((r, i) => [r.testName, locals[i]]));
          const order = shown.map((c) => c[0]);
          const wantOrder = runs.map((r) => r.testName).reverse().slice(0, 10);
          assert(JSON.stringify(order) === JSON.stringify(wantOrder), `the first page is ${JSON.stringify(order)}`);
          const cellOff = shown.filter(([n, s, m, t]) => s !== (byName[n].sampleProfile.serial || '—') || m !== `Mot-${n}` || t !== localOf[n]);
          assert(cellOff.length === 0, `rows ${JSON.stringify(cellOff)}`);
          const olderBtn = history.getByRole('button', { name: /^Load older runs/ });
          const olderText = ((await olderBtn.textContent()) ?? '').trim();
          assert(olderText === 'Load older runs (2 more)', `the pager reads ${JSON.stringify(olderText)}`);
          await press(olderBtn);
          await until(async () => (await trs.count()) === 12, { what: '12 rows after Load older' });
          assert((await olderBtn.count()) === 0, 'Load older is still there with every run shown');
          const r13 = { ...runs[0], id: 'h-HRUN13', testName: 'HRUN13', sampleProfile: { ...runs[0].sampleProfile, serial: 'Smp-HRUN13' }, motionProfile: { name: 'Mot-HRUN13', description: '', sets: [] }, startedAt: new Date().toISOString() };
          const index = JSON.parse((await readFolder(page, 'testRuns/index.json')) ?? '[]');
          assert(index.length === 12, `the rebuilt index has ${index.length} rows`);
          await writeFolder(page, {
            'testRuns/HRUN13.json': r13,
            'testRuns/index.json': [{ id: r13.id, testName: r13.testName, startedAt: r13.startedAt, status: 'completed', sampleProfileName: 'Smp-HRUN13', motionProfileName: 'Mot-HRUN13' }, ...index],
          });
          assert((await read())[0][0] === 'HRUN12', 'HRUN13 showed before Refresh');
          await press(history.getByRole('button', { name: 'Refresh', exact: true }));
          await until(async () => (await read())[0]?.[0] === 'HRUN13', { what: 'HRUN13 on top after Refresh' });
          await chooseDataFolder(page);
          await press(nav('Test runs'));
          await history.getByText('No test runs yet.', { exact: true }).waitFor({ timeout: DEVICE_WAIT_MS });
          assert((await trs.count()) === 0, 'rows in an empty folder');
          return `12 runs (no index): HRUN12..HRUN03 newest first, 'Load older runs (2 more)'; Sample = serial or '—' (HRUN05), Motion = name, Started = local datetime; Load older → 12 rows, no pager; Refresh shows HRUN13 on top; an empty folder: 'No test runs yet.'`;
        });

        // ── HIL-HIST-05 ──
        await b.check('HIL-HIST-05', async () => {
          const run = (testName, min) => ({
            id: `d-${testName}`, testName, sampleProfileId: '', motionProfileId: '',
            sampleProfile: { maxForce: 10, maxVelocity: 0, maxDisplacement: 5, sampleWidth: 1, sampleThickness: 1, serial: `Smp-${testName}` },
            motionProfile: { name: `Mot-${testName}`, description: '', sets: [] },
            gcode: ['G90', 'G122'], startedAt: new Date(Date.now() - min * 60_000).toISOString(),
            status: 'completed', dataFilePath: `testRuns/${testName}.csv`,
          });
          const csv0 = 'time_us,force_mN,position_nm,setpoint_nm\n0,0,0,0\n';
          await writeFolder(page, {
            'testRuns/DEL1.json': run('DEL1', 2), 'testRuns/DEL1.csv': csv0,
            'testRuns/DEL2.json': run('DEL2', 3), 'testRuns/DEL2.csv': csv0,
            'testRuns/KEEP1.json': run('KEEP1', 4), 'testRuns/KEEP1.csv': csv0,
          });
          // History reads the folder on Refresh (two nav clicks 10 ms apart
          // need not remount it).
          await press(nav('Test runs'));
          const history = panelOf('History');
          await press(history.getByRole('button', { name: 'Refresh', exact: true }));
          const rowOf = (name) => history.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^${name}$`) }) });
          await rowOf('DEL1').waitFor({ timeout: DEVICE_WAIT_MS });
          const dialog = page.getByRole('dialog', { name: 'Delete test run?' });
          const open = async (name) => {
            await press(rowOf(name).getByRole('button', { name: 'Delete', exact: true }));
            await dialog.waitFor({ timeout: DEVICE_WAIT_MS });
          };
          const kept = async (how) => {
            await dialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
            assert((await dialog.count()) === 0, `${how} left the dialog open`);
            assert((await rowOf('DEL1').count()) === 1, `${how} deleted the run`);
            assert((await readFolder(page, 'testRuns/DEL1.json')) !== null && (await readFolder(page, 'testRuns/DEL1.csv')) !== null, `${how} removed DEL1's files`);
          };
          await open('DEL1');
          const body = ((await dialog.locator('p').first().textContent()) ?? '').trim();
          assert(body === 'Permanently delete DEL1 and its data file? This cannot be undone.', `the dialog says ${JSON.stringify(body)}`);
          await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
          await kept('Cancel');
          await open('DEL1');
          await page.keyboard.press('Escape');
          await kept('Escape');
          await open('DEL1');
          const hit = await page.evaluate(() => document.elementFromPoint(5, 5)?.className ?? null);
          assert(hit === 'modal-overlay', `(5, 5) is ${hit}, not the overlay`);
          await page.mouse.click(5, 5);
          await kept('a click on the overlay');
          // Confirm, with the folder slowed so the in-progress dialog can be seen and poked.
          await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            if (!dataStore.__origDelete) dataStore.__origDelete = dataStore.deleteTestRun;
            dataStore.deleteTestRun = async (n) => {
              await new Promise((r) => setTimeout(r, 1500));
              return dataStore.__origDelete.call(dataStore, n);
            };
          });
          await open('DEL1');
          await press(page.getByTestId('confirm-delete'));
          await waitPageTime(page, 150);
          const confirm = page.getByTestId('confirm-delete');
          const busy = {
            text: ((await confirm.textContent()) ?? '').trim(),
            spinner: await confirm.locator('.spinner').count(),
            disabled: await confirm.isDisabled(),
            cancelDisabled: await dialog.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(),
          };
          await page.keyboard.press('Escape');
          await page.mouse.click(5, 5);
          await waitPageTime(page, 200);
          const stillOpen = await dialog.count();
          await dialog.waitFor({ state: 'detached', timeout: 8000 });
          await rowOf('DEL1').waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
          const index = JSON.parse((await readFolder(page, 'testRuns/index.json')) ?? '[]');
          assert(busy.text === 'Deleting…' && busy.spinner === 1 && busy.disabled && busy.cancelDisabled,
            `while deleting: ${JSON.stringify(busy)} (want 'Deleting…' with a spinner, Cancel disabled)`);
          assert(stillOpen === 1, 'Escape and an overlay click closed the dialog while it was deleting');
          assert((await readFolder(page, 'testRuns/DEL1.json')) === null && (await readFolder(page, 'testRuns/DEL1.csv')) === null, 'DEL1.json or DEL1.csv is still in the folder');
          assert(!index.some((r) => r.testName === 'DEL1') && index.some((r) => r.testName === 'KEEP1'), `index.json lists ${JSON.stringify(index.map((r) => r.testName))}`);
          assert((await rowOf('KEEP1').count()) === 1 && (await readFolder(page, 'testRuns/KEEP1.csv')) !== null, 'KEEP1 went too');
          // A delete that fails.
          await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            dataStore.deleteTestRun = async () => {
              throw new Error('the folder refused it (e2e)');
            };
          });
          const notes = await maxNotificationId(page);
          await open('DEL2');
          await press(page.getByTestId('confirm-delete'));
          const failToast = await until(async () => (await notificationsSince(page, notes)).find((n) => n.msg.startsWith('Could not delete DEL2')), { timeoutMs: 5000 }).catch(() => null);
          await page.evaluate(async () => {
            const { dataStore } = await import('/src/storage/DataStore.ts');
            dataStore.deleteTestRun = dataStore.__origDelete;
          });
          if (await dialog.count()) await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
          assert(failToast?.msg === 'Could not delete DEL2: the folder refused it (e2e)', `a failed delete said ${JSON.stringify(failToast)}`);
          return `'Delete test run?' / '${body}'; Cancel, Escape and an overlay click each keep the row and both files; confirm-delete read 'Deleting…' with a spinner and Cancel disabled, ` +
            `Escape and an overlay click did nothing until DEL1, its CSV and its index entry were gone, then the dialog closed; KEEP1 untouched; a failing delete toasts '${failToast.msg}'`;
        });
      } catch (err) {
        crash = err;
      } finally {
        await browser.close();
      }
      b.finish(crash);
    },
  };
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [cfgScenario(H), runScenario(H), calScenario(H), uiScenario(H)];
}

