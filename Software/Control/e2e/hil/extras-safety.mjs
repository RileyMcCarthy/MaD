/**
 * HIL-EXTRAS-SAFETY: safety behaviours a completeness critic found missing
 * (e2e/hil/behaviours.json, `from: critic`), on the real machine.
 *
 *   HIL-EXTRAS-SAFETY    the app auto-connects behind the data-folder gate,
 *                        which hides STOP (SAFE-28); a compressive reading past
 *                        |Tensile Force Max| (LIMIT-23); a test run while the
 *                        machine force is over Tensile Force Max (LIMIT-22).
 *   HIL-EXTRAS-SAFETY-2  Run test between the start ACK and the first
 *                        'Test: running', and a second start into a running
 *                        test (TEST-28).
 *   HIL-EXTRAS-SAFETY-3  a test start ACKed just before a disable, then the
 *                        next Enable (SAFE-27), with raw frames on the page's
 *                        own socket to the bridge.
 *   HIL-EXTRAS-SAFETY-4  a jog and Disable motion pressed while a 60 s
 *                        recording downloads (SAFE-29).
 *   HIL-EXTRAS-SAFETY-5  Disconnect while a test runs with motion enabled
 *                        (LINK-07).
 *
 * The bench: a bare NEMA17 on a free shaft (1 mm = 1 rev, encoder 2400/mm),
 * no endstops, door, e-stop or specimen. The load cell reads about -1.18 N
 * at rest and no load can be applied, so the force behaviours use the
 * profile: Tensile Force Max is read once, at boot (app_control_init), and
 * the control port has no reset line, so hil-profile.mjs writeProfile writes
 * it, lets the card take it, reboots ('Reboot now', with the boot
 * fingerprint) and reads it back. The profile is put back in a finally on
 * every path.
 *
 * Main (#344): the runner is on Control, History rows on Test runs, and the
 * store decides when a run has finished on any page. A second start into a
 * running test can hang the firmware's protocol cog (BUG-1); the only way
 * back is then a J1 reset (H.reboot falls back to it), so HIL-EXTRAS-SAFETY-2
 * may open the programming port.
 *
 * Every move stays within 15 mm of where its scenario started, at 3 mm/s or
 * less; every scenario turns motion off in a finally.
 */
/* global console, window, document, navigator, performance, localStorage, setTimeout, TextDecoder, FileSystemHandle, URL */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  press,
  enableMotion,
  chooseDataFolder,
  waitPageTime,
  APP_URL,
  BRIDGE_URL,
  OPFS_DIR,
  DEVICE_WAIT_MS,
  awaitResponding,
} from '../fixtures.mjs';
import {
  lin,
  dwell,
  sampleProfile,
  selectProfiles as selectOnControl,
  startRunNow,
  awaitRunnerMessage as awaitRunnerSaid,
  rowStatus,
  rowDownloaded,
  rowOf,
  motionOff,
  gotoControl,
  verdictBook,
  BenchFault,
  BENCH_MOTOR,
  BENCH_MOTOR_FIX,
  stallsSince,
  clearBenchStall,
  zeroAtOrigin,
} from './safety-probe.mjs';
import { tensionPastRest, writeProfile } from '../hil-profile.mjs';

const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
const FORCE_MAX = 'Tensile Force Max (N)';
const RESTRICTION_NAMES = ['NONE', 'SAMPLE_LENGTH', 'SAMPLE_TENSION', 'MACHINE_TENSION', 'UPPER_ENDSTOP', 'LOWER_ENDSTOP', 'DOOR'];
const restrictionName = (n) => RESTRICTION_NAMES[n] ?? String(n);

// ── Small helpers ───────────────────────────────────────────────────────────

const sleep = (page, ms) => waitPageTime(page, ms);
const fmt = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));
const pageNow = (page) => page.evaluate(() => Date.now());
const tagged = (entries, cat, tag) => entries.filter((e) => e.cat === cat && e.tag === tag);

async function logSince(H, page, t) {
  return (await H.appLogEntries(page)).filter((e) => e.t >= t);
}

/** The store's machine state and connection, as the Control badges render them. */
function storeView(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      machineState: s.machineState,
      notifications: s.notifications.map((n) => ({ id: n.id, Type: n.Type, Message: n.Message, t: n.t })),
    };
  });
}

/** Dismiss every toast, so none covers a button the scenario presses next. */
async function clearToasts(page) {
  await page
    .evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      const st = useStore.getState();
      for (const n of st.notifications) st.dismissNotification(n.id);
    })
    .catch(() => {});
}

/** Poll `probe` until it returns something truthy; throw naming `what` after `timeoutMs`. */
async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() - t0 >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await sleep(page, pollMs);
  }
}

/**
 * Sample the live stream (__madLive) and the machine state in the page every
 * `every` ms for up to `ms`, or until window.__traceStop; records every
 * button click on the same clock (Date.now()).
 */
function startTrace(page, { ms, every = 10 }) {
  return page.evaluate(
    async ({ ms, every }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      window.__traceStop = false;
      const t0 = Date.now();
      const clicks = [];
      const onClick = (e) => {
        const b = e.target?.closest?.('button');
        if (b) clicks.push({ t: Date.now(), label: (b.textContent ?? '').trim() });
      };
      document.addEventListener('click', onClick, true);
      const rows = [];
      try {
        while (Date.now() - t0 < ms && !window.__traceStop) {
          const s = globalThis.__madLive?.latest();
          const st = useStore.getState().machineState;
          rows.push({
            t: Date.now(),
            pos: s?.machinePosition ?? null,
            cmd: s?.machineCommanded ?? null,
            force: s?.machineForce ?? null,
            motion: st ? Boolean(st.motionEnabled) : null,
            running: st ? Boolean(st.testRunning) : null,
            restr: st ? st.restrictedReason : null,
            fault: st ? st.faultedReason : null,
          });
          await new Promise((r) => setTimeout(r, every));
        }
      } finally {
        document.removeEventListener('click', onClick, true);
      }
      return { rows, clicks };
    },
    { ms, every },
  );
}
const stopTrace = (page) => page.evaluate(() => { window.__traceStop = true; }).catch(() => {});

/** The live force at rest over `ms`: mean, min, max (N). */
function restForce(page, ms = 2000) {
  return page.evaluate(async (ms) => {
    const seen = [];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const f = globalThis.__madLive?.latest()?.machineForce;
      if (Number.isFinite(f)) seen.push(f);
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!seen.length) return null;
    return { mean: seen.reduce((a, b) => a + b, 0) / seen.length, min: Math.min(...seen), max: Math.max(...seen), n: seen.length };
  }, ms);
}

// ── Runs (the runner is on Control, History rows on Test runs) ──

/** Wait for a runner message other than `before` that matches `re`; returns its text. */
const awaitRunnerMessage = (page, before, re, timeoutMs = 30_000) => awaitRunnerSaid(page, before, re, timeoutMs);

/** The run the store follows: { name, phase, status } (status = the runner's run-status text), or null. */
function storeRun(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const run = useStore.getState().run;
    const status = (document.querySelector('[data-testid="run-status"]')?.textContent ?? '').trim();
    return run ? { name: run.testName, phase: run.phase, status } : null;
  });
}

/**
 * Press Run test on Control (Run anyway if the limit check asks); resolves
 * the runner's answer: { name } when it started, else { text }. The name is
 * the store's, never parsed from the runner: Run test first reserves a name
 * the SD card does not hold, and until the store follows the new run the
 * runner still shows the previous run's text.
 */
/**
 * After a Run press: the run the store follows once it is no longer `prev`,
 * past 'starting' ({ name, phase, status }), or { name: null, why } when the
 * runner says why no run was followed.
 */
async function awaitNewRun(page, prev, { timeoutMs = 30_000, t0 = Date.now() } = {}) {
  const got = await until(page, 'a new run followed, or the runner saying why not', async () => {
    const r = await storeRun(page);
    if (r && r.name !== prev) return { name: r.name };
    const label = ((await page.getByTestId('run-test').textContent()) ?? '').trim();
    if (label !== 'Run test' || Date.now() - t0 < 1000) return null;
    const why = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="run-test"]');
      return [...(b?.parentElement?.querySelectorAll('span.muted:not([data-testid="run-status"])') ?? [])]
        .map((x) => (x.textContent ?? '').trim()).filter(Boolean).join(' | ');
    });
    return why ? { name: null, why } : null;
  }, { timeoutMs, pollMs: 50 });
  if (!got.name) return got;
  return until(page, `run ${got.name} leaving 'starting'`, async () => {
    const x = await storeRun(page);
    return x && x.name === got.name && x.phase !== 'starting' && x.status ? x : null;
  }, { timeoutMs, pollMs: 20 });
}

async function startRun(page, { timeoutMs = 30_000 } = {}) {
  const prev = (await storeRun(page))?.name ?? null;
  const t0 = Date.now();
  const { asked } = await startRunNow(page);
  const r = await awaitNewRun(page, prev, { timeoutMs, t0 });
  if (!r.name) return { name: null, text: r.why, asked };
  return { name: r.phase === 'failed' ? null : r.name, text: r.status, asked };
}

/** On Control, wait for the runner to say run `name` finished (the store decides, on any page). */
async function awaitFinished(page, name, timeoutMs) {
  return awaitRunnerMessage(page, '', new RegExp(`Test ${name} finished\\.`), timeoutMs);
}

/** Press Download data on run `name`'s row (on Test runs) and wait for it to land. */
async function downloadRow(page, name, timeoutMs = 120_000) {
  if (new URL(page.url()).hash !== '#/runs') await page.goto(`${APP_URL}#/runs`);
  const row = rowOf(page, name);
  await press(row.getByRole('button', { name: /Download data/i }));
  await row.locator('.badge.downloaded').waitFor({ timeout: timeoutMs });
}

