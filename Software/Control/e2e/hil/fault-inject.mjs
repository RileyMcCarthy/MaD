/**
 * HIL-FAULT-INJECT: the machine's faults, injected on the bench with nobody
 * there. e2e/hil/behaviours.json holds each behaviour's claim.
 *
 * The bench makes one fault by itself: SERVO_STALL. Its drive is enabled by a
 * LOW input. Flip the profile's "Drive enable" to High and the firmware drives
 * the input HIGH whenever it means to enable the drive, so the drive is
 * de-energised for every move: the firmware sends pulses, the drive ignores
 * them, and the encoder stays where it is. With the drive's ready output not
 * wired (Drive Ready Input, as on the bench), that is a lost encoder or a
 * drive that is off: dev_servo's travel check reports a stall, and
 * app_control latches SERVO_STALL until motion is disabled.
 *
 * The drive-ready fault (FAULT-13) is made from P5 as it reads: of the two
 * wired settings, ready when high and ready when low, one calls the level
 * P5 reads not ready, and that one faults SERVO_NOT_READY after the drive's
 * 2 s start-up time.
 *
 * The profile is read once, at boot (dev_cogManager_config.c MOTOR init;
 * app_control_init for the tension limit), and the control port has no reset
 * line. hil-profile.mjs writeProfile writes it, gives the card its moment,
 * reboots ('Reboot now', the reboot command, with the boot fingerprint) and
 * reads the profile back from the booted machine.
 *
 * Nothing moves in this module. With the polarity flipped, the drive is
 * de-energised whenever the firmware drives it, and energised, holding with
 * no pulses, when it does not. Every jog is still small and slow (at most
 * 10 mm at 2 mm/s), and an in-page guard turns motion off if the encoder
 * moves more than 5 mm.
 *
 * Everything else needs a person or hardware the bench does not have: a gauge
 * cable to pull, an e-stop or relays on P16-P18/P22, swapped encoder wires,
 * or a fault-injection firmware build. Those are BLOCKED, each saying what to
 * do and what should happen.
 */
/* global console, document, performance, setTimeout -- page.evaluate bodies run in the page; the rest is Node */
import { newSilPage, connectToSil, press, enableMotion, chooseDataFolder, waitPageTime, APP_URL, DEVICE_WAIT_MS } from '../fixtures.mjs';
import {
  lin,
  sampleProfile,
  selectProfiles,
  startRunNow,
  runnerPanel,
  rowStatus,
  motionOff,
  verdictBook,
} from './safety-probe.mjs';
import { tensionPastRest, writeProfile } from '../hil-profile.mjs';

const SCENARIO = 'HIL-FAULT-INJECT';

/** Every behaviour this module answers for, each exactly once per run. */
const COVERS = [
  'HIL-SAFE-23', 'HIL-SAFE-24', 'HIL-FAULT-02', 'HIL-FAULT-03', 'HIL-FAULT-04', 'HIL-FAULT-06',
  'HIL-FAULT-07', 'HIL-FAULT-08', 'HIL-FAULT-11', 'HIL-FAULT-12', 'HIL-FAULT-13', 'HIL-WDOG-03',
  'HIL-FAULT-16', 'HIL-FAULT-17', 'HIL-FAULT-18', 'HIL-FAULT-19',
];

/** FaultedReason as the wire numbers it (Protocol/MaDProtocol.yaml; app_control.h). */
const FAULT_NAMES = [
  'NONE', 'COG', 'WATCHDOG', 'ESD_POWER', 'ESD_SWITCH', 'ESD_UPPER', 'ESD_LOWER',
  'SERVO_COMMUNICATION', 'FORCE_GAUGE_COMMUNICATION', 'SERVO_STALL', 'FORCE_OVERLOAD', 'SERVO_SETTLING_TIMEOUT',
  'SERVO_NOT_READY',
];
const faultName = (n) => FAULT_NAMES[n] ?? String(n);

const STALL = 'Fault: SERVO_STALL';
const STALL_HINT = /stopped moving while the drive was still pushing it/;
const FAULT_TAIL = ' Motion stays off until the fault clears.';
const DRIVE_ENABLE = 'Drive Enable Active Low';
const DRIVE_READY = 'Drive Ready Input';
/** Drive Ready Input as the wire numbers it: ready when high, ready when low. */
const READY_WHEN = { high: 1, low: 2 };
const FORCE_MAX = 'Tensile Force Max (N)';
const SAFE23_TEXT = 'Test failed: device NACKed command 2: MOTION_DISABLED: Motion is off. Turn motion on first.';

