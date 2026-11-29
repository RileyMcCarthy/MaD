/**
 * HIL-CONFIG: the machine profile (Settings → Machine configuration) on the
 * real machine, main's two-port bench. e2e/hil/behaviours.json holds each
 * behaviour's claim.
 *
 * The firmware reads the profile once, at boot: the MOTOR cog's init takes
 * Velocity/Acceleration Max, the scales and the drive-enable polarity, and
 * app_motion_init the scales and the position limits. A write lands in RAM
 * and on SD at once (app_messageSlave.c, then dev_nvram's WRITE state hands
 * it to the LOGGER cog), and the firmware says "please reboot", which the app
 * shows as the Reboot needed prompt (RebootPrompt.tsx). The control port has
 * no reset line: a Disconnect + Connect changes nothing, and the reboot is
 * the protocol's reboot command (WRITE 10), which 'Reboot now' sends
 * (useStore.rebootMachine). Every reboot here is proven with the boot marker
 * (H.reboot), and is made at least 2 s after the save's ACK (BUG-12).
 *
 * Scenarios, each under ~5 minutes of bench time:
 *   HIL-CONFIG          The reboot command refused while a test runs, and
 *                       what the prompt says then (CFG-13); Velocity Max
 *                       written, unchanged by a reconnect and by 'Do it
 *                       later', in effect after 'Reboot now' (CFG-06, CFG-13);
 *                       the drive-enable polarity (CFG-01).
 *   HIL-CONFIG-INVALID  Encoder 0 steps/mm: the boot toast after 'Reboot now'
 *                       (and after a J1 reset, the control session left open),
 *                       a jog and a Run on a machine that refuses all motion
 *                       (CFG-03).
 *   HIL-CONFIG-FORM     The form itself: the unsaved-changes guard on Read
 *                       (CFG-11), rounding (CFG-09), name truncation (CFG-10),
 *                       invalid values (CFG-07), two saves in a row (SD-04),
 *                       and a read/write while the P2 is held in reset
 *                       (CFG-12; J1 DTR pulses, ./link-hold.mjs).
 *   HIL-CONFIG-TEST     A write while a test is running (CFG-08).
 *
 * Every scenario puts the bench profile back in a finally (and the runner
 * checks it again after the run). Motion is turned off on every path. Moves
 * stay within 15 mm of where the scenario started, at 10 mm/s at most; with
 * the drive-enable polarity flipped or Encoder 0, an in-page guard turns
 * motion off if the encoder moves at all.
 */
/* global window, document, performance, setTimeout, console */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  awaitResponding,
  boardGrantedPort,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import { profileDiff, writeProfile } from '../hil-profile.mjs';
import { startJ1Hold } from './link-hold.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

/** The profile's fields, as Settings labels them (src/domain/mapping.ts). */
const K = {
  name: 'Name',
  enc: 'Encoder (step/mm)',
  zero: 'Load Cell Zero Balance (mV/V)',
  posMax: 'Position Max (mm)',
  vmax: 'Velocity Max (mm/s)',
  amax: 'Acceleration Max (mm/s^2)',
  homingOffset: 'Homing Offset (mm)',
  kp: 'Servo Kp (1/s)',
  drive: 'Drive Enable Active Low',
};

/** FaultedReason.SERVO_STALL on the wire (src/domain/types.ts). */
const SERVO_STALL = 9;
/** Settings' own words (Config.tsx onSave). */
const SAVED = /^Written to the machine at /;
const REJECTED = 'Not saved: the machine rejected the configuration.';
const REJECTED_TOAST = 'Machine configuration was not saved: the machine rejected it.';
const INVALID_TOAST = /Machine profile is missing or invalid; motion is refused until it is set/;
const BUSY_TEXT = 'A test is running. Reboot once it has finished.';

const sleep = (page, ms) => waitPageTime(page, ms);
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));
const f2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : String(n));
const msgOf = (err) => (err instanceof Error ? err.message : String(err));
const q = (s) => JSON.stringify(s);
const isSaved = (w) => SAVED.test(w?.msg ?? '');

// ── The page ──

/** The page's Date.now(): the app log's and the toasts' time base. */
const pageNow = (page) => page.evaluate(() => Date.now());

/** The app's log entries since `t` (page Date.now()). */
async function logSince(H, page, t) {
  return (await H.appLogEntries(page)).filter((e) => e.t >= t);
}
const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);

/** Record every toast the store raises from now on, with its page time (idempotent per page). */
async function recordToasts(page) {
  await page.evaluate(async () => {
    if (window.__cfgToasts) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const seen = new Set();
    const list = [];
    window.__cfgToasts = list;
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        list.push({ type: n.Type, msg: String(n.Message ?? '').trim(), t: n.t ?? Date.now() });
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
  });
}
const toastsSince = (page, t) => page.evaluate((since) => (window.__cfgToasts ?? []).filter((n) => n.t >= since), t);
const showToasts = (list) => (list.length ? list.map((n) => `${n.type} "${n.msg}"`).join(', ') : 'none');

/** Wait for a toast matching `re` raised at or after `since`; null if none within `ms`. */
async function waitToast(page, since, re, ms) {
  const t0 = Date.now();
  for (;;) {
    const hit = (await toastsSince(page, since)).find((n) => re.test(n.msg));
    if (hit || Date.now() - t0 > ms) return hit ?? null;
    await sleep(page, 150);
  }
}

/** The store, as plain data. */
const storeView = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      machineState: s.machineState,
      config: s.config,
      error: s.error,
      responding: s.responding,
      connection: s.connection,
      rebootNeeded: s.rebootNeeded,
    };
  });

/** Ask the machine for motion off through the store, whatever the screen shows. Best effort. */
async function motionOff(page) {
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    })
    .catch(() => {});
}

/** Close the Reboot needed prompt (and forget the request) without rebooting. */
const forgetReboot = (page) =>
  page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      useStore.getState().dismissReboot();
    })
    .catch(() => {});

/** The newest live sample at full precision (src/store/liveBuffer.ts), waiting for one. */
async function latest(page) {
  for (let i = 0; i < 50; i++) {
    const s = await page.evaluate(() => globalThis.__madLive?.latest() ?? null);
    if (s) return s;
    await sleep(page, 100);
  }
  throw new Error('no live sample (the dev build exposes __madLive)');
}
/** The encoder at rest, in counts: the live position averaged over 300 ms. */
async function restCounts(page, bench) {
  const v = await page.evaluate(async () => {
    const out = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 300) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.machinePosition)) out.push(s.machinePosition);
      await new Promise((r) => setTimeout(r, 20));
    }
    return out;
  });
  if (!v.length) return NaN;
  return Math.round((v.reduce((a, x) => a + x, 0) / v.length) * Number(bench[K.enc]));
}
const liveClock = (page) => page.evaluate(async () => (await import('/src/store/liveBuffer.ts')).liveClockSeconds());
/** Live samples since `t` (live clock s): [t, machine position, target, commanded]. */
const samplesSince = (page, t) =>
  page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb.liveSamplesSince(since).map((s) => [s.t, s.machinePosition, s.machineSetpoint, s.machineCommanded]);
  }, t);

/**
 * Watch the machine state in the page every 10 ms for `ms`: each change of
 * (fault, motion, test running), and the encoder against `guardMm` from where
 * it started (motion turned off at once past it).
 */
