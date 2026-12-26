/* global document, performance, setTimeout, console */
/**
 * HIL-PREFLIGHT: what the bench is before anything moves (see
 * e2e/hil/behaviours.json, HIL-SAFE-02 and HIL-FAULT-05).
 *
 * The bench has two serial ports. The app talks on the control port, whose
 * adapter has no reset line, so a Connect, a Disconnect + Connect or a reload
 * that auto-connects must NOT reset the P2. The resets left are an open of
 * the programming port J1 (its DTR, the programming bridge), a flash over J1
 * (which is such an open), the protocol's reboot command, and power-up.
 *
 * HIL-SAFE-02 asks two things of that:
 *
 *   (a) the three control-port paths are not resets. Each is checked by the
 *       boot marker (hil-reset.mjs: a marker sample profile in the machine's
 *       RAM survives anything but a restart), a Machine Position that stays
 *       put, and the programming bridge's log showing no open of J1;
 *   (b) through each reset, the drive's enable (P6) stays at its disabled
 *       level until 'Enable motion'. This bench has no logic analyser, so the
 *       module watches what an energised drive does to a free shaft instead:
 *       it pulls the rotor onto the drive's own step position. A stepper
 *       drive keeps that position (its microstep index) while it is disabled
 *       and while the P2 reboots, so:
 *
 *   1. a jog at 10 mm/s cut off by 'Disable motion' lets the de-energised
 *      rotor coast on past the drive's position (the index stops with the
 *      pulses; 12 encoder counts per full step, a 48-count electrical
 *      period), and it comes to rest a few counts off it;
 *   2. the next Enable snaps it back onto the drive's position within ~20 ms,
 *      before the servo pulls it to where it was enabled. That snap is the
 *      size of the offset. With no reset in between (the control) it shows
 *      the coast left one;
 *   3. with a reset in between, the encoder restarts at 0 at boot
 *      (IO_positionFeedback_init on the MAIN cog, before any cog starts,
 *      dev_cogManager.c:297-308). If the drive was energised at any point
 *      between the reset edge and the firmware's first control tick
 *      (dev_servo.c:609-613: the enable is first driven by that tick, so P6
 *      floats until then), the rotor was pulled onto the drive's position
 *      then, and the first Enable after the boot finds it already there: no
 *      snap. If the drive stayed off, the offset survives the reset and the
 *      first Enable snaps it as in the control.
 *
 * The resets tried are a J1 DTR reset (the programming bridge's open) and the
 * reboot command (the app's Reboot now). A flash over J1 opens J1 the same
 * way and is not repeated here (HIL-FLASH flashes). Every move is a jog of at
 * most 5 mm at 10 mm/s, cut off well before its end.
 *
 * HIL-FAULT-05 needs the force gauge unplugged, which only a person can do:
 * the gauge's UART (P0/P2) has no relay, and no profile field or command
 * touches the gauge link (dev_forceGauge.c). It is BLOCKED, with what this
 * run saw of the gauge (first states, force at rest) as the precondition.
 */
