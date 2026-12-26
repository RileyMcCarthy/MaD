/* global window, document, performance, setInterval, clearInterval, MutationObserver */
/**
 * Helpers for HIL-CAL (e2e/hil/cal.mjs) on main (#344, #347): the Settings
 * page's Motor calibration panel is two routines, '1 · Drive and encoder
 * check' (the 'Run check' button) and '2 · Motion calibration' (the 'Run
 * motion calibration' button, unlocked only by a check that passed on the
 * saved steps/mm). The check's distance and speed are constants (5 mm each
 * way at 1 mm/s, motorCalibration.ts CALIBRATION_CHECK_*).
 *
 * Read from the source (src/ui/components/MotorCalibrationPanel.tsx, Config.tsx):
 *   - the panel is the `.panel` whose h2 is 'Motor calibration'; its first
 *     `.row` holds the Run check button (its text is the progress while it
 *     runs: 'Starting…', 'taking up slack…', 'driving forward…', 'driving
 *     back…'), its second `.row` the Run motion calibration button;
 *   - each routine's hint is the `p.muted` straight after its row, shown only
 *     while that routine is not running;
 *   - the check's report is [data-testid=calibration-result]; one that did
 *     not finish is `<span class="badge error">{not run|stopped|error}</span>`
 *     and one OUTCOME_TEXT line.
 *
 * What still works unchanged is imported from cal-lib.mjs (the recorder's
 * readers, the measured jog, the verdict book).
 */
import { APP_URL, DEVICE_WAIT_MS, press, waitPageTime } from '../fixtures.mjs';
import { writeProfile } from '../hil-profile.mjs';
import { livePos, motionOff } from './cal-lib.mjs';

export { book, fmt, haltAfter, livePos, logSince, machineState, measuredJog, motionOff, msgOf, untilState } from './cal-lib.mjs';

export const RUN_TEXT = 'Run check';
export const MOTION_TEXT = 'Run motion calibration';
export const FORWARD_TEXT = 'driving forward…';
/** Every text the Run check button shows (MotorCalibrationPanel.tsx:43-47,256). */
const CHECK_TEXTS = ['Run check', 'Starting…', 'taking up slack…', 'driving forward…', 'driving back…'];

const esc = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Settings → the Machine configuration panel. */
export const configPanel = (page) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Machine configuration', exact: true }) });

/** The input of a `label.field` in `scope` whose text starts with `label`. */
export const fieldIn = (scope, label) =>
  scope.locator('label.field', { hasText: new RegExp(`^\\s*${esc(label)}`) }).locator('input, select').first();

/** Settings → the Motor calibration panel. */
export const calPanel = (page) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Motor calibration', exact: true }) });
/** '1 · Drive and encoder check': its button (Run check, or the progress). */
export const checkButton = (page) => calPanel(page).locator('.row').nth(0).locator('button.primary');
/** '2 · Motion calibration': its button. */
export const motionButton = (page) => calPanel(page).locator('.row').nth(1).locator('button.primary');
export const calResult = (page) => calPanel(page).getByTestId('calibration-result');
export const motionResult = (page) => calPanel(page).getByTestId('motion-result');

const hintAfter = (page, n) =>
  calPanel(page).locator(`xpath=.//div[contains(concat(' ', @class, ' '), ' row ')][${n}]/following-sibling::*[1][self::p][contains(concat(' ', @class, ' '), ' muted ')]`);

async function textOrNull(locator) {
  return (await locator.count()) ? ((await locator.first().textContent()) ?? '').trim() : null;
}

/** The hint under Run check, or null. */
export const checkHint = (page) => textOrNull(hintAfter(page, 1));
/** The hint under Run motion calibration, or null. */
export const motionHint = (page) => textOrNull(hintAfter(page, 2));
/** The check's description paragraph (it states the fixed distance and speed). */
export const checkDescription = (page) =>
  textOrNull(calPanel(page).locator('xpath=.//h3[starts-with(normalize-space(), "1 ")]/following-sibling::p[1]'));