/** What only a person, or hardware this bench lacks, can do; and what should happen. */
const NEEDS_A_PERSON = {
  'HIL-FAULT-03':
    'an operator (or a relay on P18) opens the e-stop during a 20 mm jog at 2 mm/s, then closes it, waits 3 s, ' +
    'presses Disable motion, then Enable motion, and jogs 1 mm; nothing is wired to P18 on this P2-EVAL — expected: "Fault: ESD_SWITCH" with ' +
    'its hint and "Motion: disabled" by the next state poll, the carriage still within 300 ms, a running test ' +
    'ends "Test aborted: motion disabled", Enable is refused while the switch is open and after it closes, until ' +
    'Disable motion acknowledges the fault, and the 1 mm jog then works',
  'HIL-FAULT-04':
    'wire a relay or jumper to P16 (pull low), then P17 (pull low), then P22 (drive high), each alone during a ' +
    '2 mm/s jog; nothing is wired to them on this P2-EVAL — expected: "Fault: ESD_UPPER", "Fault: ESD_LOWER" ' +
    'and "Fault: ESD_POWER" respectively, each with "Motion: disabled" and the carriage stopped',
  'HIL-FAULT-06':
    'break the force-gauge UART (P0/P2 to the ADS122U04) by hand or with a relay during a 30 mm jog at 2 mm/s, ' +
    'then replug; the bench cannot break it by itself, and no profile field touches the gauge link ' +
    '(dev_forceGauge.c) — expected: "Fault: FORCE_GAUGE_COMMUNICATION" and "Motion: disabled" within 1.5 s ' +
    '(the driver gives up after a 20 ms read and four 10 ms retries), the carriage stopped within 0.2 mm, a ' +
    'running test ends "Test aborted: motion disabled", and after replugging the fault still shown until Disable motion clears it',
  'HIL-FAULT-07':
    'with motion enabled, pull the gauge cable (or open the e-stop) and restore it without clicking anything, ' +
    'then wait 3 s; the only fault this bench makes, SERVO_STALL, latches and is cleared by a disable, so it ' +
    'cannot show this — expected: the fault latches, so Control still shows it and "Motion: disabled" and the ' +
    'drive stays de-energised; Disable motion clears the fault and Enable motion is then accepted',
  'HIL-FAULT-12':
    'swap the encoder A/B wires (P9/P10) or invert DIR at the drive, then enable and jog 10 mm at 2 mm/s; the ' +
    'profile cannot reverse either (a negative Encoder or Servo step/mm makes app_motion refuse all motion) — ' +
    'expected: "Fault: SERVO_STALL" within 0.25 s, with under 2-3 mm of travel the wrong way',
  'HIL-FAULT-17':
    'glitch the gauge RX line (P0) for under 30-40 ms (one or two missed RDATA replies) with a relay or a tap ' +
    'during a test of 2.5 s or more — expected: no FORCE_GAUGE_COMMUNICATION, no abort, and the test completes',
  'HIL-FAULT-19':
    'open the gauge link with a relay for about 100 ms during a running test, then collect the toasts and every ' +
    'Fault badge seen — expected: "Test aborted: motion disabled"; the fault may clear before the 1 s state ' +
    'poll, so record whether anything on screen says why (the edge is only in the firmware debug log, ' +
    'app_control.c:305-314)',
  'HIL-WDOG-03':
    'build a fault-injection firmware that halts a supervised cog or corrupts a stack guard (none exists in ' +
    'this tree), build it as a bench image (.hil/build-bench-fw.sh) and flash it, trigger it, then reflash ' +
    'hil-2295820 — expected: "Fault: WATCHDOG" within about 3 s, or "Fault: COG" with the hint "A processor ' +
    'core in the machine controller stopped running. Reboot the machine.", "Motion: disabled", and a running ' +
    'test aborted',
};

const sleep = (page, ms) => waitPageTime(page, ms);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));

/** A badge on Control by its exact text ("Fault: NONE"). */
const badge = (page, text) => page.locator('span.badge').filter({ hasText: new RegExp(`^\\s*${escape(text)}\\s*$`) }).first();

/** Control's badges, status banner, fault hint and manual controls, as the operator sees them. */
function readBadges(page) {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll('span.badge')];
    const find = (p) => all.find((e) => (e.textContent ?? '').trim().startsWith(p));
    const text = (e) => (e ? (e.textContent ?? '').replace(/\s+/g, ' ').trim() : null);
    const fault = find('Fault:');
    const banner = document.querySelector('[data-testid="machine-status"]');
    const panel = [...document.querySelectorAll('.panel')].find((p) => text(p.querySelector('h2')) === 'Controls');
    const buttons = panel ? [...panel.querySelectorAll('button')] : [];
    const btn = (name) => buttons.find((b) => text(b) === name) ?? null;
    const motionBtn = buttons.find((b) => /^(Enable motion|Disable motion|Clear stall \(disable motion\)|Motion …)$/.test(text(b))) ?? null;
    const lock = (name) => {
      const b = btn(name);
      return b ? { disabled: b.disabled, title: b.getAttribute('title') } : null;
    };
    return {
      motion: text(find('Motion:')),
      test: text(find('Test:')),
      fault: text(fault),
      faultClass: fault ? fault.className : null,
      faultTitle: fault?.getAttribute('title') ?? null,
      restriction: text(find('Restriction:')),
      hint: text(document.querySelector('[data-testid="live-fault-hint"]')),
      banner: banner
        ? { tone: banner.getAttribute('data-tone'), title: text(banner.querySelector('.machine-status-title')), detail: text(banner.querySelector('.machine-status-detail')) }
        : null,
      motionButton: motionBtn ? text(motionBtn) : null,
      motionButtonClass: motionBtn ? motionBtn.className : null,
      home: lock('Home'),
      jogUp: lock('+ Jog up'),
      jogDown: lock('− Jog down'),
    };
  });
}