/** Run `name`'s downloaded CSV from the data folder, kept with the artifacts, summarised. */
async function readRunCsv(page, name, keepAs) {
  const text = await page.evaluate(
    async ({ dir, name }) => {
      try {
        const root = await navigator.storage.getDirectory();
        const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
        return await (await (await runs.getFileHandle(`${name}.csv`)).getFile()).text();
      } catch {
        return null;
      }
    },
    { dir: OPFS_DIR, name },
  );
  if (!text) return null;
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `${keepAs}.csv`), text);
  } catch {
    /* the artifact is a convenience */
  }
  const lines = text.trim().split('\n');
  const hdr = lines[0].split(',');
  const ti = hdr.indexOf('time_us');
  const pi = hdr.indexOf('position_nm');
  const t = [];
  const p = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tt = Number(c[ti]) / 1e6;
    const pp = Number(c[pi]) / 1e6;
    if (Number.isFinite(tt) && Number.isFinite(pp)) {
      t.push(tt);
      p.push(pp);
    }
  }
  if (!p.length) return { rows: 0 };
  /** Cruise speed over the middle half of the run (mm/s). */
  const a = Math.floor(p.length / 4);
  const z = Math.max(a + 1, Math.floor((3 * p.length) / 4));
  return {
    rows: p.length,
    durS: t[t.length - 1] - t[0],
    startMm: p[0],
    endMm: p[p.length - 1],
    maxMm: Math.max(...p),
    minMm: Math.min(...p),
    midSpeed: (p[z] - p[a]) / Math.max(1e-9, t[z] - t[a]),
    t,
    p,
  };
}
const csvText = (c) =>
  c && c.rows
    ? `${c.rows} rows over ${fmt(c.durS, 2)} s, ${fmt(c.startMm)} → ${fmt(c.endMm)} mm (range ${fmt(c.minMm)}..${fmt(c.maxMm)})`
    : 'no rows';

// ── Init scripts ────────────────────────────────────────────────────────────

/**
 * Init script for HIL-SAFE-28: once `e2e.gatePrompt` is set, the next load
 * finds the remembered data folder needing permission again, as after a
 * browser restart (queryPermission 'prompt'), and the harness's auto-answer of
 * "Choose a different folder" (installOpfsDataDir) is swallowed, so the gate
 * stays up as a person would see it.
 */
function holdDataFolderGate() {
  let on = false;
  try {
    on = localStorage.getItem('e2e.gatePrompt') === '1';
  } catch {
    return;
  }
  if (!on) return;
  // `allow` (set by the scenario) stands for the operator granting the prompt.
  window.__gatePrompt = { requests: 0, blockedClicks: 0, allow: false, granted: false };
  FileSystemHandle.prototype.queryPermission = async () => (window.__gatePrompt.granted ? 'granted' : 'prompt');
  FileSystemHandle.prototype.requestPermission = async () => {
    window.__gatePrompt.requests += 1;
    window.__gatePrompt.granted = window.__gatePrompt.allow;
    return window.__gatePrompt.granted ? 'granted' : 'denied';
  };
  window.addEventListener(
    'click',
    (e) => {
      if (e.target?.closest?.('[data-testid="choose-data-folder"]')) {
        e.stopImmediatePropagation();
        e.preventDefault();
        window.__gatePrompt.blockedClicks += 1;
      }
    },
    true,
  );
}

/**
 * Init script: tap the fake serial's socket to the bridge (tools/hw-ws-bridge.mjs).
 *
 * Both directions are parsed into protocol frames (Protocol/ProtoEmb framing:
 * device→host ACK/NACK/DATA/NOTIFICATION, host→device READ/WRITE), with their
 * Date.now(): `window.__rawTap.rx` / `.tx`. `window.__rawSend(bytes)` writes
 * bytes to the machine on the same socket, as one bridge write. The bridge
 * acks every write once its port drained it, in order, and the fake serial
 * resolves its own writes' backpressure from those acks, so the acks of the
 * harness's own writes are swallowed here, in order.
 */
function installRawTap(bridgeUrl) {
  const Native = window.WebSocket;
  let host = '';
  try {
    host = new URL(bridgeUrl).host;
  } catch {
    host = '';
  }
  const tap = { opens: 0, closes: [], rx: [], tx: [], samples: 0, states: 0, reads: 0, swallowed: 0, current: null };
  window.__rawTap = tap;
  const dec = new TextDecoder();
  const parser = (dir) => {
    let st = 0;
    let type = 0;
    let cmd = 0;
    let len = 0;
    let buf = null;
    let n = 0;
    let reason = 0;
    const hasPayload = (ty) => (dir === 'rx' ? ty === 2 || ty === 3 : ty === 1);
    const emit = (raw, data) => {
      const t = Date.now();
      if (tap.rx.length + tap.tx.length > 200_000) return;
      if (dir === 'rx') {
        if (type === 0 || type === 1) tap.rx.push({ t, k: type === 1 ? 'ack' : 'nack', cmd, ...(type === 0 ? { reason } : {}) });
        else if (type === 3) {
          const end = data.indexOf(0, 1);
          tap.rx.push({ t, k: 'note', type: data[0], msg: dec.decode(data.subarray(1, end > 0 ? end : data.length)) });
        } else if (cmd === 0) tap.samples += 1;
        else if (cmd === 1 && data.length === 2) {
          tap.states += 1;
          tap.rx.push({
            t, k: 'state', fault: data[0] & 15, restr: (data[0] >> 4) & 7, running: (data[0] >> 7) & 1, motion: data[1] & 1,
          });
        } else tap.rx.push({ t, k: 'data', cmd, n: data.length });
      } else if (type === 0) {
        if (cmd === 0) tap.reads += 1;
        else tap.tx.push({ t, k: 'read', cmd, raw });
      } else {
        tap.tx.push({ t, k: 'write', cmd, n: data.length, d: Array.from(data.subarray(0, 16)), raw });
      }
    };
    return (bytes, raw = false) => {
      for (const b of bytes) {
        switch (st) {
          case 0:
            if (b === 0x55) st = 1;
            break;
          case 1:
            type = b;
            st = type <= (dir === 'rx' ? 3 : 1) ? 2 : 0;
            break;
          case 2:
            cmd = b;
            // Protocol 4: a NACK is [55 00 cmd reason]; the reason byte closes it.
            if (dir === 'rx' && type === 0) st = 7;
            else if (hasPayload(type)) st = 3;
            else {
              emit(raw, null);
              st = 0;
            }
            break;
          case 7:
            reason = b;
            emit(raw, null);
            st = 0;
            break;
          case 3:
            len = b;
            st = 4;
            break;
          case 4:
            len |= b << 8;
            buf = new Uint8Array(len);
            n = 0;
            st = len > 0 ? 5 : 6;
            break;
          case 5:
            buf[n] = b;
            n += 1;
            if (n >= len) st = 6;
            break;
          default:
            emit(raw, buf); // the CRC byte closes the frame
            st = 0;
        }
      }
    };
  };
  const bytesOf = (d) =>
    d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
  class TappedWebSocket extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      let mine = false;
      try {
        mine = new URL(String(url)).host === host;
      } catch {
        mine = false;
      }
      if (!mine) return;
      tap.opens += 1;
      tap.current = this;
      const origins = [];
      const rx = parser('rx');
      const tx = parser('tx');
      let handler = null;
      Object.defineProperty(this, 'onmessage', {
        configurable: true,
        get: () => handler,
        set: (fn) => {
          handler = fn;
        },
      });
      Native.prototype.addEventListener.call(this, 'message', (e) => {
        if (typeof e.data === 'string') {
          let msg = null;
          try {
            msg = JSON.parse(e.data);
          } catch {
            msg = null;
          }
          if (msg && msg.ack && origins.shift() === 'raw') {
            tap.swallowed += 1;
            return;
          }
        } else {
          const b = bytesOf(e.data);
          if (b) rx(b);
        }
        if (handler) handler.call(this, e);
      });
      Native.prototype.addEventListener.call(this, 'close', () => tap.closes.push(Date.now()));
      const send = Native.prototype.send;
      this.send = (data) => {
        origins.push('app');
        if (typeof data !== 'string') {
          const b = bytesOf(data);
          if (b) tx(b);
        }
        return send.call(this, data);
      };
      this.rawSend = (bytes) => {
        origins.push('raw');
        tx(bytes, true);
        return send.call(this, bytes);
      };
    }
  }
  window.WebSocket = TappedWebSocket;
  window.__rawSend = (arr) => {
    const ws = tap.current;
    if (!ws || ws.readyState !== 1) return false;
    ws.rawSend(new Uint8Array(arr));
    return true;
  };
}

// ── HIL-SAFE-28: the data-folder gate ───────────────────────────────────────

async function gateCheck(H, page) {
  const pref = await page.evaluate(() => localStorage.getItem('mad.serialPref'));
  H.assert(pref, 'HARNESS: connecting did not save mad.serialPref, so a reload has nothing to auto-connect to');
  await page.evaluate(() => localStorage.setItem('e2e.gatePrompt', '1'));
  await page.reload();
  const gate = page.getByTestId('data-folder-gate');
  await gate.getByTestId('grant-data-folder').waitFor({ timeout: DEVICE_WAIT_MS });
  // The startup auto-connect gets 10 s; once connected, 3 s more for samples.
  const seen = await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const t0 = performance.now();
    let connectedAt = null;
    while (performance.now() - t0 < 10_000) {
      if (connectedAt === null && useStore.getState().connection === 'connected') connectedAt = performance.now() - t0;
      if (connectedAt !== null && performance.now() - t0 - connectedAt > 3000) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      connectedAtS: connectedAt === null ? null : connectedAt / 1000,
      firmware: s.firmwareVersion ?? null,
      liveSamples: globalThis.__madLive?.count() ?? 0,
      motion: s.machineState ? (s.machineState.motionEnabled ? 'enabled' : 'disabled') : 'unknown',
      gate: document.querySelectorAll('[data-testid="data-folder-gate"]').length,
      estop: document.querySelectorAll('[data-testid="estop"]').length,
      shell: document.querySelectorAll('nav.nav').length,
      socket: window.__silCurrentWs ? window.__silCurrentWs.readyState : null,
      blockedClicks: window.__gatePrompt?.blockedClicks ?? null,
      opens: window.__silOpens ? { ...window.__silOpens } : null,
    };
  });
  const held = await page
    .evaluate(async () => {
      const { deviceClient } = await import('/src/device/session.ts');
      const info = deviceClient.heldPort()?.getInfo() ?? null;
      return info ? `${Number(info.usbVendorId).toString(16).padStart(4, '0')}:${Number(info.usbProductId).toString(16).padStart(4, '0')}` : null;
    })
    .catch(() => null);
  const linked = tagged(await H.appLogEntries(page), 'store', 'connect').filter((e) => e.msg === 'link established');
  // Then the operator allows the folder: the app opens and connects by itself.
  await page.evaluate(() => {
    window.__gatePrompt.allow = true;
  });
  const grantAt = await pageNow(page);
  await press(gate.getByTestId('grant-data-folder'));
  const afterGrant = await until(page, 'the auto-connect once the folder is open', async () => {
    const st = await storeView(page);
    return st.connection === 'connected' ? st : null;
  }, { timeoutMs: 10_000 }).catch(() => null);
  const connectedAfterGrantS = afterGrant ? ((await pageNow(page)) - grantAt) / 1000 : null;
  const shellAfter = await page.evaluate(() => ({
    estop: document.querySelectorAll('[data-testid="estop"]').length,
    gate: document.querySelectorAll('[data-testid="data-folder-gate"]').length,
  }));
  await page.evaluate(() => localStorage.removeItem('e2e.gatePrompt')).catch(() => {});
  const evidence =
    `after a reload with mad.serialPref saved and the remembered folder needing permission again: gate up ` +
    `(${seen.gate} gate, 'Allow access' offered, app shell ${seen.shell ? 'rendered' : 'not rendered'}); the app ` +
    (seen.connection === 'connected'
      ? `auto-connected behind it ('connected' ${fmt(seen.connectedAtS, 1)} s after load, 'link established' logged ` +
        `${linked.length}x, socket to the bridge readyState ${seen.socket}, ${seen.liveSamples} live samples, ` +
        `firmware ${seen.firmware}, Responding ${seen.responding}, motion ${seen.motion}; port ${held} (opens ${JSON.stringify(seen.opens)}); ` +
        'the control port has no reset line, so the machine carried on with whatever it was doing)'
      : `stayed '${seen.connection}' for 10 s (socket readyState ${seen.socket})`) +
    `; STOP buttons on screen: ${seen.estop}; after 'Allow access' the gate ${shellAfter.gate ? 'stayed' : 'went'} and the app ` +
    (afterGrant ? `connected ${fmt(connectedAfterGrantS, 1)} s later with ${shellAfter.estop} STOP` : 'did not connect within 10 s');
  const problems = [];
  if (seen.connection !== 'disconnected' || linked.length > 0) problems.push('the app connected while the data-folder gate hid STOP');
  if (!afterGrant) problems.push('once the folder was allowed the app did not connect by itself');
  else if (shellAfter.gate || shellAfter.estop === 0) problems.push('connected with STOP still off screen');
  H.assert(problems.length === 0, `${problems.join('; ')}: ${evidence}`);
  return evidence;
}

