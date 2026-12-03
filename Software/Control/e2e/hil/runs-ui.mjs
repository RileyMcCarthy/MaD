/* global document, navigator, performance, setTimeout, URL */
/**
 * Main's (#344) screens for the run modules (programs, recording, gaps-runs,
 * extras-runs, gaps-data): the runner on Control, the History on Test runs,
 * the current motion-profile format, and the store's run tracking.
 *
 * The analysis helpers of the old per-module libs (recording-lib,
 * gaps-runs-lib, gaps-runs-csv, programs-lib, extras-runs-lib,
 * gaps-data-probes) are unchanged and still imported from there; what lives
 * here replaces their screen helpers, which drove the pre-#344 Runs screen.
 *
 * Times on the page side are the page's wall clock (`performance.timeOrigin +
 * performance.now()`), the base the app log uses (src/diagnostics/log.ts).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, press, pageClock, waitPageTime, readAppLog } from '../fixtures.mjs';

export const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

/** Keep something with the scenario's artifacts (diagnostics only, never fails a run). */
export function keep(file, value) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, file.replace(/[^a-z0-9_.-]/gi, '_')), typeof value === 'string' ? value : JSON.stringify(value, null, 1));
  } catch {
    /* diagnostics never fail a run */
  }
}

export const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
export const ms = (x) => (Number.isFinite(x) ? `${Math.round(x)} ms` : String(x));
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

// ── Profiles, main's format (src/domain/legacyProfile.ts refuses the old one) ──

/** A straight move to an absolute Sample position. */
export const lin = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
/** A dwell. */
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
/** One sine cycle from rest where the gantry is (its trough for a > 0); a set's executions make it N cycles. */
export const sine = (amplitude, frequency) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude, frequency },
});
/** A set of moves run `executions` times. */
export const set = (name, executions, moves) => ({ name, executions, moves });

/**
 * A sample profile. Max force 5 N by default: the bench's Tensile Force Max is
 * 5 N, and a sample above it makes Run ask 'Run past the limits?'.
 */
export const sampleProfile = (serial, extra = {}) => ({
  serial,
  maxForce: 5,
  maxVelocity: 30,
  maxDisplacement: 100,
  sampleWidth: 4,
  sampleThickness: 1.5,
  ...extra,
});

/**
 * Write saved sample and motion profiles into the data folder, as the editors
 * save them (ids `s-<serial>` / `m-<name>`). A motion is `{ name, moves }` (one
 * set, one execution) or `{ name, sets }`; `description` is optional.
 */
export async function seed(page, { samples = [], motions = [] }) {
  await page.evaluate(
    async ({ dirName, samples, motions }) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName, { create: true });
      const write = async (sub, name, obj) => {
        const d = await dir.getDirectoryHandle(sub, { create: true });
        const w = await (await d.getFileHandle(`${name}.json`, { create: true })).createWritable();
        await w.write(JSON.stringify(obj));
        await w.close();
      };
      const now = new Date().toISOString();
      for (const s of samples) await write('sampleProfiles', s.serial, { id: `s-${s.serial}`, name: s.serial, createdAt: now, profile: s });
      for (const m of motions) {
        const sets = m.sets ?? [{ name: 'Set', executions: 1, moves: m.moves }];
        const description = m.description ?? '';
        await write('motionProfiles', m.name, {
          id: `m-${m.name}`, name: m.name, description, createdAt: now, profile: { name: m.name, description, sets },
        });
      }
    },
    { dirName: OPFS_DIR, samples, motions },
  );
}

// ── The app's records ──

/** Every app log entry at or after page time `t`. */
export async function logSince(page, t = 0) {
  return ((await readAppLog(page))?.entries ?? []).filter((e) => e.t >= t);
}
export const tagged = (es, cat, tag) => es.filter((e) => e.cat === cat && e.tag === tag);

/** The store's machine state, flattened (the Control badges render it). */
export const storeState = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    const m = s.machineState;
    return {
      connection: s.connection,
      responding: s.responding,
      known: m !== null,
      testRunning: m ? Boolean(m.testRunning) : null,
      motionEnabled: m ? Boolean(m.motionEnabled) : null,
      faulted: m ? m.faultedReason : null,
    };
  });

