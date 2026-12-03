/**
 * Rebooting the real machine on purpose (E2E_ROUTE=hil).
 *
 * The bench has two serial ports (fixtures.mjs `hilSerialArg`). The control
 * port, which the app connects through, has no reset line, so a Connect, a
 * reload or a Reconnect never reboots the machine: state a scenario leaves
 * (motion on, zeros, a latched fault, a stuck test, a hung protocol cog)
 * carries into the next one. A reboot is one of:
 *
 *   - `reboot(page)`: the app's own reboot (`useStore.rebootMachine`, what the
 *     Reboot needed prompt's 'Reboot now' runs): the protocol's reboot command
 *     (WRITE 10), ACKed, then disconnect, 2 s, and a reconnect on the same
 *     port. `{ via: 'prompt' }` presses 'Reboot now' itself; `{ via: 'command' }`
 *     sends the command and reconnects through the harness; `{ via: 'j1' }`
 *     pulses the programming port's DTR instead.
 *   - `j1Reset()`: open the programming port's bridge (J1), whose open pulses
 *     DTR, and hold it open while the machine boots; on the debug image, read
 *     the boot line off its log (230400). The way back when the control port
 *     no longer answers (BUG-1 hangs the cog that would take the reboot
 *     command).
 *
 * The bench runs the production image (pio env MaD), which writes nothing on
 * J1. `E2E_HIL_DEBUG_IMAGE=1` says it runs the debug build (MaD_debug)
 * instead, whose log on J1 the checks that read it need; without it they are
 * BLOCKED.
 *
 * A reboot is only believed with a fingerprint: before it, a marker sample
 * profile (WRITE 5) is put in the machine's RAM; after it, READ 4 must not
 * return the marker (a booted machine has no sample profile: zeros). A
 * read-back of the machine configuration proves nothing, since READ 2 returns
 * the RAM copy whether or not the machine restarted.
 */
import WebSocket from 'ws';
import {
  newSilPage,
  connectToSil,
  awaitResponding,
  press,
  pageClock,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
  PROG_BRIDGE_URL,
  PORT_USB,
} from './fixtures.mjs';

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The app's store and device client, in the page. */
const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';
/** How long after the last program-upload frame the machine still refuses a
 * reboot as busy (app_messageSlave.c APP_MESSAGESLAVE_UPLOAD_IDLE_MS). */
const UPLOAD_IDLE_MS = 1000;

/** The firmware's debug log rate on J1 (P62/P63): the debug build's (MaD_debug). */
export const J1_LOG_BAUD = 230400;

/** What the debug build prints first on its log: `Starting MaD Board <version>`. */
export const BOOT_LINE = /Starting MaD Board (\S+)/;

/**
 * Whether the bench runs the debug build (E2E_HIL_DEBUG_IMAGE=1), the only
 * image with a log on J1. The production image (the default, what ships)
 * prints nothing there.
 */
export const HIL_DEBUG_IMAGE = process.env.E2E_HIL_DEBUG_IMAGE === '1';

/** Why a check that reads the J1 debug log cannot run on the production image. */
export const NEEDS_DEBUG_IMAGE =
  'needs the debug log on J1, which only the debug build (pio env MaD_debug) writes: flash one ' +
  '(.hil/build-bench-fw.sh --debug) and run with E2E_HIL_DEBUG_IMAGE=1';

/** Host time a J1 reset is given to boot the production image off flash (it answers about 1.3 s after the reset). */
export const J1_BOOT_MS = 2500;

/**
 * Throw when J1 carried the debug build's boot line while the harness takes
 * the bench for the production image: the scenario would judge the wrong image.
 */
export function assertNoDebugLog(text, where) {
  if (!HIL_DEBUG_IMAGE && BOOT_LINE.test(text)) {
    throw new Error(
      `HARNESS: ${where}: J1 printed '${BOOT_LINE.exec(text)[0]}', so the bench runs the debug build; ` +
        'flash the production build (.hil/build-bench-fw.sh) or run with E2E_HIL_DEBUG_IMAGE=1',
    );
  }
}

/**
 * Put a marker sample profile in the machine's RAM (WRITE 5, read back with
 * READ 4). Sample limits act only while a test runs, and a test writes its
 * own profile first, so the marker changes nothing a scenario sees. Returns
 * the marker (its sampleWidth), or null with why when the machine would not
 * take it.
 */
