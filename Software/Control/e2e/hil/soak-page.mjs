/**
 * HIL-SOAK's in-page instruments: a monitor that watches one page for the
 * whole of a scenario, and a tap on the page's socket to the bridge that can
 * lose one chosen request.
 *
 * The monitor (`startMonitor`, read back with `readMonitor`) records, on the
 * page's own clock (wall ms, `performance.timeOrigin + performance.now()`):
 *
 *   - every live sample's arrival, from `__madLive` (the app stamps each
 *     sample as it lands, src/store/liveBuffer.ts), so a gap between two
 *     samples is measured to the app's own timestamps, not to this poll;
 *   - every machine state frame the store takes (useStore machineState,
 *     one per READ_STATE answer), with its fault;
 *   - the Control Fault badge, every 100 ms, whenever Control is on screen;
 *   - every notification the store raises and when it leaves the store, and
 *     every toast element the DOM shows and when it goes, by notification id
 *     (Toast.tsx's `toast-message-<id>`), so a toast's life on screen can be
 *     timed;
 *   - the app log entries a verdict reads (timeouts, failed writes, test
 *     starts, downloads, jog and motion outcomes, state transitions), taken
 *     as they are appended (diagnostics/log.ts `subscribeLog`), so the 5000
 *     entry ring wrapping during a long download loses none of them;
 *   - any text from the firmware's debug-only diagnostics (stack reports,
 *     scheduling overruns, canary errors) seen in a notification or a log
 *     entry;
 *   - the largest |commanded - position| of the live stream.
 *
 * The tap (`installSoakTap`, an init script) wraps the WebSocket the bridge's
 * fake serial opens (fixtures.mjs `installFakeSerial`). Armed with
 * `{ type, cmd }` it drops the next request frame of that type (0 read,
 * 1 write: the frame's second byte, src/device/commandNames.ts `requestOf`)
 * and command (its third byte) before it reaches the bridge, and acks it
 * locally, as a port that swallowed it would: the request is lost on the
 * way out, so its answer never comes and no half frame reaches the parser.
 */
/* global window, document, performance, setTimeout, clearTimeout, setInterval, clearInterval, MessageEvent, URL, Element, MutationObserver */

/** Init script: the WebSocket tap (see the file header). */
export function installSoakTap(bridgeUrl) {
  const Native = window.WebSocket;
  const bridgeHost = new URL(bridgeUrl).host;
  const tap = { drop: null, dropped: [], txFrames: 0, onDrop: null, heads: [] };
  window.__soakTap = tap;
  const toBridge = (url) => {
    try {
      return new URL(String(url)).host === bridgeHost;
    } catch {
      return false;
    }
  };
  class SoakWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      if (!toBridge(url)) return;
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (handler) handler.call(this, e);
      });
      const send = Native.prototype.send;
      this.send = (data) => {
        if (typeof data !== 'string') {
          const u8 =
            data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          tap.txFrames += 1;
          if (tap.heads.length < 12) tap.heads.push(Array.from(u8.slice(0, 6)));
          const d = tap.drop;
          if (d && d.left > 0 && u8.length >= 3 && u8[1] === d.type && u8[2] === d.cmd) {
            d.left -= 1;
            const rec = {
              at: performance.timeOrigin + performance.now(),
              type: u8[1],
              cmd: u8[2],
              len: u8.length,
              head: Array.from(u8.slice(0, 8)),
            };
            tap.dropped.push(rec);
            // The bridge acks each binary frame once its port drained it; this
            // one never reaches the bridge, so ack it here.
            setTimeout(() => {
              if (handler) handler.call(this, new MessageEvent('message', { data: '{"ack":true}' }));
            }, 0);
            if (typeof tap.onDrop === 'function') {
              const fn = tap.onDrop;
              tap.onDrop = null;
              setTimeout(() => fn(rec), 0);
            }
            return undefined;
          }
        }
        return send.call(this, data);
      };
    }
  }
  window.WebSocket = SoakWebSocket;
}

/**
 * Text of the firmware's debug-only log (J1's DEBUG_* lines, IO_Debug.h:
 * stack reports, scheduling overruns, watchdog, CONTROL traces, the boot
 * line, file:line asserts) that must never reach MaD Control.
 */
