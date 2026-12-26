/* global window, document, performance, setTimeout, setInterval, clearInterval, navigator, WebSocket, console */
/**
 * Shared steps of HIL-MAIN-MOTION and HIL-MAIN-RESTRICT (e2e/hil/main-motion.mjs,
 * e2e/hil/main-restrict.mjs): main's look-ahead (#343), the RESTRICTED cap on
 * a staged move (#369), and the waveform editor (#344), on the real machine.
 *
 *   - A run is started the way a user starts one (Control's New test runner,
 *     Run test, 'Run anyway' when asked), its end is the firmware's own
 *     notification, and its data is the recording the machine made: the
 *     History row's 'Download data', read back as testRuns/<name>.csv. That
 *     recording is the machine's 1 kHz record (app_monitor, MONITOR cog at
 *     1 kHz): time_us from the start, force_mN, position_nm (the encoder, in
 *     Sample coordinates) and setpoint_nm (the trajectory, app_motion
 *     getCommandedPosition), so a junction is measured on the machine's own
 *     clock, not on the page's.
 *   - A program the editor cannot write (relative moves, a raw G123 line) is
 *     run through the same runner by swapping the G-code the runner hands to
 *     `deviceClient.runTest` (`rawGcode`): upload, start, tracking and the
 *     History row stay the app's own.
 *   - A frame the app would refuse to send is written on the control port's
 *     socket with the protocol's own WASM client (`sendFrame`), one frame at a
 *     time, each waiting for its ACK/NACK.
 *
 * Test-only: lives in e2e/, never in src/.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, press, enableMotion, waitPageTime, pageClock } from '../fixtures.mjs';
import { pageNow, toastsSince, selectProfiles, startRunNow, rowOf } from './safety-probe.mjs';

export const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';

/** The firmware's words for the end of a test (app_testManagement.c enterEnding). */
export const END_RE = /^(Test Complete!|Test stopped|Test aborted|Test refused|Failed to open test gcode)/;
export const COMPLETE = 'Test Complete!';
/** The firmware's refusal of a program with a waveform it cannot run (too fast for
 * the machine or the sample, or of a shape it does not know), from the check it
 * makes of the whole program before anything moves (app_testManagement.c
 * refuseProgram). */
export const WAVE_REFUSED_TEXT = 'Test refused: program record N is a waveform …';
export const WAVE_REFUSED = /^Test refused: program record \d+ is a waveform (too fast for the machine or the sample|of a shape this firmware does not know)$/;
/** The same refusal for a waveform the firmware cannot lay out at any speed: an unknown
 * traverse, or a chirp that is not a plain sine (a triangle, a hold or skew). */
export const WAVE_SHAPE_REFUSED_TEXT = 'Test refused: program record N is a waveform of a shape this firmware does not know';
export const WAVE_SHAPE_REFUSED = /^Test refused: program record \d+ is a waveform of a shape this firmware does not know$/;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
export const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
export const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : String(x));
export const msg = (err) => (err instanceof Error ? err.message : String(err));

/** Keep a text artifact under e2e/artifacts (diagnostics only). */
export function keepArtifact(name, text) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, name.replace(/[^a-z0-9_.-]/gi, '_')), typeof text === 'string' ? text : JSON.stringify(text, null, 1));
  } catch {
    /* diagnostics only */
  }
}

// ── Profiles in main's format (legacyProfile.ts refuses the old one) ──

/** A linear move to an absolute Sample position (mm) at `velocity` mm/s. */
export const lin = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
/** A dwell of `ms`. */
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
/** One cycle of G123 sine from rest where the carriage is (rises first for A > 0). */
export const sine = (amplitude, frequency) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude, frequency },
});
/** A chirp: G123 with an end frequency, whole cycles over about `duration` s. */
export const chirp = (amplitude, frequency, endFrequency, duration) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'chirp', amplitude, frequency, endFrequency, duration },
});
/**
 * A sample profile whose limits stay out of the way: Max force under the
 * bench's 5 N Tensile Force Max (the load cell reads about -1.18 N with
 * nothing on it), so the runner asks 'Run past the limits?' only when a
 * scenario means it to.
 */
export const sampleProfile = (serial, extra = {}) => ({
  serial, maxForce: 4, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5, ...extra,
});

/** Write sample and motion profiles into the page's data folder (OPFS). motion: { name, moves } or { name, sets }. */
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
          id: `m-${m.name}`, name: m.name, description: '', createdAt: now,
          profile: { name: m.name, description: '', sets },
        });
      }
    },
    { dirName: OPFS_DIR, samples, motions },
  );
}

// ── The store, from the page ──

/** The store's machine state now (null: unknown). */
export const machineState = (page) =>
  page.evaluate(async (store) => (await import(store)).useStore.getState().machineState ?? null, STORE);

/** The newest live sample at full precision (null: none). */
export const liveSample = (page) => page.evaluate(() => globalThis.__madLive?.latest() ?? null);