/** The highest notification id so far, to tell new notifications from old. */
export const maxNotificationId = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.reduce((m, n) => Math.max(m, n.id), 0);
  });

/** Notifications newer than `baseId`: { id, type, msg (trimmed), t }. */
export const notificationsSince = (page, baseId) =>
  page.evaluate(async (base) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore
      .getState()
      .notifications.filter((n) => n.id > base)
      .map((n) => ({ id: n.id, type: n.Type, msg: String(n.Message).trim(), t: n.t }));
  }, baseId);

/** Clear the toasts, as a user clicks them away: a backlog can sit over a row's buttons. */
export async function dismissToasts(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const st = useStore.getState();
    for (const n of [...st.notifications]) st.dismissNotification(n.id);
  });
}

/** The run's record in the data folder (DataStore.getTestRun), without its G-code body. */
export async function runRecord(page, name) {
  return page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const r = await dataStore.getTestRun(n).catch(() => null);
    return r ? { ...r, gcodeLines: r.gcode?.length ?? 0, gcode: r.gcode } : null;
  }, name);
}

/** The run's status in the data folder ('' when there is no record). */
export async function runStatus(page, name) {
  return (await runRecord(page, name))?.status ?? '';
}

/** Wait until run `name`'s record reads `want`; returns the last status read. */
export async function awaitStatus(page, name, want, timeoutMs = 10_000) {
  const clock = await pageClock(page);
  let last = '';
  for (;;) {
    last = await runStatus(page, name);
    if (last === want) return last;
    if ((await clock.elapsed()) >= timeoutMs) return last;
    await waitPageTime(page, 150);
  }
}

/** The names in the data folder's run index, newest first. */
export const runNames = (page) =>
  page.evaluate(async () => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    return (await dataStore.getTestRunIndex()).map((r) => r.testName);
  });

// ── Control ──

/** On Control (remounting it when asked), the machine's state known. */
export async function gotoControl(page, { remount = false } = {}) {
  const here = new URL(page.url()).hash;
  if (remount && here === '#/control') await page.goto(`${APP_URL}#/about`);
  if (remount || here !== '#/control') await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** The runner panel on Control (h2 'New test'). */
export const runnerPanel = (page) => page.locator('.panel', { has: page.locator('h2', { hasText: /^New test$/ }) });
export const runButton = (page) => page.getByTestId('run-test');
export const previewButton = (page) => runnerPanel(page).getByRole('button', { name: 'Preview G-code' });

/** The runner's message beside Run test ('' when none; never 'Connect a device to run.'). */
export const runnerMessage = (page) =>
  page
    .evaluate(() => {
      const b = document.querySelector('[data-testid="run-test"]');
      const spans = [...(b?.parentElement?.querySelectorAll('span.muted') ?? [])];
      return spans.map((s) => (s.textContent ?? '').trim()).filter((t) => t && t !== 'Connect a device to run.').pop() ?? '';
    })
    .catch(() => '');

/** The Run button's label and whether it can be pressed, read without waiting. */
export const buttonState = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('[data-testid="run-test"]');
    return b ? { label: (b.textContent ?? '').trim(), disabled: b.disabled } : null;
  });

/** The limit warnings the runner lists now: [{ id, text }]. */
export const limitIssues = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="limit-warnings"] li[data-issue]')].map((li) => ({
      id: li.getAttribute('data-issue'),
      text: (li.textContent ?? '').trim(),
    })),
  );

/**
 * On Control, pick a sample (by serial) and a motion profile (by name) in the
 * runner. '' clears one, undefined leaves it. The runner reads the data
 * folder when it mounts, so it is remounted first unless `remount: false`.
 */