export const DEBUG_TEXT =
  /\[stack\]|Scheduling overrun|Stack (?:over|under)flow|Watchdog channel \d+|CONTROL: (?:motion|fault)|Starting MaD Board|\.c:\d+: /;

/** Start (or restart) the page's monitor (see the file header). */
export function startMonitor(page, label) {
  return page.evaluate(async ({ label, debugSource }) => {
    const { useStore } = await import('/src/store/useStore.ts');
    const { subscribeLog } = await import('/src/diagnostics/log.ts');
    const { liveClockSeconds } = await import('/src/store/liveBuffer.ts');
    const now = () => performance.timeOrigin + performance.now();
    window.__soak?.stop?.();
    const DEBUG_ONLY = new RegExp(debugSource);
    const M = {
      label,
      startedAt: now(),
      samples: { n: 0, lastAt: null, maxGap: 0, maxGapEnd: null, gaps: [], resets: 0, over100: 0, over250: 0, over500: 0 },
      frames: { n: 0, nulls: 0, faults: {}, nonNone: [], firstNoneAt: null, last: null, log: [] },
      badge: { n: 0, texts: {}, nonNone: [] },
      notes: [],
      dom: {},
      logs: [],
      debugOnly: [],
      fe: { max: 0, at: null },
      motion: { vmax: 0, reversals: 0, sign: 0, ring: [] },
      marks: [],
    };
    window.__soak = M;

    // Notifications already in the store belong to before this monitor.
    const known = new Set(useStore.getState().notifications.map((n) => n.id));

    let lastT = null;
    const tick = () => {
      const live = globalThis.__madLive?.latest?.();
      if (!live) return;
      if (lastT === null || live.t < lastT) {
        if (lastT !== null) M.samples.resets += 1;
        lastT = live.t;
        M.samples.lastAt = now();
        return;
      }
      if (live.t > lastT) {
        // Wall ms of the live clock's zero: both reads are this instant.
        const zero = now() - liveClockSeconds() * 1000;
        const start = zero + lastT * 1000;
        const end = zero + live.t * 1000;
        const gap = end - start;
        M.samples.n += 1;
        if (gap > M.samples.maxGap) {
          M.samples.maxGap = gap;
          M.samples.maxGapEnd = end;
        }
        if (gap > 100) M.samples.over100 += 1;
        if (gap > 250) M.samples.over250 += 1;
        if (gap > 500) M.samples.over500 += 1;
        if (gap > 150 && M.samples.gaps.length < 3000) M.samples.gaps.push({ start, end, ms: gap });
        lastT = live.t;
        M.samples.lastAt = end;
        // Speed over >= 100 ms of arrivals (the live stream carries no device
        // time), and its reversals above 10 mm/s.
        const mo = M.motion;
        mo.ring.push({ t: end, p: live.machinePosition });
        while (mo.ring.length > 2 && end - mo.ring[1].t >= 100) mo.ring.shift();
        const old = mo.ring[0];
        if (end - old.t >= 100 && Number.isFinite(live.machinePosition - old.p)) {
          const v = ((live.machinePosition - old.p) / (end - old.t)) * 1000;
          mo.vmax = Math.max(mo.vmax, Math.abs(v));
          if (Math.abs(v) > 10) {
            const sgn = Math.sign(v);
            if (mo.sign && sgn !== mo.sign) mo.reversals += 1;
            mo.sign = sgn;
          }
        }
      }
      const fe = Math.abs(live.machineCommanded - live.machinePosition);
      if (Number.isFinite(fe) && fe > M.fe.max) {
        M.fe.max = fe;
        M.fe.at = now();
      }
    };
    const timer = setInterval(tick, 5);

    const badgeTimer = setInterval(() => {
      const el = [...document.querySelectorAll('span.badge')].find((e) => (e.textContent ?? '').trim().startsWith('Fault:'));
      if (!el) return;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      M.badge.n += 1;
      M.badge.texts[text] = (M.badge.texts[text] ?? 0) + 1;
      if (text !== 'Fault: NONE' && text !== 'Fault: —' && M.badge.nonNone.length < 500) M.badge.nonNone.push({ at: now(), text });
    }, 100);

    const unsubStore = useStore.subscribe((s, p) => {
      if (s.machineState !== p.machineState) {
        const st = s.machineState;
        if (!st) {
          M.frames.nulls += 1;
        } else {
          const f = st.faultedReason;
          M.frames.n += 1;
          M.frames.faults[f] = (M.frames.faults[f] ?? 0) + 1;
          if (M.frames.log.length < 4000) M.frames.log.push({ at: now(), f, running: st.testRunning, motion: st.motionEnabled });
          if (f === 0 && M.frames.firstNoneAt === null) M.frames.firstNoneAt = now();
          if (f !== 0 && M.frames.nonNone.length < 500) {
            M.frames.nonNone.push({
              at: now(),
              f,
              motion: st.motionEnabled,
              running: st.testRunning,
              boot: M.frames.firstNoneAt === null,
            });
          }
          M.frames.last = { f, motion: st.motionEnabled, restricted: st.restrictedReason, running: st.testRunning };
        }
      }
      if (s.notifications !== p.notifications) {
        const before = new Set(p.notifications.map((n) => n.id));
        const after = new Set(s.notifications.map((n) => n.id));
        for (const n of s.notifications) {
          if (before.has(n.id) || known.has(n.id)) continue;
          known.add(n.id);
          M.notes.push({ id: n.id, Type: n.Type, Message: n.Message, at: now(), removedAt: null });
          if (DEBUG_ONLY.test(n.Message)) M.debugOnly.push({ at: now(), where: 'notification', text: n.Message });
        }
        for (const n of p.notifications) {
          if (after.has(n.id)) continue;
          const r = M.notes.find((x) => x.id === n.id);
          if (r && r.removedAt === null) r.removedAt = now();
        }
      }
    });

    const KEEP = new Set([
      'timeout', 'tx-failed', 'test-started', 'test-failed', 'test-uploaded', 'download-start', 'download-done',
      'download-failed', 'nack', 'error', 'upload-retry', 'upload-failed', 'jog', 'jog-rejected', 'jog-failed',
      'motion-enable', 'motion-enable-rejected', 'motion-enable-failed', 'machine-state', 'disconnected',
      'connected', 'toast', 'device-error', 'estop', 'estop-result',
    ]);
    const unsubLog = subscribeLog((e) => {
      if (M.logs.length < 6000 && (KEEP.has(e.tag) || e.level === 'error')) {
        M.logs.push({ t: e.t, level: e.level, cat: e.cat, tag: e.tag, msg: e.msg ?? null, data: e.data ?? null });
      }
      const text = `${e.msg ?? ''} ${e.data ? JSON.stringify(e.data) : ''}`;
      if (DEBUG_ONLY.test(text) && M.debugOnly.length < 100) M.debugOnly.push({ at: e.t, where: `log ${e.cat}/${e.tag}`, text });
    });

    const idOf = (el) => {
      const span = el.querySelector?.('span[id^="toast-message-"]');
      return span ? Number(span.id.slice('toast-message-'.length)) : null;
    };
    const seen = (node, added) => {
      if (!(node instanceof Element)) return;
      const toasts = node.matches('.toast') ? [node] : [...node.querySelectorAll('.toast')];
      for (const t of toasts) {
        const id = idOf(t);
        if (id === null) continue;
        M.dom[id] ??= { cls: t.className, text: (t.textContent ?? '').trim(), shown: [] };
        const r = M.dom[id];
        if (added) {
          r.cls = t.className;
          r.shown.push({ added: now(), removed: null });
        } else {
          const open = r.shown.find((x) => x.removed === null);
          if (open) open.removed = now();
        }
      }
    };
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) seen(n, true);
        for (const n of m.removedNodes) seen(n, false);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    M.stop = () => {
      clearInterval(timer);
      clearInterval(badgeTimer);
      unsubStore();
      unsubLog();
      mo.disconnect();
    };
    return M.startedAt;
  }, { label, debugSource: DEBUG_TEXT.source });
}