/** STOP a running test and turn motion off, through the store. Best effort, never throws. */
export async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async (store) => {
        const { useStore } = await import(store);
        const s = useStore.getState();
        if (s.connection !== 'connected') return;
        if (s.machineState?.testRunning) await s.emergencyStop();
        await s.setMotionEnabled(false);
      }, STORE),
      sleep(6000),
    ]);
  } catch (err) {
    console.log(`    (motion off: ${msg(err)})`);
  }
}

/** Drop the unsaved-work guard so a navigation is never held by a confirm. */
export const dropUnsaved = (page) =>
  page.evaluate(async (store) => (await import(store)).useStore.getState().setUnsavedWork?.(null), STORE).catch(() => {});

// ── A program the editor cannot write ──

/**
 * Make the next Run test upload `lines` instead of the selected profile's
 * G-code (once; the next run after it is the profile's own again). The rest
 * of the run (upload, start, tracking, the History row) is the app's.
 */
export async function rawGcode(page, lines) {
  await page.evaluate(
    async ({ session, lines }) => {
      const { deviceClient } = await import(session);
      if (!deviceClient.__mmRunTest) {
        const own = deviceClient.runTest;
        deviceClient.__mmRunTest = own;
        deviceClient.runTest = function runTestWithRawGcode(params) {
          const swap = globalThis.__mmGcode;
          globalThis.__mmGcode = null;
          globalThis.__mmUploaded = swap ?? params.gcode;
          return own.call(deviceClient, swap ? { ...params, gcode: swap } : params);
        };
      }
      globalThis.__mmGcode = lines;
    },
    { session: SESSION, lines },
  );
}

// ── Raw frames on the control port ──

/**
 * Install window.__mmFrame(frame, timeoutMs): encode one WRITE with the
 * protocol's own WASM client (the generated codec for the payload, or raw
 * `bytes`), send it on the control port's socket, and wait for its ACK/NACK,
 * read by feeding the socket's incoming bytes to the same client.
 * frame: { cmd: 'MSG_WRITE_…', enc: 'Move'|'WaveformMove'|'TestRun', value } or { cmd, bytes }.
 * A program record (a test_move batch or a test_waveform) also carries
 * `position`, its program position (protocol 5): the payload is that
 * position as a little-endian uint32, then the encoded record.
 */
export async function installFrames(page) {
  await page.evaluate(async () => {
    if (window.__mmFrame) return;
    const wasm = await import('/src/wasm/protoemb_runtime.js');
    const { default: wasmUrl } = await import('/src/wasm/protoemb_runtime_bg.wasm?url');
    await wasm.default({ module_or_path: wasmUrl });
    const codec = await import('/src/protocol/generated/protoemb.ts');
    window.__mmFrame = async (f, timeoutMs = 3000) => {
      const ws = window.__silCurrentWs;
      if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('the control port socket is not open');
      const c = new wasm.WasmClient(timeoutMs);
      const cmd = codec[f.cmd];
      const record = f.bytes ? Uint8Array.from(f.bytes) : codec[`encode${f.enc}`](f.value);
      let payload = record;
      if (f.position !== undefined) {
        payload = new Uint8Array(4 + record.length);
        new DataView(payload.buffer).setUint32(0, f.position, true);
        payload.set(record, 4);
      }
      c.write(cmd, payload);
      c.poll();
      const out = c.take_outgoing();
      let result = null;
      const t0 = performance.now();
      const onMsg = (e) => {
        if (typeof e.data === 'string' || result) return;
        c.feed_bytes(new Uint8Array(e.data));
        for (const ev of c.poll()) {
          if ((ev.event === 'ack' || ev.event === 'nack') && ev.command === cmd) {
            result = { reply: ev.event, reason: ev.reason ?? null, ms: Math.round(performance.now() - t0) };
          }
        }
      };
      ws.addEventListener('message', onMsg);
      ws.send(out);
      while (!result && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 5));
      ws.removeEventListener('message', onMsg);
      try {
        c.free();
      } catch {
        /* freed */
      }
      return result ?? { reply: 'none', ms: Math.round(performance.now() - t0) };
    };
  });
}

/** Send one frame (installFrames first); resolves its reply. */
export const sendFrame = (page, frame, timeoutMs = 3000) =>
  page.evaluate(({ frame, timeoutMs }) => window.__mmFrame(frame, timeoutMs), { frame, timeoutMs });

/** The 6 ASCII bytes of a G-code file id: the TEST_MOVE payload that opens (truncates) the program file. */
export const openBytes = (id) => Array.from(id.padEnd(6, ' ').slice(0, 6)).map((ch) => ch.charCodeAt(0));

// ── Runs ──

/** Wait until `fn()` is truthy, polling on the page's clock; returns its value or throws `what`. */
export async function until(page, what, fn, timeoutMs = DEVICE_WAIT_MS, every = 100) {
  const clock = await pageClock(page);
  for (;;) {
    const v = await fn();
    if (v) return v;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`${what} never came within ${timeoutMs} ms`);
    await waitPageTime(page, every);
  }
}

