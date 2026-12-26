/* global window, document, location, performance, setTimeout, clearTimeout, sessionStorage, MutationObserver, CanvasRenderingContext2D, navigator, URL */
/**
 * In-page probes and data-folder helpers for HIL-GAPS-DATA (e2e/hil/gaps-data.mjs).
 *
 * The three `install*` functions are init scripts (page.addInitScript): they
 * are serialised into the page, so they must not reference anything outside
 * their own body.
 */
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, BRIDGE_URL, press, connectToSil, waitPageTime } from '../fixtures.mjs';

/**
 * Init script: record what the screens showed, as it happened, with the
 * page's clock (ms). A MutationObserver sees every committed DOM state, so a
 * state that lasts one render (the Write button's 'Writing…') is not missed
 * the way a poll would miss it.
 *
 *   __w.cfg    Settings → Machine configuration: the disconnected text,
 *              'Reading configuration…', the Name input, 'Writing…', the
 *              message beside the buttons; one entry per change.
 *   __w.cal    Settings → Motor calibration: the Run button's text on each
 *              change, with the machine position (__madLive) at that moment.
 *   __w.dl     Test runs → History: the download-progress panel's label and
 *              bar on each change, and when it went.
 *   __w.drawn  every string drawn on a canvas (the run viewer's limit lines).
 */
export function installWatchers() {
  const w = { cfg: [], cal: [], dl: [], drawn: [] };
  window.__w = w;
  const now = () => Math.round(performance.now());
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patchedFillText(text, ...rest) {
    if (typeof text === 'string' && window.__w.drawn.length < 2000 && !window.__w.drawn.includes(text)) {
      window.__w.drawn.push(text);
    }
    return fillText.call(this, text, ...rest);
  };
  let cfgSig = '';
  let calText = '';
  let dlSig = '';
  const scan = () => {
    const hash = location.hash;
    if (hash.startsWith('#/settings')) {
      const panel = [...document.querySelectorAll('.panel')].find(
        (p) => p.querySelector('h2')?.textContent === 'Machine configuration',
      );
      if (panel) {
        const text = panel.textContent ?? '';
        const name = [...panel.querySelectorAll('label.field')].some(
          (l) => (l.firstChild?.textContent ?? '').trim() === 'Name' && l.querySelector('input'),
        );
        const buttons = [...panel.querySelectorAll('button')].map((b) => b.textContent);
        const msg = panel.querySelector('.row > span.muted')?.textContent ?? '';
        const state = {
          connect: text.includes('Connect a device to read its configuration.'),
          reading: text.includes('Reading configuration…'),
          name,
          writing: buttons.includes('Writing…'),
          msg,
        };
        const sig = JSON.stringify(state);
        if (sig !== cfgSig) {
          cfgSig = sig;
          window.__w.cfg.push({ t: now(), ...state });
        }
      }
      const cal = [...document.querySelectorAll('button')].find((b) =>
        /^(Run calibration|Starting…|Drive and encoder: |Tracking: )/.test(b.textContent ?? ''),
      );
      const ct = cal?.textContent ?? '';
      if (ct && ct !== calText) {
        calText = ct;
        const s = globalThis.__madLive?.latest?.();
        window.__w.cal.push({ t: now(), text: ct, pos: s ? s.machinePosition : null });
      }
    }
    if (hash.startsWith('#/runs')) {
      const dl = document.querySelector('[data-testid="download-progress"]');
      const state = dl
        ? { label: dl.querySelector('.label')?.textContent ?? '', bar: Boolean(dl.querySelector('.progress-bar')) }
        : { gone: true };
      const sig = JSON.stringify(state);
      if (sig !== dlSig) {
        dlSig = sig;
        window.__w.dl.push({ t: now(), ...state });
      }
    }
  };
  new MutationObserver(scan).observe(document, { childList: true, subtree: true, characterData: true });
}