/** Note a moment on the monitor's clock (an exclusion window's ends, a run's click). Returns the wall ms. */
export function markMonitor(page, what, extra = {}) {
  return page.evaluate(
    ({ what, extra }) => {
      const at = performance.timeOrigin + performance.now();
      window.__soak?.marks.push({ at, what, ...extra });
      return at;
    },
    { what, extra },
  );
}

/** Wall ms on the page's clock. */
export const pageWall = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/** Everything the monitor holds, plus the app's own timeout counters, as plain data. */
export function readMonitor(page) {
  return page.evaluate(async () => {
    const M = window.__soak;
    if (!M) return null;
    const at = performance.timeOrigin + performance.now();
    let diagnostics = null;
    try {
      const { deviceClient } = await import('/src/device/session.ts');
      diagnostics = await deviceClient.getDiagnostics();
    } catch (err) {
      diagnostics = { error: String(err) };
    }
    const counters = globalThis.__madLog?.snapshot()?.counters ?? {};
    const { stop, ...data } = M;
    void stop;
    return JSON.parse(
      JSON.stringify({
        ...data,
        readAt: at,
        openGapMs: M.samples.lastAt === null ? null : at - M.samples.lastAt,
        diagnostics,
        logCounters: Object.fromEntries(Object.entries(counters).filter(([k]) => /timeout|nack|tx-failed|error/.test(k))),
        tap: window.__soakTap ? { dropped: window.__soakTap.dropped, txFrames: window.__soakTap.txFrames, heads: window.__soakTap.heads } : null,
      }),
    );
  });
}