/** The run the app's store follows: { name, phase, reason } (all null when none). */
export async function storeRun(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    // Every run the store starts following from here on (followRun sets phase 'starting'), so a new
    // run under the same name as the previous one (a scenario that names its runs) is still told apart.
    if (!globalThis.__harnessRunStarts) {
      globalThis.__harnessRunStarts = [];
      useStore.subscribe((st, prev) => {
        if (st.run?.phase === 'starting' && st.run !== prev.run && prev.run?.phase !== 'starting') globalThis.__harnessRunStarts.push(st.run.testName);
      });
    }
    globalThis.__harnessRunStarts.length = 0;
    const run = useStore.getState().run;
    return { name: run?.testName ?? null, phase: run?.phase ?? null, reason: run?.reason ?? null };
  });
}

/**
 * Make the app's next run reservation return `name` (once), so a run's own
 * name is the program id a scenario needs on the card: the firmware's
 * "Failed to open test gcode '<id>'" names the run's program, and the app
 * matches it to the run only when the id is the run's name (runTracking.ts).
 */
export async function nameNextRun(page, name) {
  await page.evaluate(async (n) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const own = Object.prototype.hasOwnProperty.call(dataStore, 'nextTestName');
    const prev = dataStore.nextTestName;
    dataStore.nextTestName = async function once() {
      if (own) dataStore.nextTestName = prev;
      else delete dataStore.nextTestName;
      return n;
    };
  }, name);
}

/**
 * After a Run press (with storeRun called just before it): wait until the
 * store follows a run other than `prevName`, or one it started following
 * since storeRun under that same name, and that run is past 'starting' (accepted, ended or failed),
 * and return { name, phase, message } with the runner's status for THAT run.
 * When no run is followed and the runner says why (Run test enabled again
 * with a message), returns { name: null, phase: null, message }.
 */
export async function awaitNewRun(page, prevName, timeoutMs = 30_000) {
  const clock = await pageClock(page);
  for (;;) {
    const st = await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const run = useStore.getState().run;
      const btn = document.querySelector('[data-testid="run-test"]');
      const row = btn?.parentElement;
      const other = row ? [...row.querySelectorAll('span.muted:not([data-testid="run-status"])')].map((e) => e.textContent ?? '') : [];
      return {
        name: run?.testName ?? null,
        phase: run?.phase ?? null,
        fresh: run !== null && run !== undefined && (globalThis.__harnessRunStarts ?? []).includes(run.testName),
        status: document.querySelector('[data-testid="run-status"]')?.textContent?.trim() ?? '',
        idle: btn ? !btn.disabled && (btn.textContent ?? '').trim() === 'Run test' : false,
        other: other.join(' ').trim(),
      };
    });
    if (st.name !== null && (st.name !== prevName || st.fresh) && st.phase !== 'starting') {
      return { name: st.name, phase: st.phase, message: st.status };
    }
    const waited = await clock.elapsed();
    if (st.name === prevName && !st.fresh && waited > 1000 && st.idle && st.other) return { name: null, phase: null, message: st.other };
    if (waited >= timeoutMs) {
      throw new Error(`no new run past 'starting' within ${timeoutMs} ms of Run (store run ${st.name} ${st.phase}; runner '${st.status} ${st.other}')`);
    }
    await waitPageTime(page, 50);
  }
}

/**
 * Run the seeded sample `sample` with the seeded motion profile `motion` on
 * Control (raw `gcode` lines instead of its own when given), the way a user
 * does: Run test, 'Run anyway' if asked. `during(page, run)` runs once the
 * runner says it started (its result is returned as `during`). Waits for the
 * firmware's end notification (or, with `endTimeoutMs`, gives up and returns
 * end null). Does not download.
 *
 * Returns { started, name, message, asked, at, end, endAt, toasts, during }.
 */
export async function runOnce(page, { sample, motion, motionId = null, gcode = null, during = null, endTimeoutMs = 90_000 }) {
  await dropUnsaved(page);
  await selectProfiles(page, `s-${sample}`, motionId ?? `m-${motion}`);
  // Let the runner's limit warnings follow the live sample and config.
  await waitPageTime(page, 400);
  if (gcode) await rawGcode(page, gcode);
  const warnings = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="limit-warnings"] li[data-issue]')].map((li) => ({
      id: li.getAttribute('data-issue'),
      text: (li.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  const t0 = await pageNow(page);
  const prev = await storeRun(page);
  const { asked, at } = await startRunNow(page);
  // The name comes from the store, never from the runner's text: Run test
  // first reserves a name the card does not hold, and until it follows the
  // new run the runner still shows the previous run's 'Test <old> finished.'.
  const run = await awaitNewRun(page, prev.name, 30_000);
  if (run.name === null || run.phase === 'failed') {
    return { started: false, name: run.name, message: run.message, asked, at, warnings, end: null, endAt: null, toasts: await toastsSince(page, t0), during: null };
  }
  const said = run.message;
  const name = run.name;
  let duringOut = null;
  if (during) duringOut = await during(page, { name, at });
  let end = null;
  try {
    end = await until(
      page,
      `the firmware's end of test ${name}`,
      async () => (await toastsSince(page, t0)).find((x) => END_RE.test(x.msg)) ?? null,
      endTimeoutMs,
      100,
    );
  } catch {
    end = null;
  }
  return {
    started: true, name, message: said, asked, at, warnings, end: end?.msg ?? null, endAt: end?.t ?? null,
    toasts: await toastsSince(page, t0), during: duringOut,
  };
}