/**
 * Init script: the bridge's socket, with the device→host frames parsed as
 * they pass (Firmware/MaDCore/src/Generated/protoemb_runtime.c, sendFrame:
 * 55 00|01 cmd for a NACK|ACK, 55 02|03 cmd lenLo lenHi payload crc8 for
 * DATA|NOTIFICATION). Unarmed, every byte is handed on the moment it arrives,
 * unchanged. `__ackHold.arm(cmd)` holds back the next ACK of `cmd` (whole
 * frames only, from then on) until the next NOTIFICATION frame has been
 * handed on, then hands the ACK on after it, and disarms: the app sees the
 * notification between its request and the reply. A held ACK goes on after
 * 1.5 s without a notification, so nothing is lost.
 *
 * `{ port }` names the bridge's port; every other socket (Vite's) is left alone.
 */
export function installAckHold({ port }) {
  const Native = window.WebSocket;
  const onmessageDesc = Object.getOwnPropertyDescriptor(Native.prototype, 'onmessage');
  const st = { armed: false, ackCommand: null, events: [], frames: 0, crcFail: 0, junk: 0, sockets: 0 };
  const stamp = () => Math.round(performance.now() * 10) / 10;
  st.arm = (cmd) => {
    st.ackCommand = cmd;
    st.armed = true;
    st.events.push({ t: stamp(), what: 'armed', cmd });
  };
  window.__ackHold = st;
  const crc8 = (a, from, len) => {
    let crc = 0;
    for (let i = 0; i < len; i += 1) {
      let b = a[from + i];
      for (let j = 0; j < 8; j += 1) {
        const mix = (crc ^ b) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        b >>= 1;
      }
    }
    return crc;
  };
  class HoldingSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      if (!String(url).includes(`:${port}`)) return;
      st.sockets += 1;
      let app = null;
      let frame = [];
      let headOut = 0; // bytes of `frame` already handed on (raw)
      let held = null;
      let timer = null;
      let out = [];
      const hand = (bytes) => {
        if (bytes.length && app) app.call(this, { data: new Uint8Array(bytes).buffer });
      };
      const reset = () => {
        frame = [];
        headOut = 0;
      };
      const complete = () => {
        const f = frame;
        const wasOut = headOut;
        reset();
        st.frames += 1;
        if (f[1] === 3) st.events.push({ t: stamp(), what: 'notification', held: Boolean(held), raw: wasOut > 0 });
        if (wasOut > 0) return; // already handed on byte by byte
        if (st.armed && !held && f[1] === 1 && f[2] === st.ackCommand) {
          held = f;
          st.events.push({ t: stamp(), what: 'held', cmd: f[2] });
          timer = setTimeout(() => {
            if (!held) return;
            const ack = held;
            held = null;
            st.armed = false;
            st.events.push({ t: stamp(), what: 'released', how: 'timeout' });
            const partial = frame.slice(headOut);
            headOut = frame.length;
            hand([...ack, ...partial]);
          }, 1500);
          return;
        }
        out.push(...f);
        if (f[1] === 3 && held) {
          out.push(...held);
          held = null;
          clearTimeout(timer);
          st.armed = false;
          st.events.push({ t: stamp(), what: 'released', how: 'after-notification' });
        }
      };
      const abandon = () => {
        if (headOut === 0) out.push(...frame);
        reset();
      };
      const push = (b) => {
        if (frame.length === 0) {
          if (b !== 0x55) {
            out.push(b);
            st.junk += 1;
            return;
          }
          frame.push(b);
          if (!st.armed) {
            out.push(b);
            headOut = 1;
          }
          return;
        }
        frame.push(b);
        if (headOut > 0) {
          out.push(b);
          headOut += 1;
        }
        const n = frame.length;
        const type = frame[1];
        if (n === 2 && type > 3) {
          abandon();
          return;
        }
        if (type <= 1) {
          if (n === 3) complete();
          return;
        }
        if (n < 5) return;
        const len = frame[3] | (frame[4] << 8);
        if (len > 4096) {
          abandon();
          return;
        }
        if (n === 6 + len) {
          if (crc8(frame, 5, len) !== frame[5 + len]) {
            st.crcFail += 1;
            abandon();
            return;
          }
          complete();
        }
      };
      const wrapped = (e) => {
        if (typeof e.data === 'string') {
          app?.call(this, e);
          return;
        }
        out = [];
        for (const b of new Uint8Array(e.data)) push(b);
        hand(out);
      };
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        enumerable: true,
        get: () => app,
        set: (fn) => {
          app = fn;
          onmessageDesc.set.call(this, fn ? wrapped : null);
        },
      });
    }
  }
  window.WebSocket = HoldingSocket;
}