/** Stop the monitor (it is read first). */
export function stopMonitor(page) {
  return page.evaluate(() => window.__soak?.stop?.()).catch(() => {});
}

/**
 * Lose the next request frame of `type` (0 read, 1 write) and command `cmd`,
 * and run `then` in the page the moment it is dropped: 'jog-up' clicks
 * "+ Jog up", 'enable' clicks "Enable motion", null does nothing. Resolves
 * with the drop's record and when the click happened, or null when no such
 * frame went out within `timeoutMs`.
 */
export function loseNext(page, { type, cmd, then = null, timeoutMs = 3000 }) {
  return page.evaluate(
    ({ type, cmd, then, timeoutMs }) =>
      new Promise((resolve) => {
        const tap = window.__soakTap;
        if (!tap) {
          resolve({ error: 'no tap installed' });
          return;
        }
        const label = then === 'jog-up' ? '+ Jog up' : then === 'enable' ? 'Enable motion' : null;
        const timer = setTimeout(() => {
          tap.drop = null;
          tap.onDrop = null;
          resolve(null);
        }, timeoutMs);
        tap.onDrop = (rec) => {
          clearTimeout(timer);
          let clickAt = null;
          let clicked = null;
          if (label) {
            const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === label);
            if (btn && !btn.disabled) {
              clickAt = performance.timeOrigin + performance.now();
              btn.click();
              clicked = label;
            }
          }
          resolve({ rec, clickAt, clicked });
        };
        tap.drop = { type, cmd, left: 1 };
      }),
    { type, cmd, then, timeoutMs },
  );
}

/** Restart the following-error and live-speed peaks; returns what they held. */
export function resetMotionPeaks(page) {
  return page.evaluate(() => {
    const M = window.__soak;
    if (!M) return null;
    const was = { fe: M.fe.max, vmax: M.motion.vmax, reversals: M.motion.reversals };
    M.fe = { max: 0, at: null };
    M.motion = { vmax: 0, reversals: 0, sign: 0, ring: [] };
    return was;
  });
}

/**
 * The first notification raised after `since` (wall ms) whose message matches
 * `source` (a RegExp source), waiting up to `timeoutMs`; null when none came.
 */
export function awaitNote(page, since, source, timeoutMs) {
  return page.evaluate(
    async ({ since, source, timeoutMs }) => {
      const re = new RegExp(source);
      const now = () => performance.timeOrigin + performance.now();
      const end = now() + timeoutMs;
      for (;;) {
        const n = window.__soak?.notes.find((x) => x.at > since && re.test(x.Message));
        if (n) return n;
        if (now() > end) return null;
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    { since, source, timeoutMs },
  );
}

/** App log entries the monitor kept with tag `tag` (and `cat`), at or after `since`. */
export function loggedSince(page, since, tag, cat = null) {
  return page.evaluate(
    ({ since, tag, cat }) =>
      (window.__soak?.logs ?? []).filter((e) => e.t >= since && e.tag === tag && (cat === null || e.cat === cat)),
    { since, tag, cat },
  );
}