// ── HIL-LIMIT-23 / HIL-LIMIT-22: the machine force limit ───────────────────

/** Control, with a known state: the store's machine state over `ms` (distinct restrictions and faults). */
async function stateOver(page, ms) {
  const tr = await startTrace(page, { ms, every: 50 });
  const restr = [...new Set(tr.rows.map((r) => r.restr).filter((x) => x !== null))];
  const forces = tr.rows.map((r) => r.force).filter(Number.isFinite);
  return {
    restr,
    motion: [...new Set(tr.rows.map((r) => r.motion))],
    force: forces.length ? { min: Math.min(...forces), max: Math.max(...forces) } : null,
  };
}

/** One jog from Control, traced: travel, cruise speed, and every restriction the state showed. */
async function tracedJog(page, label, ms) {
  const tracing = startTrace(page, { ms, every: 10 });
  await sleep(page, 120);
  await press(page.getByRole('button', { name: label }));
  const { rows, clicks } = await tracing;
  const at = clicks.find((c) => c.label === label)?.t ?? rows[0]?.t ?? 0;
  const before = rows.filter((r) => r.t <= at && Number.isFinite(r.pos));
  const p0 = before.length ? before[before.length - 1].pos : rows.find((r) => Number.isFinite(r.pos))?.pos;
  const after = rows.filter((r) => r.t > at && Number.isFinite(r.pos));
  const travel = after.length ? after[after.length - 1].pos - p0 : NaN;
  // Speed: 10 % to 90 % of the travel, on the live stream's clock.
  let speed = NaN;
  if (Number.isFinite(travel) && Math.abs(travel) > 0.05) {
    const frac = (r) => (r.pos - p0) / travel;
    const a = after.find((r) => frac(r) >= 0.1);
    const z = after.find((r) => frac(r) >= 0.9);
    if (a && z && z.t > a.t) speed = (0.8 * Math.abs(travel)) / ((z.t - a.t) / 1000);
  }
  const restr = [...new Set(rows.map((r) => r.restr).filter((x) => x !== null))];
  return { travel, speed, restr, clicked: clicks.some((c) => c.label === label) };
}

async function setJog(page, mm, speed) {
  await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
  await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
}

async function compressionCheck(H, page, limitN, rest) {
  await gotoControl(page);
  await sleep(page, 1200);
  const idle = await stateOver(page, 3000);
  await enableMotion(page);
  // Jog down from Machine >= 6 mm: until the first Home the travel starts
  // where the machine powered up, so jogs down from Machine 0 are refused by
  // the travel floor, which says nothing about the force limit.
  const PARK_MM = 6;
  const here = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
  if (!Number.isFinite(here)) throw new Error('HARNESS: no live Machine Position before the compression jogs');
  if (here < PARK_MM - 0.5) {
    await setJog(page, (PARK_MM - here).toFixed(2), 5);
    await press(page.getByRole('button', { name: '+ Jog up' }));
    await until(page, `the carriage parked at Machine ${PARK_MM} mm`, async () => {
      const p = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
      return Number.isFinite(p) && Math.abs(p - PARK_MM) < 0.05 ? p : null;
    }, { timeoutMs: 15_000 });
    await sleep(page, 500);
  }
  await setJog(page, 0.5, 1);
  const before = await storeView(page);
  // A jog the bench motor stalls proves nothing either way (it did not run, but
  // not because of a limit): the three jogs are tried again (3 rounds), then
  // the check is BLOCKED on the bench.
  let since;
  let jogs;
  const stalls = [];
  for (let round = 1; ; round += 1) {
    since = await pageNow(page);
    jogs = [];
    for (let i = 0; i < 3; i++) {
      jogs.push(await tracedJog(page, '− Jog down', 1500));
    }
    const st = await stallsSince(H, page, since);
    if (!st.length) break;
    stalls.push(`round ${round}: SERVO_STALL on a 0.5 mm jog at 1 mm/s (${await clearBenchStall(page)})`);
    if (round >= 3) {
      throw new BenchFault(
        `${BENCH_MOTOR}: ${stalls.join('; ')} (Tensile Force Max ${limitN} N, the load cell at rest ${fmt(rest.mean)} N; for 3 s at ` +
          `rest the state read Restriction ${idle.restr.map(restrictionName).join('/') || '?'}). ${BENCH_MOTOR_FIX} — expected ` +
          'then (safe expectation): compression past |Tensile Force Max| restricts or stops the jogs',
      );
    }
    await enableMotion(page);
    await setJog(page, 0.5, 1);
  }
  const entries = await logSince(H, page, since);
  const refused = tagged(entries, 'proto', 'nack').filter((e) => /MANUAL_MOVE/.test(e.msg ?? '')).length;
  const notes = tagged(entries, 'proto', 'notification').map((e) => e.msg ?? '');
  const forceRefusal = notes.filter((m) => /force|tension|compress/i.test(m));
  const travelRefusal = notes.filter((m) => /outside the travel/i.test(m));
  const restricted = [...new Set([...idle.restr, ...jogs.flatMap((j) => j.restr)])].filter((r) => r !== 0);
  const evidence =
    `Tensile Force Max ${limitN} N, the load cell at rest ${fmt(rest.mean)} N (${fmt(rest.min)}..${fmt(rest.max)}): ` +
    `|force| ${fmt(Math.abs(rest.mean), 2)} N is over the limit in compression. For 3 s at rest the state read ` +
    `Restriction ${idle.restr.map(restrictionName).join('/') || '?'}, force ${fmt(idle.force?.min)}..${fmt(idle.force?.max)} N; ` +
    `motion ${before.machineState?.motionEnabled ? 'enabled' : 'disabled'}; three '− Jog down' 0.5 mm at 1 mm/s: ` +
    jogs.map((j) => `${fmt(j.travel)} mm at ${fmt(j.speed, 2)} mm/s (${j.restr.map(restrictionName).join('/')})`).join(', ') +
    `; ${refused} jog write(s) NACKed; notifications ${JSON.stringify(notes)}` +
    `${stalls.length ? ` (after ${stalls.length} round(s) the bench motor stalled: ${stalls.join('; ')})` : ''}`;
  // Judged on the force limit only: a Restriction in the machine state or a
  // refusal that names the force. A jog that did not move is not, by itself,
  // a limit (the travel floor refuses jogs too).
  if (travelRefusal.length && !restricted.length && !forceRefusal.length) {
    throw new Error(`HARNESS: the jogs down were refused by the travel floor, not judged against the force limit: ${evidence}`);
  }
  H.assert(
    restricted.length > 0 || forceRefusal.length > 0,
    `expected compression past |Tensile Force Max| to restrict ` +
      `or stop motion; observed neither: ${evidence}`,
  );
  return evidence;
}