/** Init script: count calls of the data-folder picker, across reloads (sessionStorage). */
export function installPickerCounter() {
  const pick = window.showDirectoryPicker;
  if (typeof pick !== 'function') return;
  window.showDirectoryPicker = async (...args) => {
    try {
      sessionStorage.setItem('__picks', String(Number(sessionStorage.getItem('__picks') || 0) + 1));
    } catch {
      /* storage blocked: the count stays as it was */
    }
    return pick.apply(window, args);
  };
}

/** The port the bridge's socket uses (BRIDGE_URL), for installAckHold. */
export function bridgePort() {
  return new URL(BRIDGE_URL).port || '80';
}

// ── Data folder (the OPFS directory the app was handed) ──

/** Write files into the data folder: `{ 'testRuns/X.json': object | string }`. */
export async function writeFolder(page, files) {
  await page.evaluate(
    async ({ dirName, files }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(dirName, { create: true });
      for (const [path, content] of Object.entries(files)) {
        const [sub, name] = path.split('/');
        const d = await dir.getDirectoryHandle(sub, { create: true });
        const fh = await d.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(typeof content === 'string' ? content : JSON.stringify(content));
        await w.close();
      }
    },
    { dirName: OPFS_DIR, files },
  );
}

/** A file of the data folder as text, or null when it is not there. */
export async function readFolder(page, path) {
  return page.evaluate(
    async ({ dirName, path }) => {
      const [sub, name] = path.split('/');
      try {
        const root = await navigator.storage.getDirectory();
        const d = await (await root.getDirectoryHandle(dirName)).getDirectoryHandle(sub);
        return await (await (await d.getFileHandle(name)).getFile()).text();
      } catch (e) {
        if (e && e.name === 'NotFoundError') return null;
        throw e;
      }
    },
    { dirName: OPFS_DIR, path },
  );
}

// ── Screens ──

export const esc = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Settings → the Machine configuration panel. */
export const configPanel = (page) =>
  page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Machine configuration', exact: true }) });

/** The input (or select) of a `label.field` whose text starts with `label`. */
export const fieldIn = (scope, label) =>
  scope.locator('label.field', { hasText: new RegExp(`^\\s*${esc(label)}`) }).locator('input, select').first();

/** Every field of the Machine configuration form: label → value (a select gives { value, text }). */
export async function readConfigForm(page) {
  return page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find(
      (p) => p.querySelector('h2')?.textContent === 'Machine configuration',
    );
    if (!panel) return null;
    const out = {};
    for (const l of panel.querySelectorAll('label.field')) {
      const label = (l.firstChild?.textContent ?? '').trim();
      const input = l.querySelector('input, select');
      if (!input) continue;
      out[label] =
        input.tagName === 'SELECT'
          ? { value: input.value, text: input.selectedOptions[0]?.textContent ?? '' }
          : input.value;
    }
    return out;
  });
}

/**
 * Where the form disagrees with `profile` (display-keyed, as bench-profile.json):
 * strings exactly, numbers to `tol` (relative 1e-6 by default, or per key).
 */