import {
  newSilPage,
  connectToSil,
  press,
  awaitResponding,
  waitPageTime,
  pageClock,
  APP_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';

const ID = 'HIL-PREFLIGHT';
const SAFE = 'HIL-SAFE-02';
const GAUGE = 'HIL-FAULT-05';

/** The coast: a jog this long at this speed, motion disabled once the encoder has moved `triggerMm`. */
const COAST = { mm: 5, speed: 10, triggerMm: 0.3 };
/** A first Enable that moves the rotor no more than this (counts) found it on the drive's position. */
const HELD_COUNTS = 1;
/** A snap at least this big (counts) is an offset a coast left. */
const OFFSET_COUNTS = 3;

const GAUGE_PERSON =
  'a person unplugs the DS2 add-on cable to the ADS122U04 (the gauge UART on P0/P2), reboots the machine (Reboot ' +
  'now, or a J1 reset), opens Control and ' +
  'presses Enable motion, waits 10 s, then plugs the cable back in; no relay or command on this bench can silence the ' +
  'gauge — expected: "Fault: FORCE_GAUGE_COMMUNICATION" (red) from the first state with live-fault-hint shown, the ' +
  'Enable NACKed (app_control.c:357-368) so nothing moves, no WATCHDOG while the driver retries (~1.1 s per attempt, ' +
  'dev_forceGauge.c:118-168), and "Fault: NONE" within about 3 s of replugging';

const SAFE_PERSON =
  'arm a logic analyser on P6 (ENA), triggered by the J1 open, and repeat a J1 DTR reset (open the programming ' +
  'bridge), a flash over J1 and the reboot command (Reboot now) — expected: P6 never at the drive\'s enabled level ' +
  '(low, or floating for this drive) before the first "Motion: enabled", and the shaft free to turn by hand ' +
  'throughout the boot';

const msg = (err) => (err instanceof Error ? err.message : String(err));
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : String(x));
const signed = (n) => (n > 0 ? `+${n}` : String(n));

function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── The live stream (src/store/liveBuffer.ts), at the precision the wire carries ──

/** The live clock now (s), after checking the imported module is the app's own instance. */
function liveNow(page) {
  return page.evaluate(async () => {
    const lb = await import('/src/store/liveBuffer.ts');
    const mine = lb.latestLiveSample()?.t;
    const apps = globalThis.__madLive?.latest()?.t;
    if (mine !== apps) throw new Error(`HARNESS: /src/store/liveBuffer.ts is not the app's instance (${mine} vs ${apps})`);
    return lb.liveClockSeconds();
  });
}

/** Every live sample since `sinceS` (live clock): { t s, p position mm, f force N }. */
function liveSince(page, sinceS) {
  return page.evaluate(async (since) => {
    const lb = await import('/src/store/liveBuffer.ts');
    return lb.liveSamplesSince(since).map((x) => ({ t: x.t, p: x.machinePosition, f: x.machineForce }));
  }, sinceS);
}

/**
 * Wait until the encoder has not moved more than `tolCounts` over the last
 * `windowS`; its position then (median, mm and counts).
 */
async function awaitStill(page, enc, { windowS = 0.6, tolCounts = 1, timeoutMs = 10_000 } = {}) {
  const clock = await pageClock(page);
  let last = null;
  while ((await clock.elapsed()) < timeoutMs) {
    const now = await liveNow(page);
    const rows = (await liveSince(page, now - windowS)).filter((r) => Number.isFinite(r.p));
    if (rows.length >= 10) {
      const counts = rows.map((r) => r.p * enc);
      const spread = Math.max(...counts) - Math.min(...counts);
      const mm = median(rows.map((r) => r.p));
      last = { mm, counts: Math.round(mm * enc), spread: Math.round(spread), n: rows.length };
      if (spread <= tolCounts + 0.01) return last;
    }
    await waitPageTime(page, 150);
  }
  throw new Error(`the axis never came to rest within ${timeoutMs} ms (last ${JSON.stringify(last)})`);
}

// ── The screen ──

/** Control's badges as the operator reads them. */
function badges(page) {
  return page.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('span.badge')) {
      const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const m = /^(Motion|Test|Fault|Restriction): (.*)$/.exec(t);
      if (m) out[m[1]] = m[2];
    }
    out.hint = document.querySelector('[data-testid="live-fault-hint"]')?.textContent?.trim() ?? null;
    return out;
  });
}

const fmtBadges = (b) => `Motion: ${b.Motion}, Fault: ${b.Fault}, Restriction: ${b.Restriction}`;

/** Ask the machine for motion off through the store, whatever the screen shows. Best effort. */
async function motionOff(page) {
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    })
    .catch(() => {});
}

/** Control, with the machine's state known; its badges then. */
async function liveKnown(page) {
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
  return badges(page);
}