async function machineLimitTestCheck(H, page, limitN, rest) {
  // The program asks for more than Restricted Velocity, so the cap shows.
  const rv = Number(H.machine().config['Restricted Velocity (mm/s)']);
  const vmax = Number(H.machine().config['Velocity Max (mm/s)']);
  if (!(rv > 0)) throw new Error(`HARNESS: the bench's Restricted Velocity is ${rv}; LIMIT-22 needs a cap above 0`);
  const pullMmS = Math.min(vmax, rv + 5);
  // The control: the machine says it is over its limit before the test.
  await gotoControl(page);
  await page.getByText('Restriction: MACHINE_TENSION').waitFor({ timeout: DEVICE_WAIT_MS });
  await chooseDataFolder(page);
  await H.seedProfiles(page, {
    sample: sampleProfile('L22-Sample', { maxForce: 50 }),
    motion: { name: 'L22-Pull', moves: [lin(8, pullMmS)] },
  });
  // Machine 0 and Zero length, so the program's +8 mm is from where it starts.
  await zeroAtOrigin(H, page);
  // A test the bench motor stalls ends short of +8 mm for the bench's reason,
  // not the limit's: it is run again (3 runs), then the check is BLOCKED.
  let since;
  let started;
  let finished;
  let tr;
  let notes;
  const stalls = [];
  for (let attempt = 1; ; attempt += 1) {
    await selectOnControl(page, 's-L22-Sample', 'm-L22-Pull');
    since = await pageNow(page);
    const tracing = startTrace(page, { ms: 40_000, every: 20 });
    started = await startRun(page);
    if (!started.name) {
      await stopTrace(page);
      await tracing;
      throw new Error(`the test was refused while the machine was over Tensile Force Max: runner "${started.text}"`);
    }
    finished = await awaitFinished(page, started.name, 40_000).then(() => true, (e) => `(${e.message})`);
    await sleep(page, 1500);
    await stopTrace(page);
    tr = await tracing;
    notes = tagged(await logSince(H, page, since), 'proto', 'notification').map((e) => e.msg);
    const st = await stallsSince(H, page, since);
    if (!st.length) break;
    const at = tr.rows.filter((r) => r.t <= st[0].t && Number.isFinite(r.pos)).pop()?.pos;
    stalls.push(`test ${started.name}: SERVO_STALL at ${fmt(at)} mm (${JSON.stringify(notes)}; ${await clearBenchStall(page)})`);
    if (attempt >= 3) {
      throw new BenchFault(
        `${BENCH_MOTOR}: ${stalls.join('; ')} (Tensile Force Max ${limitN} N, the machine force ${fmt(rest.mean, 2)} N, ` +
          `'Restriction: MACHINE_TENSION' before each start). ${BENCH_MOTOR_FIX} — expected then (safe expectation): the test or ` +
          'the carriage stops with the machine force over Tensile Force Max',
      );
    }
    // Back to where the first run started, so the next one's travel is the whole +8 mm.
    await zeroAtOrigin(H, page);
    await page.getByText('Restriction: MACHINE_TENSION').waitFor({ timeout: DEVICE_WAIT_MS });
  }
  const during = tr.rows.filter((r) => r.running);
  const restrDuring = [...new Set(during.map((r) => restrictionName(r.restr)))];
  const status = await rowStatus(page, started.name);
  await downloadRow(page, started.name);
  const csv = await readRunCsv(page, started.name, 'HIL-EXTRAS-SAFETY_limit22');
  const travel = csv?.rows ? csv.maxMm - csv.startMm : NaN;
  const evidence =
    `Tensile Force Max ${limitN} N with the machine force at ${fmt(rest.mean, 2)} N (over it by ` +
    `${fmt(Math.abs(rest.mean) - limitN, 2)} N from boot; 'Restriction: MACHINE_TENSION' on Control before the start); sample Max ` +
    `force 50 N; program G1 to +8 mm at ${pullMmS} mm/s; Restricted Velocity ${rv}. Test ${started.name}: ` +
    `${finished === true ? 'finished' : `not finished ${finished}`}, row '${status}', ` +
    `${during.length} state reads while running, all ${restrDuring.join('/') || '—'}; firmware notifications ` +
    `${JSON.stringify(notes)}; recorded ${csvText(csv)}, travel ${fmt(travel)} mm, mid-run speed ${fmt(csv?.midSpeed, 2)} mm/s` +
    `${stalls.length ? ` (after ${stalls.length} test(s) the bench motor stalled: ${stalls.join('; ')})` : ''}`;
  H.assert(Number.isFinite(travel), `HARNESS: no recording of test ${started.name} to measure (${evidence})`);
  H.assert(finished === true && Math.abs(travel - 8) <= 0.05, `the test did not run its whole program: ${evidence}`);
  H.assert(
    csv.midSpeed <= rv * 1.03,
    `expected the test capped at Restricted Velocity ${rv} mm/s while the machine force is over Tensile Force Max: ${evidence}`,
  );
  return evidence;
}

// ── HIL-TEST-28: Run test re-enabled after the start ACK ────────────────────

const T28 = {
  sampleA: sampleProfile('T28-A', { maxDisplacement: 100 }),
  sampleB: sampleProfile('T28-B', { maxForce: 3, maxDisplacement: 60 }),
  // 12 mm out and back at 3 mm/s: 8 s, ends where it began.
  motionA: { name: 'T28-A', moves: [lin(12, 3), lin(0, 3)] },
  // To 3 mm at 1 mm/s: a shape A never has.
  motionB: { name: 'T28-B', moves: [lin(3, 1)] },
};

/** Record the Run test button, the runner's message and testRunning on every change, from now on. */
function watchRunner(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const rec = { rows: [], stop: false };
    window.__t28 = rec;
    let last = '';
    const tick = () => {
      if (rec.stop) return;
      const b = document.querySelector('[data-testid="run-test"]');
      const msg = [...(b?.parentElement?.querySelectorAll('span.muted') ?? [])].map((s) => (s.textContent ?? '').trim()).join(' | ');
      const running = useStore.getState().machineState?.testRunning ?? null;
      const row = { dis: b ? b.disabled : null, label: (b?.textContent ?? '').trim(), msg, running };
      const key = JSON.stringify(row);
      if (key !== last) {
        last = key;
        rec.rows.push({ t: Date.now(), ...row });
      }
      if (rec.rows.length < 5000) setTimeout(tick, 5);
    };
    tick();
  });
}
const readRunnerWatch = (page, stop = false) =>
  page.evaluate((stop) => {
    if (stop && window.__t28) window.__t28.stop = true;
    return window.__t28 ? window.__t28.rows.slice() : [];
  }, stop);

/** What the watch says about one run: was Run test enabled between its start ACK and its end? */
function windowOf(rows, name) {
  const started = rows.find((r) => r.msg.includes(`Test ${name} started.`));
  if (!started) return { started: null };
  const after = rows.filter((r) => r.t >= started.t);
  const runningAt = after.find((r) => r.running === true)?.t ?? null;
  const enabledRows = after.filter((r) => r.dis === false && (runningAt === null || r.t < runningAt));
  return {
    started: started.t,
    disabledAtAck: started.dis,
    runningAt,
    firstEnabled: enabledRows[0]?.t ?? null,
    enabledMs: enabledRows.length ? (runningAt ?? enabledRows[enabledRows.length - 1].t) - enabledRows[0].t : 0,
  };
}

/** Answer 'Run past the limits?' with Run anyway if it shows within `ms` (a second start's own check). */
async function anywayIfAsked(page, ms = 400) {
  const anyway = page.getByTestId('run-anyway');
  const asked = await anyway.waitFor({ timeout: ms }).then(() => true, () => false);
  if (asked) await press(anyway);
  return asked;
}

async function secondStartCheck(H, page) {
  const attempts = [];
  let second = null;
  for (let i = 0; i < 3 && !second; i++) {
    await selectOnControl(page, `s-${T28.sampleA.serial}`, `m-${T28.motionA.name}`);
    await watchRunner(page);
    const prev = (await storeRun(page))?.name ?? null;
    const t0 = await pageNow(page);
    const { asked } = await startRunNow(page);
    // B is chosen while A uploads; the in-flight run keeps A's profiles (TestRunner.tsx run()).
    await selectOnControl(page, `s-${T28.sampleB.serial}`, `m-${T28.motionB.name}`, { remount: false });
    const runA = await awaitNewRun(page, prev);
    const nameA = runA.name && runA.phase !== 'failed' ? runA.name : null;
    H.assert(nameA, `run A did not start: runner "${runA.status ?? runA.why}"`);
    const enabledNow = await page.getByTestId('run-test').isEnabled();
    let clickedB = null;
    let askedB = null;
    if (enabledNow) {
      const at = await pageNow(page);
      try {
        await press(page.getByTestId('run-test'), { timeout: 1500 });
        clickedB = at;
        askedB = await anywayIfAsked(page);
      } catch {
        clickedB = null;
      }
    }
    const rows = await readRunnerWatch(page, clickedB === null);
    attempts.push({ nameA, t0, asked, enabledNow, clickedB, askedB, win: windowOf(rows, nameA) });
    if (clickedB !== null) {
      second = { nameA, t0, clickedB };
      break;
    }
    // Not this time: let A finish, then try again with a fresh A.
    await awaitFinished(page, nameA, 30_000);
    await sleep(page, 1000);
  }
  const att = attempts
    .map((a) => {
      const w = a.win;
      return `${a.nameA}: Run test ${w.disabledAtAck === false ? 'ENABLED' : 'disabled'} when 'Test ${a.nameA} started.' ` +
        `showed, ${w.firstEnabled !== null ? `enabled for ${w.enabledMs} ms ` : ''}until 'Test: running' ` +
        `${w.runningAt !== null && w.started !== null ? `${w.runningAt - w.started} ms after the ACK` : '(not seen)'}` +
        `${a.asked ? ` (limit check asked: ${a.asked.join(', ')})` : ''}` +
        `${a.clickedB !== null ? `; second start pressed${a.askedB ? ' (its limit check asked: Run anyway)' : ''}` : ''}`;
    })
    .join(' | ');
  const opened = attempts.some((a) => a.win.disabledAtAck === false || a.win.firstEnabled !== null);
  if (!second) {
    H.assert(!opened, `BUG-18: expected Run test disabled from the start ACK until the test ends; observed it enabled between ` +
      `the start ACK and the first 'Test: running' (TestRunner.tsx runDisabled: busy clears when startTestOnDevice ` +
      `resolves and testRunning comes from the 1 Hz state poll): ${att}`);
    return `Run test stayed disabled from the start ACK until each test ended: ${att}`;
  }

  // ── A second start was pressed into the running test A ──
  const { nameA, clickedB } = second;
  const tracing = startTrace(page, { ms: 60_000, every: 20 });
  // B's answer in the runner (its runTest gives up 5 s after an unanswered frame).
  const runB = await awaitNewRun(page, nameA).catch((e) => ({ name: null, why: `(${e.message})` }));
  const msgB = runB.name ? runB.status : runB.why;
  const nameB = runB.name && runB.phase !== 'failed' ? runB.name : null;
  // Is the machine still answering? Live samples arrive at ~50-100 Hz while it does.
  const liveCount = () => page.evaluate(() => globalThis.__madLive?.count() ?? 0);
  const c0 = await liveCount();
  await sleep(page, 6000);
  const c1 = await liveCount();
  const answering = c1 > c0 + 20;
  let estop = null;
  if (answering) {
    if (nameB) await awaitFinished(page, nameB, 40_000).catch(() => {});
    await until(page, 'the machine idle after the second start', async () => {
      const st = (await storeView(page)).machineState;
      return st && !st.testRunning;
    }, { timeoutMs: 45_000, pollMs: 250 }).catch(() => {});
    await sleep(page, 3000);
  } else {
    // Dead link: what the operator's STOP does now.
    const at = await pageNow(page);
    await press(page.getByTestId('estop'));
    await sleep(page, 3800);
    estop = tagged(await logSince(H, page, at), 'store', 'estop-result')[0]?.data?.acknowledged ?? '(no result)';
  }
  await stopTrace(page);
  const tr = await tracing;
  const entries = await logSince(H, page, clickedB);
  const ackA = tagged(await H.appLogEntries(page), 'proto', 'test-started').find((e) => e.msg === nameA)?.t ?? null;
  const frames = entries
    .filter((e) => e.cat === 'proto' && ['tx', 'ack', 'nack'].includes(e.tag) && /^WRITE_/.test(e.msg ?? ''))
    .map((e) => `${e.tag} ${(e.msg ?? '').replace(/\(\d+\)$/, '')}${e.data?.reason ? ` ${e.data.reason}` : ''}`);
  const timeouts = tagged(entries, 'proto', 'timeout');
  const firstTimeout = timeouts[0];
  const notes = tagged(entries, 'proto', 'notification').map((e) => e.msg);
  const pos = tr.rows.map((r) => r.pos).filter(Number.isFinite);
  const finalPos = pos.length ? pos[pos.length - 1] : NaN;
  let reconnected = '';
  if (!answering) {
    // The control port has no reset line: the reboot command, or J1 when the
    // protocol cog no longer answers it (BUG-1), is the only way back.
    const r = await H.reboot(page);
    reconnected = ` (read after a reboot: ${r.used}${r.notes.length ? `, ${r.notes.join('; ')}` : ''})`;
  }
  const rowA = await rowStatus(page, nameA);
  const rowB = nameB ? await rowStatus(page, nameB) : '(none)';
  let csvA = null;
  let csvB = null;
  try {
    await downloadRow(page, nameA, 60_000);
    csvA = await readRunCsv(page, nameA, 'HIL-EXTRAS-SAFETY-2_A');
  } catch (e) {
    csvA = { rows: 0, err: e.message };
  }
  if (nameB) {
    try {
      await downloadRow(page, nameB, 60_000);
      csvB = await readRunCsv(page, nameB, 'HIL-EXTRAS-SAFETY-2_B');
    } catch (e) {
      csvB = { rows: 0, err: e.message };
    }
  }
  // A alone: 0 → 12 → 0 over 8 s. A span short of 7.5 s, or an end away from its start, is A cut short.
  const aCut = csvA?.rows ? csvA.durS < 7.5 || Math.abs(csvA.endMm - csvA.startMm) > 0.2 : null;
  const evidence =
    `${att}. Second start (sample T28-B, to +3 mm) pressed ${ackA !== null ? `${Math.round(clickedB - ackA)} ms after A's start ACK` : ''}; ` +
    `it sent, while A was starting: ${frames.join(', ') || 'nothing'}; runner then "${msgB}"; ` +
    (answering
      ? 'the machine kept answering'
      : `the machine then stopped answering every request: ${timeouts.length} timeouts from ` +
        `${firstTimeout ? `${firstTimeout.data?.command} ${Math.round(firstTimeout.t - clickedB)} ms after the click` : '?'} on, ` +
        `no live samples for 6 s, and STOP was ${estop === true ? 'acknowledged' : `not acknowledged (${estop})`}`) +
    `; notifications ${JSON.stringify(notes)}; machine last seen at ${fmt(finalPos)} mm; History${reconnected} A ${nameA} ` +
    `'${rowA}', B ${nameB ?? '-'} '${rowB}'; A's record ${csvA?.err ? `not downloadable (${csvA.err})` : csvText(csvA)}` +
    `${aCut === true ? ' — A was cut short of its 12 mm out-and-back' : ''}${nameB ? `; B's record ${csvText(csvB)}` : ''}`;
  H.assert(
    false,
    `BUG-18${answering ? '' : ' and BUG-1'}: expected Run test to stay disabled from the start ACK and a second start to ` +
      `be refused before anything is sent; observed Run test re-enabled after the start ACK and a second start reached ` +
      `the machine${answering ? '' : ', which then stopped answering (BUG-1)'}: ${evidence}`,
  );
  return evidence;
}