export async function armBootMarker(page) {
  const marker = 1000 + Math.floor(Math.random() * 60_000);
  const out = await page.evaluate(
    async ({ session, marker: m }) => {
      const { deviceClient } = await import(session);
      const profile = {
        maxForce: 1_000_000, // mN: 1 kN, beyond anything the bench reads
        maxVelocity: 1000,
        maxDisplacement: 1000,
        sampleWidth: m,
        sampleThickness: m,
        serial: '',
      };
      try {
        const ok = (await deviceClient.writeSampleProfile(profile)).outcome === 'accepted';
        if (!ok) return { ok: false, why: 'WRITE_SAMPLE_PROFILE was refused' };
        const back = await deviceClient.readSampleProfile();
        return back.sampleWidth === m ? { ok: true } : { ok: false, why: `READ 4 gave ${JSON.stringify(back)}` };
      } catch (err) {
        return { ok: false, why: String(err?.message ?? err) };
      }
    },
    { session: SESSION, marker },
  );
  return out.ok ? { marker } : { marker: null, why: out.why };
}

/** READ 4 now, and whether `marker` is gone from it (null: the read failed). */
export async function bootMarkerGone(page, marker) {
  const read = await page.evaluate(async (session) => {
    const { deviceClient } = await import(session);
    try {
      return await deviceClient.readSampleProfile();
    } catch (err) {
      return { error: String(err?.message ?? err) };
    }
  }, SESSION);
  if (read.error) return { gone: null, read };
  return { gone: read.sampleWidth !== marker, read };
}

/**
 * Send the protocol's reboot command (WRITE 10) through the app's device
 * client and nothing else: true once ACKed, false when NACKed (BUSY while a
 * test runs) or unanswered. The app stays connected to a port that goes
 * quiet; reconnect with `awaitBooted(page, { reconnect: true })`.
 */
export async function rebootCmd(page) {
  return page.evaluate(async (session) => {
    const { deviceClient } = await import(session);
    return deviceClient.reboot().then((res) => res.outcome === 'accepted', () => false);
  }, SESSION);
}

/** The app's session state, read from its store. */
export async function sessionState(page) {
  return page.evaluate(async (store) => {
    const { useStore } = await import(store);
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      firmware: s.firmwareVersion ?? null,
      compat: s.firmwareCompat?.kind ?? null,
      deviceProtocol: s.deviceProtocol ?? null,
      state: s.machineState ?? null,
      position: s.latestSample?.['Machine Position (mm)'] ?? null,
      rebootNeeded: s.rebootNeeded,
    };
  }, STORE);
}

/**
 * Close and reopen the app's session on the port it holds (the control
 * port), through the store as Disconnect and Connect do. Flushes the host's
 * parser (BUG-14) and makes the app read device_info and the configuration
 * afresh.
 */
export async function reopenSession(page) {
  const ok = await page.evaluate(async ({ store, session, usb }) => {
    const { useStore } = await import(store);
    const { deviceClient } = await import(session);
    // The port it holds; else (a reboot whose reconnect failed) the granted
    // control port, by its USB ids, never J1.
    let port = deviceClient.heldPort();
    if (!port) {
      const ports = await deviceClient.getPorts();
      port = ports.find((p) => {
        const i = p.getInfo();
        return i.usbVendorId === usb[0] && i.usbProductId === usb[1];
      }) ?? null;
    }
    if (!port) return 'no control port granted';
    if (useStore.getState().connection !== 'disconnected') await useStore.getState().disconnect();
    await new Promise((r) => setTimeout(r, 300));
    await useStore.getState().connect({ port, baud: 2_000_000 });
    return useStore.getState().connection === 'connected' ? '' : `connection ${useStore.getState().connection}`;
  }, { store: STORE, session: SESSION, usb: PORT_USB.split(':').map((h) => Number.parseInt(h, 16)) });
  if (ok) throw new Error(`reopenSession: the app did not reconnect to the control port (${ok})`);
}