/** Run `name`'s History row status, as Test runs shows it. */
export async function historyStatus(page, name) {
  await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name);
  await row.first().waitFor({ timeout: DEVICE_WAIT_MS });
  return ((await row.first().locator('.badge').first().textContent()) ?? '').trim();
}

/**
 * Press the History row's 'Download data' for run `name`, wait for
 * 'downloaded', and read the recording back. Returns { status (before the
 * download), text, series }; the CSV is kept as e2e/artifacts/<label>.csv.
 */
export async function downloadRun(page, name, label, { timeoutMs = 120_000 } = {}) {
  await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name).first();
  await row.waitFor({ timeout: DEVICE_WAIT_MS });
  const status = ((await row.locator('.badge').first().textContent()) ?? '').trim();
  // A download that times out on one chunk gives up and keeps nothing (BUG-34): press again, up to 3 times.
  let tries = 0;
  for (;;) {
    tries += 1;
    await press(row.getByRole('button', { name: 'Download data' }), { timeout: 30_000 });
    const done = await row
      .locator('.badge.downloaded')
      .waitFor({ timeout: Math.min(timeoutMs, 60_000) })
      .then(() => true, () => false);
    if (done) break;
    if (tries >= 3) throw new Error(`run ${name}: Download data never finished (${tries} presses; BUG-34 gives up on a timed-out chunk)`);
    console.log(`      (run ${name}: the download did not finish; pressing Download data again)`);
  }
  const text = await page.evaluate(
    async ({ dir, name }) => {
      const root = await navigator.storage.getDirectory();
      const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
      return (await (await runs.getFileHandle(`${name}.csv`)).getFile()).text();
    },
    { dir: OPFS_DIR, name },
  );
  keepArtifact(`${label}.csv`, text);
  return { status, text, series: parseCsv(text), downloadTries: tries };
}

/**
 * The machine's recording as columns: t (s from the start), f (mN), p
 * (encoder, mm, Sample coordinates), sp (trajectory, mm). Throws on an
 * empty recording.
 */
export function parseCsv(text) {
  const lines = String(text ?? '').trim().split('\n');
  const hdr = lines[0].split(',');
  const ix = (k) => hdr.indexOf(k);
  const [ti, fi, pi, si] = [ix('time_us'), ix('force_mN'), ix('position_nm'), ix('setpoint_nm')];
  if (ti < 0 || pi < 0 || si < 0) throw new Error(`the recording's header is ${lines[0]}`);
  const t = [];
  const f = [];
  const p = [];
  const sp = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',').map(Number);
    if (!Number.isFinite(c[ti]) || !Number.isFinite(c[pi])) continue;
    t.push(c[ti] / 1e6);
    f.push(c[fi]);
    p.push(c[pi] / 1e6);
    sp.push(c[si] / 1e6);
  }
  if (t.length < 10) throw new Error(`the recording has ${t.length} samples`);
  return { t, f, p, sp, n: t.length };
}

// ── Measuring a recording ──