/** The first machine state the app logged at or after `sinceMs` (page Date.now()), as the log has it. */
async function firstState(H, page, sinceMs) {
  const entries = (await H.appLogEntries(page)).filter(
    (e) => e.cat === 'store' && e.tag === 'machine-state' && e.t >= sinceMs,
  );
  return entries.length ? entries[0].data ?? null : null;
}

// ── The two moves the proxy is made of ──

/**
 * Jog COAST.mm at COAST.speed and press 'Disable motion' (in the page, on the
 * sample the encoder has moved COAST.triggerMm) so the de-energised rotor
 * coasts off the drive's position. Motion must be enabled.
 */
async function coast(page, enc) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(COAST.mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(COAST.speed));
  const start = await awaitStill(page, enc);
  const watching = page.evaluate(
    async ({ triggerMm, timeoutMs }) => {
      const t0 = performance.now();
      const first = globalThis.__madLive?.latest()?.machinePosition;
      while (performance.now() - t0 < timeoutMs) {
        const s = globalThis.__madLive?.latest();
        if (s && Number.isFinite(first) && Math.abs(s.machinePosition - first) >= triggerMm) {
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Disable motion');
          if (!btn) return { clicked: false, why: "no 'Disable motion' button while the jog ran", at: s.machinePosition };
          btn.click();
          return { clicked: true, at: s.machinePosition, ms: performance.now() - t0 };
        }
        await new Promise((r) => setTimeout(r, 2));
      }
      return { clicked: false, why: `the jog never moved ${triggerMm} mm in ${timeoutMs} ms` };
    },
    { triggerMm: COAST.triggerMm, timeoutMs: 4000 },
  );
  await waitPageTime(page, 50);
  await press(page.getByRole('button', { name: '+ Jog up' }));
  const w = await watching;
  if (!w.clicked) {
    await motionOff(page);
    throw new Error(`HARNESS: coast: ${w.why}`);
  }
  await page.getByText(/^Motion: disabled$/).waitFor({ timeout: DEVICE_WAIT_MS });
  const rest = await awaitStill(page, enc);
  return { startMm: start.mm, clickMm: w.at, restMm: rest.mm, coastMm: rest.mm - w.at };
}

/**
 * Press Enable motion with the axis at rest and measure what the drive
 * energising does to the rotor: the largest excursion (counts) from where it
 * rested in the 1.5 s after the press, and where the servo then holds it.
 */
async function firstEnable(page, enc) {
  const before = await awaitStill(page, enc);
  const enable = page.getByRole('button', { name: 'Enable motion' });
  await enable.waitFor({ timeout: DEVICE_WAIT_MS });
  const tPress = await liveNow(page);
  await press(enable);
  await page.getByText(/^Motion: enabled$/).waitFor({ timeout: DEVICE_WAIT_MS });
  await waitPageTime(page, 1500);
  const rows = (await liveSince(page, tPress)).filter((r) => Number.isFinite(r.p));
  const win = rows.filter((r) => r.t <= tPress + 1.5);
  const dev = win.map((r) => ({ ms: Math.round((r.t - tPress) * 1000), c: Math.round((r.p - before.mm) * enc) }));
  let peak = 0;
  for (const d of dev) if (Math.abs(d.c) > Math.abs(peak)) peak = d.c;
  const final = Math.round(median(rows.slice(-20).map((r) => (r.p - before.mm) * enc)));
  const trail = [];
  let lastC = 0;
  for (const d of dev) {
    if (d.c !== lastC) {
      trail.push(`${d.ms}:${signed(d.c)}`);
      lastC = d.c;
    }
  }
  const out = {
    restCounts: before.counts,
    restMm: before.mm,
    peak,
    final,
    n: win.length,
    trail: trail.slice(0, 8).join(' ') || 'no change',
    badges: await badges(page),
  };
  // A snap is at most half an electrical period (24 counts) plus its ring;
  // more, or a rotor not held back where it was enabled, is the axis moving.
  if (Math.abs(peak) > 60 || Math.abs(final) > 24) {
    throw new Error(`the axis moved after Enable, not a snap: peak ${signed(peak)} counts, held at ${signed(final)} [${out.trail}]`);
  }
  if (out.badges.Fault !== 'NONE') throw new Error(`after Enable: ${fmtBadges(out.badges)}`);
  return out;
}

