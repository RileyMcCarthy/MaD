/* global document, performance, setTimeout, navigator, console, URL */
/**
 * Helpers for the sample-limit, force and soak scenarios on main
 * (e2e/hil/sample-limits.mjs, force.mjs, soak.mjs): main's motion-profile
 * format, the test runner on Control with its pre-run limit check, the run
 * history on Test runs, the live force stream at full precision, a machine
 * configuration written through Settings without the reboot (so a scenario can
 * look before it reboots), and the statistics that pick a sample force limit
 * the load cell's own noise will cross.
 *
 * The bench's control port has no reset line: a connect leaves the machine as
 * the last scenario left it (position, gauge zeros, the sample profile in RAM,
 * motion). A scenario that needs a fresh boot asks for one (`H.reboot`).
 *
 * Test-only: lives in e2e/, never in src/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  chooseDataFolder,
  awaitResponding,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
  OPFS_DIR,
} from '../fixtures.mjs';
import { readProfile } from '../hil-profile.mjs';

export const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

/** The firmware's own words for the end of a test (app_testManagement.c, enterEnding). */
export const LIMIT_STOP = 'Test stopped: sample limit exceeded';
export const COMPLETE = 'Test Complete!';

export const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));

/** Keep a text artifact under e2e/artifacts. */
export function keepArtifact(name, text) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, name.replace(/[^a-z0-9_.-]/gi, '_')), text);
  } catch {
    /* diagnostics only */
  }
}

// ── Verdicts: exactly one per behaviour, even when the scenario dies early ──