/** Wall time on the page, for picking the app log entries after a step. */
const pageNow = (page) => page.evaluate(() => Date.now());

/** The app's log entries since `t` (Date.now() on the page). */
async function logSince(H, page, t) {
  return (await H.appLogEntries(page)).filter((e) => e.t >= t);
}

const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);
const nackText = (e) => `${e.msg}${e.data?.reason ? ` ${e.data.reason}` : ''}`;

/** The notifications (toasts) the app has raised, as { id, Type, Message }. */
function notifications(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.map((n) => ({ id: n.id, Type: n.Type, Message: n.Message }));
  });
}

/**
 * Sample the live stream (__madLive) and the machine state every 10 ms for
 * `ms`, in the page. Records when a jog or Run button was clicked on the same
 * clock. If the encoder moves more than `guardMm` from where it started, it
 * turns motion off at once: nothing in this module should move.
 */
function trace(page, ms, guardMm = 5) {
  return page.evaluate(
    async ({ ms, guardMm }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const t0 = performance.now();
      let clickAt = null;
      const onClick = (e) => {
        const label = (e.target?.closest?.('button')?.textContent ?? '').trim();
        if (/Jog (up|down)|Run test/.test(label)) clickAt = performance.now() - t0;
      };
      document.addEventListener('click', onClick, true);
      const text = (p) =>
        ([...document.querySelectorAll('span.badge')].find((e) => (e.textContent ?? '').trim().startsWith(p))
          ?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const rows = [];
      let p0 = null;
      let tripped = false;
      try {
        while (performance.now() - t0 < ms) {
          const s = globalThis.__madLive?.latest();
          const st = useStore.getState().machineState;
          if (s && Number.isFinite(s.machinePosition)) {
            if (p0 === null) p0 = s.machinePosition;
            if (!tripped && Math.abs(s.machinePosition - p0) > guardMm) {
              tripped = true;
              void useStore.getState().setMotionEnabled(false);
            }
          }
          rows.push({
            t: performance.now() - t0,
            pos: s?.machinePosition ?? NaN,
            cmd: s?.machineCommanded ?? NaN,
            set: s?.machineSetpoint ?? NaN,
            fault: st?.faultedReason ?? null,
            motion: st?.motionEnabled ?? null,
            running: st?.testRunning ?? null,
            fb: text('Fault:'),
            mb: text('Motion:'),
          });
          await new Promise((r) => setTimeout(r, 10));
        }
      } finally {
        document.removeEventListener('click', onClick, true);
      }
      return { rows, clickAt, tripped };
    },
    { ms, guardMm },
  );
}

/**
 * What a trace says about a move: how far the trajectory got (the commanded
 * position, the best this bench has for "pulses sent": no Saleae), how far
 * the encoder moved, when the firmware stopped driving (the commanded
 * position snapping back onto the encoder: dev_servo resyncs to the encoder
 * as soon as it is disabled), and when Control showed the stall.
 */
function analyse({ rows, clickAt, tripped }) {
  const at = clickAt ?? 0;
  const before = rows.filter((r) => r.t <= at && Number.isFinite(r.pos));
  const base = before.length ? before[before.length - 1] : rows.find((r) => Number.isFinite(r.pos));
  const after = rows.filter((r) => r.t > at);
  const out = {
    clicked: clickAt !== null,
    tripped,
    cmdPeakMm: 0,
    posDevMm: 0,
    stopS: null,
    badgeS: null,
    disabledS: null,
    driftAfterMm: null,
    everRunning: after.some((r) => r.running === true),
    samples: rows.length,
  };
  if (!base) return out;
  let maxGap = 0;
  let badgeRow = null;
  for (const r of after) {
    if (!Number.isFinite(r.pos) || !Number.isFinite(r.cmd)) continue;
    out.cmdPeakMm = Math.max(out.cmdPeakMm, Math.abs(r.cmd - base.cmd));
    out.posDevMm = Math.max(out.posDevMm, Math.abs(r.pos - base.pos));
    const gap = Math.abs(r.cmd - r.pos);
    maxGap = Math.max(maxGap, gap);
    if (out.stopS === null && maxGap > 0.05 && gap < 0.005) out.stopS = (r.t - at) / 1000;
    if (out.badgeS === null && r.fb === STALL) {
      out.badgeS = (r.t - at) / 1000;
      badgeRow = r;
    }
    if (out.disabledS === null && r.mb === 'Motion: disabled') out.disabledS = (r.t - at) / 1000;
  }
  if (badgeRow) {
    const later = after.filter((r) => r.t >= badgeRow.t && Number.isFinite(r.cmd));
    out.driftAfterMm = later.reduce((m, r) => Math.max(m, Math.abs(r.cmd - badgeRow.cmd), Math.abs(r.pos - badgeRow.pos)), 0);
  }
  return out;
}

const describe = (a) =>
  `trajectory ${fmt(a.cmdPeakMm)} mm, encoder ${fmt(a.posDevMm)} mm, firmware stopped ` +
  `${a.stopS === null ? 'never seen' : `${fmt(a.stopS, 2)} s`}, ${STALL} ` +
  `${a.badgeS === null ? 'never shown' : `shown ${fmt(a.badgeS, 2)} s`} after the click`;

/** The Control jog fields (motion must be on: #344 locks them otherwise). */
async function setJog(page, mm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

/** Jog `mm` at `speed` from Control, tracing `ms` from just before the click. */
async function tracedJog(page, mm, speed, ms) {
  await setJog(page, Math.abs(mm), speed);
  const tracing = trace(page, ms);
  await sleep(page, 150);
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
  return analyse(await tracing);
}

/** Control, with a known state and no fault. */
async function controlAtRest(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await badge(page, 'Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
}

/**
 * Latch a stall from Control: enable motion and jog `mm` at 2 mm/s, which the
 * de-energised drive ignores. Returns the jog's analysis.
 */
async function latchStall(page, mm = 1) {
  await page.goto(`${APP_URL}#/control`);
  await enableMotion(page);
  const jog = await tracedJog(page, mm, 2, 4000);
  await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
  return jog;
}

/** Clear a latched stall from Control, the way the operator does. */
async function clearStall(page) {
  await press(page.getByRole('button', { name: 'Clear stall (disable motion)' }));
  await badge(page, 'Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
  await badge(page, 'Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  const { assert } = H;

  return [
    {
      id: SCENARIO,
      name: 'Faults on the bench: a stall forced by the drive-enable polarity, refusals, and what needs a person',
      async run() {
        const b = verdictBook(H, SCENARIO, COVERS);
        const bench = H.machine().config;
        assert(bench && typeof bench === 'object', 'the runner has no bench profile (HIL preflight did not run)');
        const counts = Number(bench['Encoder (step/mm)']);
        let session = null;
        const open = async () => {
          session = await newSilPage();
          await connectToSil(session.page);
          return session.page;
        };
        const close = async () => {
          const s = session;
          session = null;
          if (s) await s.browser.close().catch(() => {});
        };
        /** Write `profile` and reboot into it (writeProfile reads it back from the booted machine). */
        const rebootInto = async (page, profile) => {
          const back = await writeProfile(page, profile);
          await H.dismissRebootPrompt(page, { timeoutMs: 8000 }).catch(() => {});
          console.log(`    ${SCENARIO}: profile written, rebooted (${back.__reboot?.used ?? '?'}) and read back`);
          return page;
        };
        let firstError = null;
        const note = (err) => {
          firstError ??= err instanceof Error ? err.message : String(err);
        };
        let restoreError = null;

        // Partial evidence carried into the BLOCKED notes.
        let restFaults = null;
        let holdAfterEnable = null;
        let outranks = null;

        try {
          // ── A: the bench as it is, then the drive-enable polarity flipped ──
          let page = await open();
          await controlAtRest(page);
          // The P2-EVAL has nothing on P16-P18 or P22: what open ESD inputs read.
          restFaults = await page.evaluate(async () => {
            const { useStore } = await import('/src/store/useStore.ts');
            const seen = new Map();
            const t0 = performance.now();
            while (performance.now() - t0 < 3500) {
              const f = useStore.getState().machineState?.faultedReason;
              seen.set(f, (seen.get(f) ?? 0) + 1);
              await new Promise((r) => setTimeout(r, 250));
            }
            return [...seen.entries()];
          });
          // ── FAULT-13: the drive-ready input (P5). Whatever level P5 reads,
          // one of the two wired settings calls it not ready: that one faults
          // the machine about 2 s after motion is enabled, before any move.
          const ready = {};
          for (const [level, input] of Object.entries(READY_WHEN)) {
            page = await rebootInto(page, { ...bench, [DRIVE_READY]: input });
            await controlAtRest(page);
            await enableMotion(page);
            ready[level] = await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              const t0 = performance.now();
              const seen = [];
              while (performance.now() - t0 < 5000) {
                const st = useStore.getState().machineState;
                if (st) seen.push([Math.round(performance.now() - t0), st.faultedReason, st.motionEnabled]);
                await new Promise((r) => setTimeout(r, 100));
              }
              return seen;
            });
            await motionOff(page);
          }
          await b.check('HIL-FAULT-13', async () => {
            const firstNotReady = (seen) => seen.find((x) => faultName(x[1]) === 'SERVO_NOT_READY') ?? null;
            const show = (level) => {
              const f = firstNotReady(ready[level]);
              const names = [...new Set(ready[level].map((x) => faultName(x[1])))].join('/');
              return `ready when ${level}: ${f ? `SERVO_NOT_READY ${f[0]} ms after enabling (motion ${f[2] ? 'on' : 'off'})` : `no fault for 5 s (${names})`}`;
            };
            const faulted = Object.keys(READY_WHEN).filter((level) => firstNotReady(ready[level]));
            const what = `${show('high')}; ${show('low')}`;
            assert(faulted.length === 1, `expected exactly one of the two settings to fault: ${what}`);
            const other = Object.keys(READY_WHEN).find((level) => level !== faulted[0]);
            assert(ready[other].every((x) => x[1] === 0), `the setting P5 reads ready on still faulted: ${what}`);
            const at = firstNotReady(ready[faulted[0]])[0];
            // Timed from 'Motion: enabled' on the 1 Hz state poll: the 2 s start-up time lands within 3.5 s.
            assert(at <= 3500, `SERVO_NOT_READY came ${at} ms after enabling (want within the drive's 2 s start-up time): ${what}`);
            return what;
          });

          const flipped = { ...bench, [DRIVE_ENABLE]: false };
          page = await rebootInto(page, flipped);

          // ── B: a drive that ignores every move ──
          await chooseDataFolder(page);
          await H.seedProfiles(page, { sample: sampleProfile('FI-Sample'), motion: { name: 'FI-Motion', moves: [lin(10, 2)] } });
          await controlAtRest(page);
          await enableMotion(page);

          // Every check below needs a latched stall: force one, with a jog long
          // enough that the travel check must see it.
          try {
            await latchStall(page, 5);
          } catch (err) {
            throw new Error(`no SERVO_STALL after a 5 mm jog the drive ignored: ${err.message}`);
          }
          await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
          // The state poll is 1 Hz: let the banner and the button catch up.
          await sleep(page, 1200);
          const stalled = await readBadges(page);

          // SAFE-23: Run test on the faulted machine.
          await b.check('HIL-SAFE-23', async () => {
            await selectProfiles(page, 's-FI-Sample', 'm-FI-Motion');
            await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
            const runner = runnerPanel(page);
            const since = await pageNow(page);
            const { asked } = await startRunNow(page);
            // Watched from the moment the runner took the run (its name, the upload, test_run all follow).
            const tracing = trace(page, 8000);
            // The worker's log reaches the page in ~250 ms batches: the attempt is over once test-failed is in it.
            let entries = [];
            const clock = Date.now();
            while (Date.now() - clock < DEVICE_WAIT_MS) {
              entries = await logSince(H, page, since);
              if (tagged(entries, 'proto', 'test-failed').length) break;
              await sleep(page, 100);
            }
            const run = analyse(await tracing);
            entries = await logSince(H, page, since);
            const msg = runner.getByText(/Test failed|not started|couldn't|refused|rejected/i).first();
            await msg.waitFor({ timeout: DEVICE_WAIT_MS });
            const said = ((await msg.textContent()) ?? '').trim();
            const started = await runner.getByText(/Test \S+ started\./).count();
            const nacks = tagged(entries, 'proto', 'nack');
            const enableNack = nacks.find((e) => /^WRITE_MOTION_ENABLE/.test(e.msg ?? ''));
            const runNack = nacks.find((e) => /^WRITE_TEST_RUN/.test(e.msg ?? ''));
            const moveNacks = nacks.filter((e) => /^WRITE_TEST_MOVE/.test(e.msg ?? ''));
            const uploaded = tagged(entries, 'proto', 'test-uploaded').length > 0;
            const failed = tagged(entries, 'proto', 'test-failed').map((e) => e.msg);
            const testBadge = (await readBadges(page)).test;
            const runName = tagged(entries, 'proto', 'test-program')[0]?.msg ?? null;
            const rowBadge = runName ? await rowStatus(page, runName) : '(no run program logged)';
            await page.goto(`${APP_URL}#/control`);
            await badge(page, 'Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
            const evidence =
              `${asked ? `limit check asked (${asked.join(', ')}); ` : ''}message "${said}"; NACKs ${JSON.stringify(nacks.map(nackText))}; ` +
              `upload ${uploaded ? 'ACKed (test-uploaded)' : 'not completed'}; test-failed ${JSON.stringify(failed)}; ` +
              `run ${runName} row "${rowBadge}"; ${testBadge}; during the attempt the trajectory moved ${fmt(run.cmdPeakMm)} mm, the encoder ` +
              `${fmt(run.posDevMm)} mm, testRunning ${run.everRunning ? 'went true' : 'stayed false'}`;
            assert(started === 0, `the runner said the test started: ${evidence}`);
            assert(enableNack?.data?.reason === 'FAULTED', `the enable was not NACKed FAULTED: ${evidence}`);
            assert(uploaded && moveNacks.length === 0, `the program upload was not ACKed: ${evidence}`);
            assert(runNack?.data?.reason === 'MOTION_DISABLED', `test_run was not NACKed MOTION_DISABLED: ${evidence}`);
            assert(said === SAFE23_TEXT, `the runner reads "${said}", not "${SAFE23_TEXT}": ${evidence}`);
            assert(failed.includes(SAFE23_TEXT.replace(/^Test failed: /, '')), `proto test-failed does not carry the runner's text: ${evidence}`);
            assert(rowBadge === 'error', `the run's row is not 'error': ${evidence}`);
            assert(run.cmdPeakMm < 0.01 && run.posDevMm < 0.01 && !run.everRunning && testBadge === 'Test: idle', `something moved or ran: ${evidence}`);
            assert((await readBadges(page)).fault === STALL, `the stall was no longer shown after the refused run: ${evidence}`);
            return `${evidence}. Wording (P3, not judged): the text tells the operator to turn motion on, which a faulted machine refuses`;
          });

          // FAULT-02 (part): an Enable sent while the stall is latched.
          await page.goto(`${APP_URL}#/control`);
          await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
          const enableDuring = await (async () => {
            const since = await pageNow(page);
            const ok = await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              return (await useStore.getState().setMotionEnabled(true)).outcome === 'accepted';
            });
            await sleep(page, 500);
            const nacks = tagged(await logSince(H, page, since), 'proto', 'nack').filter((e) => /^WRITE_MOTION_ENABLE/.test(e.msg ?? ''));
            return { ok, nacks: nacks.map(nackText), reason: nacks[0]?.data?.reason ?? null };
          })();

          // FAULT-18: Enable clicked on a screen that has not yet heard of the
          // fault. The bench's only fault latches, so the up-to-1 s window
          // between a fault and the next state poll is staged: right after a
          // poll lands, Control is handed the state from before the fault (no
          // fault, motion off), and the real "Enable motion" button is
          // clicked. That is the click the race produces: Control.tsx's motion
          // button calls setMotionEnabled(true) and drops its result.
          await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
          const toastsBefore = await notifications(page);
          let enableClick = null;
          let raced = 0;
          for (let attempt = 0; attempt < 4 && !enableClick; attempt++) {
            await page.evaluate(async () => {
              const { useStore } = await import('/src/store/useStore.ts');
              const first = useStore.getState().machineState;
              await new Promise((resolve) => {
                const stop = useStore.subscribe((s) => {
                  if (s.machineState !== first) {
                    stop();
                    resolve();
                  }
                });
                setTimeout(() => {
                  stop();
                  resolve();
                }, 2500);
              });
              const st = useStore.getState().machineState;
              useStore.setState({ machineState: { ...st, faultedReason: 0, motionEnabled: false } });
            });
            const since = await pageNow(page);
            try {
              await press(page.getByRole('button', { name: 'Enable motion' }), { timeout: 600 });
            } catch {
              continue; // the next poll beat the click; stage it again
            }
            await sleep(page, 3000);
            const entries = await logSince(H, page, since);
            const asked = tagged(entries, 'store', 'motion-enable').map((e) => e.data?.enabled);
            if (asked.includes(false)) {
              // The poll re-rendered the button between the stage and the click,
              // which then sent "Clear stall": latch the stall again and retry.
              raced += 1;
              await latchStall(page);
              continue;
            }
            enableClick = {
              asked,
              rejected: tagged(entries, 'store', 'motion-enable-rejected').length,
              nacks: tagged(entries, 'proto', 'nack').map(nackText),
            };
          }
          const toastsAfter = await notifications(page);
          const newToasts = toastsAfter.filter((n) => !toastsBefore.some((o) => o.id === n.id));
          const refused = (c) => Boolean(c) && (c.rejected > 0 || c.nacks.some((m) => /MOTION_ENABLE/.test(m ?? '')));
          await b.check('HIL-FAULT-18', async () => {
            assert(enableClick, `could not click "Enable motion" inside the staged fault window (4 tries, ${raced} raced)`);
            const evidence =
              `staged stale state, clicked Enable: sent enable ${JSON.stringify(enableClick.asked)}; NACKs ` +
              `${JSON.stringify(enableClick.nacks)}; motion-enable-rejected logged ${enableClick.rejected}x; ` +
              `toasts raised in 3 s: ${JSON.stringify(newToasts.map((n) => n.Message))}`;
            assert(enableClick.asked.includes(true), `no enable was sent: ${evidence}`);
            assert(refused(enableClick), `the enable was not refused by the machine: ${evidence}`);
            assert(
              newToasts.some((n) => /enabl|motion|refus|reject|fault|stall/i.test(n.Message)),
              `BUG-53: expected a toast for the refused Enable; observed none (Control.tsx's motion button drops ` +
                `setMotionEnabled's result; the store only logs it): ${evidence}`,
            );
            return evidence;
          });

          // FAULT-02: shown with its hint, refuses Enable, not applied later.
          // The stall is cleared here whatever the checks say, so the steps
          // after start from an unfaulted machine.
          await page.goto(`${APP_URL}#/control`);
          await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
          const clearedSince = await pageNow(page);
          await clearStall(page);
          await sleep(page, 3000);
          const afterClear = await readBadges(page);
          const askedAfter = tagged(await logSince(H, page, clearedSince), 'store', 'motion-enable').map((e) => e.data?.enabled);
          await b.check('HIL-FAULT-02', async () => {
            const shown =
              `on the stall: ${JSON.stringify({ fault: stalled.fault, cls: stalled.faultClass, motion: stalled.motion, banner: stalled.banner })}, ` +
              `title "${stalled.faultTitle}", hint "${stalled.hint}", button "${stalled.motionButton}" (class '${stalled.motionButtonClass}'), ` +
              `Home ${JSON.stringify(stalled.home)}, jogs ${JSON.stringify([stalled.jogUp, stalled.jogDown])}`;
            const cleared =
              `3 s after "Clear stall": ${afterClear.fault}, ${afterClear.motion}, button "${afterClear.motionButton}", banner ` +
              `${JSON.stringify(afterClear.banner)}, app sent enable ${JSON.stringify(askedAfter)}`;
            assert(stalled.fault === STALL && /\btone-danger\b/.test(stalled.faultClass ?? ''), `the fault badge is not the danger-toned enum name: ${shown}`);
            assert(STALL_HINT.test(stalled.faultTitle ?? ''), `the fault badge's title is not the hint: ${shown}`);
            assert(
              stalled.banner?.tone === 'fault' && stalled.banner?.title === 'Faulted: SERVO_STALL',
              `the banner does not read 'Faulted: SERVO_STALL' (data-tone fault): ${shown}`,
            );
            assert(stalled.hint === `${stalled.faultTitle}${FAULT_TAIL}`, `live-fault-hint is not the hint + '${FAULT_TAIL.trim()}': ${shown}`);
            assert(stalled.motion === 'Motion: disabled', `a faulted machine does not read "Motion: disabled": ${shown}`);
            assert(/\bdanger\b/.test(stalled.motionButtonClass ?? ''), `the motion button is not 'danger': ${shown}`);
            assert(
              [stalled.home, stalled.jogUp, stalled.jogDown].every((c) => c?.disabled === true),
              `Home and the jogs are not disabled while faulted: ${shown}`,
            );
            assert(
              enableDuring.ok === false && enableDuring.reason === 'FAULTED',
              `an Enable during the stall was not NACKed FAULTED (returned ${enableDuring.ok}, ${JSON.stringify(enableDuring.nacks)})`,
            );
            assert(afterClear.fault === 'Fault: NONE', `the stall did not clear: ${cleared}`);
            assert(afterClear.motion === 'Motion: disabled' && afterClear.motionButton === 'Enable motion',
              `motion came back on after the fault cleared: ${cleared}`);
            assert(!askedAfter.includes(true), `the app re-sent an enable nobody pressed: ${cleared}`);
            return `fault source SERVO_STALL (the bench's only one; it clears by a disable, so the firmware side of ` +
              `"not applied later" is not separable from the clear here); ${shown}; Enable NACKed ${enableDuring.reason}` +
              `${refused(enableClick) ? ' (and the FAULT-18 click NACKed)' : ''}; ${cleared}`;
          });

          // Re-enabled with no move: holds where the encoder reads (SAFE-24's second half).
          await enableMotion(page);
          const hold = analyse(await trace(page, 5000));
          const st = await page.evaluate(() => globalThis.__madLive?.latest() ?? null);
          holdAfterEnable =
            `re-enabled after the stall with no move: over 5 s the trajectory moved ${fmt(hold.cmdPeakMm, 4)} mm, ` +
            `${hold.badgeS === null ? 'no stall' : `${STALL} at ${fmt(hold.badgeS, 2)} s`}, commanded-encoder ` +
            `${st ? `${fmt(Math.abs(st.machineCommanded - st.machinePosition) * counts, 1)} counts` : 'unread'}`;

          // FAULT-11: the encoder frozen while the drive is pulsed.
          await b.check('HIL-FAULT-11', async () => {
            assert(hold.badgeS === null, `the machine stalled while holding, before the jog: ${holdAfterEnable}`);
            const jog = await tracedJog(page, 10, 2, 5000);
            const evidence = `10 mm jog at 2 mm/s with the encoder frozen (drive de-energised): ${describe(jog)}; ` +
              `drift after the badge ${fmt(jog.driftAfterMm, 4)} mm; pulse count not measured (no Saleae; the travel ` +
              'check bounds it at two 1 mm windows, dev_servo.h:196-240)';
            assert(jog.clicked, `the jog click was never seen: ${evidence}`);
            assert(!jog.tripped && jog.posDevMm < 0.05, `the encoder moved, so this was no lost-feedback case: ${evidence}`);
            assert(jog.badgeS !== null, `no SERVO_STALL within 5 s: ${evidence}`);
            assert(jog.badgeS <= 2.5, `the stall showed later than about 2 s: ${evidence}`);
            assert(jog.stopS === null || jog.stopS <= 2, `the firmware drove blind for more than 2 s: ${evidence}`);
            assert(jog.cmdPeakMm <= 2, `the trajectory ran more than 2 mm blind: ${evidence}`);
            assert(jog.disabledS !== null && jog.driftAfterMm !== null && jog.driftAfterMm < 0.01,
              `motion did not stop with the stall: ${evidence}`);
            return evidence;
          });
          if ((await readBadges(page)).fault === STALL) await clearStall(page);

          // ── C: a fault and a restriction at once (FAULT-16's last sentence) ──
          // Tensile Force Max under the size of the load cell's reading at rest puts the
          // machine over its tension limit: MACHINE_TENSION, a restriction
          // (app_control.c processRestrictions; the limit is read at boot).
          const rest = await page.evaluate(() => globalThis.__madLive?.latest()?.machineForce ?? null);
          assert(Number.isFinite(rest), 'no force reading at rest');
          const limit = tensionPastRest(rest);
          await motionOff(page);
          page = await rebootInto(page, { ...flipped, [FORCE_MAX]: limit });
          await controlAtRest(page);
          await badge(page, 'Restriction: MACHINE_TENSION').waitFor({ timeout: DEVICE_WAIT_MS });
          await enableMotion(page);
          const restricted = await readBadges(page);
          const jog = await tracedJog(page, 2, 2, 4000);
          await badge(page, STALL).waitFor({ timeout: DEVICE_WAIT_MS });
          await sleep(page, 1200);
          const both = await readBadges(page);
          outranks = {
            ok:
              restricted.motion === 'Motion: enabled' &&
              both.fault === STALL &&
              both.restriction === 'Restriction: MACHINE_TENSION' &&
              both.motion === 'Motion: disabled' &&
              both.banner?.tone === 'fault',
            text:
              `with Tensile Force Max ${limit} N under the ${fmt(rest, 2)} N at rest: enabled it read ` +
              `"${restricted.motion}, ${restricted.restriction}" (banner ${JSON.stringify(restricted.banner?.title)}); a 2 mm jog stalled ` +
              `(${describe(jog)}) and then read "${both.fault}, ${both.restriction}, ${both.motion}" (banner ${JSON.stringify(both.banner?.title)})`,
          };
          await clearStall(page);
        } catch (err) {
          note(err);
        } finally {
          if (session) await motionOff(session.page);
          try {
            if (!session) await open();
            await rebootInto(session.page, bench);
            await motionOff(session.page);
          } catch (err) {
            restoreError = err instanceof Error ? err.message : String(err);
          }
          await close();
        }

        // ── The verdicts that need a person, and anything not reached ──
        for (const [id, why] of Object.entries(NEEDS_A_PERSON)) b.blocked(id, why);
        const seen = restFaults
          ? `${restFaults.map(([f, n]) => `${faultName(f)} in ${n}`).join(', ')} of ` +
            `${restFaults.reduce((sum, [, n]) => sum + n, 0)} reads`
          : 'not read';
        b.blocked(
          'HIL-FAULT-08',
          'unplug the e-stop harness from the Edge carrier with motion enabled; this P2-EVAL has no carrier (whose ' +
            'opto-isolators and Schmitt inverters, Hardware/EdgeBoard ESDUpper/ESDLower/ESDActive, set what an ' +
            `open harness reads) and nothing on P16-P18/P22, which read inactive here (Fault ${seen} over 3.5 s at rest, ` +
            'and Enable was accepted) — expected: an ESD_* fault within 0.5 s and Enable refused; with the inputs ' +
            'strapped, "Fault: NONE" at rest',
        );
        b.blocked(
          'HIL-SAFE-24',
          'with motion disabled, turn the motor shaft about one revolution by hand, then press Enable motion and ' +
            'leave it 5 s — expected: Machine Position changes by about 1 mm (2400 counts) with "Fault: NONE", ' +
            'and after Enable the commanded position matches the new position within 2 counts, no burst of ' +
            `pulses back, no SERVO_STALL for 5 s. Seen here without the hand turn: ${holdAfterEnable ?? 'not reached'}`,
        );
        if (outranks && !outranks.ok) {
          b.fail('HIL-FAULT-16', `a fault did not outrank a restriction: ${outranks.text}`);
        } else {
          b.blocked(
            'HIL-FAULT-16',
            'with SERVO_STALL latched, pull the force-gauge cable and then replug it (or open the e-stop with the ' +
              'gauge unplugged); the bench makes one fault at a time — expected: FORCE_GAUGE_COMMUNICATION while ' +
              'unplugged and after replugging (it latches), both cleared by Disable motion (order COG, WATCHDOG, ESD_SWITCH, ESD_UPPER, ESD_LOWER, ' +
              'ESD_POWER, SERVO_COMMUNICATION, FORCE_GAUGE_COMMUNICATION, FORCE_OVERLOAD, SERVO_STALL, ' +
              'SERVO_SETTLING_TIMEOUT; app_control.c, app_control_faultPriority). ' +
              `Its last sentence (a fault outranks a restriction): ${outranks ? `held — ${outranks.text}` : 'not reached'}`,
          );
        }
        const stopped = restoreError
          ? new Error(`could not put the bench profile back: ${restoreError}${firstError ? ` (after: ${firstError})` : ''}`)
          : firstError
            ? new Error(firstError)
            : null;
        b.close(stopped);
      },
    },
  ];
}