export async function selectProfiles(page, sample, motion, { remount = true } = {}) {
  await gotoControl(page, { remount });
  const panel = runnerPanel(page);
  // Seeded profiles carry the id `s-<serial>` / `m-<name>`; one saved through
  // an editor has a random id, so it is found by its name instead.
  const pick = async (index, prefix, name) => {
    const sel = panel.locator('select').nth(index);
    if (!name) {
      await sel.selectOption('');
      return;
    }
    const byId = sel.locator(`option[value="${prefix}${name}"]`);
    const byName = sel.locator('option').filter({ hasText: new RegExp(`^${esc(name)}( — |$)`) }).first();
    await byId.or(byName).first().waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await sel.selectOption((await byId.count()) ? `${prefix}${name}` : await byName.getAttribute('value'));
  };
  if (sample !== undefined) await pick(0, 's-', sample);
  if (motion !== undefined) await pick(1, 'm-', motion);
  // Let React render the selection (and the limit check) before anything reads the runner.
  await waitPageTime(page, 200);
}

/**
 * Press Run test (Control), answer 'Run past the limits?' (Run anyway, unless
 * `anyway: false`), and wait until the start has settled: the worker logged
 * the test started or failed, or the runner refused it before any upload.
 *
 * Returns { t0 (page time of the press), at (the press that started it: Run
 * test, or Run anyway), asked (limit issue ids, or null), name, started,
 * message, error }. With `anyway: false` and a limit dialog, the dialog is
 * left open and { asked, started: false } comes back at once.
 */