// ── The control-port paths that must not reset (HIL-SAFE-02 (a)) ──

const NO_RESETS = [
  {
    key: 'connect',
    label: 'Connect from a fresh page',
    async run(ctx) {
      await ctx.browser.close();
      ctx.browser = null;
      const fresh = await newSilPage();
      ctx.browser = fresh.browser;
      ctx.page = fresh.page;
      await connectToSil(ctx.page);
    },
  },
  {
    key: 'reconnect',
    label: 'Disconnect + Connect',
    async run(ctx) {
      await ctx.page.goto(`${APP_URL}#/connect`);
      await press(ctx.page.getByRole('button', { name: 'Disconnect', exact: true }));
      await ctx.page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
      await connectToSil(ctx.page);
    },
  },
  {
    key: 'reload',
    label: 'reload with auto-connect',
    async run(ctx) {
      await ctx.page.reload();
      // No click from here on: the app reconnects to the port it remembers.
      await ctx.page.locator('.dot.connected').waitFor({ timeout: 15_000 });
      await awaitResponding(ctx.page);
    },
  },
];

/**
 * One no-reset path: the boot marker in RAM, the position and the J1 opens
 * before it; after it, the same machine (marker kept, position within a few
 * counts, J1 never opened). Returns a description; throws if it reset.
 */
async function checkNoReset(H, ctx, path, enc) {
  const arm = await H.armBootMarker(ctx.page);
  if (arm.marker === null) throw new Error(`HARNESS: no boot marker (${arm.why})`);
  const before = await awaitStill(ctx.page, enc);
  const opens = H.progBridgeOpens();
  await path.run(ctx);
  const after = await awaitStill(ctx.page, enc);
  const fp = await H.bootMarkerGone(ctx.page, arm.marker);
  const opened = opens === null ? null : (H.progBridgeOpens() ?? opens) - opens;
  const moved = Math.round((after.mm - before.mm) * enc);
  const said =
    `${path.label}: marker ${fp.gone === false ? 'kept' : fp.gone ? 'GONE' : `unread (${JSON.stringify(fp.read)})`}, ` +
    `position ${f3(before.mm)} -> ${f3(after.mm)} mm (${signed(moved)} counts), J1 opened ${opened ?? '?'} time(s)`;
  if (fp.gone !== false || Math.abs(moved) > 4 || (opened ?? 0) > 0) throw new Error(`reset by ${said}`);
  return said;
}

// ── The resets left (HIL-SAFE-02 (b)) ──

const RESETS = [
  {
    key: 'j1',
    label: 'J1 DTR reset (programming bridge open)',
    async run(ctx, H) {
      const boot = await H.j1Reset();
      ctx.bootLine = boot.bootLine;
      if (H.HIL_DEBUG_IMAGE && !boot.bootLine) {
        throw new Error(`HARNESS: J1 showed no boot line in ${boot.ms} ms: ${boot.text.slice(0, 200)}`);
      }
      // The boot marker proves the reset, on either image.
      await H.awaitBooted(ctx.page, { marker: ctx.marker, reconnect: true });
    },
  },
  {
    key: 'reboot',
    label: 'reboot command (Reboot now)',
    async run(ctx, H) {
      // The prompt's own button: the reboot a user gets after a Write.
      await H.reboot(ctx.page, { via: 'prompt', fingerprint: false, j1Fallback: false });
      await H.awaitBooted(ctx.page, { marker: ctx.marker });
    },
  },
];