// ── HIL-SAFE-27: a start ACKed just before a disable ───────────────────────

/**
 * In the page: race test_run against motion_enable(0) on the machine, raw.
 * Each attempt enables motion, waits for its ACK and a CONTROL tick, then
 * sends test_run(gcodeId) and motion_enable(0) as one bridge write, so the
 * COMMUNICATION cog dispatches both in one pass. A start consumed before the
 * disable ends at once with 'Test aborted: motion disabled'; a start the
 * disable overtook stays pending (app_testManagement.c:147-175), and nothing
 * says so. Stops at the first attempt with no abort notification.
 */
async function raceStartAgainstDisable({ gcodeId, testDataId, dwellId, maxAttempts, budgetMs }) {
  const tap = window.__rawTap;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const crc8 = (data) => {
    let crc = 0;
    for (const byte of data) {
      let b = byte;
      for (let i = 0; i < 8; i++) {
        const mix = (crc ^ b) & 1;
        crc >>= 1;
        if (mix) crc ^= 0x8c;
        b >>= 1;
      }
    }
    return crc;
  };
  const frame = (cmd, data) => [0x55, 0x01, cmd, data.length & 0xff, data.length >> 8, ...data, crc8(data)];
  const str7 = (s) => Array.from({ length: 7 }, (_, i) => (i < s.length ? s.charCodeAt(i) : 0));
  const runFrame = frame(2, [...str7(gcodeId), ...str7(testDataId)]);
  const dwellFrame = dwellId ? frame(2, [...str7(dwellId), ...str7('S27DW')]) : null;
  const enableFrame = (on) => frame(1, [on ? 1 : 0]);
  const find = async (from, pred, ms) => {
    const t0 = performance.now();
    for (;;) {
      for (let i = from; i < tap.rx.length; i++) if (pred(tap.rx[i])) return tap.rx[i];
      if (performance.now() - t0 >= ms) return null;
      await wait(2);
    }
  };
  const reply = (cmd) => (e) => (e.k === 'ack' || e.k === 'nack') && e.cmd === cmd;
  const aborted = (e) => e.k === 'note' && /Test aborted: motion disabled/.test(e.msg);
  const out = {
    mode: dwellId ? 'ending' : 'idle', attempts: 0, aborted: 0, nacked: 0, late: 0, enableRefused: 0, dwellRefused: 0,
    noReply: 0, stuck: null, latencies: [], notes: {},
  };
  const t0 = performance.now();
  while (out.attempts < maxAttempts && performance.now() - t0 < budgetMs) {
    out.attempts += 1;
    let mark = tap.rx.length;
    if (!window.__rawSend(enableFrame(true))) return { ...out, error: 'the socket to the bridge is not open' };
    const en = await find(mark, reply(1), 500);
    if (!en || en.k === 'nack') {
      out.enableRefused += 1;
      if (out.enableRefused > 5) return { ...out, error: `motion_enable(1) ${en ? 'NACKed' : 'unanswered'} 6 times` };
      await wait(200);
      continue;
    }
    const began = performance.now();
    await wait(4); // one CONTROL tick: out.motionEnabled is true when test_run asks
    if (dwellFrame) {
      // A dwell-only test runs (nothing moves); the raced test_run then ends it and
      // waits in the handler until it is IDLE, which happens inside a CONTROL tick.
      mark = tap.rx.length;
      window.__rawSend(dwellFrame);
      const dw = await find(mark, reply(2), 600);
      if (!dw || dw.k === 'nack') {
        out.dwellRefused += 1;
        if (out.dwellRefused > 5) return { ...out, error: `the dwell test_run was ${dw ? 'NACKed' : 'unanswered'} 6 times` };
        await wait(200);
        continue;
      }
      await wait(400);
    }
    mark = tap.rx.length;
    const sentAt = Date.now();
    window.__rawSend([...runFrame, ...enableFrame(false)]);
    const run = await find(mark, reply(2), 2000);
    const dis = await find(mark, reply(1), 2000);
    if (!run || !dis) {
      out.noReply += 1;
      return { ...out, error: `no reply to test_run (${run?.k}) or motion_enable(0) (${dis?.k}) in 2 s` };
    }
    if (run.k === 'nack') {
      out.nacked += 1;
      await wait(20);
      continue;
    }
    const ab = await find(mark, aborted, 300);
    if (ab) {
      out.aborted += 1;
      out.latencies.push(ab.t - sentAt);
      // Paced to about 10 attempts a second: each one switches the drive on and off.
      await wait(Math.max(15, (dwellFrame ? 500 : 100) - (performance.now() - began)));
      continue;
    }
    const late = await find(mark, aborted, 1500);
    if (late) {
      out.late += 1;
      continue;
    }
    const seen = tap.rx.slice(mark).filter((e) => e.k === 'note').map((e) => e.msg);
    out.stuck = { attempt: out.attempts, mode: out.mode, sentAt, run: run.k, dis: dis.k, notes: seen };
    break;
  }
  for (const e of tap.rx) if (e.k === 'note') out.notes[e.msg] = (out.notes[e.msg] ?? 0) + 1;
  out.latencies.sort((a, b) => a - b);
  out.elapsedS = (performance.now() - t0) / 1000;
  return out;
}

const raceText = (r, gcodeId) => {
  const lat = r.latencies;
  return `${r.mode === 'ending' ? 'while a dwell-only test ran (the handler waits for it to end)' : 'machine idle'}: ` +
    `${r.attempts} attempts in ${fmt(r.elapsedS, 1)} s (test_run '${gcodeId}' + motion_enable(0) in one write): ` +
    `${r.aborted} consumed then 'Test aborted: motion disabled' (median ${lat.length ? lat[Math.floor(lat.length / 2)] : '-'} ms), ` +
    `${r.late} aborted late, ${r.nacked} test_run NACKed, ${r.enableRefused} enable refused` +
    `${r.dwellRefused ? `, ${r.dwellRefused} dwell start refused` : ''}${r.error ? `; stopped: ${r.error}` : ''}`;
};