export async function startRun(page, { anyway = true, timeoutMs = 60_000 } = {}) {
  const t0 = await pageNow(page);
  let at = t0;
  const before = await runnerMessage(page);
  await press(runButton(page));
  let asked = null;
  const dialog = page.getByTestId('run-anyway');
  const clock = await pageClock(page);
  // The dialog opens in the click's own render; a run without one starts busy.
  while ((await clock.elapsed()) < 1500) {
    if (await dialog.count()) {
      asked = (await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="limit-warnings"] li[data-issue]')].map((li) => li.getAttribute('data-issue')),
      ));
      if (!anyway) return { t0, at, asked, started: false, name: null, message: before, error: null };
      at = await pageNow(page);
      await press(dialog);
      break;
    }
    const b = await buttonState(page);
    if (b && b.label !== 'Run test') break;
    if ((await runnerMessage(page)) !== before) break;
    await waitPageTime(page, 20);
  }
  const outcome = await until(page, 'the run start settling (test-started / test-failed / the runner refusing)', async () => {
    const es = await logSince(page, t0);
    if (tagged(es, 'proto', 'test-started').length) return 'started';
    if (tagged(es, 'proto', 'test-failed').length) return 'failed';
    const b = await buttonState(page);
    const m = await runnerMessage(page);
    if (b && b.label !== 'Starting…' && m !== before && /couldn't be written|Choose a data folder|^Test failed/.test(m)) return 'failed';
    return null;
  }, { timeoutMs, pollMs: 100 });
  const es = await logSince(page, t0);
  let name = tagged(es, 'proto', 'test-program')[0]?.msg ?? tagged(es, 'proto', 'test-started')[0]?.msg ?? null;
  if (!name) {
    // Refused before the upload: the run's record is the newest one, created at the press.
    name = await page.evaluate(async (since) => {
      const { dataStore } = await import('/src/storage/DataStore.ts');
      const rows = await dataStore.getTestRunIndex();
      const r = rows.find((x) => Date.parse(x.startedAt) >= Math.floor(since) - 1000);
      return r?.testName ?? null;
    }, t0);
  }
  const started = outcome === 'started';
  const fits = (m) => (started ? m === `Test ${name} started.` || m.startsWith(`Test ${name} finished.`) : /^Test failed|couldn't be written|Choose a data folder/.test(m));
  const message = await until(page, 'the runner message', async () => {
    const m = await runnerMessage(page);
    return m && fits(m) ? m : null;
  }, { timeoutMs: 5000 }).catch(() => runnerMessage(page));
  const failed = tagged(es, 'proto', 'test-failed')[0];
  return { t0, at, asked, name, started, message, error: started ? null : failed?.msg ?? message };
}

/**
 * Wait for the store to finish run `name` (its record reads `completed`, or
 * anything but `running`), on whatever page is open. Returns the status.
 */
export async function awaitFinished(page, name, timeoutMs = 60_000) {
  const clock = await pageClock(page);
  let last = '';
  for (;;) {
    last = await runStatus(page, name);
    if (last && last !== 'running') return last;
    if ((await clock.elapsed()) >= timeoutMs) return last;
    await waitPageTime(page, 200);
  }
}

// ── Test runs (History) ──

/** On Test runs, its History panel shown (remounted when asked, to re-read the folder). */
export async function gotoRuns(page, { remount = false } = {}) {
  const here = new URL(page.url()).hash;
  if (remount && here === '#/runs') await page.goto(`${APP_URL}#/about`);
  if (remount || here !== '#/runs') await page.goto(`${APP_URL}#/runs`);
  await page.locator('h2', { hasText: /^History$/ }).waitFor({ timeout: DEVICE_WAIT_MS });
}

export const historyPanel = (page) => page.locator('.panel', { has: page.locator('h2', { hasText: /^History$/ }) });

/** Run `name`'s History row (on #/runs). */
export const rowOf = (page, name) =>
  page.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${esc(name)}\\s*$`) }) }).first();

/** Run `name`'s History badge on the page now ('' when no row). */
export async function badgeOf(page, name) {
  const row = rowOf(page, name);
  if ((await row.count()) === 0) return '';
  return ((await row.locator('.badge').first().textContent()) ?? '').trim();
}

/** Go to Test runs and wait until run `name`'s badge reads `want`; returns the badge last read. */
export async function awaitBadge(page, name, want, timeoutMs = 10_000) {
  await gotoRuns(page);
  const clock = await pageClock(page);
  let last = '';
  for (;;) {
    last = await badgeOf(page, name);
    if (last === want) return last;
    if ((await clock.elapsed()) >= timeoutMs) return last;
    await waitPageTime(page, 150);
  }
}

/**
 * Download run `name` from its History row and follow it to its end: the row
 * gaining its 'downloaded' badge, the run turning 'error' (no data), or the toast
 * 'Download of <name> failed'. Returns { ok, outcome ('downloaded' | 'empty' |
 * 'failed' | 'timeout'), msg, ms, csv (the saved text, or null), runError }.
 */
export async function downloadRow(page, name, { timeoutMs = 120_000, artifact = null } = {}) {
  await gotoRuns(page);
  await dismissToasts(page);
  const row = rowOf(page, name);
  await row.waitFor({ timeout: DEVICE_WAIT_MS });
  const base = await maxNotificationId(page);
  const t0 = await pageNow(page);
  await press(row.getByRole('button', { name: 'Download data', exact: true }), { timeout: DEVICE_WAIT_MS });
  const out = await until(page, `run ${name}'s download ending`, async () => {
    if ((await row.locator('.badge.downloaded').count()) > 0) return { outcome: 'downloaded' };
    // A download that finds no data marks the run 'error' with the reason, which a run
    // that ended in error before the download already reads: the reason tells them apart.
    const reason = ((await row.getByTestId('run-error').textContent({ timeout: 100 }).catch(() => '')) ?? '').trim();
    if ((await badgeOf(page, name)) === 'error' && /recorded no data/.test(reason)) return { outcome: 'empty' };
    const bad = (await notificationsSince(page, base)).find((n) => n.msg.startsWith(`Download of ${name} failed`));
    return bad ? { outcome: 'failed', msg: bad.msg } : null;
  }, { timeoutMs, pollMs: 150 }).catch(() => ({ outcome: 'timeout' }));
  const msTook = (await pageNow(page)) - t0;
  const csv = await readFolderText(page, `testRuns/${name}.csv`);
  if (csv && artifact) keep(artifact, csv);
  const runError = out.outcome === 'empty' ? ((await row.getByTestId('run-error').textContent().catch(() => '')) ?? '').trim() : '';
  const notes = (await notificationsSince(page, base)).map((n) => n.msg);
  return { ok: out.outcome === 'downloaded', ...out, ms: msTook, csv, runError, notes };
}