export function verdictBook(H, scenario, ids) {
  const v = H.verdicts(scenario);
  const given = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario} does not cover ${id}`);
    if (given.has(id)) throw new Error(`${scenario} gave ${id} a second verdict`);
    given.add(id);
  };
  return {
    has: (id) => given.has(id),
    async check(id, fn) {
      mark(id);
      return v.check(id, fn);
    },
    pass(id, note) {
      mark(id);
      v.pass(id, note);
    },
    fail(id, note) {
      mark(id);
      v.fail(id, note);
    },
    blocked(id, note) {
      mark(id);
      v.blocked(id, note);
    },
    benchLimit(id, note) {
      mark(id);
      v.benchLimit(id, note);
    },
    /** Fail every behaviour not yet given a verdict, then settle (throws on any FAIL). */
    finish(crash) {
      for (const id of ids) {
        if (!given.has(id)) {
          given.add(id);
          v.fail(id, `not reached: ${crash ? crash.message : 'the scenario ended before this check'}`);
        }
      }
      v.settle();
    },
  };
}

// ── Profiles, in main's format ──
//
// Every move goes to an absolute position in the sample frame (extension from
// the gauge zeroed at Zero length); a sine is one cycle from rest where the
// carriage is, out to twice its amplitude and back, cycles being the set's
// executions (legacyProfile.ts refuses the old relative format).

export const linTo = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
export const sine = (amplitude, frequency) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude, frequency },
});

/**
 * A sample profile. Max force 4 N by default: under the bench's Tensile Force
 * Max (5 N), so the pre-run check does not ask about it (`sample-force-above-machine`),
 * and far above the |1.18 N| the bench's load cell reads at rest.
 */
export const sampleProfile = (serial, limits = {}) => ({
  serial,
  maxForce: 4,
  maxVelocity: 30,
  maxDisplacement: 50,
  sampleWidth: 4,
  sampleThickness: 1,
  ...limits,
});

/**
 * Write saved sample and motion profiles into the OPFS data folder (as the
 * runner's seedProfiles). A motion is `{ name, moves }` (one set run once) or
 * `{ name, sets }`.
 */
export async function seed(page, { samples = [], motions = [] }) {
  await page.evaluate(
    async ({ dirName, samples, motions }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      const write = async (sub, name, obj) => {
        const d = await dir.getDirectoryHandle(sub, { create: true });
        const fh = await d.getFileHandle(`${name}.json`, { create: true });
        const w = await fh.createWritable();
        await w.write(JSON.stringify(obj));
        await w.close();
      };
      const now = new Date().toISOString();
      for (const s of samples) {
        await write('sampleProfiles', s.serial, { id: `s-${s.serial}`, name: s.serial, createdAt: now, profile: s });
      }
      for (const m of motions) {
        const sets = m.sets ?? [{ name: 'Set', executions: 1, moves: m.moves }];
        await write('motionProfiles', m.name, {
          id: `m-${m.name}`,
          name: m.name,
          description: '',
          createdAt: now,
          profile: { name: m.name, description: '', sets },
        });
      }
    },
    { dirName: OPFS_DIR, samples, motions },
  );
}

// ── The machine, read from the page ──

/** The newest live sample at full precision (__madLive), or null. */
export const latest = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/**
 * Every live sample (about 100 Hz, full precision) over `ms`: the latest one
 * polled every 4 ms and kept once per timestamp.
 */
export async function liveWindow(page, ms) {
  return page.evaluate(async (ms) => {
    const rows = [];
    let lastT = null;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== lastT) {
        lastT = s.t;
        rows.push({ t: s.t, mf: s.machineForce, sf: s.sampleForce, mp: s.machinePosition, sp: s.samplePosition });
      }
      await new Promise((r) => setTimeout(r, 4));
    }
    return rows;
  }, ms);
}

/** Mean, standard deviation, min and max of `xs`. */
export function stats(xs) {
  const v = xs.filter(Number.isFinite);
  if (!v.length) return { n: 0, mean: NaN, sd: NaN, min: NaN, max: NaN };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, v.length - 1));
  return { n: v.length, mean, sd, min: Math.min(...v), max: Math.max(...v) };
}

export const storeState = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return { connection: s.connection, machineState: s.machineState, responding: s.responding };
  });

export const maxNotificationId = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.reduce((m, n) => Math.max(m, n.id), 0);
  });

export const notificationsSince = (page, baseId) =>
  page.evaluate(async (base) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore
      .getState()
      .notifications.filter((n) => n.id > base)
      .map((n) => ({ type: n.Type, msg: n.Message }));
  }, baseId);

/** The sample profile the firmware holds now (READ 4; decoded: force in N, the rest in mm). */
export const readOnMachine = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    return deviceClient.readSampleProfile();
  });

export const fmtProfile = (p) =>
  p ? `force ${p.maxForce} N, velocity ${p.maxVelocity} mm/s, displacement ${p.maxDisplacement} mm` : '(none)';

/**
 * The machine configuration read from the device now (READ 2, display-keyed).
 * It is the RAM copy: a Write changes it at once, so it proves nothing about a
 * reboot (the boot marker does that).
 */
export const readFromDevice = (page) =>
  page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    return deviceClient.readMachineConfiguration();
  });

/** Control's state badges and the status bar's Responding, once a state has been polled (up to `waitMs`). */
export async function liveBadges(page, waitMs = 3000) {
  const read = () =>
    page.evaluate(() => {
      const find = (re) =>
        [...document.querySelectorAll('span.badge')].map((e) => e.textContent?.trim() ?? '').find((t) => re.test(t)) ?? '';
      const status = document.querySelector('[data-testid="machine-status"]');
      return {
        fault: find(/^Fault: \S+$/),
        restriction: find(/^Restriction: \S+$/),
        motion: find(/^Motion: \S+$/),
        responding: document.querySelector('[data-testid="responding"]')?.textContent?.trim() ?? '',
        tone: status?.getAttribute('data-tone') ?? '',
      };
    });
  const t0 = Date.now();
  let b = await read();
  while (!/^Fault: [A-Z_]+$/.test(b.fault) && Date.now() - t0 < waitMs) {
    await waitPageTime(page, 200);
    b = await read();
  }
  return b;
}

/** The machine reports no test running (polled at 1 Hz) twice in a row. */
export async function awaitMachineIdle(page, timeoutMs = 25_000) {
  const t0 = Date.now();
  let seen = 0;
  while (seen < 2) {
    const st = (await storeState(page)).machineState;
    seen = st !== null && st.testRunning === false ? seen + 1 : 0;
    if (Date.now() - t0 > timeoutMs) throw new Error('the machine still reports a test running');
    if (seen < 2) await waitPageTime(page, 600);
  }
}

/** App log entries (the in-page ring) with `cat`/`tag` at or after `since` (wall ms). */
export async function logEntriesSince(page, since, cat, tag) {
  return page.evaluate(
    ({ since, cat, tag }) =>
      (globalThis.__madLog?.snapshot()?.entries ?? [])
        .filter((e) => e.t >= since && e.cat === cat && e.tag === tag)
        .map((e) => ({ t: e.t, msg: e.msg ?? null, data: e.data ?? null })),
    { since, cat, tag },
  );
}

/** Wall ms on the page's clock (what the app log stamps entries with). */
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

// ── The screens, as a user drives them ──

/**
 * Open `route`, passing through About first: a goto to the route the page is
 * already on does not remount it, and the runner, Profiles and Test runs read
 * the data folder when they mount.
 */
export async function remount(page, route) {
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/${route}`);
}