/** Whether the panel offers fields for the check's distance or speed (it no longer should). */
export async function distanceSpeedFields(page) {
  const panel = calPanel(page);
  return panel.locator('label.field', { hasText: /distance|speed/i }).count();
}

/**
 * Settings with the panel on screen, freshly mounted (no report from an
 * earlier run: the report is component state), and the form settled on the
 * machine's profile. Control first, so the remount is real; the unsaved
 * guard is dropped (a scenario's restored fields are not edits).
 */
export async function freshSettings(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.getState().setUnsavedWork(null);
  });
  await page.goto(`${APP_URL}#/control`);
  await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/settings`);
  await checkButton(page).waitFor({ timeout: DEVICE_WAIT_MS });
  await fieldIn(configPanel(page), 'Encoder (step/mm)').waitFor({ timeout: DEVICE_WAIT_MS });
  if (await calResult(page).count()) throw new Error('a calibration report survived the remount');
}

/**
 * Start the in-page recorder: every 10 ms the live sample (__madLive) and the
 * store's machine state; the Run check button's text on every DOM change; every
 * button click; and the motion calibration button's text and disabled state.
 * Times are ms since the start, `wall` is Date.now().
 */
export async function startRecorder(page) {
  await page.evaluate(
    async ({ checkTexts, motionText }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      window.__calRec?.stop?.();
      const rec = { t0: performance.now(), rows: [], texts: [], marks: [], motionButton: [] };
      const now = () => performance.now() - rec.t0;
      const buttons = () => [...document.querySelectorAll('button')];
      const checkBtn = () => buttons().find((b) => checkTexts.includes((b.textContent ?? '').trim()));
      const motionBtn = () => buttons().find((b) => (b.textContent ?? '').trim() === motionText || /^Move \d+ of \d+…$/.test(b.textContent ?? ''));
      let lastText;
      let lastMotion;
      const scan = () => {
        const text = checkBtn()?.textContent?.trim() ?? null;
        if (text !== lastText) {
          lastText = text;
          const s = globalThis.__madLive?.latest?.();
          rec.texts.push({ t: now(), text, pos: s ? s.machinePosition : null });
        }
        const m = motionBtn();
        const mk = m ? `${(m.textContent ?? '').trim()}|${m.disabled ? 'disabled' : 'ENABLED'}` : 'absent';
        if (mk !== lastMotion) {
          lastMotion = mk;
          rec.motionButton.push({ t: now(), state: mk });
        }
      };
      const obs = new MutationObserver(scan);
      obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled'] });
      scan();
      const onClick = (e) => {
        const b = e.target?.closest?.('button');
        if (b) rec.marks.push({ t: now(), wall: Date.now(), what: `click ${b.dataset.testid ?? (b.textContent ?? '').trim()}` });
      };
      document.addEventListener('click', onClick, true);
      const timer = setInterval(() => {
        const s = globalThis.__madLive?.latest?.();
        const st = useStore.getState().machineState;
        rec.rows.push({
          t: now(),
          pos: s ? s.machinePosition : null,
          cmd: s ? s.machineCommanded : null,
          set: s ? s.machineSetpoint : null,
          motion: st?.motionEnabled ?? null,
          fault: st?.faultedReason ?? null,
          running: st?.testRunning ?? null,
        });
        if (rec.rows.length > 30000) rec.rows.shift();
      }, 10);
      rec.stop = () => {
        clearInterval(timer);
        obs.disconnect();
        document.removeEventListener('click', onClick, true);
      };
      window.__calRec = rec;
    },
    { checkTexts: CHECK_TEXTS, motionText: MOTION_TEXT },
  );
}

/** Stop the recorder and return { rows, texts, marks, motionButton }. */
export function stopRecorder(page) {
  return page.evaluate(() => {
    const r = window.__calRec;
    if (!r) return { rows: [], texts: [], marks: [], motionButton: [] };
    r.stop();
    window.__calRec = null;
    return { rows: r.rows, texts: r.texts, marks: r.marks, motionButton: r.motionButton };
  });
}

/** What the check's report shows. */
export async function readReport(page) {
  const result = calResult(page);
  const one = async (id) => {
    const l = calPanel(page).getByTestId(id);
    return (await l.count()) ? ((await l.innerText()) ?? '').trim() : null;
  };
  return {
    text: ((await result.innerText()) ?? '').replace(/\s+/g, ' ').trim(),
    badge: ((await result.locator('.badge').first().textContent()) ?? '').trim(),
    measured: await one('measured-counts'),
    perDirection: await one('per-direction-counts'),
    expected: await one('expected-counts'),
    fix: await one('suggested-fix'),
    lostMotion: await one('lost-motion'),
    tracking: await one('tracking-summary'),
    gains: await one('suggested-gains'),
  };
}

/** The motion calibration button and its hint, as they read now. */
export async function motionLock(page) {
  const b = motionButton(page);
  return {
    text: (await textOrNull(b)) ?? '(absent)',
    disabled: (await b.count()) ? await b.isDisabled() : null,
    hint: await motionHint(page),
    result: await motionResult(page).count(),
  };
}

/**
 * Press Run check on a freshly mounted panel and wait for the report.
 *
 *   during: { text, afterMs, act(page) } — once the button has read `text`,
 *           wait `afterMs` and run `act` (a STOP, a disable).
 *
 * Returns { report, rec, actWall, actT, pressWall }.
 */
export async function runCheck(page, { during = null, timeoutMs = 120_000, tailMs = 1200 } = {}) {
  const button = checkButton(page);
  await button.waitFor({ timeout: DEVICE_WAIT_MS });
  const t0 = Date.now();
  while (((await button.textContent()) ?? '').trim() !== RUN_TEXT || (await button.isDisabled())) {
    if (Date.now() - t0 > DEVICE_WAIT_MS) {
      throw new Error(`Run check never became available (button "${await button.textContent()}", hint "${await checkHint(page)}")`);
    }
    await waitPageTime(page, 100);
  }
  if (await calResult(page).count()) throw new Error('an earlier report is still on the panel (remount it first)');
  await startRecorder(page);
  const pressWall = await page.evaluate(() => Date.now());
  await press(button);
  let actWall = null;
  let actT = null;
  if (during) {
    await page.waitForFunction((t) => window.__calRec?.texts.some((e) => e.text === t), during.text, {
      timeout: 60_000,
      polling: 20,
    });
    await waitPageTime(page, during.afterMs);
    const at = await page.evaluate(() => ({ wall: Date.now(), t: performance.now() - window.__calRec.t0 }));
    actWall = at.wall;
    actT = at.t;
    await during.act(page);
  }
  await calResult(page).waitFor({ timeout: timeoutMs });
  await page.waitForFunction(
    (run) => [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === run),
    RUN_TEXT,
    { timeout: timeoutMs, polling: 50 },
  );
  await waitPageTime(page, tailMs);
  const report = await readReport(page);
  const rec = await stopRecorder(page);
  return { report, rec, actWall, actT, pressWall };
}

/**
 * Put `profile` on the machine and boot it (hil-profile writeProfile: types
 * the differing fields, Write, the Reboot needed prompt's 'Reboot now' with
 * the boot-marker fingerprint, read back after the boot). Motion off first.
 * Returns the profile read back, the live position before and after (the
 * encoder re-zeroes at boot), and how the reboot was done.
 */
export async function rebootInto(page, profile) {
  await motionOff(page);
  const posBefore = await livePos(page);
  const back = await writeProfile(page, profile);
  await waitPageTime(page, 300);
  const posAfter = await livePos(page);
  const r = back?.__reboot ?? null;
  const how = r ? `rebooted via ${r.used}, boot marker ${r.fingerprint?.gone ? 'gone' : 'not checked'}` : 'no reboot (the profile was already on the machine)';
  return { back, posBefore, posAfter, rebooted: Boolean(r), reboot: how };
}
