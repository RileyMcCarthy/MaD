/* global setInterval, clearInterval, document, window, location */
/**
 * The in-page recorder for the motion modules (gaps-motion, and the boot
 * watches), for main's Control screen (#344).
 *
 * The same `window.__gm` API as gaps-motion-probe.mjs (start, stop, snap,
 * hints, clicks), so that module's jog / tracedJog / settle helpers record
 * through it, with what main's screen shows: the status banner
 * (`machine-status`, its tone, title and detail), the badges' tone classes
 * (tone-ok / tone-warn / tone-info / tone-danger: the Fault badge is
 * tone-danger, no longer `.error`), the motion button, Home and the jog
 * controls with their disabled state and title ('Enable motion first.'),
 * the six readouts (Machine Setpoint is the trajectory, Machine Target the
 * move's end), and the store's connection, so a reboot's disconnect and
 * reconnect show in the recording.
 *
 * Installed once per document; a recorder gaps-motion-probe.mjs installed
 * first is replaced (it reads the old screen). While it runs it polls every
 * 4 ms and keeps:
 *   rows    every new live sample (`__madLive.latest()`, full precision) as
 *           [Date.now() ms, t s, position, setpoint (move's end), commanded
 *            (trajectory), machine force, sample force, sample position]
 *   states  every change of the store's machineState or connection:
 *           [Date.now(), machineState, connection]
 *   frames  every change of what Control shows (above)
 *   clicks  every button or link clicked, with Date.now()
 * Date.now() is the clock the app's log (__madLog) stamps its entries with.
 */
import { APP_URL, DEVICE_WAIT_MS, HIL, press, awaitResponding, assertOnControlPort, waitPageTime } from '../fixtures.mjs';

/** Install the recorder on this document (idempotent). */
export async function ensureProbe(page) {
  await page.evaluate(async () => {
    if (window.__gm?.mm) return;
    if (window.__gm) {
      try {
        window.__gm.stop();
      } catch {
        /* the old recorder was not running */
      }
    }
    const { useStore } = await import('/src/store/useStore.ts');
    const { FAULT_HINTS, RESTRICTION_HINTS } = await import('/src/domain/stateLabels.ts');
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const tone = (el) => [...(el?.classList ?? [])].find((c) => c.startsWith('tone-'))?.slice(5) ?? null;
    const ctl = (b) => (b ? { text: txt(b), disabled: b.disabled, title: b.getAttribute('title') } : null);
    const snap = () => {
      const st = useStore.getState();
      const out = {
        route: location.hash,
        connection: st.connection,
        badges: {},
        titles: {},
        tones: {},
        faultError: null,
        banner: null,
        button: null,
        home: null,
        jogUp: null,
        jogDown: null,
        fields: {},
        presets: {},
        readouts: {},
      };
      for (const b of document.querySelectorAll('span.badge')) {
        const m = txt(b).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
        if (!m) continue;
        out.badges[m[1]] = m[2];
        out.titles[m[1]] = b.getAttribute('title');
        out.tones[m[1]] = tone(b);
        if (m[1] === 'Fault') out.faultError = b.classList.contains('tone-danger');
      }
      const ms = document.querySelector('[data-testid="machine-status"]');
      if (ms) {
        out.banner = {
          tone: ms.getAttribute('data-tone'),
          title: txt(ms.querySelector('.machine-status-title')),
          detail: txt(ms.querySelector('.machine-status-detail')),
        };
      }
      const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
      if (panel) {
        const buttons = [...panel.querySelectorAll('button')];
        // The first button of Control's Controls panel is the motion toggle (Control.tsx).
        out.button = ctl(buttons[0]);
        out.home = ctl(buttons.find((b) => txt(b) === 'Home'));
        out.jogUp = ctl(buttons.find((b) => txt(b) === '+ Jog up'));
        out.jogDown = ctl(buttons.find((b) => txt(b) === '− Jog down'));
        for (const l of panel.querySelectorAll('label.field')) {
          const input = l.querySelector('input');
          if (input) out.fields[txt(l).replace(/\s*$/, '')] = { value: input.value, disabled: input.disabled };
        }
        const group = panel.querySelector('[role="group"][aria-label="Jog increment"]');
        for (const b of group?.querySelectorAll('button') ?? []) {
          out.presets[txt(b)] = { pressed: b.getAttribute('aria-pressed'), disabled: b.disabled };
        }
      }
      for (const r of document.querySelectorAll('.readout')) {
        out.readouts[txt(r.querySelector('.label'))] = txt(r.querySelector('.value'));
      }
      out.state = st.machineState ? { ...st.machineState } : null;
      return out;
    };
    const rec = { rows: [], frames: [], states: [], clicks: [], lastT: -1, lastFrame: '', lastState: undefined, lastConn: '', timer: 0, n: 0 };
    const tick = () => {
      const now = Date.now();
      const s = globalThis.__madLive?.latest();
      if (s && s.t !== rec.lastT) {
        rec.lastT = s.t;
        rec.rows.push([now, s.t, s.machinePosition, s.machineSetpoint, s.machineCommanded, s.machineForce, s.sampleForce, s.samplePosition]);
      }
      const store = useStore.getState();
      if (store.machineState !== rec.lastState || store.connection !== rec.lastConn) {
        rec.lastState = store.machineState;
        rec.lastConn = store.connection;
        rec.states.push([now, store.machineState ? { ...store.machineState } : null, store.connection]);
      }
      if (rec.n++ % 3 === 0) {
        const f = snap();
        const key = JSON.stringify([
          f.route, f.connection, f.badges, f.titles, f.tones, f.banner, f.button, f.home, f.jogUp, f.jogDown,
          f.readouts['Machine Setpoint'], f.readouts['Machine Target'],
        ]);
        if (key !== rec.lastFrame) {
          rec.lastFrame = key;
          delete f.state;
          rec.frames.push([now, f]);
        }
      }
    };
    const onClick = (e) => {
      const el = e.target?.closest?.('button, a');
      if (el) rec.clicks.push([Date.now(), txt(el), el.getAttribute('data-testid')]);
    };
    window.__gm = {
      mm: true,
      snap,
      hints: { fault: FAULT_HINTS, restriction: RESTRICTION_HINTS },
      start() {
        clearInterval(rec.timer);
        Object.assign(rec, { rows: [], frames: [], states: [], clicks: [], lastT: -1, lastFrame: '', lastState: undefined, lastConn: '', n: 0 });
        document.removeEventListener('click', onClick, true);
        document.addEventListener('click', onClick, true);
        tick();
        rec.timer = setInterval(tick, 4);
      },
      stop() {
        tick();
        clearInterval(rec.timer);
        rec.timer = 0;
        document.removeEventListener('click', onClick, true);
        return { rows: rec.rows, frames: rec.frames, states: rec.states, clicks: rec.clicks };
      },
      /** The clicks so far, without stopping. */
      clicks: () => rec.clicks.slice(),
    };
  });
}