/**
 * Wait until a machine that has just restarted is fully back: connected,
 * sending samples, the opening handshake done (firmware version, protocol
 * verdict) and its state known. With `marker` (from `armBootMarker`), also
 * prove it restarted: READ 4 no longer returns the marker; throws
 * 'no reboot seen' when it does. `reconnect: true` first reopens the session
 * (after `rebootCmd` or `j1Reset`, which leave the app on a quiet port).
 * Returns what the machine looks like then.
 */
export async function awaitBooted(page, { marker = null, reconnect = false, timeoutMs = DEVICE_WAIT_MS } = {}) {
  const clock = await pageClock(page);
  if (reconnect) await reopenSession(page);
  await page.locator('.dot.connected').waitFor({ timeout: timeoutMs });
  await awaitResponding(page, { timeoutMs });
  // A reconnect that raced the boot can leave the handshake unanswered:
  // reopen once more before calling it.
  let s = await sessionState(page);
  if (s.compat !== 'ok') {
    await reopenSession(page);
    await awaitResponding(page, { timeoutMs });
    s = await sessionState(page);
  }
  while (!s.state && (await clock.elapsed()) < timeoutMs) {
    await waitPageTime(page, 100);
    s = await sessionState(page);
  }
  if (!s.state) throw new Error('awaitBooted: the machine never reported its state');
  let fingerprint = null;
  if (marker !== null) {
    fingerprint = await bootMarkerGone(page, marker);
    if (fingerprint.gone === null) {
      throw new Error(`awaitBooted: READ 4 failed, so the reboot is unproven (${JSON.stringify(fingerprint.read)})`);
    }
    if (!fingerprint.gone) {
      throw new Error(`awaitBooted: no reboot seen: the machine still holds the marker sample profile ${marker}`);
    }
  }
  return { ...s, fingerprint, ms: await clock.elapsed() };
}

/**
 * Reset the P2 through the programming port (J1): open its bridge, which
 * pulses DTR, and hold it while the machine boots: on the debug image until
 * its log's boot line (at most `captureMs`), on the production image for
 * `J1_BOOT_MS`. `pulse: true` also drives DTR false then true 20 ms apart
 * after the open, for a board the open alone did not reset. The app's own
 * session on the control port stays open across this; follow with
 * `awaitBooted(page, { reconnect: true })`, whose boot marker is what proves
 * the reset.
 *
 * Only under the bench lock (a scenario run), and never while anything else
 * holds the programming bridge: its connections queue behind each other.
 * Returns `{ bootLine, version, said, text, ms }`; `bootLine` is null on the
 * production image, and on the debug image when nothing booted within
 * `captureMs`. `said` describes the reset for a scenario's notes.
 */
export async function j1Reset({ captureMs = 5000, pulse = false } = {}) {
  const url = new URL(PROG_BRIDGE_URL);
  url.searchParams.set('baud', String(J1_LOG_BAUD));
  const ws = new WebSocket(url.href);
  const chunks = [];
  const pending = [];
  const t0 = Date.now();
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      chunks.push(Buffer.from(data));
      return;
    }
    const msg = JSON.parse(data.toString());
    if (msg.ack) pending.shift()?.();
  });
  const signals = (s) =>
    new Promise((resolve) => {
      pending.push(resolve);
      ws.send(JSON.stringify({ signals: s }));
      setTimeout(resolve, 1000);
    });
  if (pulse) {
    await signals({ dataTerminalReady: false });
    await hostSleep(20);
    await signals({ dataTerminalReady: true });
  }
  const text = () => Buffer.concat(chunks).toString('latin1');
  let seenAt = null;
  const holdMs = HIL_DEBUG_IMAGE ? captureMs : Math.min(captureMs, J1_BOOT_MS);
  while (Date.now() - t0 < holdMs) {
    if (seenAt === null && BOOT_LINE.test(text())) seenAt = Date.now();
    // A little past the boot line, for the lines after it.
    if (seenAt !== null && Date.now() - seenAt > 300) break;
    await hostSleep(50);
  }
  ws.close();
  await new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) resolve();
    else ws.once('close', resolve);
    setTimeout(resolve, 2000);
  });
  const all = text();
  assertNoDebugLog(all, 'j1Reset');
  const m = BOOT_LINE.exec(all);
  return {
    bootLine: m ? m[0] : null,
    version: m ? m[1] : null,
    said: m ? `J1: ${m[0]}` : HIL_DEBUG_IMAGE ? 'J1: no boot line' : 'J1 reset',
    text: all.replace(/[^\x20-\x7e\n]/g, '.').slice(0, 4000),
    ms: Date.now() - t0,
  };
}

