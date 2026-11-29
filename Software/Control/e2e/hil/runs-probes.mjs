/* global window, document, location, performance, setTimeout, clearTimeout, MutationObserver, CanvasRenderingContext2D, URL */
/**
 * In-page probes for HIL-GAPS-DATA (e2e/hil/gaps-data.mjs) on main: what the
 * screens showed, as it happened, and the control port's frames held back on
 * purpose. Both are init scripts (page.addInitScript), so they reference
 * nothing outside their own body.
 *
 * They replace gaps-data-probes.mjs's installWatchers and installAckHold:
 * #344 moved the Settings message to `p.save-ok` / `p.run-error` and split
 * motor calibration into 'Run check' and 'Run motion calibration', and
 * protocol 4 made a NACK four bytes ([55 00 cmd reason]).
 */

/**
 * Init script: record, with the page's clock (ms):
 *
 *   __w.cfg    Settings → Machine configuration: the disconnected text,
 *              'Reading configuration…', the Name input, the Write button's
 *              label, the message under the buttons; one entry per change.
 *   __w.cal    Settings → Motor calibration: each button's label on each
 *              change ({ which: 'check' | 'motion', text, pos }).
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
  const calText = { check: '', motion: '' };
  let dlSig = '';
  const panelOf = (title) => [...document.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === title);
  const scan = () => {
    const hash = location.hash;
    if (hash.startsWith('#/settings')) {
      const panel = panelOf('Machine configuration');
      if (panel) {
        const text = panel.textContent ?? '';
        const name = [...panel.querySelectorAll('label.field')].some(
          (l) => (l.firstChild?.textContent ?? '').trim() === 'Name' && l.querySelector('input'),
        );
        const save = panel.querySelector('[data-testid="save-machine-config"]');
        const msgEl = panel.querySelector('p.save-ok, p.run-error');
        const state = {
          connect: text.includes('Connect a device to read its configuration.'),
          reading: text.includes('Reading configuration…'),
          name,
          button: save ? (save.textContent ?? '').trim() : null,
          msg: msgEl ? (msgEl.textContent ?? '').trim() : '',
          msgClass: msgEl ? msgEl.className : '',
        };
        const sig = JSON.stringify(state);
        if (sig !== cfgSig) {
          cfgSig = sig;
          window.__w.cfg.push({ t: now(), ...state });
        }
      }
      const motor = panelOf('Motor calibration');
      if (motor) {
        const [check, motion] = [...motor.querySelectorAll('button.primary')];
        for (const [which, b] of [['check', check], ['motion', motion]]) {
          const t = b ? (b.textContent ?? '').trim() : '';
          if (t && t !== calText[which]) {
            calText[which] = t;
            const s = globalThis.__madLive?.latest?.();
            window.__w.cal.push({ t: now(), which, text: t, disabled: b.disabled, pos: s ? s.machinePosition : null });
          }
        }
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
  new MutationObserver(scan).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
}

/**
 * Init script: the control port's socket, with the device→host frames parsed
 * as they pass (protocol 4: 55 01 cmd for an ACK, 55 00 cmd reason for a
 * NACK, 55 02|03 cmd lenLo lenHi payload crc8 for DATA|NOTIFICATION).
 * Unarmed, every byte is handed on the moment it arrives, unchanged.
 * `__ackHold.arm(cmd)` holds back the next ACK of `cmd` (whole frames only,
 * from then on) until the next NOTIFICATION frame has been handed on, then
 * hands the ACK on after it, and disarms: the app sees the notification
 * between its request and the reply. A held ACK goes on after 1.5 s without
 * a notification, so nothing is lost.
 *
 * `{ port }` names the control bridge's port; every other socket (Vite's, the
 * programming bridge's) is left alone.
 */
export function installAckHold({ port }) {
  const Native = window.WebSocket;
  const onmessageDesc = Object.getOwnPropertyDescriptor(Native.prototype, 'onmessage');
  const st = { armed: false, ackCommand: null, events: [], frames: 0, crcFail: 0, junk: 0, sockets: 0, nacks: 0 };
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
      let mine = false;
      try {
        mine = new URL(String(url)).port === String(port);
      } catch {
        mine = false;
      }
      if (!mine) return;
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
        if (f[1] === 0) st.nacks += 1;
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
        if (type === 1) {
          if (n === 3) complete();
          return;
        }
        if (type === 0) {
          if (n === 4) complete();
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
