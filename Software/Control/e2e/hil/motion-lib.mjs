/* global console, document */
/**
 * Shared steps of the motion modules (jog-edges, travel, restrict,
 * gaps-motion) on main (#344, two ports, protocol 4).
 *
 *   - Motion profiles in main's format (legacyProfile.ts refuses the old
 *     one): every linear move goes to an ABSOLUTE position in Sample
 *     coordinates (the host converts with the gauge length at upload), a
 *     dwell is a time, and a sine is one cycle of G123 from rest where the
 *     gantry is (its trough for A > 0, rising 2A); cycles are the set's
 *     executions.
 *   - Profile tricks: `bootInto` writes the profile through Settings and
 *     reboots onto it ('Reboot now', with the boot fingerprint), then reads it
 *     back (hil-profile.mjs writeProfile). A connect no longer reboots, so
 *     this is the only way a profile change takes effect.
 *   - The New test runner lives on Control: `selectTest` picks a seeded
 *     sample and motion profile by name (the runner remounted so it lists
 *     them), `runTest` presses Run test and reads what the app said before it
 *     ran (the limit warnings, the 'Run past the limits?' list).
 */
import { APP_URL, DEVICE_WAIT_MS, newSilPage, connectToSil, press, waitPageTime, pageClock } from '../fixtures.mjs';
import { writeProfile } from '../hil-profile.mjs';

export const CONTROL_URL = `${APP_URL}#/control`;

/** A straight move to `position` mm (Sample coordinates, absolute) at `velocity` mm/s. */
export const linear = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });
/** A pause of `ms`. */
export const dwell = (ms) => ({ moveType: 'dwell', moveParameters: { position: 0, velocity: 0, time: ms } });
/** One cycle of a sine of amplitude A (mm) at f (Hz), from rest where the gantry is. */
export const sine = (amplitude, frequency) => ({
  moveType: 'math',
  moveParameters: { position: 0, velocity: 0, time: 0, waveform: 'sine', amplitude, frequency },
});

const STORE = '/src/store/useStore.ts';

/** STOP a running test and turn motion off, through the store. Best effort. */
export async function motionOff(page) {
  try {
    await page.evaluate(async (store) => {
      const { useStore } = await import(store);
      const s = useStore.getState();
      if (s.connection !== 'connected') return;
      if (s.machineState?.testRunning) await s.emergencyStop();
      await s.setMotionEnabled(false);
    }, STORE);
  } catch (err) {
    console.log(`    (motion off: ${err instanceof Error ? err.message : String(err)})`);
  }
}

/** The store's machine state now (null: unknown). */
export const machineState = (page) =>
  page.evaluate(async (store) => (await import(store)).useStore.getState().machineState ?? null, STORE);

