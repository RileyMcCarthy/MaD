/**
 * HIL-SD-ERASE: erasing the SD card's runs from Settings on the real machine
 * (e2e/hil/behaviours.json: HIL-SD-09, -10, -11, -12).
 *
 *   HIL-SD-09  Erase SD card waits for motion off; its dialog warns plainly,
 *              names the runs of this data folder not downloaded, and focuses
 *              Cancel; confirmed, the machine erases and its notification
 *              says how many files it removed.
 *   HIL-SD-10  Every recording the card held before is gone: the app's
 *              recording check says so for each, and the run History knew of
 *              reads "not on the machine" with no Download data.
 *   HIL-SD-11  The machine configuration survives the erase and a reboot.
 *   HIL-SD-12  A test run after the erase runs, records without dropping
 *              samples, and downloads whole.
 *
 * The bench card holds every run the suite has ever recorded (~1,225 when
 * this was written, each a recording in /sd/test and a program in
 * /sd/gcode), so the erase is given minutes. It deletes them all: that is
 * the point, and nothing on the bench keeps runs on the card between
 * scenarios.
 *
 * The bench: a free-spinning motor (1 mm = 1 rev), no endstops or specimen.
 * Each run here is +2 mm and back at 2 mm/s from where the Sample position
 * is, under an in-page guard that presses STOP outside [start - 1, start + 4]
 * mm; motion is turned off in a finally on every path.
 */
import { APP_URL, DEVICE_WAIT_MS, press, waitPageTime } from '../fixtures.mjs';
import {
  COMPLETE,
  END_RE,
  fmt,
  keepArtifact,
  verdictBook,
  lin,
  dwell,
  sampleProfile,
  seed,
  liveMedian,
  storeState,
  maxNotificationId,
  notificationsSince,
  awaitNotification,
  awaitStill,
  recStart,
  recStop,
  span,
  guardStart,
  guardStop,
  disableMotion,
  onMachine,
  readyOnLive,
  selectProfiles,
  pressRun,
  awaitBadge,
  gotoHistory,
  rowOf,
  parseCsv,
  gotoLive,
  say,
} from './link-sd-lib.mjs';

const SAMPLE = sampleProfile('Erase-Sample');

/** +2 mm and back (3.0 s), from the Sample position `s0`. */
const motionFrom = (s0) => ({ name: 'Erase-Run', moves: [lin(s0 + 2, 2), dwell(1000), lin(s0, 2)] });

/** The machine's notification once the erase ends: done with its count, or stopped. */
const ERASED_RE = /^SD card erased: (\d+) files removed$/;
const ERASE_END_RE = /^SD card erase(d:| stopped)/;

/** How long the erase may take: every run the bench card holds, one file per card operation. */
const ERASE_TIMEOUT_MS = 15 * 60_000;

/** The firmware's own word that it dropped samples while recording. */
const DROPPED_RE = /Recording incomplete|falling behind/;

const WARNING =
  "This deletes every test run stored on the machine's SD card. Runs whose data has not been downloaded are " +
  'lost for good. The machine configuration is kept.';

const ids = ['HIL-SD-09', 'HIL-SD-10', 'HIL-SD-11', 'HIL-SD-12'];