// ── Judging HIL-SAFE-02 ──

const describeCtrl = (c) =>
  c.error
    ? `control ${c.n}: ${c.error}`
    : `control ${c.n}: coast ${f3(c.coast.coastMm)} mm after the cut-off, first Enable snapped ${signed(c.snap.peak)} counts ` +
      `[${c.snap.trail}], held at ${signed(c.snap.final)}`;

const describeTest = (t) =>
  t.error
    ? `${t.label}: ${t.error}`
    : `${t.label}: coast ${f3(t.coast.coastMm)} mm, rest ${f3(t.coast.restMm)} mm before the reset, ` +
      `${f3(t.snap.restMm)} mm (${signed(t.snap.restCounts)} counts) after it, first state ${t.firstFault ?? '?'}, ` +
      `${t.boot.Motion === 'disabled' ? "'Motion: disabled'" : `'Motion: ${t.boot.Motion}'`}; first Enable ` +
      `snapped ${signed(t.snap.peak)} counts [${t.snap.trail}] (landing ${signed(t.snap.restCounts + t.snap.peak)} counts from ` +
      `where the encoder started at boot), held at ${signed(t.snap.final)}`;

/**
 * The verdict from the controls and the resets. A reset 'held' the
 * shaft when the rotor moved while motion was off during the boot, or the
 * first Enable after it found the rotor already on the drive's position; it
 * left it 'free' when the offset survived. Only all of them one way, with the
 * controls showing the coast leaves an offset, is a verdict.
 */
function judgeSafe(v, ctrls, tests, noReset) {
  const shown = ctrls.filter((c) => !c.error && Math.abs(c.snap.peak) >= OFFSET_COUNTS);
  const said = `${noReset} || ${ctrls.map(describeCtrl).join(' | ')} || ${tests.map(describeTest).join(' | ')}`;
  const valid = tests.filter((t) => !t.error && t.rebooted);
  const held = valid.filter((t) => Math.abs(t.snap.restCounts) >= 2 || Math.abs(t.snap.peak) <= HELD_COUNTS);
  const free = valid.filter((t) => Math.abs(t.snap.restCounts) <= 1 && Math.abs(t.snap.peak) >= OFFSET_COUNTS);
  const harness = tests.filter((t) => t.error || !t.rebooted);
  if (harness.length) {
    v.fail(SAFE, `HARNESS: ${harness.length} reset(s) not measured — ${said}`);
    return;
  }
  if (shown.length < 2) {
    v.blocked(
      SAFE,
      `${SAFE_PERSON}. The encoder proxy could not decide: only ${shown.length} of ${ctrls.length} controls showed a ` +
        `coast offset of ${OFFSET_COUNTS}+ counts, so a still rotor after a reset says nothing — ${said}`,
    );
    return;
  }
  if (held.length === tests.length) {
    // The bench decides this: the P2-EVAL wires the active-low drive's ENA
    // straight to P6 with no pull, and every P2 pin floats from the reset edge
    // through the ROM boot, which no firmware can cover. The machine's Edge
    // carrier holds ENA off in hardware (R39 pull-down + ISO7741F, MaD #309);
    // reclassified so after review (verdict-overrides.json). A probe on P6 of
    // the Edge carrier is what would grade the behaviour.
    v.benchLimit(
      SAFE,
      'the P2-EVAL bench leaves ENA (P6) floating through every reset, which this active-low drive reads as enabled ' +
        '(no pull on the bench; the Edge carrier holds it off with R39 + ISO7741F, #309). ' +
        `The drive held the shaft through every reset (${tests.map((t) => t.label).join(', ')}): with no reset the first ` +
        `Enable after a coast snapped the rotor ${shown.map((c) => signed(c.snap.peak)).join(', ')} counts onto the ` +
        `drive's position, but after each reset it snapped ${held.map((t) => signed(t.snap.peak)).join(', ')} counts — ` +
        'the rotor had already been pulled onto the drive\'s position between the reset and the first Enable, ' +
        'with motion disabled throughout, so the drive was energised during the reset/boot. P6 is high-impedance ' +
        "from the reset until dev_servo's first control tick drives it (dev_servo.c:609-613, 276-287), which fits a " +
        `drive that reads a floating ENA as enabled. ENA itself not probed (no logic analyser) — ${said}`,
    );
    return;
  }
  if (free.length === tests.length) {
    v.pass(
      SAFE,
      `the coast offset survived every reset (${tests.map((t) => t.label).join(', ')}): no movement while the P2 ` +
        `booted, and the first Enable snapped ${free.map((t) => signed(t.snap.peak)).join(', ')} counts, as the ` +
        `controls did (${shown.map((c) => signed(c.snap.peak)).join(', ')}): the drive never held the shaft from the ` +
        `reset to the first Enable. The P6 level itself was not probed (no logic analyser) — ${said}`,
    );
    return;
  }
  v.blocked(
    SAFE,
    `${SAFE_PERSON}. The encoder proxy was mixed (${held.length} reset(s) held the shaft, ${free.length} left it ` +
      `free, ${valid.length - held.length - free.length} in between) — ${said}`,
  );
}