/** Control, once the machine's state is known (the badges read something other than '—'). */
export async function gotoControl(page) {
  await page.goto(CONTROL_URL);
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/**
 * Write `profile` (display-keyed, as Settings shows it) and boot the machine
 * onto it: motion off first (a reboot is refused while a test runs), then
 * hil-profile.mjs writeProfile (Write, 2 s for the card, 'Reboot now' with
 * the boot fingerprint, read back; throws if a field did not survive).
 * Returns the profile read back, with the reboot's account as `.__reboot`.
 */
export async function bootInto(page, profile) {
  await motionOff(page);
  return writeProfile(page, profile);
}

/**
 * Put the bench profile back: on this page, else on a fresh one. Returns an
 * Error, or null when it is back (read back after the reboot).
 */
export async function restoreBench(page, browser, bench, label) {
  try {
    await bootInto(page, bench);
    console.log(`    ${label}: the bench profile is back (read back after a reboot)`);
    return null;
  } catch (e) {
    console.log(`    ${label}: restoring the profile on this page failed (${e.message}); retrying on a fresh page`);
    await browser?.close().catch(() => {});
    try {
      const again = await newSilPage();
      try {
        await connectToSil(again.page);
        await bootInto(again.page, bench);
      } finally {
        await again.browser.close().catch(() => {});
      }
      return null;
    } catch (e2) {
      return new Error(`${label} could not put the bench profile back: ${e2.message}`);
    }
  }
}

/**
 * Control's New test runner with the seeded sample `serial` and motion profile
 * `motion` picked (by the ids seedProfiles gives them). The runner reads the
 * data folder when it mounts, so the route is left first.
 */
export async function selectTest(page, serial, motion) {
  await page.goto(`${APP_URL}#/about`);
  await page.goto(CONTROL_URL);
  const runner = page.locator('.panel', { hasText: 'New test' });
  const pick = async (index, value) => {
    const sel = runner.locator('select').nth(index);
    await sel.locator(`option[value="${value}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
    await sel.selectOption(value);
  };
  await pick(0, `s-${serial}`);
  await pick(1, `m-${motion}`);
  await page.getByTestId('run-test').waitFor({ timeout: DEVICE_WAIT_MS });
  // The warnings follow the live sample and the config: let them settle.
  await waitPageTime(page, 400);
}

/** The runner's limit warnings now: [{ id, text }] (data-issue ids, testLimits.ts). */
export function limitWarnings(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="limit-warnings"] li')].map((li) => ({
      id: li.getAttribute('data-issue'),
      text: (li.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/^(Machine|Sample)\s*/, ''),
    })),
  );
}

/** The runner's own message line (the last muted span of the New test panel). */
export function runnerMessage(page) {
  return page.evaluate(() => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'New test');
    const spans = panel ? [...panel.querySelectorAll('span.muted')].map(txt).filter((t) => t && t !== 'Connect a device to run.') : [];
    return spans.length ? spans[spans.length - 1] : '';
  });
}

/**
 * Press Run test on the selected profiles. Returns what the app said before
 * the run: `warnings` (the limit-warnings list), `asked` (the 'Run past the
 * limits?' list, or null when it did not ask; answered 'Run anyway'), and the
 * runner's message once it says the test started or why not (`started`).
 */
export async function runTest(page, { timeoutMs = DEVICE_WAIT_MS } = {}) {
  const warnings = await limitWarnings(page);
  // The runner keeps the last run's message until this one says something.
  const earlier = await runnerMessage(page);
  await press(page.getByTestId('run-test'));
  const anyway = page.getByTestId('run-anyway');
  const askedNow = await anyway.waitFor({ timeout: 1500 }).then(() => true, () => false);
  let asked = null;
  if (askedNow) {
    asked = await page.locator('.limit-confirm-list li').allInnerTexts();
    await press(anyway);
  }
  const clock = await pageClock(page);
  let message = '';
  while ((await clock.elapsed()) < timeoutMs) {
    message = await runnerMessage(page);
    if (message !== earlier && /started\.|fail|could|refus|Choose a data folder|rejected|not /i.test(message)) break;
    await waitPageTime(page, 100);
  }
  return { warnings, asked, message, started: /started\./.test(message) };
}

/** The badges, by name: { Motion, Test, Fault, Restriction }. */
export const badges = (page) =>
  page.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('span.badge')) {
      const t = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const m = t.match(/^(Motion|Test|Fault|Restriction): (.*)$/);
      if (m) out[m[1]] = m[2];
    }
    return out;
  });

/** The status banner: { tone, title, detail } (null off Control). */
export const banner = (page) =>
  page.evaluate(() => {
    const ms = document.querySelector('[data-testid="machine-status"]');
    if (!ms) return null;
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return {
      tone: ms.getAttribute('data-tone'),
      title: txt(ms.querySelector('.machine-status-title')),
      detail: txt(ms.querySelector('.machine-status-detail')),
    };
  });

/**
 * `err` with the machine's state at the moment it was caught appended, so a
 * step that stopped on a fault says which ("the move never settled" alone
 * does not tell a stall from a slow move).
 */
export async function withMachineState(page, err) {
  const text = err instanceof Error ? err.message : String(err);
  let st = null;
  try {
    st = page
      ? await page.evaluate(async (store) => {
        const s = (await import(store)).useStore.getState().machineState;
        if (!s) return null;
        const { FaultedReason } = await import('/src/protocol/generated/protoemb.ts');
        return { ...s, fault: FaultedReason[s.faultedReason] ?? String(s.faultedReason) };
      }, STORE)
      : null;
  } catch {
    /* the page is gone: nothing to add */
  }
  if (!st) return err instanceof Error ? err : new Error(text);
  const { fault } = st;
  const stall = fault === 'SERVO_STALL' ? ': the drive stopped following its trajectory' : '';
  const out = new Error(`${text} [machine then: Fault ${fault}, motion ${st.motionEnabled ? 'on' : 'off'}, ` +
    `test ${st.testRunning ? 'running' : 'idle'}${stall}]`);
  out.stack = err instanceof Error ? err.stack : out.stack;
  return out;
}