/** Index of the last sample at or before time `x` (binary search). */
export function idxAt(t, x) {
  let lo = 0;
  let hi = t.length - 1;
  if (x <= t[0]) return 0;
  if (x >= t[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= x) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Speed of column `y` at sample i: the difference over ±halfS (mm/s). */
export function speedAt(s, y, i, halfS) {
  const a = idxAt(s.t, s.t[i] - halfS);
  const b = idxAt(s.t, s.t[i] + halfS);
  return b > a ? (y[b] - y[a]) / (s.t[b] - s.t[a]) : NaN;
}

/** Least-squares slope of y on t over samples [a, b] (mm/s). */
export function slope(t, y, a, b) {
  let n = 0;
  let st = 0;
  let sy = 0;
  for (let i = a; i <= b; i += 1) {
    n += 1;
    st += t[i];
    sy += y[i];
  }
  if (n < 3) return NaN;
  const mt = st / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (let i = a; i <= b; i += 1) {
    num += (t[i] - mt) * (y[i] - my);
    den += (t[i] - mt) ** 2;
  }
  return num / den;
}

/** Slope of column y over the samples whose y lies in [lo, hi] (a move's middle), with how many and how long. */
export function slopeBetween(s, y, lo, hi, { from = 0, to = s.n - 1 } = {}) {
  let a = -1;
  let b = -1;
  for (let i = from; i <= to; i += 1) {
    if (y[i] >= lo && y[i] <= hi) {
      if (a < 0) a = i;
      b = i;
    } else if (a >= 0 && b >= 0 && (y[i] > hi || y[i] < lo) && i > b + 5) {
      break;
    }
  }
  if (a < 0 || b - a < 5) return { v: NaN, n: Math.max(0, b - a + 1), spanS: 0 };
  return { v: slope(s.t, y, a, b), n: b - a + 1, spanS: s.t[b] - s.t[a], a, b };
}

/** First index i >= from with pred(i), or -1. */
export function firstIdx(n, pred, from = 0) {
  for (let i = Math.max(0, from); i < n; i += 1) if (pred(i)) return i;
  return -1;
}

/** Longest run of consecutive samples (in s) for which pred(i) holds, with where it starts. */
export function longestRun(s, pred, from = 0, to = s.n - 1) {
  let best = { s: 0, i: -1, j: -1 };
  let start = -1;
  for (let i = from; i <= to + 1; i += 1) {
    const on = i <= to && pred(i);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      const dur = s.t[i - 1] - s.t[start] + (s.t[Math.min(i, s.n - 1)] - s.t[i - 1] || 0.001);
      if (dur > best.s) best = { s: dur, i: start, j: i - 1 };
      start = -1;
    }
  }
  return best;
}

/** Where the trajectory first leaves its starting value by more than `tolMm` (index), or -1. */
export const motionStart = (s, tolMm = 0.0005) => firstIdx(s.n, (i) => Math.abs(s.sp[i] - s.sp[0]) > tolMm);

/**
 * The end of the test inside the recording: app_monitor keeps recording for
 * 100 ms after testRunning falls (APP_MONITOR_STOP_LOGGING_TAIL_MS), and the
 * tick it falls on is the one sample it skips (the 2 ms step near the end).
 * Returns that time (s), or the recording's end minus 0.1 s if there is none.
 */
export function testEndT(s) {
  for (let i = s.n - 1; i > Math.max(0, s.n - 400); i -= 1) {
    if (s.t[i] - s.t[i - 1] > 0.0015) return s.t[i - 1];
  }
  return s.t[s.n - 1] - 0.1;
}

/** Gaps in the record (consecutive samples more than `overS` apart) inside [from, to] seconds. */
export function gapsIn(s, fromS, toS, overS = 0.0015) {
  const out = [];
  for (let i = 1; i < s.n; i += 1) {
    if (s.t[i - 1] < fromS || s.t[i] > toS) continue;
    const d = s.t[i] - s.t[i - 1];
    if (d > overS) out.push({ at: s.t[i - 1], ms: d * 1000 });
  }
  return out;
}

/** Local extrema of y (indices) with prominence above `minSwing` mm, alternating, from `from`. */
export function turningPoints(s, y, minSwing, from = 0, to = s.n - 1) {
  const out = [];
  let dir = 0;
  let ext = from;
  for (let i = from + 1; i <= to; i += 1) {
    if (dir >= 0 && y[i] > y[ext]) {
      ext = i;
      if (dir === 0) dir = 1;
    } else if (dir <= 0 && y[i] < y[ext]) {
      ext = i;
      if (dir === 0) dir = -1;
    }
    if (dir > 0 && y[ext] - y[i] > minSwing) {
      out.push({ i: ext, kind: 'max', t: s.t[ext], y: y[ext] });
      dir = -1;
      ext = i;
    } else if (dir < 0 && y[i] - y[ext] > minSwing) {
      out.push({ i: ext, kind: 'min', t: s.t[ext], y: y[ext] });
      dir = 1;
      ext = i;
    }
  }
  return out;
}

/**
 * The time a turning point really sits at: the centre of the samples within
 * `tolMm` of the extreme (a flat top is many samples long at 1 kHz).
 */
export function extremeCentreT(s, y, k, tolMm) {
  let a = k;
  let b = k;
  while (a > 0 && Math.abs(y[a - 1] - y[k]) <= tolMm) a -= 1;
  while (b < s.n - 1 && Math.abs(y[b + 1] - y[k]) <= tolMm) b += 1;
  return (s.t[a] + s.t[b]) / 2;
}

// ── A verdict per behaviour from several parts ──

/**
 * One verdict per behaviour from the parts that check it (restrict.mjs's
 * ledger): any failed part makes it FAIL; otherwise any blocked part makes it
 * BLOCKED (with what was checked); otherwise PASS. A part that never ran is a
 * failure ('not reached'), so a scenario that died early cannot pass a
 * behaviour on half its evidence.
 */
export function ledger(H, scenario, required) {
  const v = H.verdicts(scenario);
  const rows = new Map(Object.keys(required).map((id) => [id, { ok: [], bad: [], blocked: [], limit: [], seen: new Set() }]));
  const row = (id, label) => {
    const r = rows.get(id);
    if (!r) throw new Error(`HARNESS: ${id} is not one of ${scenario}'s behaviours`);
    r.seen.add(label);
    return r;
  };
  return {
    /** Run part `label` of behaviour `id`: it passes with the note `fn` returns, or fails with its error. */
    async part(id, label, fn) {
      try {
        const note = await fn();
        row(id, label).ok.push(`${label}: ${note}`);
        console.log(`      · ${id} ${label}: ok`);
        return true;
      } catch (err) {
        row(id, label).bad.push(`${label}: ${msg(err)}`);
        console.log(`      · ${id} ${label}: FAIL ${msg(err)}`);
        return false;
      }
    },
    ok(id, label, note) {
      row(id, label).ok.push(`${label}: ${note}`);
    },
    fail(id, label, note) {
      row(id, label).bad.push(`${label}: ${note}`);
    },
    blocked(id, label, note) {
      row(id, label).blocked.push(`${label}: ${note}`);
    },
    benchLimit(id, label, note) {
      row(id, label).limit.push(`${label}: ${note}`);
    },
    /** BLOCK every part not judged yet with `note` (a scenario that cannot go on). */
    blockUnseen(note) {
      for (const [id, r] of rows) for (const label of required[id]) if (!r.seen.has(label)) row(id, label).blocked.push(`${label}: ${note}`);
    },
    /** Record every behaviour's verdict, then throw if any failed. */
    settle(stoppedBy) {
      for (const [id, r] of rows) {
        for (const label of required[id]) {
          if (!r.seen.has(label)) r.bad.push(`${label}: not reached${stoppedBy ? ` (the scenario stopped first: ${msg(stoppedBy)})` : ''}`);
        }
        const okNotes = r.ok.map((o) => `ok: ${o}`);
        if (r.bad.length) {
          v.fail(id, [...r.bad, ...r.blocked.map((b) => `not checked: ${b}`), ...r.limit.map((b) => `bench limit: ${b}`), ...okNotes].join(' | '));
        } else if (r.blocked.length) {
          v.blocked(id, [...r.blocked, ...r.limit.map((b) => `bench limit: ${b}`), ...r.ok.map((o) => `checked: ${o}`)].join(' | '));
        } else if (r.limit.length) {
          v.benchLimit(id, [...r.limit, ...r.ok.map((o) => `checked: ${o}`)].join(' | '));
        } else {
          v.pass(id, r.ok.join(' | '));
        }
      }
      if (stoppedBy) throw stoppedBy;
      v.settle();
    },
  };
}

/** A failure that cites a known bug: "BUG-n: expected X, observed Y". */
export const bugFail = (bug, expected, observed) => new Error(`${bug}: expected ${expected}; observed ${observed}`);

// ── The live stream, recorded in the page ──

/**
 * Record every new live sample at ~4 ms in the page until `stopLive`:
 * [page ms, machine position, sample position, machine force, setpoint (move end), commanded (trajectory)].
 * With `guard` ({ field: 'machinePosition'|'samplePosition', lo, hi }), a
 * sample outside [lo, hi] sends STOP at once.
 */
export function startLive(page, key, guard = null) {
  return page.evaluate(
    async ({ key, guard, store }) => {
      const { useStore } = await import(store);
      const rec = { rows: [], last: null, tripped: null };
      rec.timer = setInterval(() => {
        const s = globalThis.__madLive?.latest();
        if (!s || s === rec.last) return;
        if (rec.last && s.t === rec.last.t) return;
        rec.last = s;
        rec.rows.push([performance.timeOrigin + performance.now(), s.machinePosition, s.samplePosition, s.machineForce, s.machineSetpoint, s.machineCommanded]);
        if (guard && rec.tripped === null) {
          const v = s[guard.field];
          if (v < guard.lo || v > guard.hi) {
            rec.tripped = v;
            void useStore.getState().emergencyStop();
          }
        }
      }, 4);
      globalThis[`__mmLive_${key}`] = rec;
    },
    { key, guard, store: STORE },
  );
}

export function stopLive(page, key) {
  return page.evaluate((key) => {
    const rec = globalThis[`__mmLive_${key}`];
    if (!rec) return { rows: [], tripped: null };
    clearInterval(rec.timer);
    globalThis[`__mmLive_${key}`] = null;
    return { rows: rec.rows, tripped: rec.tripped };
  }, key);
}

/** Least-squares slope of live rows' column `col` on time (mm/s) over rows whose `col` lies in [lo, hi]. */
export function liveSlope(rows, col, lo, hi) {
  const sel = rows.filter((r) => r[col] >= lo && r[col] <= hi);
  if (sel.length < 8) return { v: NaN, n: sel.length };
  const t = sel.map((r) => r[0] / 1000);
  const y = sel.map((r) => r[col]);
  return { v: slope(t, y, 0, sel.length - 1), n: sel.length, spanS: t[t.length - 1] - t[0] };
}

/** The app log's entries (`__madLog`). */
export const appLog = (page) => page.evaluate(() => globalThis.__madLog?.snapshot()?.entries ?? []);

// ── The bench motor ──

/**
 * What a run looks like when the bench's motor does not follow its
 * trajectory: a latched SERVO_STALL, or a jog that never arrives (H.zeroLength
 * / H.settleMotion's words).
 */
export const STALL_RE = /SERVO_STALL|never settled|never reached machine 0|gantry never reached/i;

/** FaultedReason.SERVO_STALL (src/protocol/generated/protoemb.ts). */
export const SERVO_STALL = 9;

/**
 * Whether an error is the bench's motor stalling: its words (STALL_RE), or a
 * SERVO_STALL the machine reports now (a stall that latched mid-step locks
 * Control's jog fields, and the step fails on a disabled input instead).
 */
export async function stallSeen(page, err) {
  if (STALL_RE.test(msg(err))) return true;
  const st = await machineState(page).catch(() => null);
  return st?.faultedReason === SERVO_STALL;
}

/** Largest |trajectory - encoder| (mm) over a recording. */
export function trackingError(s) {
  let m = 0;
  for (let i = 0; i < s.n; i += 1) m = Math.max(m, Math.abs(s.sp[i] - s.p[i]));
  return m;
}

/**
 * Following error that says the motor lost steps rather than lagged: a
 * stepper on this bench follows within a few µm, and the recorded trajectory
 * can hold a stale value for one debug line (~7 ms, under 0.05 mm at the
 * speeds run here); a stall leaves it hundreds of µm behind.
 */
export const STALL_MM = 0.15;

/**
 * Jog `mm` out and back at `speed` through the store and watch the encoder
 * against the trajectory: { ok, maxErr (mm), out (mm it went), back (mm from
 * the start at the end), fault, why }. Motion must be on.
 */
export function motorHealth(page, { mm = 2, speed = 5 } = {}) {
  return page.evaluate(
    async ({ mm, speed, stallMm }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const live = () => globalThis.__madLive?.latest() ?? null;
      const pause = (x) => new Promise((r) => setTimeout(r, x));
      const st = () => useStore.getState().machineState;
      if (!st()?.motionEnabled) return { ok: false, why: 'motion is not enabled', maxErr: NaN, out: NaN, back: NaN, fault: st()?.faultedReason ?? null };
      const p0 = live().machinePosition;
      let maxErr = 0;
      const leg = async (d) => {
        const target = live().machinePosition + d;
        const sent = (await useStore.getState().manualMove(d, speed)).outcome === 'accepted';
        const t0 = performance.now();
        while (performance.now() - t0 < (Math.abs(d) / speed) * 1000 + 3000) {
          const s = live();
          if (s) maxErr = Math.max(maxErr, Math.abs(s.machineCommanded - s.machinePosition));
          if (s && Math.abs(s.machinePosition - target) < 0.002 && performance.now() - t0 > 200) break;
          if (st()?.faultedReason) break;
          await pause(5);
        }
        return sent;
      };
      const a = await leg(mm);
      const out = live().machinePosition - p0;
      const b = a ? await leg(-mm) : false;
      await pause(300);
      const back = live().machinePosition - p0;
      const fault = st()?.faultedReason ?? null;
      const ok = a && b && !fault && maxErr < stallMm && Math.abs(out - mm) < 0.01 && Math.abs(back) < 0.01;
      return { ok, maxErr, out, back, fault, why: ok ? '' : `jogs ${a ? 'sent' : 'refused'}/${b ? 'sent' : 'refused'}` };
    },
    { mm, speed, stallMm: STALL_MM },
  );
}

/** A one-line account of a motor-health probe. */
export const healthNote = (h) =>
  `a ${'2 mm'} jog out and back at 5 mm/s went ${Number.isFinite(h.out) ? h.out.toFixed(3) : h.out} mm, came back ` +
  `${Number.isFinite(h.back) ? h.back.toFixed(3) : h.back} mm from its start, largest following error ` +
  `${Number.isFinite(h.maxErr) ? (h.maxErr * 1000).toFixed(0) : h.maxErr} µm, fault ${h.fault ?? 'none'}${h.why ? ` (${h.why})` : ''}`;

/**
 * The BLOCKED note for a behaviour the bench's motor could not run: what was
 * seen, and what a person must do.
 */
export const stallBlock = (scenario, seen) =>
  `the bench motor does not follow its trajectory (${seen}). On this same image the same programs tracked within 2 µm earlier ` +
  "(e.g. HIL-MAIN-MOTION-J35 at 02:58 UTC), and since about 02:57 UTC every agent's runs lose steps or latch SERVO_STALL: a drive/motor " +
  `fault on the bench, which the user set aside for now. Needs a person to check the drive and motor (heat, current setting, supply, ` +
  `the ENA wire on P6), then a rerun of ${scenario}`;

/**
 * Machine ZERO_AT_MM, Sample 0 (H.zeroLength), and wait until the zero has
 * reached the live stream and the store's throttled copy the runner takes the
 * gauge length from: a run started before that converts its targets with the
 * old gauge length.
 *
 * Parked at Machine 5 mm, not 0: until the first Home the travel is 0 (where
 * the machine powered up) to Position Max, a move that would end below 0 is
 * refused, and a jog back to exactly 0 lands a count or two below it about
 * half the time. Recordings are in Sample coordinates, so the scenarios read
 * the same; they get 5 mm of room below their zero.
 */
export const ZERO_AT_MM = 5;

/** The firmware's newest "Move refused: ..." notification at or after page time `t0`, or null. */
async function moveRefusedSince(page, t0) {
  return (await toastsSince(page, t0)).filter((x) => /^Move refused/.test(x.msg)).at(-1)?.msg ?? null;
}

export async function zeroHere(H, page) {
  // Motion off and on again through Control, waiting out the 1 Hz state frame: H.zeroLength's
  // enableMotion otherwise trusts a 'Motion: enabled' badge that lags a disable just ACKed,
  // presses nothing, and then finds Jog and Speed locked. This also clears a latched stall.
  await readyInPlace(page);
  // To the parking point at 5 mm/s (H.zeroLength jogs at 10 mm/s, which this bench's motor
  // has at times failed to follow).
  const p = (await liveSample(page))?.machinePosition;
  if (Number.isFinite(p) && Math.abs(p - ZERO_AT_MM) > 0.4) {
    const t0 = await pageNow(page);
    await page.evaluate(async ({ store, mm }) => (await import(store)).useStore.getState().manualMove(mm, 5), { store: STORE, mm: ZERO_AT_MM - p });
    const clock = await pageClock(page);
    let last = NaN;
    let still = 0;
    for (;;) {
      await waitPageTime(page, 200);
      const q = (await liveSample(page))?.machinePosition;
      still = Math.abs(q - last) < 0.0005 ? still + 1 : 0;
      last = q;
      if (Math.abs(q - ZERO_AT_MM) < 0.4 && still >= 3) break;
      // A refused jog does not move at all: that is the machine's answer, not the motor stalling.
      const refused = await moveRefusedSince(page, t0);
      if (refused) throw new Error(`the jog to machine ${ZERO_AT_MM} mm was refused: '${refused}' (at ${Number(q).toFixed(3)} mm)`);
      const st = await machineState(page);
      if (st?.faultedReason || (await clock.elapsed()) > (Math.abs(p - ZERO_AT_MM) / 5) * 1000 + 8000) {
        throw new Error(`motion never settled on the way to machine ${ZERO_AT_MM} mm at 5 mm/s (at ${Number(q).toFixed(3)} mm, fault ${st?.faultedReason ?? 0})`);
      }
    }
  }
  await H.zeroLength(page, { at: ZERO_AT_MM });
  await until(page, 'Sample Position zeroed on the live stream', async () => Math.abs((await liveSample(page))?.samplePosition ?? 1) < 0.002, 5000, 50);
  await waitPageTime(page, 500);
}

/**
 * Largest |trajectory - encoder| over the samples whose recorded trajectory
 * is fresh (it changed since the sample before): the recorded trajectory can
 * hold a stale value while the CONTROL cog prints a debug line, and that is
 * not the motor falling behind.
 */
export function freshTracking(s) {
  let m = 0;
  for (let i = 1; i < s.n; i += 1) if (s.sp[i] !== s.sp[i - 1]) m = Math.max(m, Math.abs(s.sp[i] - s.p[i]));
  return m;
}

/**
 * Before a scenario's runs: is the bench motor following at all? A 2 mm jog
 * out and back at 5 mm/s (twice if the first fails). When it does not, every
 * part is BLOCKED with what was seen, and the scenario runs nothing.
 */
export async function motorGate(H, page, L, scenario, required, out = {}) {
  const seen = [];
  for (let k = 1; k <= 2; k += 1) {
    try {
      // In place (no jog to machine 0 first: a motor that cannot move would hang that for 45 s).
      await readyInPlace(page);
      const h = await motorHealth(page);
      if (h.ok) return true;
      seen.push(healthNote(h));
    } catch (err) {
      if (!(await stallSeen(page, err))) throw err;
      seen.push(msg(err).slice(0, 160));
    }
    await motionOff(page);
    await sleep(2000);
  }
  out.seen = seen.join('; ');
  for (const [id, labels] of Object.entries(required)) {
    for (const label of labels) L.blocked(id, label, stallBlock(scenario, `before any run: ${out.seen}`));
  }
  return false;
}

/** Control with no fault, no test and motion on, where the carriage is (nothing is jogged). */
export async function readyInPlace(page) {
  await motionOff(page);
  await waitPageTime(page, 1200);
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
  await enableMotion(page);
}

/** Throw the problems, or return the note. */
export function verdictOf(bad, note) {
  if (bad.length) throw new Error(`${bad.join('; ')} [${note}]`);
  return note;
}

/** Where the encoder ends: the last sample of the recording (100 ms after the test ended). */
export const ending = (s) => ({ p: s.p[s.n - 1], sp: s.sp[s.n - 1] });


/** Thrown when the bench's motor cannot run the rest of a scenario: the parts left are BLOCKED with `note`. */
export class BenchStall extends Error {
  constructor(note) {
    super(note);
    this.name = 'BenchStall';
  }
}

/** A run, or throw BenchStall when the bench's motor could not run it (twice). */
export function followed(r) {
  if (r && r.stalled) throw new BenchStall(r.stalled);
  return r;
}