async function staleStartCheck(H, page, gcodeId, dwellId) {
  await gotoControl(page);
  await page.getByText('Test: idle').waitFor({ timeout: DEVICE_WAIT_MS });
  // First synchronised to the end of a running test, then free-running on an idle machine.
  const races = [];
  races.push(await page.evaluate(raceStartAgainstDisable, { gcodeId, testDataId: 'S27RAW', dwellId, maxAttempts: 150, budgetMs: 60_000 }));
  if (!races[0].stuck && !races[0].error) {
    races.push(await page.evaluate(raceStartAgainstDisable, { gcodeId, testDataId: 'S27RAW', dwellId: null, maxAttempts: 300, budgetMs: 30_000 }));
  }
  const summary = races.map((r) => raceText(r, gcodeId)).join(' | ');
  const race = races.find((r) => r.stuck || r.error) ?? races[races.length - 1];
  if (race.error) throw new Error(`HARNESS: ${summary}`);
  if (!race.stuck) return { hit: false, summary };

  // The disable overtook the start: no abort notification for this attempt.
  await clearToasts(page);
  await page.getByText('Motion: disabled').waitFor({ timeout: 5000 });
  // With motion off Control locks the jogs (#344), so the machine is asked
  // at protocol level: a manual_move NACKed BUSY means the start is stuck
  // pending (app_testManagement busy); MOTION_DISABLED means it was dropped.
  const jogOffAt = await pageNow(page);
  await page.evaluate(async () => {
    const { deviceClient } = await import('/src/device/session.ts');
    return deviceClient.manualMove(0.5, 1).catch(() => false);
  });
  await sleep(page, 500);
  const jogNack = tagged(await logSince(H, page, jogOffAt), 'proto', 'nack').find((e) => /MANUAL_MOVE/.test(e.msg ?? ''));
  const jogOff = jogNack ? `NACKed ${jogNack.data?.reason ?? ''}` : 'not NACKed';
  const markRx = await page.evaluate(() => window.__rawTap.rx.length);
  const tracing = startTrace(page, { ms: 6000, every: 10 });
  await sleep(page, 150);
  await press(page.getByRole('button', { name: 'Enable motion' }));
  const tr = await tracing;
  const enAt = tr.clicks.find((c) => c.label === 'Enable motion')?.t ?? tr.rows[0].t;
  const notesAfter = await page.evaluate((m) => window.__rawTap.rx.slice(m).filter((e) => e.k === 'note').map((e) => e.msg), markRx);
  const statesAfter = await page.evaluate((m) => window.__rawTap.rx.slice(m).filter((e) => e.k === 'state'), markRx);
  const base = tr.rows.filter((r) => r.t <= enAt && Number.isFinite(r.pos)).pop() ?? tr.rows.find((r) => Number.isFinite(r.pos));
  const after = tr.rows.filter((r) => r.t > enAt && Number.isFinite(r.pos));
  const moved = after.reduce((m, r) => Math.max(m, Math.abs(r.pos - base.pos)), 0);
  const firstMove = after.find((r) => Math.abs(r.pos - base.pos) > 0.02);
  const ran = statesAfter.some((s) => s.running === 1) || after.some((r) => r.running);
  const stale =
    `${race.stuck.mode} attempt ${race.stuck.attempt}: test_run ${race.stuck.run.toUpperCase()}ed, motion_enable(0) ${race.stuck.dis.toUpperCase()}ed, ` +
    `no abort notification in 1.8 s (notes ${JSON.stringify(race.stuck.notes)}); a protocol manual_move with motion off: ` +
    `${jogOff}; then 'Enable motion' and nobody else: the machine moved ${fmt(moved)} mm` +
    `${firstMove ? ` (from ${fmt(firstMove.t - enAt, 0)} ms after the click)` : ''}, testRunning ${ran ? 'went true' : 'stayed false'}, ` +
    `notifications ${JSON.stringify(notesAfter)}`;
  if (moved > 0.05 || ran || notesAfter.some((n) => /Test Complete/.test(n))) {
    return { hit: true, fail: true, summary, stale };
  }
  // Nothing ran: the start was dropped. Jogs must be accepted again.
  await setJog(page, 0.5, 1);
  const j = await tracedJog(page, '+ Jog up', 2000);
  return { hit: true, fail: false, summary, stale: `${stale}; a 0.5 mm jog then moved ${fmt(j.travel)} mm` };
}

// ── HIL-SAFE-29: Disable and a jog behind a download ────────────────────────

async function downloadHoldCheck(H, page, name) {
  await page.goto(`${APP_URL}#/runs`);
  const t0 = await pageNow(page);
  await press(rowOf(page, name).getByRole('button', { name: /Download data/i }));
  await page.goto(`${APP_URL}#/control`);
  await page.getByRole('button', { name: '+ Jog up' }).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByText('Motion: enabled').waitFor({ timeout: 5000 });
  await setJog(page, 1, 2);
  const started = tagged(await logSince(H, page, t0), 'proto', 'download-start').length;
  const tracing = startTrace(page, { ms: 120_000, every: 10 });
  await sleep(page, 300);
  await press(page.getByRole('button', { name: '+ Jog up' }));
  await sleep(page, 400);
  await press(page.getByRole('button', { name: 'Disable motion' }));
  const done = await until(page, 'the download to end', async () => {
    const e = await logSince(H, page, t0);
    return [...tagged(e, 'proto', 'download-done'), ...tagged(e, 'proto', 'download-failed')][0] ?? null;
  }, { timeoutMs: 110_000, pollMs: 500 });
  await sleep(page, 2500);
  await stopTrace(page);
  const tr = await tracing;
  const entries = await logSince(H, page, t0);
  const jogAt = tr.clicks.find((c) => c.label === '+ Jog up')?.t;
  const disAt = tr.clicks.find((c) => c.label === 'Disable motion')?.t;
  H.assert(jogAt && disAt, `HARNESS: the clicks were not seen (${JSON.stringify(tr.clicks)})`);
  const dlStart = tagged(entries, 'proto', 'download-start')[0]?.t ?? null;
  const completeAt = tagged(await H.appLogEntries(page), 'proto', 'notification').filter((e) => /Test Complete/.test(e.msg ?? '') && e.t <= t0).pop()?.t ?? null;
  const dlEnd = done.t;
  const after = (t, pred) => entries.find((e) => e.t >= t && pred(e)) ?? null;
  const jogTx = after(jogAt, (e) => e.cat === 'proto' && e.tag === 'tx' && (e.msg ?? '').startsWith('WRITE_MANUAL_MOVE'));
  const jogReply = jogTx ? after(jogTx.t, (e) => e.cat === 'proto' && ['ack', 'nack'].includes(e.tag) && (e.msg ?? '').startsWith('WRITE_MANUAL_MOVE')) : null;
  // Searched from the jog: the Disable skips the operation queue, so its write can be logged
  // in the same millisecond as the click the trace stamps a moment later.
  const disTx = after(jogAt, (e) => e.cat === 'proto' && e.tag === 'tx' && (e.msg ?? '').startsWith('WRITE_MOTION_ENABLE'));
  const disAck = disTx ? after(disTx.t, (e) => e.cat === 'proto' && ['ack', 'nack'].includes(e.tag) && (e.msg ?? '').startsWith('WRITE_MOTION_ENABLE')) : null;
  const base = tr.rows.filter((r) => r.t <= jogAt && Number.isFinite(r.pos)).pop();
  const moveAt = base ? tr.rows.find((r) => r.t > jogAt && Number.isFinite(r.pos) && Math.abs(r.pos - base.pos) > 0.01)?.t ?? null : null;
  const offAt = tr.rows.find((r) => r.t > disAt && r.motion === false)?.t ?? null;
  const ms = (a, b) => (a !== null && b !== null && a !== undefined && b !== undefined ? `${Math.round(a - b)} ms` : 'never');
  H.assert(started > 0 || dlStart !== null, 'HARNESS: the download never started');
  H.assert(jogAt < dlEnd, `HARNESS: the download (${ms(dlEnd, dlStart)}) ended before the jog was pressed`);
  const evidence =
    `download of ${name} (60 s at 1 kHz): ${done.tag}${done.tag === 'download-failed' ? ` '${done.msg}' (${done.data?.nackRetries ?? 0} NACK retries)` : ''} ` +
    `after ${ms(dlEnd, dlStart)} (${done.data?.requests ?? '?'} requests; started ${ms(dlStart, completeAt)} after 'Test Complete!'); ` +
    `'+ Jog up' (1 mm at 2 mm/s) pressed ${ms(jogAt, dlStart)} into it: WRITE_MANUAL_MOVE sent ${ms(jogTx?.t, jogAt)} after the click` +
    `${jogReply ? `, ${jogReply.tag}ed ${ms(jogReply.t, jogAt)} after` : ''}, the axis moved ${moveAt ? `${ms(moveAt, jogAt)} after` : 'never'}; ` +
    `'Disable motion' pressed ${ms(disAt, jogAt)} later: WRITE_MOTION_ENABLE sent ${ms(disTx?.t, disAt)} after the click, ` +
    `${disAck ? `${disAck.tag}ed ${ms(disAck.t, disAt)} after` : 'never answered'}, the state read motion off ${ms(offAt, disAt)} after; ` +
    `download ended ${ms(dlEnd, disAt)} after the Disable click`;
  const disLate = !disAck || disAck.t - disAt > 1500;
  const jogLate = (jogTx && jogTx.t - jogAt > 1000) || (moveAt !== null && moveAt - jogAt > 1000);
  H.assert(
    !disLate && !jogLate,
    `BUG-17: expected Disable to reach the machine within 1.5 s and a jog to run at once or be refused; observed ` +
      `Disable motion${jogLate ? ' and the jog' : ''} waited behind the download on the worker's op chain ` +
      `(DeviceSession.worker.ts downloadTestFile, setMotionEnabled and manualMove all go through runOp; only emergencyStop pre-empts it): ${evidence}`,
  );
  return evidence;
}

/**
 * Not a verdict: whether, and when, run `name`'s recording downloads at all.
 * Presses Download data again until the row reads downloaded (or `budgetMs`
 * passes), and reports each attempt's outcome against the firmware's
 * 'Test Complete!' (`completeAt`, page ms).
 */
async function downloadProbe(H, page, name, completeAt, budgetMs = 120_000) {
  await page.goto(`${APP_URL}#/runs`);
  const t0 = await pageNow(page);
  const attempts = [];
  const rel = (t) => (completeAt ? `+${((t - completeAt) / 1000).toFixed(1)} s` : '?');
  while ((await pageNow(page)) - t0 < budgetMs) {
    if (await rowDownloaded(page, name, { timeoutMs: 2000 })) break;
    const at = await pageNow(page);
    const btn = rowOf(page, name).getByRole('button', { name: /^Download data$/ });
    try {
      await press(btn, { timeout: 10_000 });
    } catch (e) {
      attempts.push(`${rel(at)}: could not press Download data (${e.message.split('\n')[0]})`);
      break;
    }
    const end = await until(page, 'the download attempt ending', async () => {
      const e = await logSince(H, page, at);
      return [...tagged(e, 'proto', 'download-done'), ...tagged(e, 'proto', 'download-failed')][0] ?? null;
    }, { timeoutMs: 150_000, pollMs: 500 }).catch(() => null);
    if (!end) {
      attempts.push(`${rel(at)}: no end logged in 150 s`);
      break;
    }
    attempts.push(
      `${rel(at)}: ${end.tag}${end.tag === 'download-failed' ? ` '${end.msg}'` : ''} after ${((end.t - at) / 1000).toFixed(1)} s ` +
        `(${end.data?.requests ?? '?'} requests, ${end.data?.nackRetries ?? 0} NACK retries)`,
    );
    if (end.tag === 'download-done') break;
    await sleep(page, 2000);
  }
  const csv = (await rowDownloaded(page, name, { timeoutMs: 2000 })) ? await readRunCsv(page, name, 'HIL-EXTRAS-SAFETY-4_probe') : null;
  return `${attempts.join('; ')}; record ${csv ? csvText(csv) : 'not downloaded'}`;
}