export function formDiff(form, profile, tol = {}) {
  const off = [];
  for (const [key, want] of Object.entries(profile)) {
    if (key === 'Drive Enable Active Low') {
      const got = form?.['Drive enable']?.value;
      if (got !== (want ? 'low' : 'high')) off.push(`Drive enable ${JSON.stringify(got)} (wanted ${want ? 'low' : 'high'})`);
      continue;
    }
    if (key === 'Drive Ready Input') {
      const got = form?.[key]?.value;
      if (got !== String(want)) off.push(`Drive Ready Input ${JSON.stringify(got)} (wanted ${want})`);
      continue;
    }
    const got = form?.[key];
    if (typeof want === 'number') {
      const t = tol[key] ?? Math.max(1e-6, Math.abs(want) * 1e-6);
      if (got === undefined || !(Math.abs(Number(got) - want) <= t)) off.push(`${key} ${JSON.stringify(got)} (wanted ${want})`);
    } else if (got !== want) {
      off.push(`${key} ${JSON.stringify(got)} (wanted ${JSON.stringify(want)})`);
    }
  }
  return off;
}

/** Wait until an input's value has held still for `ticks` polls (a device read repainting the form). */
export async function settledValue(page, loc, { ticks = 3, pollMs = 200, timeoutMs = 10_000 } = {}) {
  let last = null;
  let n = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await loc.inputValue();
    if (v === last) {
      if (++n >= ticks) return v;
    } else {
      n = 0;
    }
    last = v;
    await waitPageTime(page, pollMs);
  }
  return last;
}

/** The app's wall clock (the log's `t`). */
export const wallMs = (page) => page.evaluate(() => Date.now());

/** The highest notification id so far, to tell new notifications from old. */
export const maxNotificationId = (page) =>
  page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore.getState().notifications.reduce((m, n) => Math.max(m, n.id), 0);
  });

/** The notifications newer than `baseId`, as { type, msg }. */
export const notificationsSince = (page, baseId) =>
  page.evaluate(async (base) => {
    const { useStore } = await import('/src/store/useStore.ts');
    return useStore
      .getState()
      .notifications.filter((n) => n.id > base)
      .map((n) => ({ type: n.Type, msg: n.Message }));
  }, baseId);

/** Disconnect and Connect from the Connect screen: on this board the connect resets the P2 (DTR). */
export async function reconnect(page) {
  await page.goto(`${APP_URL}#/connect`);
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
  await connectToSil(page);
}

/**
 * The profile as the machine answers it now: the store's copy is dropped
 * first, so only a fresh device read can fill it (Read from device).
 */
export async function freshDeviceProfile(page) {
  await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    useStore.setState({ config: null });
  });
  await page.goto(`${APP_URL}#/settings`);
  await press(configPanel(page).getByRole('button', { name: 'Read from device' }), { timeout: DEVICE_WAIT_MS });
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    for (let i = 0; i < 100; i += 1) {
      const c = useStore.getState().config;
      if (c) return c;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  });
}

/** STOP through the store, best effort: every exit path runs it. */
export async function safeStop(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const s = useStore.getState();
      if (s.connection === 'connected') await s.emergencyStop();
    });
  } catch {
    /* the page is gone; the next connect resets the board anyway */
  }
}

/** A verdict book for one scenario: exactly one verdict per id, page errors fail the check they happen in. */
export function book(H, scenario, ids, errors) {
  const v = H.verdicts(scenario);
  const given = new Set();
  const mark = (id) => {
    if (!ids.includes(id)) throw new Error(`${scenario} does not cover ${id}`);
    if (given.has(id)) throw new Error(`${scenario} gave ${id} a second verdict`);
    given.add(id);
  };
  return {
    async check(id, fn) {
      mark(id);
      const before = errors ? errors.length : 0;
      return v.check(id, async () => {
        const out = await fn();
        if (errors && errors.length > before) throw new Error(`page errors: ${errors.slice(before).join('; ')}`);
        return out;
      });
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
    given: (id) => given.has(id),
    /** Fail every id not yet given a verdict, settle (throws on a FAIL), then rethrow a crash. */
    finish(crash) {
      for (const id of ids) {
        if (!given.has(id)) {
          given.add(id);
          v.fail(id, `not reached: ${crash ? crash.message : 'the scenario ended before this check'}`);
        }
      }
      try {
        v.settle();
      } catch (failed) {
        if (crash) throw new Error(`${crash.message} | ${failed.message}`);
        throw failed;
      }
      if (crash) throw crash;
    },
  };
}

export const f3 = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));