/** Press STOP (the status bar's), and wait for the machine to report no test. */
async function stopTest(page) {
  await page.evaluate(async (store) => {
    const { useStore } = await import(store);
    await useStore.getState().emergencyStop();
  }, STORE);
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < DEVICE_WAIT_MS) {
    const s = await sessionState(page);
    if (s.state && !s.state.testRunning) return;
    await waitPageTime(page, 200);
  }
}

/**
 * Reboot the machine the page is connected to and prove it restarted (the
 * boot marker, `awaitBooted`). `via`:
 *
 *   'app'      (default) the app's own reboot, `useStore.rebootMachine()`:
 *              the reboot command, then its disconnect, 2 s, reconnect;
 *   'prompt'   press the Reboot needed prompt's 'Reboot now' (opening the
 *              prompt first when nothing had asked for a reboot);
 *   'command'  the reboot command alone (`rebootCmd`), then a reconnect;
 *   'j1'       a programming-port DTR reset (`j1Reset`), then a reconnect.
 *
 * A reboot NACKed BUSY (a test running) gets STOP and one more try; one that
 * goes unanswered (BUG-1's hung protocol cog) falls back to `j1Reset`
 * unless `j1Fallback: false`. Returns `{ via, used, marker, ...awaitBooted }`,
 * `used` naming what actually rebooted it.
 */
export async function reboot(page, { via = 'app', fingerprint = true, j1Fallback = true } = {}) {
  const arm = fingerprint ? await armBootMarker(page) : { marker: null };
  const marker = arm.marker;
  const notes = arm.why ? [`no boot marker (${arm.why})`] : [];
  const attempt = async () => {
    if (via === 'prompt') {
      await page.evaluate(async (store) => {
        const { useStore } = await import(store);
        useStore.setState({ rebootNeeded: true });
      }, STORE);
      // The prompt is rendered by the app shell; say what the app was doing
      // when it does not open, rather than a bare locator timeout.
      const opened = await page
        .getByTestId('reboot-now')
        .waitFor({ timeout: 5000 })
        .then(() => true, () => false);
      if (!opened) {
        const s = await sessionState(page).catch((err) => ({ error: err.message }));
        throw new Error(
          "reboot via prompt: the Reboot needed prompt did not open within 5 s of rebootNeeded=true " +
            `(route ${new URL(page.url()).hash || '/'}, connection ${s.connection}, responding ${s.responding}, ` +
            `rebootNeeded ${s.rebootNeeded}${s.error ? `, state unreadable: ${s.error}` : ''})`,
        );
      }
      await press(page.getByTestId('reboot-now'));
      // The prompt closes on a reboot that reconnected; it stays, saying so,
      // on one that did not ('reboot-failed'), or with Reboot now enabled
      // again when the machine refused it.
      const clock = await pageClock(page);
      while ((await clock.elapsed()) < DEVICE_WAIT_MS + 5000) {
        if ((await page.getByTestId('reboot-now').count()) === 0) break;
        if (await page.getByTestId('reboot-failed').count()) break;
        // The prompt can close between the count and this read; a bare
        // isEnabled() would then wait its 30 s default for a gone element.
        if (await page.getByTestId('reboot-now').isEnabled({ timeout: 200 }).catch(() => false)) break;
        await waitPageTime(page, 100);
      }
      const prompt = (await page.getByTestId('reboot-now').count()) > 0;
      if (prompt) {
        await page.evaluate(async (store) => {
          const { useStore } = await import(store);
          useStore.getState().dismissReboot();
        }, STORE);
      }
      return { ok: !prompt && (await sessionState(page)).connection === 'connected', reconnect: false };
    }
    if (via === 'command') return { ok: await rebootCmd(page), reconnect: true };
    if (via === 'j1') {
      notes.push((await j1Reset()).said);
      return { ok: true, reconnect: true };
    }
    // rebootMachine() says how the reboot ended: 'restarted' | 'refused' |
    // 'unanswered' | 'reconnect-failed' | 'no-connection'.
    const outcome = await page.evaluate(async (store) => {
      const { useStore } = await import(store);
      return useStore.getState().rebootMachine();
    }, STORE);
    if (outcome !== 'restarted') notes.push(`rebootMachine: ${outcome}`);
    return { ok: outcome === 'restarted', reconnect: false };
  };
  let used = via;
  let r = await attempt();
  if (!r.ok) {
    const s = await sessionState(page);
    if (s.state?.testRunning) {
      notes.push('refused while a test ran: pressed STOP and asked again');
      await stopTest(page);
      r = await attempt();
    } else if (s.connection === 'connected') {
      // The machine refuses a reboot within a second of the last program-upload
      // frame (app_messageSlave UPLOAD_IDLE_MS), as after a start the app gave
      // up on part-way through its upload.
      notes.push('refused just after an upload: asked again once the upload had been idle 1 s');
      await waitPageTime(page, UPLOAD_IDLE_MS + 200);
      r = await attempt();
    }
  }
  if (!r.ok && (await sessionState(page)).connection !== 'connected') {
    // ACKed, but the app's reconnect after it failed (the boot outlasted the
    // app's 2 s wait): reconnect and look.
    notes.push(`reboot via ${via}: the app's reconnect failed; reconnected`);
    r = { ok: true, reconnect: true };
  }
  if (!r.ok) {
    if (!j1Fallback) throw new Error(`reboot via ${via}: the machine did not take it (${notes.join('; ')})`);
    notes.push(`reboot via ${via} not taken: J1 reset instead`);
    notes.push((await j1Reset()).said);
    used = 'j1';
    r = { ok: true, reconnect: true };
  }
  const booted = await awaitBooted(page, { marker, reconnect: r.reconnect });
  return { via, used, marker, notes, ...booted };
}