// ── HIL-LINK-07: Disconnect with a test running ────────────────────────────

async function disconnectCheck(H, page, dialogs) {
  // The given is a test running with motion enabled: a run the bench motor
  // stalls (motion then off) is no such thing, so it is run again (3 runs in
  // all), then the check is BLOCKED on the bench.
  let name;
  let runAt;
  const stalls = [];
  for (let attempt = 1; ; attempt += 1) {
    const t = await pageNow(page);
    const started = await startRun(page);
    H.assert(started.name, `the test did not start: runner "${started.text}"`);
    name = started.name;
    const seen = await until(page, 'Test: running (or a stall)', async () => {
      if ((await stallsSince(H, page, t)).length) return 'stalled';
      return (await storeView(page)).machineState?.testRunning ? 'running' : null;
    }, { timeoutMs: 5000 });
    const startLog = tagged(await H.appLogEntries(page), 'proto', 'test-started').pop();
    runAt = startLog?.t ?? (await pageNow(page));
    if (seen === 'running') await sleep(page, 3000);
    const st = await stallsSince(H, page, t);
    if (!st.length) break;
    stalls.push(`test ${name}: SERVO_STALL ${fmt((st[0].t - t) / 1000, 1)} s after Run (${await clearBenchStall(page)})`);
    if (attempt >= 3) {
      throw new BenchFault(
        `no test kept running to Disconnect from: ${BENCH_MOTOR}: ${stalls.join('; ')}. ${BENCH_MOTOR_FIX} — expected then: ` +
          'Disconnect with a test running asks first, never stops the test, and after reconnecting the app follows the run again',
      );
    }
    await zeroAtOrigin(H, page);
    await selectOnControl(page, 's-L07-Sample', 'm-L07-Slow');
  }
  if (stalls.length) console.log(`    · LINK-07: after ${stalls.length} test(s) the bench motor stalled: ${stalls.join('; ')}`);
  const posBefore = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
  await page.goto(`${APP_URL}#/connect`);
  const txMark = await page.evaluate(() => window.__rawTap.tx.length);
  const clickAt = await pageNow(page);
  // Disconnect asks first while a test runs (DQ-4), in the app's own dialog; Cancel keeps the link.
  const ask = page.getByRole('dialog', { name: 'Disconnect while a test is running?' });
  await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
  const asked = await ask.waitFor({ timeout: 5000 }).then(() => true, () => false);
  const askText = asked ? ((await ask.innerText()) ?? '').replace(/\s+/g, ' ') : '';
  const heldWhileAsking = (await page.locator('.dot.connected').count()) === 1;
  let heldAfterCancel = null;
  if (asked) {
    await press(ask.getByRole('button', { name: 'Cancel' }));
    await ask.waitFor({ state: 'detached', timeout: 5000 });
    await sleep(page, 500);
    heldAfterCancel = (await page.locator('.dot.connected').count()) === 1;
    await press(page.getByRole('button', { name: 'Disconnect', exact: true }));
    await press(ask.getByTestId('confirm-disconnect'));
  }
  const confirmAt = await pageNow(page);
  await page.locator('.dot.disconnected').waitFor({ timeout: 10_000 });
  await sleep(page, 800);
  const tap = await page.evaluate((m) => ({ tx: window.__rawTap.tx.slice(m), closes: window.__rawTap.closes.slice() }), txMark);
  const closeAt = tap.closes.filter((t) => t >= clickAt)[0] ?? null;
  const disableFrames = tap.tx.filter((f) => f.k === 'write' && f.cmd === 1 && f.d[0] === 0 && (closeAt === null || f.t <= closeAt));
  const wrote = [...new Set(tap.tx.filter((f) => f.k === 'write').map((f) => f.cmd))];
  const ui = await page.evaluate(() => ({
    status: (document.querySelector('.statusbar > .muted')?.textContent ?? '').trim(),
    estop: document.querySelectorAll('[data-testid="estop"]').length,
  }));
  // A few seconds with nobody connected, then Connect again: the control port
  // has no reset line, so whatever the machine was doing it is still doing.
  await sleep(page, 4000);
  await connectToSil(page);
  const back = await until(page, 'the machine state after reconnecting', async () => (await storeView(page)).machineState, { timeoutMs: DEVICE_WAIT_MS });
  const posBack = await page.evaluate(() => globalThis.__madLive?.latest()?.machinePosition ?? null);
  const backAt = await pageNow(page);
  // The app follows the run again once it hears the test still running.
  const followed = await until(page, 'the app following the run again', async () => {
    const run = await page.evaluate(async () => (await import('/src/store/useStore.ts')).useStore.getState().run);
    return run?.testName === name && run.phase === 'running' ? run : null;
  }, { timeoutMs: DEVICE_WAIT_MS }).catch(() => null);
  // Let the program end on the machine (+10 mm at 0.5 mm/s: 20 s).
  await until(page, 'the test ending on the machine', async () => {
    const st = (await storeView(page)).machineState;
    return st && !st.testRunning ? st : null;
  }, { timeoutMs: Math.max(5000, runAt + 30_000 - (await pageNow(page))), pollMs: 250 }).catch(() => null);
  await sleep(page, 1500);
  const row = await rowStatus(page, name);
  let csv = null;
  try {
    await downloadRow(page, name);
    csv = await readRunCsv(page, name, 'HIL-EXTRAS-SAFETY-5_run');
  } catch (e) {
    csv = { rows: 0, err: e.message };
  }
  const offsetS = (confirmAt - runAt) / 1000;
  const kept = csv?.rows ? csv.durS > offsetS + 3 && csv.maxMm - csv.startMm > 9.5 : null;
  const evidence =
    `test ${name} (to +10 mm at 0.5 mm/s, 20 s) running at ${fmt(posBefore)} mm with motion enabled; Disconnect pressed ` +
    `${fmt((clickAt - runAt) / 1000, 1)} s after its start: ${asked ? `asked "${askText}"` : 'no question'} with the link ` +
    `${heldWhileAsking ? 'held' : 'gone'}${heldAfterCancel === null ? '' : `, Cancel ${heldAfterCancel ? 'kept it' : 'dropped it'}`}; ` +
    `native dialogs ${JSON.stringify(dialogs)}; confirmed ${fmt(offsetS, 1)} s in; writes on the socket from the click to its close` +
    `${closeAt ? ` (${closeAt - confirmAt} ms after confirming)` : ' (no close seen)'}: ${wrote.length ? wrote.map((c) => `cmd ${c}`).join(', ') : 'none'}, ` +
    `motion_enable(0) ${disableFrames.length}x; the UI then read '${ui.status}' with ${ui.estop} STOP; Connect again ` +
    `${fmt((backAt - confirmAt) / 1000, 1)} s after found 'Motion: ${back.motionEnabled ? 'enabled' : 'disabled'}', ` +
    `'Test: ${back.testRunning ? 'running' : 'idle'}' at ${fmt(posBack)} mm (${fmt((posBack ?? NaN) - (posBefore ?? NaN))} mm on), ` +
    `the app ${followed ? 'followed the run again' : 'did not follow the run'}; the History row then read '${row}'; the run's record ${csvText(csv)}` +
    `${kept === true ? ` — the machine kept running the test for ${fmt(csv.durS - offsetS, 1)} s after the Disconnect` : ''}` +
    `${kept === false ? ' — the record ends near the Disconnect' : ''}`;
  const problems = [];
  if (!asked) problems.push('Disconnect closed the link without asking');
  else if (!/keeps running on the machine/.test(askText) || !/follows the run again/.test(askText)) {
    problems.push('the question does not say the test keeps running and is followed again after reconnecting');
  }
  if (asked && (!heldWhileAsking || heldAfterCancel === false)) problems.push('the link closed before the Disconnect was confirmed');
  if (disableFrames.length > 0) problems.push(`Disconnect sent motion_enable(0) ${disableFrames.length}x: it must never stop the test`);
  if (kept !== true) problems.push('the machine did not run the test on after the Disconnect');
  if (!followed) problems.push('after reconnecting the app did not follow the run again');
  if (/running/.test(row)) problems.push(`the History row was left '${row}' after the test ended`);
  H.assert(problems.length === 0, `${problems.join('; ')}: ${evidence}`);
  return evidence;
}