function watch(page, ms, guardMm) {
  return page.evaluate(
    async ({ ms, guardMm }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const t0 = performance.now();
      const states = [];
      let last = '';
      let p0 = null;
      let tripped = false;
      while (performance.now() - t0 < ms) {
        const s = globalThis.__madLive?.latest();
        if (s && Number.isFinite(s.machinePosition)) {
          if (p0 === null) p0 = s.machinePosition;
          if (!tripped && Math.abs(s.machinePosition - p0) > guardMm) {
            tripped = true;
            void useStore.getState().setMotionEnabled(false);
          }
        }
        const st = useStore.getState().machineState;
        const key = st ? `${st.faultedReason}/${st.motionEnabled}/${st.testRunning}` : 'unknown';
        if (key !== last) {
          states.push({
            t: Math.round(performance.now() - t0),
            fault: st?.faultedReason ?? null,
            motion: st?.motionEnabled ?? null,
            running: st?.testRunning ?? null,
          });
          last = key;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      return { states, tripped };
    },
    { ms, guardMm },
  );
}

// ── Speed from the live stream ──

/** Least-squares slope of position on time (mm/s), rows [t, p, ...]. */
function slope(rows) {
  const n = rows.length;
  const mt = rows.reduce((a, r) => a + r[0], 0) / n;
  const mp = rows.reduce((a, r) => a + r[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [t, p] of rows) {
    num += (t - mt) * (p - mp);
    den += (t - mt) ** 2;
  }
  return num / den;
}

/** Cruise speed of a move from p0 to p1: the straight-line fit over the middle 60 % of its travel. */
function cruiseOf(rows, p0, p1) {
  const d = p1 - p0;
  const mid = rows.filter(([, p]) => {
    const f = (p - p0) / d;
    return f >= 0.2 && f <= 0.8;
  });
  if (mid.length < 10) return { mmS: NaN, n: mid.length };
  return { mmS: Math.abs(slope(mid)), n: mid.length };
}

// ── Control ──

const badgeExact = (page, text) =>
  page.locator('span.badge').filter({ hasText: new RegExp(`^\\s*${escapeRe(text)}\\s*$`) }).first();
const motionBadge = async (page) => ((await page.getByText(/^Motion: (enabled|disabled)$/).first().textContent()) ?? '').trim();

/** Control, with a known state and no fault (a booting P2 reports COG, then the gauge, for ~130 ms). */
async function liveKnown(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
  await badgeExact(page, 'Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Control, motion on, the axis at rest. */
async function liveEnabled(H, page) {
  await liveKnown(page);
  await enableMotion(page);
  await H.awaitRest(page);
}

/** The jog fields (unlocked once motion is on, #344). */
async function setJog(page, mm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

/**
 * Jog `mm` at `speed` from Control (already there, motion on), watching `ms`
 * from just before the click. Returns how far the encoder went, its cruise
 * speed, how far the trajectory ran (Machine Setpoint, the commanded
 * position), and the states seen.
 */
async function tracedJog(page, mm, speed, { ms, guardMm = 15 }) {
  await setJog(page, Math.abs(mm), speed);
  const since = await liveClock(page);
  const watching = watch(page, ms, guardMm);
  await sleep(page, 150);
  await press(page.getByRole('button', { name: mm > 0 ? '+ Jog up' : '− Jog down' }));
  const w = await watching;
  const rows = (await samplesSince(page, since)).filter((r) => Number.isFinite(r[1]));
  if (rows.length < 5) throw new Error(`only ${rows.length} live samples during a ${mm} mm jog`);
  const [, pos0, , cmd0] = rows[0];
  const pos1 = rows[rows.length - 1][1];
  let cmdPeak = 0;
  let posDev = 0;
  for (const [, p, , c] of rows) {
    if (Number.isFinite(c)) cmdPeak = Math.max(cmdPeak, Math.abs(c - cmd0));
    posDev = Math.max(posDev, Math.abs(p - pos0));
  }
  const travel = pos1 - pos0;
  const cruise = Math.abs(travel) > 0.5 ? cruiseOf(rows, pos0, pos1) : { mmS: NaN, n: 0 };
  const stall = w.states.find((s) => s.fault === SERVO_STALL);
  return {
    travel,
    cruise: cruise.mmS,
    fitN: cruise.n,
    cmdPeak,
    posDev,
    stallMs: stall ? stall.t : null,
    faults: [...new Set(w.states.map((s) => s.fault))],
    tripped: w.tripped,
    samples: rows.length,
  };
}

const describeJog = (j) =>
  `moved ${f3(j.travel)} mm, cruise ${f2(j.cruise)} mm/s (fit of ${j.fitN}), trajectory ${f3(j.cmdPeak)} mm, ` +
  `faults seen [${j.faults.join(',')}]${j.stallMs === null ? '' : `, SERVO_STALL ${j.stallMs} ms in`}` +
  `${j.tripped ? ', GUARD TRIPPED' : ''}`;

// ── Settings → Machine configuration ──

const cfgPanel = (page) => page.locator('.panel', { has: page.getByRole('heading', { name: 'Machine configuration' }) });
/** A profile field's input (or select), by its label. */
const field = (page, key) => {
  const label = key === K.drive ? 'Drive enable' : key;
  return cfgPanel(page)
    .locator('label.field', { hasText: new RegExp(`^\\s*${escapeRe(label)}`) })
    .locator('input, select')
    .first();
};
const readButton = (page) => cfgPanel(page).getByRole('button', { name: 'Read from device', exact: true });

async function gotoSettings(page) {
  await page.goto(`${APP_URL}#/settings`);
  await readButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
  await field(page, K.name).waitFor({ timeout: DEVICE_WAIT_MS });
}

/**
 * Read the profile from the machine (the store's refreshConfig, what 'Read
 * from device' runs, without its discard prompt) and return it: the store's
 * config once it is a new object, or null if none came within `ms`. Leaves
 * Settings showing it, no unsaved edits.
 */
async function deviceRead(page, { ms = 6000 } = {}) {
  await gotoSettings(page);
  const cfg = await page.evaluate(async (budget) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const before = useStore.getState().config;
    const t0 = performance.now();
    const asked = useStore.getState().refreshConfig();
    while (performance.now() - t0 < budget) {
      const c = useStore.getState().config;
      if (c && c !== before) return c;
      await new Promise((r) => setTimeout(r, 40));
    }
    await asked;
    return null;
  }, ms);
  // Let the form take the read before anything types over it.
  await sleep(page, 300);
  return cfg;
}

/** Type `value` into a profile field (the draft only), and check it stuck. */
async function fill(page, key, value) {
  const input = field(page, key);
  if (key === K.drive) {
    await input.selectOption(value ? 'low' : 'high');
    return;
  }
  const text = String(value);
  for (let i = 0; i < 3; i++) {
    await input.fill(text);
    if ((await input.inputValue()) === text) return;
    await sleep(page, 200);
  }
  throw new Error(`the ${key} field did not keep "${text}" (shows "${await input.inputValue()}")`);
}

/**
 * Press Write to device and wait for its outcome: the store's saveConfig
 * entry naming the write's CommandResult outcome (accepted, refused,
 * unanswered or withheld), then the message under the buttons (p.save-ok
 * 'Written to the machine at …' or p.run-error 'Not saved: …'), and whether
 * the Reboot needed prompt opened. Leaves the prompt as it is (the caller
 * answers it). Returns { msg, outcome, ms, at, prompt }.
 */
async function writeForm(H, page) {
  const mark = await pageNow(page);
  await press(page.getByTestId('save-machine-config'));
  const clock = Date.now();
  let outcome = null;
  while (Date.now() - clock < 15_000) {
    outcome = tagged(await logSince(H, page, mark), 'store', 'saveConfig').find((e) => ['accepted', 'refused', 'unanswered', 'withheld'].includes(e.msg)) ?? null;
    if (outcome) break;
    await sleep(page, 100);
  }
  const msg = await page.evaluate(async () => {
    const t0 = performance.now();
    while (performance.now() - t0 < 3000) {
      const busy = [...document.querySelectorAll('button')].some((x) => (x.textContent ?? '').trim() === 'Writing…');
      const p = document.querySelector('p.save-ok, p.run-error');
      if (!busy && p) return (p.textContent ?? '').trim();
      await new Promise((r) => setTimeout(r, 20));
    }
    return null;
  });
  const prompt = await page.getByTestId('reboot-now').waitFor({ timeout: 3000 }).then(() => true, () => false);
  const entries = await logSince(H, page, mark);
  const asked = tagged(entries, 'store', 'saveConfig').find((e) => e.msg === undefined || e.msg === '');
  return {
    msg,
    outcome: outcome?.msg ?? null,
    ms: asked && outcome ? Math.round(outcome.t - asked.t) : null,
    at: mark,
    prompt,
  };
}

/** Write, then answer the Reboot needed prompt with 'Do it later' (every time it asks). */
async function writeLater(H, page) {
  const w = await writeForm(H, page);
  w.asked = await H.dismissRebootPrompt(page);
  return w;
}

// ── Sessions ──

/** A fresh page connected on the control port, recording toasts. */
async function openSession() {
  const s = await newSilPage();
  const { page } = s;
  try {
    await connectToSil(page);
    await recordToasts(page);
  } catch (err) {
    await s.browser.close().catch(() => {});
    throw err;
  }
  return s;
}

/**
 * Reboot the machine the way Settings asks for it: 'Reboot now' in the
 * Reboot needed prompt (the reboot command), at least 2 s after the last
 * save's ACK (BUG-12), proven by the boot marker. Returns H.reboot's account.
 */
async function rebootNow(H, page) {
  await sleep(page, 2000);
  const r = await H.reboot(page, { via: 'prompt', j1Fallback: false });
  H.assert(r.marker !== null, `HARNESS: no boot marker (${r.notes.join('; ')})`);
  return { ...r, ms: Number.isFinite(r.ms) ? Math.round(r.ms) : r.ms, fingerprint: 'boot marker gone' };
}

/** The P2 boots with no sample at all for a moment: a short read of the badges after it. */
async function stateAfterBoot(page) {
  await liveKnown(page).catch(() => {});
  return motionBadge(page).catch(() => '');
}

/** The Settings screen's own text (the status bar left out), line by line. */
const screenLines = (page) =>
  page.evaluate(() => {
    const main = document.querySelector('main.main');
    if (!main) return [];
    const out = [];
    for (const el of main.children) {
      if (el.classList.contains('statusbar')) continue;
      for (const line of (el.innerText ?? '').split('\n')) {
        const t = line.trim();
        if (t) out.push(t);
      }
    }
    return out;
  });

/** The protocol's reboot message, from the schema and from the codec the app speaks. */
function rebootMessage() {
  const yaml = readFileSync(join(REPO, 'Protocol', 'MaDProtocol.yaml'), 'utf8');
  const section = yaml.slice(yaml.search(/^ {2}reboot:\s*$/m));
  const block = section.split(/\n {2}[a-z_]+:\s*\n/)[0];
  const id = /command_id:\s*(\d+)/.exec(block)?.[1] ?? null;
  const request = /request:\s*(\S+)/.exec(block)?.[1] ?? null;
  const ts = readFileSync(join(REPO, 'Software', 'Control', 'src', 'protocol', 'generated', 'protoemb.ts'), 'utf8');
  const tsId = /export const MSG_WRITE_REBOOT\s*=\s*(\d+)/.exec(ts)?.[1] ?? null;
  return { id: id === null ? null : Number(id), request, tsId: tsId === null ? null : Number(tsId) };
}

// ── Verdicts ──

/** The verdict book, refusing a behaviour that is not this scenario's or a second verdict. */
function book(v, covers) {
  const done = new Set();
  const mark = (id) => {
    if (!covers.includes(id)) throw new Error(`${id} is not this scenario's`);
    if (done.has(id)) throw new Error(`${id} was given two verdicts`);
    done.add(id);
  };
  return {
    done,
    check: (id, fn) => {
      mark(id);
      return v.check(id, fn);
    },
    pass: (id, n) => (mark(id), v.pass(id, n)),
    fail: (id, n) => (mark(id), v.fail(id, n)),
    blocked: (id, n) => (mark(id), v.blocked(id, n)),
    benchLimit: (id, n) => (mark(id), v.benchLimit(id, n)),
  };
}

/** Throw the problems found, joined, with the evidence; or return the evidence. */
function verdict(problems, evidence) {
  if (problems.length) throw new Error(`${problems.join('; ')} — ${evidence}`);
  return evidence;
}

/**
 * Put the bench profile back: read what the machine holds and write the
 * bench's where it differs (writeProfile reboots and reads it back), on this
 * session or, if that fails, a fresh one. Returns null, or why it could not.
 */
async function restoreBench(ctx) {
  const onPage = async (page) => {
    await motionOff(page);
    await forgetReboot(page);
    const now = await deviceRead(page);
    if (!now) throw new Error('the machine did not answer a configuration read');
    if (profileDiff(ctx.bench, now).length) await writeProfile(page, ctx.bench);
    await motionOff(page);
  };
  let first = null;
  try {
    if (!ctx.session) throw new Error('no session');
    await onPage(ctx.session.page);
  } catch (err) {
    first = msgOf(err);
  }
  if (first !== null) {
    try {
      await ctx.close();
      await ctx.open();
      await onPage(ctx.session.page);
      first = null;
    } catch (err) {
      first = `${first}; then on a fresh session: ${msgOf(err)}`;
    }
  }
  await ctx.close();
  return first;
}

/** A scenario: one session, the body, the bench profile put back, every behaviour answered. */
function scenario(H, id, name, covers, body, { opensProgrammingPort = false } = {}) {
  return {
    id,
    name,
    opensProgrammingPort,
    async run() {
      const v = H.verdicts(id);
      const b = book(v, covers);
      const bench = H.machine().config;
      H.assert(bench && typeof bench === 'object', 'the runner has no bench profile (HIL preflight did not run)');
      const ctx = { H, b, bench, session: null, hold: null };
      ctx.open = async () => {
        ctx.session = await openSession();
        return ctx.session.page;
      };
      ctx.close = async () => {
        const s = ctx.session;
        ctx.session = null;
        if (s) await s.browser.close().catch(() => {});
      };
      let firstError = null;
      try {
        await ctx.open();
        await body(ctx, ctx.session.page);
      } catch (err) {
        firstError = msgOf(err);
      }
      if (ctx.hold) {
        await ctx.hold.stop().catch(() => {});
        ctx.hold = null;
        if (ctx.session) await H.awaitBooted(ctx.session.page, { reconnect: true }).catch(() => {});
      }
      const restoreError = await restoreBench(ctx);
      for (const cid of covers) {
        if (!b.done.has(cid)) b.fail(cid, `not reached: ${firstError ?? 'the scenario stopped before it'}`);
      }
      if (restoreError) throw new Error(`could not put the bench profile back: ${restoreError}`);
      v.settle();
      if (firstError) throw new Error(firstError);
    },
  };
}

/** A linear move to Sample position `position` (main's format: absolute, Sample coordinates). */
const lin = (position, velocity) => ({ moveType: 'linear', moveParameters: { position: Math.round(position * 1000) / 1000, velocity, time: 0 } });

/** Seed one sample and one motion profile (`moves(s0)` from the Sample position now), then pick them on Control. */
async function seedRun(H, page, serial, motionName, moves) {
  await liveKnown(page);
  const s0 = (await latest(page)).samplePosition;
  H.assert(Number.isFinite(s0), 'HARNESS: no live Sample Position to place the profile from');
  await H.seedProfiles(page, {
    sample: { serial, maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 },
    motion: { name: motionName, moves: moves(s0) },
  });
  await H.selectSeeded(page);
}

const runner = (page) => page.locator('.panel', { hasText: 'New test' });

// ════════════════════════════════════════════════════════════════════════════
// HIL-CONFIG: the reboot command (CFG-13), Velocity Max (CFG-06), the
// drive-enable polarity (CFG-01)
// ════════════════════════════════════════════════════════════════════════════

/** CFG-13's first half: the reboot command and its prompt while a test runs. */
async function rebootWhileTesting(H, page) {
  await chooseDataFolder(page);
  await awaitResponding(page);
  // 6 mm up and back at 2 mm/s: 6 s of test.
  await seedRun(H, page, 'CFG13-Sample', 'CFG13-Run', (s0) => [lin(s0 + 6, 2), lin(s0, 2)]);
  await H.startRun(page);
  await runner(page).getByText(/^Test \S+ started\.$/).waitFor({ timeout: DEVICE_WAIT_MS });
  let running = false;
  for (let i = 0; i < 40 && !running; i++) {
    running = (await storeView(page)).machineState?.testRunning === true;
    if (!running) await sleep(page, 200);
  }
  H.assert(running, 'HARNESS: the test never reported running');
  // The prompt, as a configuration write mid-test would open it.
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.setState({ rebootNeeded: true });
  });
  const now = page.getByTestId('reboot-now');
  await now.waitFor({ timeout: 5000 });
  const prompt = {
    disabled: await now.isDisabled(),
    busyText: await page.getByText(BUSY_TEXT).count(),
  };
  await forgetReboot(page);
  // The command itself, as the app sends it.
  const mark = await pageNow(page);
  const acked = await H.rebootCmd(page);
  // The worker's log reaches the page in 250 ms batches.
  await sleep(page, 600);
  const nack = tagged(await logSince(H, page, mark), 'proto', 'nack').find((e) => /REBOOT/.test(String(e.msg)));
  let rebooted = null;
  if (acked) rebooted = await H.awaitBooted(page, { reconnect: true }).catch((err) => ({ error: msgOf(err) }));
  else await page.getByText('Test: idle').waitFor({ timeout: 25_000 }).catch(() => {});
  await motionOff(page);
  return { prompt, acked, nackReason: nack?.data?.reason ?? null, rebooted };
}

async function rebootEffects({ H, b, bench }, page) {
  const vmaxBench = Number(bench[K.vmax]);

  // ── CFG-13 (a): no reboot while a test runs ──
  const busy = await rebootWhileTesting(H, page);

  // ── CFG-06: Velocity Max 2 written; Read shows it; a jog does not ──
  await liveEnabled(H, page);
  const read0 = await deviceRead(page);
  H.assert(read0, 'no profile read at the start');
  await fill(page, K.vmax, 2);
  const w = await writeLater(H, page);
  const readNow = await deviceRead(page);
  await liveEnabled(H, page);
  // 10 mm/s: above the 2 just written, below the bench's 30 the firmware booted with.
  const pre = await tracedJog(page, 10, 10, { ms: 3000 });
  await H.awaitRest(page);

  // ── Disconnect + Connect: not a reboot ──
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  await sleep(page, 800);
  await press(boardGrantedPort(page));
  await page.locator('.dot.connected').waitFor({ timeout: 15_000 });
  await awaitResponding(page);
  await H.assertOnControlPort(page);
  await liveKnown(page);
  const motionAfterReconnect = await motionBadge(page);
  await enableMotion(page);
  await H.awaitRest(page);
  const posBefore = (await latest(page)).machinePosition;
  const recon = await tracedJog(page, -5, 10, { ms: 2500 });
  await H.awaitRest(page);

  // ── 'Reboot now' ──
  const rb = await rebootNow(H, page);
  const posAfter = (await latest(page)).machinePosition;
  const readBoot = await deviceRead(page);
  const motionAtBoot = await stateAfterBoot(page);
  await enableMotion(page);
  await H.awaitRest(page);
  const post = await tracedJog(page, 5, 10, { ms: 4500 });
  await H.awaitRest(page);

  // ── CFG-01 (first half): "High enables" written; a reconnect changes nothing ──
  // The same write puts Velocity Max back to the bench's, so the jog below
  // also says whether THAT change waits for the reboot (it runs at 5 mm/s
  // against the 2 the firmware booted with).
  await deviceRead(page);
  await fill(page, K.vmax, vmaxBench);
  await fill(page, K.drive, false);
  const wHi = await writeLater(H, page);
  const readHi = await deviceRead(page);
  await H.reopenSession(page);
  await awaitResponding(page);
  await liveEnabled(H, page);
  const same = await tracedJog(page, -2, 5, { ms: 2800 });
  await H.awaitRest(page);

  await b.check('HIL-CFG-06', async () => {
    const problems = [];
    if (!isSaved(w)) problems.push(`the write said "${w.msg}"`);
    if (!w.prompt) problems.push('the Reboot needed prompt did not open after the write');
    if (Number(readNow?.[K.vmax]) !== 2) problems.push(`Read right after the write showed Velocity Max ${readNow?.[K.vmax]}, not 2`);
    if (!(pre.cruise >= 8 && pre.cruise <= 11)) problems.push(`after 'Do it later' the 10 mm/s jog cruised at ${f2(pre.cruise)} mm/s, not 10 (the old limit)`);
    if (!(recon.cruise >= 8 && recon.cruise <= 11)) problems.push(`after Disconnect + Connect the 10 mm/s jog cruised at ${f2(recon.cruise)} mm/s, not 10 (the old limit)`);
    if (Number(readBoot?.[K.vmax]) !== 2) problems.push(`after 'Reboot now' the machine holds Velocity Max ${readBoot?.[K.vmax]}`);
    if (!(post.cruise <= 2.1 && post.cruise >= 1.6)) problems.push(`after 'Reboot now' the 10 mm/s jog cruised at ${f2(post.cruise)} mm/s, not ≤ 2.1`);
    if (!(Math.abs(same.cruise) <= 2.1 && Math.abs(same.cruise) >= 1.6)) problems.push(`with Velocity Max ${vmaxBench} written and not yet rebooted, a 5 mm/s jog cruised at ${f2(same.cruise)} mm/s, not the booted 2`);
    return verdict(
      problems,
      `bench Velocity Max ${vmaxBench}; wrote 2: "${w.msg}" (${w.ms} ms), Reboot needed prompt ${w.prompt ? `opened (answered 'Do it later' ${w.asked}x)` : 'NOT opened'}, ` +
        `Read at once ${readNow?.[K.vmax]}; jog 10 mm @ 10 mm/s after 'Do it later': ${describeJog(pre)}; after Disconnect + Connect: ` +
        `${describeJog(recon)}; after 'Reboot now' (${rb.used}, boot marker gone, ${rb.ms} ms) Read ${readBoot?.[K.vmax]}, jog 5 mm ` +
        `@ 10 mm/s: ${describeJog(post)}; then wrote ${vmaxBench} back without a reboot and a 2 mm @ 5 mm/s jog still cruised at ${f2(same.cruise)} mm/s`,
    );
  });

  await b.check('HIL-CFG-13', async () => {
    const m = rebootMessage();
    const problems = [];
    if (m.id !== 10 || m.request !== 'none' || m.tsId !== 10) problems.push(`the protocol's reboot message is ${q(m)} (want command_id 10, no payload)`);
    if (busy.acked) problems.push(`the reboot command was ACKed while a test ran (${busy.rebooted?.error ? `then ${busy.rebooted.error}` : 'and the machine rebooted'})`);
    else if (busy.nackReason !== 'BUSY') problems.push(`the reboot command during the test was refused with ${q(busy.nackReason)}, not BUSY`);
    if (!busy.prompt.disabled) problems.push("'Reboot now' was enabled while a test ran");
    if (!busy.prompt.busyText) problems.push(`the prompt did not say "${BUSY_TEXT}" while a test ran`);
    if (motionAfterReconnect !== 'Motion: enabled') problems.push(`Disconnect + Connect left "${motionAfterReconnect}" (it is not a reboot: motion should stay enabled)`);
    if (!(Math.abs(posAfter) < 0.05)) problems.push(`Machine Position ${f3(posBefore)} mm before and ${f3(posAfter)} mm after 'Reboot now': the encoder did not restart`);
    if (motionAtBoot !== 'Motion: disabled') problems.push(`after 'Reboot now' Control read "${motionAtBoot}"`);
    if (rb.used !== 'prompt') problems.push(`the reboot was ${rb.used}, not 'Reboot now'`);
    if (!(post.cruise <= 2.1)) problems.push(`the profile written before 'Reboot now' was not in effect after it (cruise ${f2(post.cruise)} mm/s)`);
    return verdict(
      problems,
      `reboot is WRITE ${m.id}, request ${m.request} (codec MSG_WRITE_REBOOT ${m.tsId}); during a test the prompt's 'Reboot now' ` +
        `was ${busy.prompt.disabled ? 'disabled' : 'ENABLED'} with ${busy.prompt.busyText ? `"${BUSY_TEXT}"` : 'no test note'}, and the ` +
        `command was ${busy.acked ? 'ACKed' : `NACKed ${busy.nackReason}`}; Disconnect + Connect kept "${motionAfterReconnect}" and ` +
        `the old Velocity Max; 'Reboot now' (${rb.ms} ms to booted, the app reconnected on the same port, boot marker gone): ` +
        `Machine Position ${f3(posBefore)} → ${f3(posAfter)} mm, "${motionAtBoot}", the new Velocity Max in effect (cruise ${f2(post.cruise)} mm/s)`,
    );
  });

  // ── CFG-01 (second half): rebooted with "High enables" ──
  const rbHi = await rebootNow(H, page);
  const readHiBoot = await deviceRead(page);
  const disabledShown = await stateAfterBoot(page);
  // Is the drive energised while Control says "Motion: disabled"? No probe on
  // P6 here, but the rotor says so: an energised stepper holds its rotor at
  // the drive's microstep, and a de-energised one lets it settle onto the
  // nearest detent, so a rotor off a detent moves a few encoder counts each
  // time the drive's state changes. Toggling motion moves it between two
  // positions only if the drive's state follows the toggle.
  const toggles = [['disabled', await restCounts(page, bench)]];
  for (const want of ['enabled', 'disabled', 'enabled']) {
    if (want === 'enabled') await enableMotion(page);
    else {
      await press(page.getByRole('button', { name: 'Disable motion' }));
      await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
    }
    await sleep(page, 800);
    toggles.push([want, await restCounts(page, bench)]);
  }
  // A free rotor moves only if the drive's state changed: by a pull (the
  // drive energised) or by settling (it let go). "Enabled" is shown below to
  // leave the drive off (it ignores the jog), so a move of 3 counts or more
  // on any toggle means "disabled" energises it.
  const steps = toggles.slice(1).map(([to, c], i) => ({ to, moved: c - toggles[i][1] }));
  const biggest = steps.reduce((m, x) => (Math.abs(x.moved) > Math.abs(m.moved) ? x : m), { to: null, moved: 0 });
  const energised = Number.isFinite(biggest.moved) && Math.abs(biggest.moved) >= 3;
  const toggleText = toggles.map(([s, c]) => `${s} ${c}`).join(' → ');
  // 5 mm at 2 mm/s, which the drive (enabled by a LOW input, now driven HIGH) ignores.
  const stall = await tracedJog(page, 5, 2, { ms: 5000, guardMm: 3 });
  let stallBadge = false;
  try {
    await badgeExact(page, 'Fault: SERVO_STALL').waitFor({ timeout: 4000 });
    stallBadge = true;
  } catch {
    /* judged below */
  }
  if (stallBadge) {
    await press(page.getByRole('button', { name: 'Clear stall (disable motion)' }));
    await badgeExact(page, 'Fault: NONE').waitFor({ timeout: DEVICE_WAIT_MS });
  }
  await motionOff(page);

  // Restored, and rebooted (writeProfile: 'Reboot now' and a read-back): normal jogs again.
  await forgetReboot(page);
  const readBefore = await deviceRead(page);
  H.assert(readBefore, 'no profile read before the restore');
  const readBack = await writeProfile(page, bench);
  await liveEnabled(H, page);
  const back = await tracedJog(page, 2, 5, { ms: 2500 });
  await H.awaitRest(page);
  await motionOff(page);

  await b.check('HIL-CFG-01', async () => {
    const problems = [];
    if (bench[K.drive] !== true) problems.push(`the bench profile is not "Low enables" (${bench[K.drive]})`);
    if (!isSaved(wHi) || readHi?.[K.drive] !== false) problems.push(`writing "High enables" said "${wHi.msg}", Read ${readHi?.[K.drive]}`);
    if (Math.abs(Math.abs(same.travel) - 2) > 0.1 || same.stallMs !== null) problems.push(`after a reconnect (no reboot) the 2 mm jog ${describeJog(same)}`);
    if (readHiBoot?.[K.drive] !== false) problems.push(`after 'Reboot now' the machine holds Drive Enable Active Low = ${readHiBoot?.[K.drive]}`);
    if (disabledShown !== 'Motion: disabled') problems.push(`after 'Reboot now' Control read "${disabledShown}"`);
    if (stall.tripped || stall.posDev > 0.05) problems.push(`the drive followed the jog with "High enables": ${describeJog(stall)}`);
    if (stall.stallMs === null && !stallBadge) problems.push(`no SERVO_STALL within 5 s of the jog: ${describeJog(stall)}`);
    if (stall.cmdPeak > 2.2) problems.push(`the trajectory ran ${f3(stall.cmdPeak)} mm before the stall (want about 2 mm at most)`);
    if (readBack?.[K.drive] !== true || profileDiff(bench, readBack).length) problems.push(`the restored profile did not come back after the reboot (${profileDiff(bench, readBack).join(', ')})`);
    if (Math.abs(back.travel - 2) > 0.1 || back.stallMs !== null) problems.push(`after the restore the 2 mm jog ${describeJog(back)}`);
    return verdict(
      problems,
      `"Low enables" (bench): jogs move. Wrote "High enables": "${wHi.msg}"; after Disconnect + Connect (no reboot) a 2 mm jog ` +
        `${describeJog(same)} (nothing changed). After 'Reboot now' (${rbHi.used}): Read High, Control "${disabledShown}", a 5 mm ` +
        `@ 2 mm/s jog: ${describeJog(stall)}, badge ${stallBadge ? 'Fault: SERVO_STALL' : 'not shown'}. Restored and ` +
        `rebooted: a 2 mm jog ${describeJog(back)}. Drive energised while "Motion: disabled": encoder counts at ` +
        `rest over motion toggles ${toggleText} — ${
          energised
            ? `the free rotor moved ${biggest.moved} counts on the switch to "${biggest.to}" with no move commanded, ` +
              'which only a change in the drive\'s state can do: with "enabled" shown to leave the drive off, it is ' +
              'energised while "Motion: disabled" (seen through the rotor; no Saleae on P6 or torque check)'
            : 'no detent movement to read (the rotor sat on a detent), so it is inferred: the firmware drives the ' +
              'opposite level for "disabled" to the one shown here to de-energise the drive (dev_servo.c)'
        }`,
    );
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-CONFIG-INVALID: Encoder 0 steps/mm (CFG-03)
// ════════════════════════════════════════════════════════════════════════════

async function unusableProfile({ H, b, bench }, page) {
  await chooseDataFolder(page);
  await awaitResponding(page);
  // 10 mm at 2 mm/s; on a machine that refuses motion it never moves.
  await seedRun(H, page, 'CFG03-Sample', 'CFG03-Pull', (s0) => [lin(s0 + 10, 2)]);
  H.assert(await deviceRead(page), 'no profile read at the start');
  await fill(page, K.enc, 0);
  const w = await writeForm(H, page);
  const bootMark = await pageNow(page);
  const rb = await rebootNow(H, page);
  const toast = await waitToast(page, bootMark, INVALID_TOAST, 8000);
  // The boot notification goes out ~100 ms into the boot, while the app's
  // reboot waits 2 s before it reconnects. A J1 reset keeps the control
  // session open across the boot: does the toast come then?
  let viaJ1 = null;
  if (!toast) {
    const j1Mark = await pageNow(page);
    const boot = await H.j1Reset();
    const j1Toast = await waitToast(page, j1Mark, INVALID_TOAST, 8000);
    await H.awaitBooted(page, { reconnect: true });
    viaJ1 = { bootLine: boot.bootLine, toast: j1Toast, logged: /unusable machine profile/.test(boot.text) };
  }
  const read = await deviceRead(page);
  await liveKnown(page);

  // Motion on. With Encoder 0 the position reads one count per "mm"
  // (IO_positionFeedback.c), so the guard below is 50 counts (21 um).
  let enable = 'enabled';
  try {
    await enableMotion(page);
  } catch (err) {
    enable = `not enabled (${msgOf(err)})`;
  }
  const jogMark = await pageNow(page);
  let jog = null;
  try {
    jog = await tracedJog(page, 1, 2, { ms: 3000, guardMm: 50 });
  } catch (err) {
    jog = { error: msgOf(err), travel: NaN, posDev: 0, tripped: false, faults: [], cruise: NaN, fitN: 0, cmdPeak: NaN, stallMs: null };
  }
  const jogLog = await logSince(H, page, jogMark);
  const jogAcks = tagged(jogLog, 'proto', 'ack').filter((e) => /MANUAL_MOVE/.test(e.msg ?? '')).length;
  const jogNacks = tagged(jogLog, 'proto', 'nack').filter((e) => /MANUAL_MOVE/.test(e.msg ?? '')).length;
  const jogRejected = tagged(jogLog, 'store', 'jog-rejected').length;
  const jogToasts = (await toastsSince(page, jogMark)).filter((n) => n.type === 'WARN' || n.type === 'ERROR');

  // Run, and watch it for 30 s.
  await H.selectSeeded(page);
  const runMark = await pageNow(page);
  await H.startRun(page);
  const said = runner(page).getByText(/started|failed|not started|couldn't|refused|rejected|aborted/i).first();
  await said.waitFor({ timeout: DEVICE_WAIT_MS });
  const saidAtStart = ((await said.textContent()) ?? '').trim();
  const held = await watch(page, 33_000, 50);
  const runningStates = held.states.map((s) => s.running);
  const runnerAt33 = ((await runner(page).innerText()) ?? '').split('\n').map((l) => l.trim()).filter((l) => /started|stuck|has run|failed|aborted|finished|Test /.test(l));
  const st33 = (await storeView(page)).machineState;
  const stopMark = await pageNow(page);
  await press(page.getByTestId('estop'));
  let idleAfterStop = false;
  for (let i = 0; i < 40 && !idleAfterStop; i++) {
    await sleep(page, 250);
    idleAfterStop = (await storeView(page)).machineState?.testRunning === false;
  }
  const runToasts = await toastsSince(page, runMark);
  const stopToasts = await toastsSince(page, stopMark);
  await motionOff(page);

  // Restored and rebooted (writeProfile): normal jogs.
  await forgetReboot(page);
  H.assert(await deviceRead(page), 'no profile read before the restore');
  const readBack = await writeProfile(page, bench);
  await liveEnabled(H, page);
  const back = await tracedJog(page, 2, 5, { ms: 2500 });
  await H.awaitRest(page);
  await motionOff(page);

  await b.check('HIL-CFG-03', async () => {
    const problems = [];
    if (Number(read?.[K.enc]) !== 0) problems.push(`the reboot did not take Encoder 0 (Read ${read?.[K.enc]})`);
    if (!toast) {
      problems.push(
        `NEW BUG (boot notification lost by the app's reboot): no "Machine profile is missing or invalid" toast after 'Reboot now' (${rb.used})` +
          (viaJ1
            ? `; after a J1 reset with the control session left open: ${viaJ1.toast ? `${viaJ1.toast.type} ${q(viaJ1.toast.msg)}` : 'no toast either'}` +
              (H.HIL_DEBUG_IMAGE
                ? ` (debug log ${viaJ1.logged ? 'says "unusable machine profile"' : 'silent'}, ${viaJ1.bootLine ?? 'no boot line'})`
                : '') +
              (viaJ1.toast
                ? ". The firmware sends the notification once, ~100 ms into the boot (app_motion.c init), and the app's reboot " +
                  'disconnects, waits 2 s and reconnects (useStore.ts rebootMachine, REBOOT_BOOT_MS), so it is never heard'
                : '')
            : ''),
      );
    }
    if (jog.tripped || jog.posDev > 5) problems.push(`the encoder moved ${f3(jog.posDev)} counts on the jog`);
    if (held.tripped) problems.push('the encoder moved during the Run');
    const jogRefused = jogNacks > 0 || jogRejected > 0 || jogToasts.length > 0;
    if (!jogRefused) {
      problems.push(
        `BUG-13: the jog was ACKed (${jogAcks} MANUAL_MOVE ACKs, ${jogNacks} NACKs) and then silently dropped: nothing moved and ` +
          'nothing said why (expected refused with a reason)',
      );
    }
    const runRefused = !/started/i.test(saidAtStart);
    const stuck = runningStates.includes(true) && st33?.testRunning === true;
    if (!runRefused) {
      problems.push(
        `BUG-13: Run was accepted ("${saidAtStart}")${stuck ? ' and stuck at "Test: running" for 33 s until STOP' : ''} (expected refused with a reason)`,
      );
    }
    if (Math.abs(back.travel - 2) > 0.1) problems.push(`after restoring Encoder ${bench[K.enc]} and rebooting, a 2 mm jog ${describeJog(back)}`);
    if (profileDiff(bench, readBack).length) problems.push(`the restored profile did not come back (${profileDiff(bench, readBack).join(', ')})`);
    return verdict(
      problems,
      `wrote Encoder 0: "${w.msg}"; after 'Reboot now' (${rb.used}) Read Encoder ${read?.[K.enc]}, toast ` +
        `${toast ? `${toast.type} ${q(toast.msg)}` : 'none'}; motion ${enable}; jog 1 mm @ 2 mm/s: ${jog.error ? `${jog.error}; ` : ''}${jogAcks} ACKs, ` +
        `${jogNacks} NACKs, ${jogRejected} jog-rejected, toasts ${showToasts(jogToasts)}, encoder moved ${f3(jog.posDev)} ` +
        `counts; Run: "${saidAtStart}", testRunning over 33 s ${JSON.stringify([...new Set(runningStates)])} ` +
        `(${held.states.length} state changes), at 33 s ${st33?.testRunning ? 'running' : 'idle'}, runner ` +
        `${q(runnerAt33.join(' | '))}; STOP → ${idleAfterStop ? 'idle' : 'still running'} (toasts after STOP ` +
        `${showToasts(stopToasts)}); all run toasts ${showToasts(runToasts)}; restored + rebooted: 2 mm jog ` +
        `${describeJog(back)}`,
    );
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-CONFIG-FORM: the unsaved guard on Read (CFG-11), rounding (CFG-09),
// long names (CFG-10), invalid values (CFG-07), two saves (SD-04), the P2
// held in reset (CFG-12)
// ════════════════════════════════════════════════════════════════════════════

/** Whether the form shows anything wrong with `key`: aria-invalid, an error element, or more text than its label. */
const fieldFlagged = (page, key) =>
  cfgPanel(page)
    .locator('label.field', { hasText: new RegExp(`^\\s*${escapeRe(key === K.drive ? 'Drive enable' : key)}`) })
    .first()
    .evaluate((label, name) => {
      const input = label.querySelector('input, select');
      const err = label.querySelector('.error, .field-error, .invalid, [role="alert"]');
      const extra = (label.innerText ?? '').replace(name, '').trim();
      const why = [];
      if (input?.getAttribute('aria-invalid') === 'true') why.push('aria-invalid');
      if (err) why.push(`"${(err.textContent ?? '').trim()}"`);
      if (extra && input?.tagName !== 'SELECT') why.push(`label text "${extra}"`);
      return why.join(', ');
    }, key);

const NAME21 = 'CFG07-ABCDEFGHIJKLMNO';
const NAME30 = 'CFG10-ABCDEFGHIJKLMNOPQRSTUVWX';
const NAME_SPLIT = 'CFG10-ABCDEFGHIJKLMéXYZ'; // é is bytes 20-21: cut after its first byte

async function formChecks(ctx, page) {
  const { H, b, bench } = ctx;
  const dialogs = [];
  // The answer to each window.confirm, set before the click that asks.
  let answer = false;
  page.on('dialog', (d) => {
    dialogs.push({ type: d.type(), msg: d.message(), accepted: answer });
    void (answer ? d.accept() : d.dismiss()).catch(() => {});
  });

  // ── CFG-11: the unsaved-changes guard on Read from device and on leaving ──
  await b.check('HIL-CFG-11', async () => {
    const cfg = await deviceRead(page);
    H.assert(cfg, 'no profile read');
    const dev = Number(cfg[K.homingOffset]);
    const edit = dev + 2;
    await fill(page, K.homingOffset, edit);
    const badgeShown = await page.getByTestId('unsaved-badge').isVisible().catch(() => false);
    // Cancel: the edit stays and nothing is read.
    const d0 = dialogs.length;
    const mark0 = await pageNow(page);
    answer = false;
    await press(readButton(page));
    await sleep(page, 1200);
    const askedCancel = dialogs.slice(d0);
    const readsOnCancel = tagged(await logSince(H, page, mark0), 'proto', 'tx').filter((e) => /MACHINE_CONFIGURATION\(/.test(String(e.msg)) && !/WRITE/.test(String(e.msg))).length;
    const afterCancel = await field(page, K.homingOffset).inputValue();
    // OK: the device's values replace the edit.
    const d1 = dialogs.length;
    answer = true;
    await press(readButton(page));
    await sleep(page, 1500);
    answer = false;
    const askedOk = dialogs.slice(d1);
    const afterOk = await field(page, K.homingOffset).inputValue();
    // Leaving Settings by the sidebar with an edit: the app's own dialog.
    await fill(page, K.homingOffset, edit);
    await press(page.locator('nav.nav').getByRole('link', { name: 'Control', exact: true }));
    const leave = await page.getByTestId('unsaved-stay').waitFor({ timeout: 3000 }).then(() => true, () => false);
    const leaveText = leave ? ((await page.getByRole('dialog', { name: 'Unsaved changes' }).textContent().catch(() => '')) ?? '').trim() : '';
    if (leave) await press(page.getByTestId('unsaved-stay'));
    const stayedOn = await page.evaluate(() => window.location.hash);
    // Put the device's values back in the form.
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      useStore.getState().setUnsavedWork(null);
    });
    await deviceRead(page);
    const want = 'Your changes to this machine configuration are not saved. Discard them?';
    const problems = [];
    if (!badgeShown) problems.push("no 'Unsaved changes' badge with an edit");
    if (askedCancel.length !== 1 || askedCancel[0].msg !== want) problems.push(`Read with an edit asked ${q(askedCancel.map((d) => d.msg))}, not "${want}"`);
    if (afterCancel !== String(edit)) problems.push(`after Cancel the field shows ${afterCancel}, not the edit ${edit}`);
    if (readsOnCancel) problems.push(`Cancel still read the configuration (${readsOnCancel} READ 2)`);
    if (askedOk.length !== 1) problems.push(`the second Read asked ${askedOk.length} times`);
    if (afterOk !== String(dev)) problems.push(`after OK the field shows ${afterOk}, not the device's ${dev}`);
    if (!leave) problems.push("leaving Settings by the sidebar with an edit did not ask 'Unsaved changes'");
    if (!/#\/settings$/.test(stayedOn)) problems.push(`'Stay' left Settings for ${stayedOn}`);
    return verdict(
      problems,
      `Homing Offset ${dev} on the device, edited to ${edit}: 'Unsaved changes' badge ${badgeShown ? 'shown' : 'missing'}; Read asked ` +
        `${q(askedCancel[0]?.msg)}; Cancel kept ${afterCancel} (${readsOnCancel} reads); OK showed ${afterOk}; the sidebar's Control link ` +
        `${leave ? `opened ${q(leaveText.slice(0, 90))}, and Stay kept ${stayedOn}` : 'did not ask'}`,
    );
  });
  await sleep(page, 500);

  // ── CFG-09: fractional values are rounded silently ──
  await b.check('HIL-CFG-09', async () => {
    H.assert(await deviceRead(page), 'no profile read');
    const mark = await pageNow(page);
    await fill(page, K.vmax, '12.5');
    await fill(page, K.zero, '0.1234567');
    const w = await writeLater(H, page);
    const cfg = await deviceRead(page);
    const shownV = await field(page, K.vmax).inputValue();
    const shownZ = await field(page, K.zero).inputValue();
    const warned = (await toastsSince(page, mark)).filter((n) => n.type === 'WARN' || n.type === 'ERROR');
    const problems = [];
    if (!isSaved(w)) problems.push(`the write said "${w.msg}"`);
    if (Number(cfg?.[K.vmax]) !== 13 || shownV !== '13') problems.push(`Velocity Max read back ${cfg?.[K.vmax]} (field "${shownV}"), not 13`);
    if (!(Math.abs(Number(cfg?.[K.zero]) - 0.123457) < 1e-9) || shownZ !== '0.123457') problems.push(`Zero Balance read back ${cfg?.[K.zero]} (field "${shownZ}"), not 0.123457`);
    if (warned.length) problems.push(`a warning appeared: ${showToasts(warned)}`);
    return verdict(
      problems,
      `wrote Velocity Max 12.5 and Load Cell Zero Balance 0.1234567: "${w.msg}"; Read shows ${shownV} and ${shownZ} ` +
        `(6 decimals kept); warnings ${showToasts(warned)}`,
    );
  });

  // ── CFG-10: names are cut at 20 bytes ──
  await b.check('HIL-CFG-10', async () => {
    H.assert(await deviceRead(page), 'no profile read');
    const input = field(page, K.name);
    const maxLength = await input.getAttribute('maxlength');
    await fill(page, K.name, NAME30);
    const typed = await input.inputValue();
    const w1 = await writeLater(H, page);
    const r1 = await deviceRead(page);
    const shown1 = await input.inputValue();
    await fill(page, K.name, NAME_SPLIT);
    const w2 = await writeLater(H, page);
    const r2 = await deviceRead(page);
    const want1 = NAME30.slice(0, 20);
    const want2 = `${NAME_SPLIT.slice(0, 19)}�`;
    const problems = [];
    if (maxLength !== null) problems.push(`the Name field limits the length (maxlength ${maxLength})`);
    if (typed !== NAME30) problems.push(`the Name field did not take 30 characters ("${typed}")`);
    if (!isSaved(w1) || !isSaved(w2)) problems.push(`the writes said "${w1.msg}", "${w2.msg}"`);
    if (r1?.Name !== want1 || shown1 !== want1) problems.push(`the 30-character name read back ${q(r1?.Name)} (field ${q(shown1)}), not ${q(want1)}`);
    if (r2?.Name !== want2) problems.push(`the name with "é" across byte 20 read back ${q(r2?.Name)}, not ${q(want2)}`);
    return verdict(
      problems,
      `no maxlength on Name; ${q(NAME30)} (30 chars) → "${w1.msg}", read back ${q(r1?.Name)} (${r1?.Name?.length} chars); ` +
        `${q(NAME_SPLIT)} (é at bytes 20-21) → read back ${q(r2?.Name)} (U+FFFD for the cut character)`,
    );
  });

  // ── CFG-07: invalid values ──
  await b.check('HIL-CFG-07', async () => {
    H.assert(await deviceRead(page), 'no profile read');
    const cases = [
      [K.vmax, -5],
      [K.vmax, 0],
      [K.amax, 0],
      [K.posMax, -1],
      [K.enc, -1],
      [K.enc, 0],
      [K.kp, 0],
      [K.kp, -1],
      [K.name, NAME21],
    ];
    const rows = [];
    for (const [key, bad] of cases) {
      await fill(page, key, bad);
      const flagged = await fieldFlagged(page, key);
      const blocked = await page.getByTestId('save-machine-config').isDisabled();
      const w = blocked ? { msg: '(Write disabled)' } : await writeLater(H, page);
      const cfg = await deviceRead(page);
      rows.push({ key, bad, flagged, msg: w.msg, stored: cfg?.[key] });
      // Back to the bench's value in the draft, so the next case is the only bad value.
      await fill(page, key, bench[key]);
    }
    const driveOptions = await field(page, K.drive).evaluate((sel) => [...sel.options].map((o) => o.value));
    const accepted = rows.filter((r) => SAVED.test(r.msg ?? ''));
    const show = rows
      .map((r) => `${r.key} ${q(r.bad)}: ${r.flagged ? `flagged (${r.flagged}), ` : 'no field error, '}"${r.msg}", stored ${q(r.stored)}`)
      .join('; ');
    const problems = [];
    if (accepted.length) {
      problems.push(
        `DQ-10 (design question): ${accepted.length} of ${rows.length} invalid values were written with "Written to the machine at …" ` +
          '(expected a field error and no write; Config.tsx has no validation and the firmware ACKs any profile)',
      );
    }
    return verdict(problems, `${show}. Drive enable offers only ${q(driveOptions)}, so 2 cannot be entered`);
  });

  // The bench's profile back (writeProfile reboots), before the next check.
  // This restore is itself a save after a burst of nine (CFG-07): when it is
  // ACKed and still does not survive the reboot, that is the SD-04 claim
  // failing, so it is recorded for SD-04, and the restore is retried on the
  // freshly booted machine (its save path starts clean) so SD-04's own two
  // saves and CFG-12 are still judged.
  await forgetReboot(page);
  H.assert(await deviceRead(page), 'no profile read before the restore');
  let burstLoss = null;
  try {
    await writeProfile(page, bench);
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (!/did not round-trip/.test(msg)) throw err;
    burstLoss = msg;
    console.log(`    restore after CFG-07 lost: ${msg}; retrying on the fresh boot`);
    await forgetReboot(page);
    H.assert(await deviceRead(page), 'no profile read before the second restore');
    await writeProfile(page, bench);
  }

  // ── SD-04: two saves in a row both land ──
  await b.check('HIL-SD-04', async () => {
    H.assert(await deviceRead(page), 'no profile read');
    await fill(page, K.name, 'HIL-SD04-A');
    const wa = await writeLater(H, page);
    await sleep(page, 3000);
    await gotoSettings(page);
    await fill(page, K.name, 'HIL-SD04-B');
    const wb = await writeForm(H, page);
    const rb = await rebootNow(H, page);
    const cfg = await deviceRead(page);
    const others = profileDiff({ ...bench, Name: 'HIL-SD04-B' }, cfg);
    const problems = [];
    if (wa.outcome !== 'accepted' || !isSaved(wa)) problems.push(`the first save said "${wa.msg}" (${wa.outcome})`);
    if (wb.outcome !== 'accepted' || !isSaved(wb)) problems.push(`the second save said "${wb.msg}" (${wb.outcome})`);
    if (cfg?.Name !== 'HIL-SD04-B') problems.push(`after the reboot the name is ${q(cfg?.Name)}`);
    if (burstLoss) {
      problems.push(
        'NEW BUG (an ACKed profile save is silently lost after a burst of saves): the restore written ~2 s after the ' +
          `last of CFG-07's nine saves said "Written to the machine at …" and the reboot loaded an older profile (${burstLoss}). ` +
          'dev_nvram.c: a save staged while the previous one is in WRITE is cleared when that one closes (stageRequest sets ' +
          'dirty, runAction sets dirty=false on isClosed), and a failed LOGGER open puts the channel in ERROR, which only ' +
          'dev_nvram_forceSave (boot) leaves; app_messageSlave.c ACKs and says "saved to SD Card, please reboot" either way',
      );
    }
    return verdict(
      problems,
      `"HIL-SD04-A" → "${wa.msg}" (${wa.ms} ms), 3 s later "HIL-SD04-B" → "${wb.msg}" (${wb.ms} ms); after 'Reboot now' ` +
        `(${rb.used}, boot marker gone, ${rb.ms} ms) the machine read ${q(cfg?.Name)}; other fields ` +
        `${others.length ? `differ from the bench's: ${others.map((k) => `${k}=${cfg?.[k]}`).join(', ')}` : "are the bench's"}`,
    );
  });

  // The bench's name back (writeProfile reboots).
  await forgetReboot(page);
  H.assert(await deviceRead(page), 'no profile read before the restore');
  await writeProfile(page, bench);

  // ── CFG-12: a read and a write while the P2 is held in reset ──
  const before = await deviceRead(page);
  H.assert(before, 'no profile read before the reset');
  const linesBefore = new Set(await screenLines(page));
  ctx.hold = await startJ1Hold();
  await sleep(page, 500);
  const s1 = await latest(page);
  await sleep(page, 1500);
  const s2 = await latest(page);
  if (s1.t !== s2.t) {
    const released = await ctx.hold.stop();
    ctx.hold = null;
    await H.awaitBooted(page, { reconnect: true });
    b.blocked(
      'HIL-CFG-12',
      `the J1 DTR pulse train did not hold the P2 in reset (${released.err ?? `samples kept arriving through ${released.pulses} pulses`}): ` +
        'a person must hold the P2-EVAL RESET button (or a relay RESn low) with USB up, then press Read from device and ' +
        'Write to device on Settings — expected: an error on Settings for the read, and the write reported as a timeout',
    );
    return;
  }
  const readMark = await pageNow(page);
  await press(readButton(page));
  await sleep(page, 5000);
  const respondingDuring = ((await page.getByTestId('responding').textContent().catch(() => '')) ?? '').trim();
  const afterRead = await screenLines(page);
  const newOnRead = afterRead.filter((l) => !linesBefore.has(l));
  const errAfterRead = (await storeView(page)).error;
  const readToasts = await toastsSince(page, readMark);
  const readFailedLog = tagged(await logSince(H, page, readMark), 'proto', 'timeout').length;
  const w = await writeForm(H, page);
  const afterWrite = await screenLines(page);
  const newOnWrite = afterWrite.filter((l) => !linesBefore.has(l));
  const writeToasts = await toastsSince(page, w.at);
  const released = await ctx.hold.stop();
  ctx.hold = null;
  const booted = await H.awaitBooted(page, { reconnect: true }).then(() => 'booted', (err) => msgOf(err));
  await page.goto(`${APP_URL}#/connect`);
  const connectError = ((await page.locator('p.fault').first().textContent({ timeout: 2000 }).catch(() => '')) ?? '').trim();

  await b.check('HIL-CFG-12', async () => {
    const errorish = /error|fail|timed? ?out|respond|could ?n.?t|unable|no (answer|reply)|not answer/i;
    const readShown = newOnRead.filter((l) => errorish.test(l));
    const problems = [];
    if (!readShown.length) {
      problems.push(
        `BUG-43: Read from device showed nothing on Settings (new text: ${q(newOnRead)}); the failure went to store.error ` +
          `(${q(errAfterRead)}), which only the Connect page renders (useStore.ts refreshConfig)`,
      );
    }
    if (!w.msg) problems.push('Write to device showed no outcome within 15 s');
    else if (w.msg === REJECTED || writeToasts.some((n) => n.msg === REJECTED_TOAST)) {
      problems.push(
        `BUG-54: Write to device said "${w.msg}" (toast ${showToasts(writeToasts)}) after ${w.ms} ms although the machine never ` +
          'answered: a timeout is reported as a rejection (expected the write reported as unanswered; the worker returns false for both)',
      );
    }
    if (w.prompt) problems.push('the Reboot needed prompt opened for a write that did not land');
    return verdict(
      problems,
      `P2 held in reset (${released.pulses} J1 DTR pulses over ${released.ms} ms, no sample for 1.5 s, ${released.bootLines} boot lines): ` +
        `Read → after 5 s the Settings screen gained ${q(newOnRead)} (the status bar's badge read "${respondingDuring}"), toasts ` +
        `${showToasts(readToasts)}, ${readFailedLog} proto timeouts logged, store.error ${q(errAfterRead)}; Write → "${w.msg}" after ` +
        `${w.ms} ms (screen gained ${q(newOnWrite)}, toasts ${showToasts(writeToasts)}, Reboot needed ${w.prompt ? 'opened' : 'not opened'}); ` +
        `released: ${booted}; the Connect page shows ${q(connectError)}`,
    );
  });
}

// ════════════════════════════════════════════════════════════════════════════
// HIL-CONFIG-TEST: a write while a test is running (CFG-08)
// ════════════════════════════════════════════════════════════════════════════

async function writeDuringTest({ H, b }, page) {
  await chooseDataFolder(page);
  await awaitResponding(page);
  // 20 mm at 3 mm/s.
  await seedRun(H, page, 'CFG08-Sample', 'CFG08-Pull', (s0) => [lin(s0 + 20, 3)]);
  const before = await deviceRead(page);
  H.assert(before, 'no profile read at the start');
  await liveKnown(page);
  const pos0 = (await latest(page)).machinePosition;
  await H.selectSeeded(page);
  const runMark = await pageNow(page);
  await H.startRun(page);
  await runner(page).getByText(/started/i).waitFor({ timeout: DEVICE_WAIT_MS });
  let running = false;
  for (let i = 0; i < 40 && !running; i++) {
    running = (await storeView(page)).machineState?.testRunning === true;
    if (!running) await sleep(page, 200);
  }
  H.assert(running, 'the test never reported running');

  await gotoSettings(page);
  await fill(page, K.name, 'HIL-CFG08');
  const runningAtPress = (await storeView(page)).machineState?.testRunning === true;
  const w = await writeForm(H, page);
  const runningAtAck = (await storeView(page)).machineState?.testRunning === true;
  const posAtAck = (await latest(page)).machinePosition;
  // The prompt mid-test: Reboot now disabled, the note, and what it covers.
  const prompt = { open: await page.getByTestId('reboot-now').count() };
  if (prompt.open) {
    prompt.disabled = await page.getByTestId('reboot-now').isDisabled();
    prompt.note = await page.getByText(BUSY_TEXT).count();
    prompt.stopCovered = await page.getByTestId('estop').evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at && (at === el || el.contains(at)) ? '' : (at?.className ?? 'nothing');
    });
    prompt.asked = await H.dismissRebootPrompt(page);
  }

  await page.goto(`${APP_URL}#/control`);
  await page.getByText('Test: idle').waitFor({ timeout: 30_000 });
  const posEnd = await H.awaitRest(page);
  const runToasts = await toastsSince(page, runMark);
  const complete = runToasts.find((n) => /Test Complete/i.test(n.msg));
  const trouble = runToasts.filter((n) => (n.type === 'WARN' || n.type === 'ERROR') && !/Test Complete/i.test(n.msg));
  await motionOff(page);
  const rb = await rebootNow(H, page);
  const after = await deviceRead(page);

  await b.check('HIL-CFG-08', async () => {
    const landed = after?.Name === 'HIL-CFG08';
    const problems = [];
    if (!runningAtPress) problems.push('HARNESS: the test had already ended when Write was pressed (the check needs it running)');
    if (isSaved(w) && runningAtPress) {
      problems.push(
        `DQ-11 (design question): Write to device during "Test: running" said "${w.msg}" (${w.ms} ms) and the save went to the card ` +
          `mid-recording${landed ? '' : ' — and did not land: after a reboot the old name was back'} (expected refused or deferred; ` +
          'neither Config.tsx nor app_messageSlave.c checks for a running test)',
      );
    }
    if (prompt.open && prompt.stopCovered) problems.push(`BUG-29: the Reboot needed prompt covers STOP (the point under it is .${prompt.stopCovered})`);
    if (trouble.length) problems.push(`the recording raised ${showToasts(trouble)}`);
    return verdict(
      problems,
      `20 mm @ 3 mm/s test; at the press testRunning ${runningAtPress}, at the outcome ${runningAtAck} (carriage ` +
        `${f3(posAtAck - pos0)} mm into the 20 mm): "${w.msg}" after ${w.ms} ms; Reboot needed ${prompt.open ? `opened with 'Reboot now' ` +
        `${prompt.disabled ? 'disabled' : 'ENABLED'}, ${prompt.note ? `"${BUSY_TEXT}"` : 'no test note'}, STOP ${prompt.stopCovered ? `covered by .${prompt.stopCovered}` : 'reachable'} ` +
        `(answered 'Do it later' ${prompt.asked}x)` : 'did not open'}; the carriage stopped ${f3(posEnd - pos0)} mm from its start ` +
        `with ${complete ? q(complete.msg) : 'no "Test Complete!"'}; toasts during the run ${showToasts(runToasts)}; after 'Reboot now' ` +
        `(${rb.used}) the machine's name was ${q(after?.Name)} (${landed ? 'the save landed on SD' : 'the save did NOT land on SD'})`,
    );
  });
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    scenario(
      H,
      'HIL-CONFIG',
      "The reboot command and its prompt, Velocity Max applied only by 'Reboot now' (not a reconnect), drive-enable polarity",
      ['HIL-CFG-06', 'HIL-CFG-13', 'HIL-CFG-01'],
      rebootEffects,
    ),
    scenario(
      H,
      'HIL-CONFIG-INVALID',
      'Encoder 0 steps/mm: the boot toast, and what a jog and a Run do on a machine that refuses motion',
      ['HIL-CFG-03'],
      unusableProfile,
      { opensProgrammingPort: true },
    ),
    scenario(
      H,
      'HIL-CONFIG-FORM',
      'The configuration form: the unsaved guard on Read, rounding, long names, invalid values, two saves, the P2 in reset',
      ['HIL-CFG-11', 'HIL-CFG-09', 'HIL-CFG-10', 'HIL-CFG-07', 'HIL-SD-04', 'HIL-CFG-12'],
      formChecks,
      { opensProgrammingPort: true },
    ),
    scenario(H, 'HIL-CONFIG-TEST', 'A configuration write while a test is running', ['HIL-CFG-08'], writeDuringTest),
  ];
}