/** What Control shows right now, and the store's machine state. */
export async function snap(page) {
  await ensureProbe(page);
  return page.evaluate(() => window.__gm.snap());
}

/** The app's own hint texts (src/domain/stateLabels.ts), by enum number. */
export async function hints(page) {
  await ensureProbe(page);
  return page.evaluate(() => window.__gm.hints);
}

export async function recStart(page) {
  await ensureProbe(page);
  await page.evaluate(() => window.__gm.start());
}

export async function recStop(page) {
  return page.evaluate(() => window.__gm.stop());
}

/** Date.now() on the page: the app log's clock. */
export const pageNow = (page) => page.evaluate(() => Date.now());

/**
 * A plain Connect through the Connect screen, recorded from the press, with
 * Control opened the moment Connect is pressed. On the two-port bench this
 * is NOT a boot: the control port has no reset line. Records `windowMs`
 * from the press. Returns { t0 (the press), rows, frames, states, clicks }.
 */
export async function watchConnect(page, { windowMs = 4000 } = {}) {
  // Control first, so its code-split chunk is loaded before the window opens.
  await page.goto(`${APP_URL}#/control`);
  await page.getByText('Connect a device to see live data.').waitFor({ timeout: DEVICE_WAIT_MS });
  await page.goto(`${APP_URL}#/connect`);
  await recStart(page);
  await press(page.getByTestId('connect-device'));
  await page.evaluate(() => {
    location.hash = '#/control';
  });
  await page.locator('.dot.connected').waitFor({ timeout: 10_000 });
  await awaitResponding(page);
  if (HIL) await assertOnControlPort(page);
  const clicks = await page.evaluate(() => window.__gm.clicks());
  const press0 = clicks.find((c) => c[2] === 'connect-device');
  if (!press0) throw new Error('the Connect press was not seen by the recorder');
  const t0 = press0[0];
  const left = windowMs - ((await pageNow(page)) - t0);
  if (left > 0) await waitPageTime(page, left);
  return { t0, ...(await recStop(page)) };
}

/**
 * Reboot the machine the page is connected to (`H.reboot`, with its boot
 * fingerprint) while recording Control, and keep recording `windowMs` after
 * the app is back. `via`: 'app' (the store's rebootMachine) or 'prompt'
 * (the Reboot needed prompt's 'Reboot now'). Returns the recording, the
 * reboot's account and when the app saw the machine answer again:
 *   tCmd     the page time the reboot was asked for
 *   tDown    the first record of the session closing
 *   tUp      the first record of it connected again after tDown
 *   tAnswer  the first live sample after tUp (the machine answering)
 */
export async function watchReboot(H, page, { via = 'app', windowMs = 4000 } = {}) {
  await page.goto(`${APP_URL}#/control`);
  await ensureProbe(page);
  await recStart(page);
  const tCmd = await pageNow(page);
  const reboot = await H.reboot(page, { via });
  const tBack = await pageNow(page);
  await waitPageTime(page, windowMs);
  const rec = await recStop(page);
  const down = rec.states.find(([t, , c]) => t >= tCmd && c !== 'connected');
  const tDown = down ? down[0] : null;
  const up = tDown === null ? null : rec.states.find(([t, , c]) => t > tDown && c === 'connected');
  const tUp = up ? up[0] : null;
  const answer = tUp === null ? null : rec.rows.find(([t]) => t >= tUp);
  return { tCmd, tBack, tDown, tUp, tAnswer: answer ? answer[0] : null, reboot, ...rec };
}