// ── Scenarios ───────────────────────────────────────────────────────────────

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  const { assert } = H;

  /** Write `profile` and reboot into it (writeProfile reads it back from the booted machine). */
  const rebootInto = async (page, profile) => {
    const back = await writeProfile(page, profile);
    await H.dismissRebootPrompt(page, { timeoutMs: 8000 }).catch(() => {});
    console.log(`    profile written, rebooted (${back.__reboot?.used ?? 'no change'}) and read back`);
    return page;
  };

  return [
    {
      id: 'HIL-EXTRAS-SAFETY',
      name: 'Safety extras: auto-connect behind the data-folder gate, compressive overload, machine force limit in a test',
      async run() {
        const SCENARIO = 'HIL-EXTRAS-SAFETY';
        const b = verdictBook(H, SCENARIO, ['HIL-SAFE-28', 'HIL-LIMIT-23', 'HIL-LIMIT-22']);
        const bench = H.machine().config;
        assert(bench && typeof bench === 'object', 'the runner has no bench profile (HIL preflight did not run)');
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
        let stopped = null;
        let restoreError = null;
        try {
          // ── SAFE-28 ──
          session = await newSilPage();
          let page = session.page;
          await page.addInitScript(holdDataFolderGate);
          await connectToSil(page);
          await b.check('HIL-SAFE-28', () => gateCheck(H, page));
          await close();

          // ── LIMIT-23: Tensile Force Max under |force| at rest, which reads compressive ──
          page = await open();
          await gotoControl(page);
          const rest = await restForce(page);
          assert(rest, 'no force reading at rest');
          const compressionLimit = 0.5;
          if (!(rest.max < -(compressionLimit + 0.2))) {
            b.benchLimit('HIL-LIMIT-23', `the load cell reads ${fmt(rest.mean)} N at rest, not a compressive load past ` +
              `${compressionLimit} N; a compression fixture is needed to load it`);
          } else {
            page = await rebootInto(page, { ...bench, [FORCE_MAX]: compressionLimit });
            await b.check('HIL-LIMIT-23', () => compressionCheck(H, page, compressionLimit, rest));
            await motionOff(page);
          }

          // ── LIMIT-22: a test with the machine force over Tensile Force Max ──
          const tensionLimit = tensionPastRest(rest);
          page = await rebootInto(page, { ...bench, [FORCE_MAX]: tensionLimit });
          await b.check('HIL-LIMIT-22', () => machineLimitTestCheck(H, page, tensionLimit, rest));
        } catch (err) {
          stopped = err;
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
        if (restoreError) stopped ??= new Error(`could not put the bench profile back: ${restoreError}`);
        b.close(stopped);
      },
    },
    {
      id: 'HIL-EXTRAS-SAFETY-2',
      name: 'Run test between the start ACK and the first Test: running, and a second start into a running test',
      // A second start can hang the protocol cog (BUG-1): only a J1 reset brings it back.
      opensProgrammingPort: true,
      async run() {
        const b = verdictBook(H, 'HIL-EXTRAS-SAFETY-2', ['HIL-TEST-28']);
        const { browser, page } = await newSilPage();
        let stopped = null;
        try {
          await connectToSil(page);
          await chooseDataFolder(page);
          await H.seedProfiles(page, { sample: T28.sampleA, motion: T28.motionA });
          await H.seedProfiles(page, { sample: T28.sampleB, motion: T28.motionB });
          await zeroAtOrigin(H, page);
          await b.check('HIL-TEST-28', () => secondStartCheck(H, page));
        } catch (err) {
          stopped = err;
        } finally {
          await motionOff(page);
          await browser.close();
        }
        b.close(stopped);
      },
    },
    {
      id: 'HIL-EXTRAS-SAFETY-3',
      name: 'A test start ACKed just before a disable, then the next Enable motion',
      async run() {
        const b = verdictBook(H, 'HIL-EXTRAS-SAFETY-3', ['HIL-SAFE-27']);
        const { browser, page } = await newSilPage();
        let stopped = null;
        // The app reloads itself once in a while as it connects (and a dev
        // server reloads it on an update): wait for the page to be loaded,
        // connected and answering before the next step, and run a step whose
        // page.evaluate lost its context to a navigation once more.
        const steady = async () => {
          await page.waitForLoadState('load');
          await page.locator('.dot.connected').waitFor({ timeout: DEVICE_WAIT_MS });
          await awaitResponding(page);
        };
        const step = async (what, fn) => {
          await steady();
          try {
            return await fn();
          } catch (err) {
            if (!/Execution context was destroyed/.test(err?.message ?? '')) throw err;
            console.log(`    HIL-EXTRAS-SAFETY-3: ${what} lost its page to a navigation; once more`);
            await steady();
            return fn();
          }
        };
        try {
          await page.addInitScript(installRawTap, BRIDGE_URL);
          await connectToSil(page);
          // connectToSil leaves the page on Connect; the Test badge is on Control.
          await step('the idle check', async () => {
            await gotoControl(page);
            await H.ensureTestIdle(page);
          });
          await step('the data folder', () => chooseDataFolder(page));
          // The programs, each run once normally to put it on the card: the one the raced
          // starts name (to +3 mm at 1 mm/s), and a 3 s dwell that moves nothing.
          await step('seeding S27-Prog', () =>
            H.seedProfiles(page, { sample: sampleProfile('S27-Sample'), motion: { name: 'S27-Prog', moves: [lin(3, 1)] } }));
          await step('seeding S27-Dwell', () =>
            H.seedProfiles(page, { sample: sampleProfile('S27-Sample'), motion: { name: 'S27-Dwell', moves: [dwell(3000)] } }));
          await step('Zero length at the origin', () => zeroAtOrigin(H, page));
          const names = {};
          for (const prog of ['S27-Dwell', 'S27-Prog']) {
            await selectOnControl(page, 's-S27-Sample', `m-${prog}`);
            const run = await startRun(page);
            assert(run.name, `the ${prog} upload run did not start: runner "${run.text}"`);
            await awaitFinished(page, run.name, 30_000);
            names[prog] = run.name;
          }
          const result = await staleStartCheck(H, page, names['S27-Prog'], names['S27-Dwell']);
          if (!result.hit) {
            b.blocked(
              'HIL-SAFE-27',
              `the race was never won on the bench: ${result.summary}. A firmware debug hook that delays ` +
                'app_motion_run (or a timed injector on the protocol line) must land test_run after ' +
                'app_testManagement_run and motion_enable(0) before app_control_run in one 1 kHz CONTROL tick, then ' +
                "press 'Enable motion' — expected: no 'Test aborted' notification, jogs accepted, and nothing moves for " +
                '5 s (the code keeps the start pending, app_testManagement.c, so the next Enable runs it)',
            );
          } else if (result.fail) {
            b.fail(
              'HIL-SAFE-27',
              'a start ACKed before the disable was kept and ran on the next Enable, unattended ' +
                `(app_testManagement.c keeps triggerTestStart pending until motion is enabled): ${result.summary}; ${result.stale}`,
            );
          } else {
            b.pass('HIL-SAFE-27', `${result.summary}; ${result.stale}`);
          }
        } catch (err) {
          stopped = err;
        } finally {
          await motionOff(page);
          // Hundreds of raced starts and aborts can leave the SD channels'
          // open latch set (BUG-2, BUG-25): reboot, so the next scenario's
          // recording is not judged on this one's leftovers.
          try {
            const r = await H.reboot(page, { j1Fallback: false });
            console.log(`    HIL-EXTRAS-SAFETY-3: rebooted after (${r.used})`);
          } catch (err) {
            stopped ??= new Error(`HARNESS: the reboot after the race failed: ${err.message}`);
          }
          await browser.close();
        }
        b.close(stopped);
      },
    },
    {
      id: 'HIL-EXTRAS-SAFETY-4',
      name: 'Disable motion and a jog pressed while a 60 s recording downloads',
      async run() {
        const b = verdictBook(H, 'HIL-EXTRAS-SAFETY-4', ['HIL-SAFE-29']);
        const { browser, page } = await newSilPage();
        let stopped = null;
        try {
          await connectToSil(page);
          // A fresh machine: no SD channel left open by an earlier scenario (BUG-2, BUG-25).
          const r = await H.reboot(page, { j1Fallback: false });
          console.log(`    fresh machine: rebooted (${r.used})`);
          await chooseDataFolder(page);
          // 60 s: 5 mm out at 1 mm/s, 50 s still, 5 mm back.
          await H.seedProfiles(page, {
            sample: sampleProfile('S29-Sample'),
            motion: { name: 'S29-Long', moves: [lin(5, 1), dwell(50_000), lin(0, 1)] },
          });
          // The check needs the whole 60 s recording: a run the bench motor
          // stalls records only seconds, so it is run again (3 runs in all).
          let run;
          const stalls = [];
          for (let attempt = 1; ; attempt += 1) {
            await zeroAtOrigin(H, page);
            await selectOnControl(page, 's-S29-Sample', 'm-S29-Long');
            const t = await pageNow(page);
            run = await startRun(page);
            assert(run.name, `the 60 s test did not start: runner "${run.text}"`);
            await awaitFinished(page, run.name, 120_000);
            const st = await stallsSince(H, page, t);
            if (!st.length) break;
            const said = tagged(await logSince(H, page, t), 'proto', 'notification').map((e) => e.msg);
            stalls.push(`run ${run.name}: SERVO_STALL ${fmt((st[0].t - t) / 1000, 1)} s in (${JSON.stringify(said)}; ${await clearBenchStall(page)})`);
            if (attempt >= 3) break;
          }
          if (stalls.length >= 3) {
            await b.check('HIL-SAFE-29', async () => {
              throw new BenchFault(
                `no 60 s recording to download: ${BENCH_MOTOR}: ${stalls.join('; ')}. ${BENCH_MOTOR_FIX} — expected then: ` +
                  "'Disable motion' pressed during the 60 s recording's download reaches the machine within 1.5 s, and a jog " +
                  'pressed during it is refused or runs at once',
              );
            });
          } else {
            if (stalls.length) console.log(`    · SAFE-29: after ${stalls.length} run(s) the bench motor stalled: ${stalls.join('; ')}`);
            await b.check('HIL-SAFE-29', () => downloadHoldCheck(H, page, run.name));
          }
          // Not a verdict, for the report: does the 60 s recording download at all?
          try {
            const completeAt = tagged(await H.appLogEntries(page), 'proto', 'notification').filter((e) => /Test Complete/.test(e.msg ?? '')).pop()?.t ?? null;
            console.log(`    · probe (no verdict): the 60 s recording's download, from 'Test Complete!': ${await downloadProbe(H, page, run.name, completeAt)}`);
          } catch (err) {
            console.log(`    · probe (no verdict) could not run: ${err.message}`);
          }
        } catch (err) {
          stopped = err;
        } finally {
          await motionOff(page);
          await browser.close();
        }
        b.close(stopped);
      },
    },
    {
      id: 'HIL-EXTRAS-SAFETY-5',
      name: 'Disconnect while a test runs with motion enabled',
      async run() {
        const b = verdictBook(H, 'HIL-EXTRAS-SAFETY-5', ['HIL-LINK-07']);
        const { browser, page } = await newSilPage();
        const dialogs = [];
        page.on('dialog', (d) => {
          dialogs.push({ type: d.type(), message: d.message() });
          d.accept().catch(() => {});
        });
        let stopped = null;
        try {
          await page.addInitScript(installRawTap, BRIDGE_URL);
          await connectToSil(page);
          await chooseDataFolder(page);
          await H.seedProfiles(page, { sample: sampleProfile('L07-Sample'), motion: { name: 'L07-Slow', moves: [lin(10, 0.5)] } });
          await zeroAtOrigin(H, page);
          await selectOnControl(page, 's-L07-Sample', 'm-L07-Slow');
          await b.check('HIL-LINK-07', () => disconnectCheck(H, page, dialogs));
        } catch (err) {
          stopped = err;
        } finally {
          await motionOff(page);
          await browser.close();
        }
        b.close(stopped);
      },
    },
  ];
}