// ── The scenario ──

async function preflight(H) {
  const v = H.verdicts(ID);
  const done = new Set();
  const enc = Number(H.machine().config?.['Encoder (step/mm)']);
  const ctx = { browser: null, page: null, marker: null };
  const boots = [];
  const noResets = [];
  const ctrls = [];
  const tests = [];
  let gaugeAtRest = null;
  let stoppedBy = '';
  try {
    if (!(enc > 0)) throw new Error(`HARNESS: the machine's profile has no encoder steps/mm (${enc})`);
    const fresh = await newSilPage();
    ctx.browser = fresh.browser;
    ctx.page = fresh.page;
    const t0 = await ctx.page.evaluate(() => Date.now()).catch(() => 0);
    await connectToSil(ctx.page);
    const first = await liveKnown(ctx.page);
    boots.push({ label: 'first connect', first: await firstState(H, ctx.page, t0), badges: first });
    // The gauge at rest: the force it reads, as Live plots it.
    await waitPageTime(ctx.page, 1000);
    const now = await liveNow(ctx.page);
    const forces = (await liveSince(ctx.page, now - 1)).map((r) => r.f).filter(Number.isFinite);
    gaugeAtRest = { n: forces.length, mean: forces.reduce((a, b) => a + b, 0) / Math.max(1, forces.length),
      spread: forces.length ? Math.max(...forces) - Math.min(...forces) : NaN, badges: await badges(ctx.page) };

    // (a) The control-port paths: none of them may reset the machine.
    for (const path of NO_RESETS) {
      try {
        noResets.push({ label: path.label, said: await checkNoReset(H, ctx, path, enc) });
      } catch (err) {
        if (msg(err).startsWith('HARNESS')) throw err;
        noResets.push({ label: path.label, error: msg(err) });
      }
    }
    console.log(`    HIL-PREFLIGHT: ${noResets.map((n) => n.said ?? n.error).join(' | ')}`);

    // (b) Motion on for the first coast; the snap of this enable follows an unknown boot, so it is only noted.
    await liveKnown(ctx.page);
    const opening = await firstEnable(ctx.page, enc);
    for (const reset of RESETS) {
      // Control: a coast, then Enable with no reset.
      const c = { n: ctrls.length + 1 };
      ctrls.push(c);
      try {
        c.coast = await coast(ctx.page, enc);
        c.snap = await firstEnable(ctx.page, enc);
      } catch (err) {
        c.error = msg(err);
        if (c.error.startsWith('HARNESS')) throw err;
      }
      // Test: a coast, the reset, then the first Enable after the boot.
      const t = { label: reset.label };
      tests.push(t);
      try {
        if (!/enabled/.test((await badges(ctx.page)).Motion ?? '')) await firstEnable(ctx.page, enc);
        t.coast = await coast(ctx.page, enc);
        const arm = await H.armBootMarker(ctx.page);
        if (arm.marker === null) throw new Error(`HARNESS: no boot marker (${arm.why})`);
        ctx.marker = arm.marker;
        const mark = await ctx.page.evaluate(() => Date.now());
        await reset.run(ctx, H);
        t.boot = await liveKnown(ctx.page);
        t.firstFault = (await firstState(H, ctx.page, mark))?.faulted ?? null;
        boots.push({ label: reset.label, first: await firstState(H, ctx.page, mark), badges: t.boot });
        t.snap = await firstEnable(ctx.page, enc);
        console.log(`    HIL-PREFLIGHT: ${describeCtrl(c)}\n    HIL-PREFLIGHT: ${describeTest(t)}`);
        // The P2 restarted (the marker is gone: awaitBooted), and its encoder
        // restarted at 0, far from where the coast left the axis.
        t.rebooted = Math.abs(t.coast.restMm) >= 0.2 && Math.abs(t.snap.restMm) < 0.05 && t.boot.Motion === 'disabled';
        if (!t.rebooted) t.error = `no reboot seen (rest ${f3(t.coast.restMm)} mm before, ${f3(t.snap.restMm)} mm after, Motion: ${t.boot.Motion})`;
      } catch (err) {
        t.error = msg(err);
        if (t.error.startsWith('HARNESS')) throw err;
      }
    }
    console.log(`    HIL-PREFLIGHT: opening Enable snapped ${signed(opening.peak)} counts [${opening.trail}]`);
    const resetBy = noResets.filter((n) => n.error);
    if (resetBy.length) {
      v.fail(
        SAFE,
        `a control-port path reset the machine (it must not: the control port has no reset line): ` +
          `${noResets.map((n) => n.said ?? n.error).join(' | ')}`,
      );
    } else {
      judgeSafe(v, ctrls, tests, `no-reset paths: ${noResets.map((n) => n.said).join(' | ')}`);
    }
    done.add(SAFE);
  } catch (err) {
    stoppedBy = msg(err);
  } finally {
    if (ctx.page) await motionOff(ctx.page);
    if (ctx.browser) await ctx.browser.close().catch(() => {});
  }

  // HIL-FAULT-05: only the gauge-present half exists on this bench.
  const firsts = boots.map((b) => `${b.label}: first state ${b.first?.faulted ?? '?'}, now Fault: ${b.badges?.Fault ?? '?'}`);
  const rest = gaugeAtRest
    ? `gauge connected and answering: ${fmtBadges(gaugeAtRest.badges)}, live-fault-hint ${gaugeAtRest.badges.hint ? 'shown' : 'absent'}, ` +
      `Machine Force ${f3(gaugeAtRest.mean)} N at rest (${gaugeAtRest.n} samples over 1 s, spread ${f3(gaugeAtRest.spread)} N)`
    : 'the gauge was not read (the scenario stopped first)';
  v.blocked(GAUGE, `${GAUGE_PERSON}. This run (precondition): ${rest}; ${boots.length} boot(s): ${firsts.join('; ')}`);
  done.add(GAUGE);

  if (!done.has(SAFE)) v.fail(SAFE, `not checked: the scenario stopped first (${stoppedBy})`);
  v.settle();
  if (stoppedBy) throw new Error(stoppedBy);
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  return [
    {
      id: ID,
      name: 'Preflight: connect, reconnect and reload do not reset; does the drive hold the shaft through a J1 reset and the reboot command; the force gauge precondition',
      // Its J1 DTR reset opens the programming port on purpose.
      opensProgrammingPort: true,
      run: () => preflight(H),
    },
  ];
}