/** Whether the card holds a recording named `name`, as the app checks it. */
const recordingExists = (page, name) =>
  page.evaluate(async (n) => {
    const { deviceClient } = await import('/src/device/session.ts');
    try {
      return await deviceClient.recordingExists(n);
    } catch (err) {
      return `error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }, name);

/** The machine configuration as the machine reports it now. */
const readConfig = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    await useStore.getState().refreshConfig();
    return useStore.getState().config;
  });

/** Download recording `name` through the app's device client. */
const download = (page, name) =>
  page.evaluate(async (n) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const r = await deviceClient.downloadTestFile(n);
    return { success: r.success, csv: r.csv ?? null, error: r.error ?? null };
  }, name);

/** The six-digit run names just below `name`: runs earlier scenarios likely left on the card. */
function earlierNames(name, count) {
  const n = Number.parseInt(name, 10);
  if (!Number.isFinite(n)) return [];
  return Array.from({ length: count }, (_, i) => n - 1 - i)
    .filter((k) => k > 0)
    .map((k) => String(k).padStart(name.length, '0'));
}

/** Run Erase-Run from Control's runner and watch it to its end. */
async function runOnce(H, page, label) {
  const p0 = await readyOnLive(H, page);
  await selectProfiles(page, SAMPLE.serial, 'Erase-Run');
  await recStart(page, label);
  await guardStart(page, { key: label, lo: p0 - 1, hi: p0 + 4 });
  const r = await pressRun(page);
  const end = r.started ? await awaitNotification(page, r.baseId, END_RE, 20_000) : null;
  await awaitStill(page, { timeoutMs: 8000 });
  const rows = await recStop(page, label);
  const trip = await guardStop(page, label);
  const badge = r.name ? await awaitBadge(page, r.name, 'completed', end ? 6000 : 1500) : '';
  // The recording closes after its logging tail.
  await waitPageTime(page, 1500);
  const notes = await notificationsSince(page, r.baseId);
  const s = span(rows);
  return { ...r, p0, end, badge, trip, peak: s.max - p0, notes };
}

/** Settings' Erase SD card row: the button, and why it cannot be pressed ('' when it can). */
async function eraseRow(page) {
  await page.goto(`${APP_URL}#/settings`);
  const button = page.getByTestId('erase-sd-card');
  await button.waitFor({ timeout: DEVICE_WAIT_MS });
  const blocked = page.getByTestId('erase-sd-card-blocked');
  return {
    button,
    enabled: await button.isEnabled(),
    blocked: (await blocked.count()) ? ((await blocked.textContent()) ?? '').trim() : '',
  };
}

/** Motion off, and the app showing it off. */
async function motionOff(page) {
  await disableMotion(page);
  const t0 = Date.now();
  while (Date.now() - t0 < DEVICE_WAIT_MS) {
    const st = (await storeState(page)).machineState;
    if (st && !st.motionEnabled && !st.testRunning) return;
    await waitPageTime(page, 200);
  }
  throw new Error('HARNESS: the machine did not report motion off');
}

/** The dialog as the operator reads it, and where the keyboard focus is. */
async function readDialog(page) {
  const text = async (id) => ((await page.getByTestId(id).textContent()) ?? '').trim();
  await page.getByTestId('erase-sd-card-warning').waitFor({ timeout: DEVICE_WAIT_MS });
  return {
    warning: await text('erase-sd-card-warning'),
    notDownloaded: await text('erase-sd-card-not-downloaded'),
    otherComputers: (await page.getByText("Runs recorded from another computer, or into another data folder, can't be checked.").count()) === 1,
    focus: await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? ''),
    confirm: await text('confirm-erase-sd-card'),
  };
}

async function eraseAndCheck(H, page, v) {
  await gotoLive(page);
  const s0 = (await liveMedian(page, 300)).samplePosition;
  if (!Number.isFinite(s0)) throw new Error('HARNESS: no live Sample Position to place the profile from');
  await seed(page, { samples: [SAMPLE], motions: [motionFrom(s0)] });

  // A run this data folder knows of and has not downloaded, so the dialog has one to name.
  const before = await runOnce(H, page, 'erase-before');
  say(`run before the erase: ${before.name}, '${before.end?.msg ?? before.message}'`);
  if (!before.started || before.end?.msg !== COMPLETE) {
    throw new Error(`HARNESS: the run before the erase did not complete (${before.message}; ${JSON.stringify(before.notes.map((n) => n.msg))})`);
  }

  // Recordings the card holds now: this run's, and any of the runs just before it.
  const candidates = [before.name, ...earlierNames(before.name, 5)];
  const held = [];
  for (const name of candidates) {
    if ((await recordingExists(page, name)) === true) held.push(name);
  }
  const config0 = await readConfig(page);

  // Motion is on after the run: the button waits for it to be off.
  const whileOn = await eraseRow(page);
  await motionOff(page);
  const whileOff = await eraseRow(page);

  let dialog = null;
  let end = null;
  let progressSeen = '';
  let baseId = 0;
  if (whileOff.enabled) {
    await press(whileOff.button);
    dialog = await readDialog(page);
    baseId = await maxNotificationId(page);
    await press(page.getByTestId('confirm-erase-sd-card'));
    const t0 = Date.now();
    for (;;) {
      const progress = page.getByTestId('erase-sd-card-progress');
      if (!progressSeen && (await progress.count())) progressSeen = ((await progress.textContent()) ?? '').trim();
      const hit = (await notificationsSince(page, baseId)).find((n) => ERASE_END_RE.test(n.msg));
      if (hit) {
        end = { ...hit, afterMs: Date.now() - t0 };
        break;
      }
      if (Date.now() - t0 > ERASE_TIMEOUT_MS) break;
      await waitPageTime(page, 1000);
    }
    say(`erase: ${end ? `'${end.msg}' after ${fmt(end.afterMs / 1000, 1)} s` : 'no outcome'}`);
  }
  const eraseNotes = baseId ? (await notificationsSince(page, baseId)).map((n) => `${n.type}: ${n.msg}`) : [];

  await v.check('HIL-SD-09', () => {
    const problems = [];
    if (whileOn.enabled || !/^Motion is on/.test(whileOn.blocked)) {
      problems.push(`with motion on, Erase SD card was ${whileOn.enabled ? 'enabled' : 'disabled'} and said '${whileOn.blocked}'`);
    }
    if (!whileOff.enabled) problems.push(`with motion off, Erase SD card stayed disabled: '${whileOff.blocked}'`);
    if (dialog) {
      if (dialog.warning !== WARNING) problems.push(`the dialog warned '${dialog.warning}'`);
      if (!dialog.notDownloaded.includes(before.name) || !/not been downloaded/.test(dialog.notDownloaded)) {
        problems.push(`the dialog did not name run ${before.name} as not downloaded: '${dialog.notDownloaded}'`);
      }
      if (!dialog.otherComputers) problems.push("the dialog did not say runs from another computer can't be checked");
      if (dialog.focus !== 'erase-sd-card-cancel') problems.push(`the keyboard focus was on '${dialog.focus}', not Cancel`);
      if (dialog.confirm !== 'Erase the SD card') problems.push(`the confirming button read '${dialog.confirm}'`);
    }
    const count = end ? ERASED_RE.exec(end.msg) : null;
    if (!end) problems.push(`no outcome within ${ERASE_TIMEOUT_MS / 60_000} min (${JSON.stringify(eraseNotes)})`);
    else if (!count) problems.push(`the machine said '${end.msg}'`);
    else if (Number(count[1]) < 2 * held.length) {
      problems.push(`the machine removed ${count[1]} files, fewer than the ${2 * held.length} of the ${held.length} runs seen on the card`);
    }
    H.assert(problems.length === 0, `${problems.join('; ')} [notifications ${JSON.stringify(eraseNotes)}]`);
    return (
      `Erase SD card disabled with motion on ('${whileOn.blocked}'), enabled once it was off; the dialog said ` +
      `'${dialog.notDownloaded}', focused Cancel; confirmed, ${progressSeen ? `it showed '${progressSeen}', and ` : ''}` +
      `the machine said '${end.msg}' after ${fmt(end.afterMs / 1000, 1)} s`
    );
  });

  const after = [];
  for (const name of held) after.push({ name, exists: await recordingExists(page, name) });
  await gotoHistory(page);
  await waitPageTime(page, 500);
  const row = rowOf(page, before.name);
  const badge = row.getByTestId('run-erased');
  const erasedBadge = (await badge.count()) ? ((await badge.textContent()) ?? '').trim() : '';
  const downloadOffered = (await row.getByRole('button', { name: 'Download data' }).count()) > 0;

  await v.check('HIL-SD-10', () => {
    const problems = [];
    if (held.length === 0) problems.push(`the card held none of ${JSON.stringify(candidates)} before the erase`);
    const left = after.filter((a) => a.exists !== false);
    if (left.length) problems.push(`after the erase the recording check said ${JSON.stringify(left)}`);
    if (erasedBadge !== 'not on the machine') problems.push(`run ${before.name}'s row read '${erasedBadge}'`);
    if (downloadOffered) problems.push(`run ${before.name}'s row still offered Download data`);
    H.assert(problems.length === 0, problems.join('; '));
    return (
      `before the erase the card held ${JSON.stringify(held)}; after it the recording check said none is there; ` +
      `run ${before.name}'s row reads '${erasedBadge}' with no Download data`
    );
  });

  const booted = await H.reboot(page, { via: 'app', j1Fallback: false });
  const config1 = await readConfig(page);
  await v.check('HIL-SD-11', () => {
    H.assert(config0 !== null, 'HARNESS: the configuration could not be read before the erase');
    const same = JSON.stringify(config1) === JSON.stringify(config0);
    H.assert(same, `after the erase and a reboot (${booted.via}) the machine reads ${JSON.stringify(config1)}, before it read ${JSON.stringify(config0)}`);
    return `after the erase and a reboot (${booted.via}) the machine configuration reads as before ('${config1.Name}', ${config1['Encoder (step/mm)']} / ${config1['Servo (step/mm)']} step/mm)`;
  });

  const next = await runOnce(H, page, 'erase-after');
  const dl = next.started ? await download(page, next.name) : { success: false, error: 'not started', csv: null };
  const csvFile = dl.success ? keepArtifact(`HIL-SD-12-${next.name}.csv`, dl.csv) : '';
  await v.check('HIL-SD-12', () => {
    const problems = [];
    if (next.end?.msg !== COMPLETE) problems.push(`the run said '${next.end?.msg ?? next.message}'`);
    if (!(Math.abs(next.peak - 2) < 0.15)) problems.push(`the axis peaked at +${fmt(next.peak)} mm, not +2`);
    if (next.trip) problems.push(`the guard pressed STOP at ${fmt(next.trip.value)} mm`);
    if (next.badge !== 'completed') problems.push(`its row read '${next.badge}'`);
    const dropped = next.notes.filter((n) => DROPPED_RE.test(n.msg)).map((n) => n.msg);
    if (dropped.length) problems.push(`the firmware said ${JSON.stringify(dropped)}`);
    let rows = 0;
    if (!dl.success) problems.push(`the download failed: ${dl.error}`);
    else {
      const r = parseCsv(dl.csv).rows;
      rows = r.length;
      const dur = r.length ? r[r.length - 1].t - r[0].t : 0;
      if (r.length < 1000 || dur < 2.5) problems.push(`the download returned ${r.length} rows over ${fmt(dur, 2)} s, not the run's ~3 s`);
    }
    H.assert(problems.length === 0, `${problems.join('; ')} [run ${next.name}, firmware said ${JSON.stringify(next.notes.map((n) => n.msg))}]`);
    return `run ${next.name} after the erase said '${next.end.msg}', +${fmt(next.peak)} mm and back, no dropped samples; downloaded ${rows} rows (${csvFile})`;
  });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  const reboot = (page) => H.reboot(page, { via: 'app', j1Fallback: false });
  return [
    {
      id: 'HIL-SD-ERASE',
      name: "SD card: Erase SD card in Settings removes every run, keeps the machine configuration, and the next run records cleanly",
      async run() {
        const v = verdictBook(H, 'HIL-SD-ERASE', ids);
        await onMachine(v, (page) => eraseAndCheck(H, page, v), { reboot });
      },
    },
  ];
}