/** A data-folder file's text, or null. */
export async function readFolderText(page, rel) {
  return page
    .evaluate(async ([dirName, path]) => {
      try {
        let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName);
        const segs = path.split('/');
        for (const s of segs.slice(0, -1)) dir = await dir.getDirectoryHandle(s);
        return await (await (await dir.getFileHandle(segs[segs.length - 1])).getFile()).text();
      } catch {
        return null;
      }
    }, [OPFS_DIR, rel])
    .catch(() => null);
}

/** Download a recording straight through the device client (no History row). */
export async function downloadDirect(page, name) {
  return page.evaluate(async (n) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const r = await deviceClient.downloadTestFile(n);
    return { ok: Boolean(r.success), csv: r.csv ?? null, error: r.error ?? null, bytes: r.sampleBytes ?? 0 };
  }, name);
}

// ── Manual control on Control ──

/** Control: state known, no test, motion enabled, the axis at rest. */
export async function prepareControl(page, H) {
  await gotoControl(page);
  const st = await storeState(page);
  if (st.testRunning) await safeStop(page);
  await page.getByText('Test: idle').waitFor({ timeout: 30_000 });
  const enable = page.getByRole('button', { name: 'Enable motion' });
  if (await enable.count()) await press(enable);
  await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
  await H.awaitRest(page);
}

/** A jog from Control (motion enabled first), waited on until the axis settles on its target. */
export async function jog(page, H, mm, speed, { tolMm = 0.01 } = {}) {
  await prepareControl(page, H);
  await H.fieldInput(page, 'Speed (mm/s)').fill(String(speed));
  await H.fieldInput(page, 'Jog (mm)').fill(Math.abs(mm).toFixed(3));
  const was = await H.readoutNum(page, 'Machine Target');
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down', exact: true }));
  return H.settleMotion(page, { setpointWas: Number.isFinite(was) ? was : null, tolMm });
}

/** Fill the jog fields and press a jog button, without waiting (motion must be on). */
export async function pressJog(page, H, mm, speed) {
  await H.fieldInput(page, 'Jog (mm)').fill(String(Math.abs(mm)));
  await H.fieldInput(page, 'Speed (mm/s)').fill(String(speed));
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down', exact: true }));
}

/** Control → Zero length; waits until Sample Position reads 0. */
export async function zeroLength(page, H) {
  await gotoControl(page);
  await press(page.getByRole('button', { name: 'Zero length', exact: true }));
  await H.awaitReadoutNear(page, 'Sample Position', 0, { eps: 0.0005 });
}

/** Control → Zero force; waits until Sample Force reads within 50 mN of 0. */
export async function zeroForce(page, H) {
  await gotoControl(page);
  await press(page.getByRole('button', { name: 'Zero force', exact: true }));
  await H.awaitReadoutNear(page, 'Sample Force', 0, { eps: 0.05 });
}

/** STOP through the store, best effort (every exit path runs it). */
export async function safeStop(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        const s = useStore.getState();
        if (s.connection === 'connected') await s.emergencyStop();
      }),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  } catch {
    /* the page is gone: the runner's settle or recover turns motion off */
  }
}

/** Motion off through the device client (no toast), falling back to STOP. Best effort. */
export async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    const ok = await Promise.race([
      page.evaluate(async () => {
        const { useStore } = await import('/src/store/useStore.ts');
        if (useStore.getState().connection !== 'connected') return false;
        const { deviceClient } = await import('/src/device/session.ts');
        return (await deviceClient.setMotionEnabled(false)).outcome === 'accepted';
      }),
      new Promise((r) => setTimeout(() => r(false), 5000)),
    ]);
    if (!ok) await safeStop(page);
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

// ── Polling ──

/** Poll `probe` on the page's clock until it returns something truthy. */
export async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const clock = await pageClock(page);
  for (;;) {
    const got = await probe();
    if (got) return got;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await waitPageTime(page, pollMs);
  }
}

/** A fresh machine for a scenario: the reboot command, proved by the boot fingerprint. */
export async function freshMachine(page, H) {
  const r = await H.reboot(page);
  return r;
}