/** Control, once the machine's state is known. */
export async function gotoControl(page) {
  if (new URL(page.url()).hash !== '#/control') await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Control → Zero force; wait until the live sample force reads about 0 (30 mN). */
export async function zeroForceUI(page) {
  await gotoControl(page);
  await press(page.getByRole('button', { name: 'Zero force', exact: true }));
  for (let i = 0; i < 50; i += 1) {
    const s = await latest(page);
    if (s && Math.abs(s.sampleForce) < 0.03) return s;
    await waitPageTime(page, 100);
  }
  throw new Error('Zero force never zeroed the sample force');
}

/** Wait until Zero length has taken: the live sample position reads 0 to 10 um. */
export async function awaitZeroed(page) {
  let s = null;
  for (let i = 0; i < 40; i += 1) {
    s = await latest(page);
    if (s && Math.abs(s.samplePosition) < 0.01) return s;
    await waitPageTime(page, 100);
  }
  throw new Error(`Zero length never zeroed the sample position (reads ${s?.samplePosition} mm)`);
}

/** The New test runner on Control. */
export const runnerPanel = (page) => page.locator('.panel', { has: page.getByRole('heading', { name: 'New test' }) });

/** Control → New test: pick the sample and motion profile by name (the runner remounts first). */
export async function selectProfiles(page, sampleName, motionName) {
  await remount(page, 'control');
  const runner = runnerPanel(page);
  const pick = async (index, name) => {
    const select = runner.locator('select').nth(index);
    const option = select.locator('option').filter({ hasText: new RegExp(`^${esc(name)}( — |$)`) }).first();
    await option.waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await select.selectOption(await option.getAttribute('value'));
  };
  await pick(0, sampleName);
  await pick(1, motionName);
}

/** The pre-run check's warnings for the selected profiles (the runner's limit-warnings box). */
export async function limitWarnings(page) {
  return runnerPanel(page)
    .locator('[data-testid="limit-warnings"] li')
    .evaluateAll((els) =>
      els.map((e) => {
        const source = e.querySelector('.limit-source')?.textContent?.trim() ?? '';
        const all = (e.textContent ?? '').trim();
        // The li is the source badge followed by the message.
        const text = source && all.startsWith(source) ? all.slice(source.length).trim() : all;
        return { issue: e.getAttribute('data-issue'), source, text };
      }),
    );
}

/**
 * Press Run test (and Run anyway, when the 'Run past the limits?' dialog
 * asks), and wait for the app to start the test. The name is the one the
 * worker logs as started (proto/test-started), so a message left from an
 * earlier run cannot be mistaken for this one. Returns
 * `{ name, baseId, warnings, dialog }` (dialog: the issues it listed, or
 * null when it did not ask), or `{ error }` when the app refused the start.
 */
export async function startRun(page, H) {
  const runner = runnerPanel(page);
  const startedBefore = new Set(
    (await H.appLogEntries(page)).filter((e) => e.cat === 'proto' && e.tag === 'test-started').map((e) => e.msg),
  );
  const textBefore = await runner.innerText();
  const baseId = await maxNotificationId(page);
  const warnings = await limitWarnings(page);
  const { dialog } = await H.startRun(page);
  const t0 = Date.now();
  for (;;) {
    const started = (await H.appLogEntries(page)).find(
      (e) => e.cat === 'proto' && e.tag === 'test-started' && !startedBefore.has(e.msg),
    );
    if (started) return { name: started.msg, baseId, warnings, dialog };
    const text = await runner.innerText();
    const err = /(Test failed:[^\n]*|The sample profile couldn't[^\n]*|Choose a data folder[^\n]*)/.exec(text);
    if (err && text !== textBefore) return { error: err[1], baseId, warnings, dialog };
    if (Date.now() - t0 > DEVICE_WAIT_MS) {
      throw new Error(`the run never started; the runner reads "${text.replace(/\s+/g, ' ')}"`);
    }
    await waitPageTime(page, 100);
  }
}

/**
 * Watch a run from inside the page: every live sample, the store for the
 * firmware's end-of-test notification, the toasts shown, and the polled
 * restriction; then the encoder until the axis has been still (5 um) for
 * `stillMs`, and then for `holdMs` more (does it stay stopped).
 */
export function watchRun(page, baseId, timeoutMs, { stillMs = 600, holdMs = 1000 } = {}) {
  return page.evaluate(
    async ({ baseId, timeoutMs, stillMs, holdMs }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const t0 = performance.now();
      let end = null;
      let endAt = 0;
      const win = [];
      let restAt = null;
      let rest = null;
      const reasons = new Set();
      const toasts = new Set();
      let sawRunning = false;
      let peakS = -Infinity;
      let peakM = -Infinity;
      let samples = 0;
      let lastT = null;
      while (performance.now() - t0 < timeoutMs) {
        const now = performance.now();
        const s = globalThis.__madLive?.latest();
        if (s && s.t !== lastT) {
          lastT = s.t;
          samples += 1;
          peakS = Math.max(peakS, s.samplePosition);
          peakM = Math.max(peakM, s.machinePosition);
          win.push([now, s.machinePosition]);
          while (win.length && now - win[0][0] > stillMs) win.shift();
        }
        for (const el of document.querySelectorAll('.toast')) toasts.add((el.textContent ?? '').trim());
        const st = useStore.getState();
        if (st.machineState) {
          reasons.add(st.machineState.restrictedReason);
          if (st.machineState.testRunning) sawRunning = true;
        }
        if (!end) {
          const n = st.notifications.find(
            (x) => x.id > baseId && /^(Test (Complete|stopped|aborted|refused)|Failed to open test gcode)/i.test(String(x.Message).trim()),
          );
          if (n) {
            end = { msg: String(n.Message).trim(), afterMs: Math.round(now - t0) };
            endAt = now;
          }
        } else if (!restAt && now - endAt > 300 && win.length > 10 && now - win[0][0] > stillMs * 0.9) {
          const xs = win.map((w) => w[1]);
          if (Math.max(...xs) - Math.min(...xs) < 0.005) {
            restAt = now;
            rest = s
              ? { sample: s.samplePosition, machine: s.machinePosition, setpoint: s.machineSetpoint, commanded: s.machineCommanded }
              : null;
          }
        } else if (restAt && now - restAt >= holdMs) {
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      const s = globalThis.__madLive?.latest();
      return {
        end,
        rest,
        held: s && rest ? { sample: s.samplePosition, machine: s.machinePosition, driftMm: s.machinePosition - rest.machine } : null,
        reasons: [...reasons],
        toasts: [...toasts],
        sawRunning,
        peakS,
        peakM,
        samples,
        notes: useStore
          .getState()
          .notifications.filter((x) => x.id > baseId)
          .map((x) => String(x.Message).trim()),
        elapsedMs: Math.round(performance.now() - t0),
      };
    },
    { baseId, timeoutMs, stillMs, holdMs },
  );
}

/** From the worker's log: the run's start and the firmware's first end notification after it. */
export async function stopTimeline(H, page, name) {
  const entries = await H.appLogEntries(page);
  const started = entries.find((e) => e.cat === 'proto' && e.tag === 'test-started' && e.msg === name);
  if (!started) return null;
  const ended = entries.find(
    (e) => e.cat === 'proto' && e.tag === 'notification' && e.t > started.t && /^Test /.test(String(e.msg ?? '')),
  );
  return ended ? { ms: Math.round(ended.t - started.t), msg: ended.msg } : { ms: null, msg: null };
}

/** The History row of run `name` (Test runs). */
export const rowOf = (page, name) =>
  page
    .locator('tbody tr')
    .filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${esc(name)}\\s*$`) }) })
    .first();

/** Parse the app's CSV (time_us,force_mN,position_nm,setpoint_nm) into { t s, f mN, p mm, s mm }. */
export function parseCsv(text) {
  const lines = (text ?? '').trim().split('\n');
  const hdr = lines[0]?.split(',') ?? [];
  const ti = hdr.indexOf('time_us');
  const fi = hdr.indexOf('force_mN');
  const pi = hdr.indexOf('position_nm');
  const si = hdr.indexOf('setpoint_nm');
  const rows = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const r = { t: Number(c[ti]) / 1e6, f: Number(c[fi]), p: Number(c[pi]) / 1e6, s: Number(c[si]) / 1e6 };
    if (Number.isFinite(r.t) && Number.isFinite(r.f) && Number.isFinite(r.p)) rows.push(r);
  }
  return { header: lines[0] ?? '', rows };
}

/**
 * Download run `name` from History (Test runs → Download data) and read the
 * CSV the app saved; when History does not get it within a minute, through
 * the device client. { ok, how, csv } or { ok: false, error }.
 */
export async function downloadRun(page, name, artifact) {
  let why = '';
  try {
    await remount(page, 'runs');
    const row = rowOf(page, name);
    await row.waitFor({ timeout: DEVICE_WAIT_MS });
    // Toasts can sit over the row's buttons (BUG-52): dismiss them first, as a user would.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const st = useStore.getState();
      for (const n of [...st.notifications]) st.dismissNotification(n.id);
    });
    const baseId = await maxNotificationId(page);
    const since = await pageNow(page);
    await press(row.getByRole('button', { name: /Download data/i }));
    const saved = () =>
      page.evaluate(
        async ({ dirName, file }) => {
          try {
            const root = await navigator.storage.getDirectory();
            const runs = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle('testRuns');
            return (await (await runs.getFileHandle(file)).getFile()).text();
          } catch {
            return null;
          }
        },
        { dirName: OPFS_DIR, file: `${name}.csv` },
      );
    // Done when the row says 'downloaded', or when the worker logged this
    // download done and its CSV is in the data folder: a run the store marks
    // finished just after its download sets the row back to 'completed'.
    const t0 = Date.now();
    let text = null;
    for (;;) {
      const done =
        (await row.locator('.badge.downloaded').count()) > 0 ||
        (await logEntriesSince(page, since, 'proto', 'download-done')).some((e) => e.msg === name);
      if (done) text = await saved();
      if (text) break;
      const failed = (await notificationsSince(page, baseId)).find((n) => /^Download of .* failed/.test(n.msg));
      if (failed) throw new Error(failed.msg);
      if (Date.now() - t0 > 60_000) throw new Error(`run ${name} was never downloaded from History (60 s)`);
      await waitPageTime(page, 200);
    }
    if (artifact) keepArtifact(artifact, text);
    return { ok: true, how: 'History', csv: parseCsv(text) };
  } catch (err) {
    why = err.message;
  }
  const r = await page.evaluate(async (name) => {
    const { deviceClient } = await import('/src/device/session.ts');
    const res = await deviceClient.downloadTestFile(name);
    return { success: res.success, csv: res.csv ?? null, error: res.error ?? null };
  }, name);
  if (!r.success) return { ok: false, error: `History: ${why}; device client: ${r.error}` };
  if (artifact) keepArtifact(artifact, r.csv);
  return { ok: true, how: `device client (History: ${why})`, csv: parseCsv(r.csv) };
}

/** Motion off, whatever happened: the machine's own stop for a running test. */
export async function disableMotion(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* the page is gone; the runner's hilRecover reboots the machine on a failure */
  }
}

/**
 * Run `body(page, session)` on a fresh connected page (data folder chosen);
 * motion off and verdicts settled on every path. `after(page)` runs in the
 * finally, before the page closes (restores).
 */
export async function onMachine(v, body, { after } = {}) {
  let session = null;
  let crash = null;
  try {
    session = await newSilPage();
    const { page } = session;
    await connectToSil(page);
    await chooseDataFolder(page);
    await awaitResponding(page);
    await body(page, session);
    if (session.errors.length) console.log(`    page errors: ${session.errors.join(' | ')}`);
  } catch (err) {
    crash = err;
    console.log(`    scenario stopped: ${err.message}`);
  } finally {
    if (session) {
      await disableMotion(session.page);
      if (after) {
        try {
          await after(session.page);
        } catch (err) {
          crash ??= err;
          console.log(`    restore failed: ${err.message}`);
        }
      }
      await session.browser.close().catch(() => {});
    }
  }
  v.finish(crash);
  if (crash) throw crash;
}

// ── The machine configuration, written through Settings ──

/** The Settings input for one machine-configuration field, by its label. */
const configField = (page, key) =>
  page.locator('label.field', { hasText: new RegExp(`^\\s*${esc(key)}`) }).locator('input, select').first();

/**
 * Write `profile` through Settings (only the fields that differ are typed),
 * and wait for 'Written to the machine at …'. No reboot: the 'Reboot needed'
 * prompt is left open for the caller (answer it, or reboot). Returns
 * `{ changed, sentAt, ackAt }` (page wall ms when Write was pressed, and once
 * Settings said it was written; null when nothing differed). The firmware's
 * notice can land before Settings shows the ACK: look for it from `sentAt`.
 */
export async function writeConfigUI(page, profile) {
  const now = await readProfile(page);
  if (!now) throw new Error('the machine never sent its profile');
  await configField(page, 'Name').waitFor({ timeout: DEVICE_WAIT_MS });
  // Let the form take the read before typing over it.
  await waitPageTime(page, 500);
  const changed = [];
  for (const [key, value] of Object.entries(profile)) {
    if (now[key] === value) continue;
    changed.push(key);
    if (key === 'Drive Enable Active Low') await configField(page, 'Drive enable').selectOption(value ? 'low' : 'high');
    else if (key === 'Drive Ready Input') await page.getByTestId('drive-ready-input').selectOption(String(value));
    else await configField(page, key).fill(String(value));
  }
  if (!changed.length) return { changed, sentAt: null, ackAt: null };
  // A value outside the machine's range holds Write and says which.
  const held = page.getByTestId('config-range-problem');
  if (await held.count()) throw new Error(`the editor held the profile: ${(await held.textContent())?.trim()}`);
  const sentAt = await pageNow(page);
  await press(page.getByTestId('save-machine-config'));
  const ok = page.locator('p.save-ok', { hasText: /^Written to the machine at / });
  const refused = page.locator('p.run-error', { hasText: /^Not saved:/ });
  await ok.or(refused).first().waitFor({ timeout: DEVICE_WAIT_MS });
  if (await refused.count()) throw new Error(`the machine rejected the profile: ${await refused.first().textContent()}`);
  return { changed, sentAt, ackAt: await pageNow(page) };
}

/**
 * The firmware's 'Machine profile saved to SD Card, please reboot' after a
 * Write (app_messageSlave.c:200, sent with the ACK, when the save is queued):
 * the store logs it as store/reboot-needed and opens the Reboot needed prompt
 * instead of a toast. Waits up to `timeoutMs`; null when it never came. It
 * does not mean the profile is on the card yet (BUG-12): wait ~2 s more
 * before a reboot.
 */
export async function awaitRebootNotice(page, since, timeoutMs = 6000) {
  const t0 = Date.now();
  for (;;) {
    const hit = (await logEntriesSince(page, since, 'store', 'reboot-needed'))[0];
    if (hit) return hit;
    if (Date.now() - t0 > timeoutMs) return null;
    await waitPageTime(page, 100);
  }
}

/**
 * Write `profile` through Settings and boot into it from the prompt: the
 * firmware's notice, ~2 s for the card (BUG-12), 'Reboot now' with the
 * fingerprint, then the profile read back from the booted machine. Returns
 * `{ changed, notice, reboot, back, off }`, `off` the fields that did not
 * survive. Nothing differing: nothing written, no reboot.
 */
export async function writeAndReboot(H, page, profile) {
  const w = await writeConfigUI(page, profile);
  if (!w.changed.length) return { changed: [], notice: null, reboot: null, back: null, off: [] };
  const notice = await awaitRebootNotice(page, w.sentAt, 6000);
  await waitPageTime(page, 2000);
  const reboot = await H.reboot(page, { via: 'prompt', j1Fallback: false });
  const back = await readFromDevice(page);
  const off = Object.keys(profile).filter((k) => {
    const want = profile[k];
    const got = back?.[k];
    return typeof want === 'number' ? Math.abs(Number(got) - want) > Math.max(1e-6, Math.abs(want) * 1e-6) : got !== want;
  });
  return { changed: w.changed, notice, reboot, back, off };
}

// ── A force limit the load cell's own noise will cross ──

/** The upper tail of the standard normal, Q(z) = P(Z > z). */
export function normQ(z) {
  // erfc: the Maclaurin series of erf below 2.5, the continued fraction of
  // erfc (modified Lentz) above it; far below 1e-9 relative error here.
  const erfc = (x) => {
    if (x < 0) return 2 - erfc(-x);
    if (x < 2.5) {
      let sum = x;
      let term = x;
      for (let n = 1; n < 200; n += 1) {
        term *= (-x * x) / n;
        const add = term / (2 * n + 1);
        sum += add;
        if (Math.abs(add) < 1e-17 * Math.abs(sum)) break;
      }
      return 1 - (2 / Math.sqrt(Math.PI)) * sum;
    }
    let f = x;
    let C = x;
    let D = 0;
    for (let n = 1; n < 300; n += 1) {
      const a = n / 2;
      D = x + a * D;
      D = D === 0 ? 1e-300 : 1 / D;
      C = x + a / C;
      if (C === 0) C = 1e-300;
      const delta = C * D;
      f *= delta;
      if (Math.abs(delta - 1) < 1e-15) break;
    }
    return Math.exp(-x * x) / (f * Math.sqrt(Math.PI));
  };
  return 0.5 * erfc(z / Math.SQRT2);
}

/**
 * Probability that one integer-mN reading of a N(mean, sd) force (mN) has
 * |F| > limit (the firmware's strict test, app_monitor.c setOutput): |F| is
 * at least limit + 1, so the continuous variable passes limit + 0.5.
 */
export function pOver(limit, mean, sd) {
  return normQ((limit + 0.5 - mean) / sd) + normQ((limit + 0.5 + mean) / sd);
}

/**
 * The whole-mN limit whose expected first crossing, at `rateHz` fresh
 * readings a second, is closest (in log) to `targetS` seconds.
 */
export function chooseLimit(mean, sd, targetS, rateHz) {
  const want = 1 / (targetS * rateHz);
  let best = null;
  for (let L = 1; L <= 500; L += 1) {
    const p = pOver(L, mean, sd);
    const score = Math.abs(Math.log(p) - Math.log(want));
    if (!best || score < best.score) best = { L, p, score, meanS: 1 / (p * rateHz) };
  }
  return best;
}

/**
 * The run's CSV read against limit `L` (mN): where the force first went
 * strictly over it, where the commanded position stopped, and how the
 * recording ended.
 */
export function analyseTrip(rows, L) {
  if (!rows.length) return { n: 0 };
  const i = rows.findIndex((r) => Math.abs(r.f) > L);
  const out = {
    n: rows.length,
    t0: rows[0].t,
    tEnd: rows[rows.length - 1].t,
    overRows: rows.filter((r) => Math.abs(r.f) > L).length,
    peak: Math.max(...rows.map((r) => Math.abs(r.f))),
    first: i >= 0 ? { i, t: rows[i].t, f: rows[i].f, p: rows[i].p, s: rows[i].s } : null,
    fStats: stats(rows.map((r) => r.f)),
  };
  // The last row at which the commanded (setpoint) position still advanced
  // by more than 100 nm on its predecessor: the end of the motion.
  let k = -1;
  for (let j = rows.length - 1; j >= 1; j -= 1) {
    if (rows[j].s - rows[j - 1].s > 1e-4) {
      k = j;
      break;
    }
  }
  out.stop = k >= 0 ? { i: k, t: rows[k].t, s: rows[k].s, p: rows[k].p } : null;
  if (out.first) {
    const before = rows.slice(0, i);
    out.equalBefore = before.filter((r) => Math.abs(r.f) === L).length;
    out.rowsBefore = before.length;
    out.movedAtFirst = rows[i].p - rows[0].p;
    // Speed of the commanded position over the 100 ms before the crossing.
    const back = rows.filter((r) => r.t >= rows[i].t - 0.1 && r.t <= rows[i].t);
    out.speedBefore = back.length > 20 ? (back[back.length - 1].s - back[0].s) / (back[back.length - 1].t - back[0].t) : NaN;
    out.stopAfterMs = out.stop ? (out.stop.t - rows[i].t) * 1000 : NaN;
    out.tailMs = (out.tEnd - rows[i].t) * 1000;
    out.overrunMm = rows[rows.length - 1].p - rows[i].p;
    out.peakAfterFirst = Math.max(...rows.slice(i).map((r) => Math.abs(r.f)));
  }
  return out;
}