/**
 * After a failed scenario: put the machine back to a known, idle, booted
 * state. Connect a fresh page (J1-reset first when the control port does not
 * answer), STOP any test, and reboot it with the fingerprint. Best effort by
 * construction: returns what it did, never throws.
 */
export async function hilRecover() {
  const did = [];
  let browser;
  try {
    let session = await newSilPage();
    browser = session.browser;
    try {
      await connectToSil(session.page);
    } catch (err) {
      did.push(`connect failed (${err.message}): J1 reset`);
      await browser.close().catch(() => {});
      did.push((await j1Reset()).said);
      session = await newSilPage();
      browser = session.browser;
      await connectToSil(session.page);
    }
    const { page } = session;
    await page.goto(`${APP_URL}#/control`);
    if (did.length === 0) {
      const out = await reboot(page);
      did.push(`rebooted (${out.used}${out.notes.length ? `; ${out.notes.join('; ')}` : ''})`);
    } else {
      // Just J1-reset: booted, and the fresh connect read it afresh.
      await awaitBooted(page);
    }
  } catch (err) {
    did.push(`recovery failed: ${err.message}`);
  } finally {
    await browser?.close().catch(() => {});
  }
  return did.join('; ');
}

/**
 * After a scenario that passed: leave the machine safe for the next one
 * without a reboot. Connect a fresh page on the control port, STOP a test
 * that is still running, and turn motion off. Best effort: returns what it
 * found, never throws. (A scenario that failed gets `hilRecover`.)
 */
export async function hilSettle() {
  let browser;
  try {
    const session = await newSilPage();
    browser = session.browser;
    const { page } = session;
    await connectToSil(page);
    const clock = await pageClock(page);
    let s = await sessionState(page);
    while (!s.state && (await clock.elapsed()) < DEVICE_WAIT_MS) {
      await waitPageTime(page, 100);
      s = await sessionState(page);
    }
    if (!s.state) return 'the machine never reported its state';
    const found = [];
    if (s.state.testRunning) {
      found.push('a test still running: STOP');
      await stopTest(page);
    }
    if (s.state.motionEnabled) {
      found.push('motion left on: turned off');
      await page.evaluate(async (store) => {
        const { useStore } = await import(store);
        await useStore.getState().setMotionEnabled(false);
      }, STORE);
    }
    return found.join('; ');
  } catch (err) {
    return `could not settle the machine: ${err.message}`;
  } finally {
    await browser?.close().catch(() => {});
  }
}
