/* global window, document, performance, setTimeout, setInterval, clearInterval, navigator, URL, location */
/**
 * Shared steps of HIL-MAIN-CONTROL (e2e/hil/main-control.mjs): main's Control
 * page (#344) on the real machine, protocol 4, the two-port bench.
 *
 *   - A session is one page on the control port with the store's toasts
 *     recorded (safety-probe.mjs recordToasts) and profiles seeded in main's
 *     format (new-motion-lib.mjs seed).
 *   - What Control shows is read in the page (the status banner, the four
 *     badges with their classes and titles, the store's machine state), every
 *     20 ms while a recorder runs, so a transition is timed on the page.
 *   - A reply the machine would not give on demand (a NACK of the reboot or of
 *     a configuration write) is made on the control port's socket: the app's
 *     frame is held back from the bridge and a protocol 4 NACK
 *     [55 00 cmd reason] is fed to the app in its place, so the machine never
 *     sees the command it "refused".
 *   - Motion profiles are authored in the editor (Motion profiles) the way a
 *     user builds them, read back through its Preview and saved.
 *
 * Test-only: lives in e2e/, never in src/.
 */
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, newSilPage, connectToSil, press, enableMotion, waitPageTime, pageClock } from '../fixtures.mjs';
import { recordToasts, toastsSince, pageNow } from './safety-probe.mjs';
import { seed, dropUnsaved, liveSample, machineState, sleep, f3, msg } from './new-motion-lib.mjs';

export const STORE = '/src/store/useStore.ts';
export const LIVE = '/src/store/liveBuffer.ts';

// ── Sessions ──

/** A page on the control port (connected unless `connect: false`), toasts recorded, profiles seeded. */
export async function openSession({ samples = [], motions = [], connect = true } = {}) {
  const { browser, page, errors } = await newSilPage();
  if (connect) await connectToSil(page);
  else {
    await page.goto(`${APP_URL}#/connect`);
    await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
  }
  await recordToasts(page);
  if (samples.length || motions.length) await seed(page, { samples, motions });
  return { browser, page, errors };
}

/** STOP / motion off through the store, never throws. */
export async function safeOff(page) {
  try {
    if (!page || page.isClosed()) return;
    await Promise.race([
      page.evaluate(async (store) => {
        const { useStore } = await import(store);
        const s = useStore.getState();
        if (s.connection !== 'connected') return;
        if (s.machineState?.testRunning) await s.emergencyStop();
        await s.setMotionEnabled(false);
      }, STORE),
      sleep(6000),
    ]);
  } catch {
    /* best effort */
  }
}

export async function closeSession(s) {
  if (!s) return;
  await safeOff(s.page);
  await s.browser.close().catch(() => {});
}

/** Control with a known state. */
export async function gotoControl(page) {
  if (new URL(page.url()).hash !== '#/control') await page.goto(`${APP_URL}#/control`);
  await page.getByText(/^Motion: (enabled|disabled|—)$/).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.getByText(/^Motion: (enabled|disabled)$/).waitFor({ timeout: DEVICE_WAIT_MS });
}

/** Motion off from Control's own button (waits for the badge). */
export async function disableFromControl(page) {
  await gotoControl(page);
  const btn = page.getByRole('button', { name: /^(Disable motion|Clear stall \(disable motion\))$/ });
  if (await btn.count()) {
    await press(btn);
    await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
  }
}

// ── What Control shows ──

/** The status banner, the badges (text, class, title), the motion button and the manual controls. */
export function controlSnap(page) {
  return page.evaluate(() => {
    const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const b = document.querySelector('[data-testid="machine-status"]');
    const badges = {};
    for (const el of document.querySelectorAll('span.badge')) {
      const m = txt(el).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
      if (m) badges[m[1]] = { v: m[2], cls: el.className, title: el.getAttribute('title') };
    }
    const panel = [...document.querySelectorAll('.panel')].find((p) => txt(p.querySelector('h2')) === 'Controls');
    const controls = {};
    if (panel) {
      for (const el of panel.querySelectorAll('button')) controls[txt(el)] = { disabled: el.disabled, title: el.getAttribute('title'), cls: el.className };
      for (const l of panel.querySelectorAll('label.field')) {
        const name = [...l.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
        controls[name] = { disabled: l.querySelector('input')?.disabled ?? null, title: null, cls: '' };
      }
    }
    const motionBtn = Object.entries(controls).find(([k]) => /^(Enable motion|Disable motion|Clear stall \(disable motion\)|Motion …)$/.test(k));
    return {
      banner: b
        ? {
            tone: b.getAttribute('data-tone'),
            role: b.getAttribute('role'),
            title: txt(b.querySelector('.machine-status-title')),
            detail: txt(b.querySelector('.machine-status-detail')),
            hintTestId: b.querySelector('.machine-status-detail')?.getAttribute('data-testid') ?? null,
          }
        : null,
      badges,
      controls,
      motionButton: motionBtn ? { label: motionBtn[0], ...motionBtn[1] } : null,
    };
  });
}

/** The manual controls #344 locks while motion cannot move the gantry. */
export const MOVE_CONTROLS = ['Home', '0.1 mm', '1 mm', '5 mm', '10 mm', '− Jog down', '+ Jog up', 'Jog (mm)', 'Speed (mm/s)'];

/**
 * What the banner must read for the badges beside it (machineStatus.ts), in
 * its priority order unknown > faulted > test running > motion off >
 * restricted > ready.
 */
export function bannerFor(badges, hints = {}) {
  const v = (k) => badges[k]?.v;
  if (!badges.Motion || v('Motion') === '—') {
    return { tone: 'unknown', title: 'Waiting for the machine', detail: 'Controls unlock once the machine reports its state.' };
  }
  if (v('Fault') !== 'NONE') {
    return { tone: 'fault', title: `Faulted: ${v('Fault')}`, detail: `${hints.fault ?? badges.Fault?.title ?? ''} Motion stays off until the fault clears.` };
  }
  if (v('Test') === 'running') {
    return { tone: 'test', title: 'Test running', detail: 'Manual controls are locked during a test. Use STOP (top bar) to halt.' };
  }
  if (v('Motion') === 'disabled') return { tone: 'off', title: 'Motion is off', detail: 'Press Enable motion to jog or home the gantry.' };
  if (v('Restriction') !== 'NONE') {
    return {
      tone: 'restricted',
      title: `Restricted: ${v('Restriction')}`,
      detail: `${badges.Restriction?.title ?? ''} The gantry moves at reduced speed until it clears.`,
    };
  }
  return { tone: 'ready', title: 'Ready', detail: 'Motion is on. Jog, home, or start a test.' };
}

/** The tone class each badge must carry for its value (Control.tsx). */
export function badgeToneProblems(badges) {
  const bad = [];
  const has = (k, c) => new RegExp(`\\b${c}\\b`).test(badges[k]?.cls ?? '');
  const v = (k) => badges[k]?.v;
  if (v('Motion') === '—') return bad;
  if (v('Motion') === 'enabled' && !has('Motion', 'tone-ok')) bad.push(`Motion: enabled is '${badges.Motion.cls}', not tone-ok`);
  if (v('Motion') === 'disabled' && !has('Motion', 'tone-warn')) bad.push(`Motion: disabled is '${badges.Motion.cls}', not tone-warn`);
  if (v('Test') === 'running' && !has('Test', 'tone-info')) bad.push(`Test: running is '${badges.Test.cls}', not tone-info`);
  if (v('Fault') === 'NONE' && !has('Fault', 'tone-ok')) bad.push(`Fault: NONE is '${badges.Fault?.cls}', not tone-ok`);
  if (v('Fault') && v('Fault') !== 'NONE' && !has('Fault', 'tone-danger')) bad.push(`Fault: ${v('Fault')} is '${badges.Fault.cls}', not tone-danger`);
  if (v('Restriction') === 'NONE' && !has('Restriction', 'tone-ok')) bad.push(`Restriction: NONE is '${badges.Restriction?.cls}', not tone-ok`);
  if (v('Restriction') && v('Restriction') !== 'NONE' && !has('Restriction', 'tone-warn')) bad.push(`Restriction: ${v('Restriction')} is '${badges.Restriction.cls}', not tone-warn`);
  return bad;
}

/**
 * Record what Control shows every 20 ms (one row per change): the banner, the
 * badges and the store's machine state, with the page's wall-clock time.
 */
export function startUiRec(page, key) {
  return page.evaluate(
    async ({ key, store }) => {
      const { useStore } = await import(store);
      const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const rec = { rows: [], last: '' };
      const snap = () => {
        const b = document.querySelector('[data-testid="machine-status"]');
        const badges = {};
        for (const el of document.querySelectorAll('span.badge')) {
          const m = txt(el).match(/^(Motion|Test|Fault|Restriction): (.*)$/);
          if (m) badges[m[1]] = { v: m[2], cls: el.className, title: el.getAttribute('title') };
        }
        const st = useStore.getState().machineState;
        return {
          route: location.hash,
          banner: b
            ? { tone: b.getAttribute('data-tone'), title: txt(b.querySelector('.machine-status-title')), detail: txt(b.querySelector('.machine-status-detail')) }
            : null,
          badges,
          state: st ? { m: Boolean(st.motionEnabled), t: Boolean(st.testRunning), f: st.faultedReason, r: st.restrictedReason } : null,
        };
      };
      rec.timer = setInterval(() => {
        const s = snap();
        const k = JSON.stringify(s);
        if (k !== rec.last) {
          rec.last = k;
          rec.rows.push({ t: performance.timeOrigin + performance.now(), ...s });
        }
      }, 20);
      globalThis[`__ccUi_${key}`] = rec;
    },
    { key, store: STORE },
  );
}

export function stopUiRec(page, key) {
  return page.evaluate((key) => {
    const rec = globalThis[`__ccUi_${key}`];
    if (!rec) return [];
    clearInterval(rec.timer);
    globalThis[`__ccUi_${key}`] = null;
    return rec.rows;
  }, key);
}

// ── The app log ──

export const appLogSince = (page, t0) =>
  page.evaluate((t) => (globalThis.__madLog?.snapshot()?.entries ?? []).filter((e) => e.t >= t), t0);

/** Outgoing writes that start, upload or enable a test (the 'nothing was sent' set). */
export const RUN_TX = /^WRITE_(MOTION_ENABLE|SAMPLE_PROFILE|TEST_MOVE|TEST_RUN|TEST_WAVEFORM|GAUGE)/;
export const txMatching = (entries, re) => entries.filter((e) => e.cat === 'proto' && e.tag === 'tx' && re.test(String(e.msg ?? '')));

// ── Live position ──

/** Sample the live machine position for `ms` (every 50 ms): { min, max, n }. */
export function holdStill(page, ms) {
  return page.evaluate(async (ms) => {
    const xs = [];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const s = globalThis.__madLive?.latest();
      if (s && Number.isFinite(s.machinePosition)) xs.push(s.machinePosition);
      await new Promise((r) => setTimeout(r, 50));
    }
    return { min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
  }, ms);
}

/**
 * Jog `mm` through the store at `speed` and wait until the encoder has been
 * still for 0.5 s within `tolMm` of the target (or throw). Motion must be on.
 */
export async function jogTo(page, mm, speed = 5, { tolMm = 0.01 } = {}) {
  const p0 = (await liveSample(page))?.machinePosition;
  const ok = await page.evaluate(async ({ store, mm, speed }) => (await (await import(store)).useStore.getState().manualMove(mm, speed)).outcome === 'accepted', { store: STORE, mm, speed });
  if (!ok) throw new Error(`a ${mm} mm jog at ${speed} mm/s was refused`);
  const clock = await pageClock(page);
  let last = NaN;
  let still = 0;
  for (;;) {
    await waitPageTime(page, 100);
    const q = (await liveSample(page))?.machinePosition;
    still = Math.abs(q - last) < 0.0005 ? still + 1 : 0;
    last = q;
    if (Math.abs(q - (p0 + mm)) < tolMm && still >= 5) return q;
    const st = await machineState(page);
    if (st?.faultedReason) throw new Error(`the jog faulted (${st.faultedReason}) at ${f3(q)} mm`);
    if ((await clock.elapsed()) > (Math.abs(mm) / speed) * 1000 + 8000) throw new Error(`a ${mm} mm jog never settled (at ${f3(q)}, from ${f3(p0)})`);
  }
}

/** Machine position to `target` (mm) at `speed`, motion on. */
export async function goMachine(page, target, speed = 5) {
  const p = (await liveSample(page))?.machinePosition;
  if (!Number.isFinite(p)) throw new Error('no live position');
  if (Math.abs(target - p) < 0.002) return p;
  return jogTo(page, target - p, speed);
}

/** Press Zero length on Control and wait until Sample Position reads 0 on the live stream. */
export async function zeroLengthHere(page) {
  await gotoControl(page);
  await press(page.getByRole('button', { name: 'Zero length' }));
  const clock = await pageClock(page);
  for (;;) {
    const s = await liveSample(page);
    if (s && Math.abs(s.samplePosition) < 0.0005) break;
    if ((await clock.elapsed()) > 5000) throw new Error(`Zero length did not take (Sample ${f3(s?.samplePosition)})`);
    await waitPageTime(page, 50);
  }
  // The runner reads the gauge from the store's throttled copy.
  await waitPageTime(page, 600);
}

/** Motion on from Control, where the carriage is. */
export async function motionOn(page) {
  await gotoControl(page);
  await enableMotion(page);
  await page.getByText('Motion: enabled').waitFor({ timeout: DEVICE_WAIT_MS });
}

// ── The runner ──

/** The runner's limit warnings: [{ id, source, text }] (text without the source tag). */
export function readWarnings(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="limit-warnings"] li')].map((li) => {
      const src = (li.querySelector('.limit-source')?.textContent ?? '').trim();
      const all = (li.textContent ?? '').replace(/\s+/g, ' ').trim();
      return { id: li.getAttribute('data-issue'), source: src, text: all.startsWith(src) ? all.slice(src.length).trim() : all };
    }),
  );
}

/** The limit box's title, or null when there is none. */
export const warningsTitle = (page) =>
  page.evaluate(() => document.querySelector('[data-testid="limit-warnings"] .limit-warnings-title')?.textContent?.trim() ?? null);

/** The runner's message line (spans beside Run test). */
export function runnerSays(page) {
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="run-test"]');
    return [...(b?.parentElement?.querySelectorAll('span.muted') ?? [])]
      .map((s) => (s.textContent ?? '').trim())
      .filter((t) => t && t !== 'Connect a device to run.')
      .join(' | ');
  });
}

/** The 'Run past the limits?' dialog now: null when closed, else { items, buttons }. */
export function limitDialog(page) {
  return page.evaluate(() => {
    const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => (x.querySelector('h2')?.textContent ?? '').trim() === 'Run past the limits?');
    if (!d) return null;
    return {
      items: [...d.querySelectorAll('.limit-confirm-list li')].map((li) => (li.textContent ?? '').trim()),
      buttons: [...d.querySelectorAll('button')].map((b) => ({ text: (b.textContent ?? '').trim(), testid: b.getAttribute('data-testid') })),
    };
  });
}

/** The test runs in the data folder (OPFS testRuns/*.json, not index.json): { name: status }. */
export function runRecords(page) {
  return page.evaluate(async (dir) => {
    const out = {};
    try {
      const root = await navigator.storage.getDirectory();
      const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
      for await (const [name, h] of runs.entries()) {
        if (h.kind !== 'file' || !/^\d+\.json$/.test(name)) continue;
        try {
          const j = JSON.parse(await (await h.getFile()).text());
          out[j.testName ?? name] = { status: j.status, completedAt: j.completedAt ?? null, errorMessage: j.errorMessage ?? null };
        } catch {
          out[name] = null;
        }
      }
    } catch {
      /* no runs yet */
    }
    return out;
  }, OPFS_DIR);
}

/** One run's record (OPFS testRuns/<name>.json), or null. */
export function runRecord(page, name) {
  return page.evaluate(
    async ({ dir, name }) => {
      try {
        const root = await navigator.storage.getDirectory();
        const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
        return JSON.parse(await (await (await runs.getFileHandle(`${name}.json`)).getFile()).text());
      } catch {
        return null;
      }
    },
    { dir: OPFS_DIR, name },
  );
}

/** Whether `testRuns/<file>` exists. */
export function runFileExists(page, file) {
  return page.evaluate(
    async ({ dir, file }) => {
      try {
        const root = await navigator.storage.getDirectory();
        const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
        await runs.getFileHandle(file);
        return true;
      } catch {
        return false;
      }
    },
    { dir: OPFS_DIR, file },
  );
}

/**
 * Poll in the page every `everyMs` until stopped: the store's testRunning and
 * the run record's status. Rows are kept only on change.
 */
export function startRunWatch(page, key, name, everyMs = 200) {
  return page.evaluate(
    async ({ key, name, everyMs, dir, store }) => {
      const { useStore } = await import(store);
      const rec = { rows: [], last: '', stop: false };
      globalThis[`__ccRun_${key}`] = rec;
      const read = async () => {
        try {
          const root = await navigator.storage.getDirectory();
          const runs = await (await root.getDirectoryHandle(dir)).getDirectoryHandle('testRuns');
          const j = JSON.parse(await (await (await runs.getFileHandle(`${name}.json`)).getFile()).text());
          return { status: j.status, completedAt: j.completedAt ?? null };
        } catch {
          return { status: '(none)', completedAt: null };
        }
      };
      (async () => {
        while (!rec.stop) {
          const st = useStore.getState().machineState;
          const r = await read();
          const row = { running: st ? Boolean(st.testRunning) : null, status: r.status, completedAt: r.completedAt, route: location.hash };
          const k = JSON.stringify(row);
          if (k !== rec.last) {
            rec.last = k;
            rec.rows.push({ t: performance.timeOrigin + performance.now(), ...row });
          }
          await new Promise((r2) => setTimeout(r2, everyMs));
        }
      })();
    },
    { key, name, everyMs, dir: OPFS_DIR, store: STORE },
  );
}

export function stopRunWatch(page, key) {
  return page.evaluate((key) => {
    const rec = globalThis[`__ccRun_${key}`];
    if (!rec) return [];
    rec.stop = true;
    return rec.rows;
  }, key);
}

// ── Replies the machine would not give on demand ──

/**
 * Arm a one-shot NACK for the next WRITE `cmd` the app sends on the control
 * port: that frame is held back from the bridge (the machine never sees it),
 * the bridge's write acknowledgement is stood in for when nothing else of the
 * chunk is sent, and [55 00 cmd reason] is fed to the app as the reply
 * ([55 01 cmd], an ACK, with `ack: true`).
 */
export function armNack(page, cmd, reason, { ack = false } = {}) {
  return page.evaluate(
    ({ cmd, reason, ack }) => {
      window.__ccNack = { cmd, reason, ack, hits: [] };
      const ws = window.__silCurrentWs;
      if (!ws) throw new Error('HARNESS: no control-port socket to arm');
      if (ws.__ccArmed) return;
      ws.__ccArmed = true;
      const send = ws.send.bind(ws);
      ws.send = (data) => {
        const arm = window.__ccNack;
        if (!arm || typeof data === 'string') return send(data);
        const bytes =
          data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset ?? 0, data.byteLength);
        let i = 0;
        let cut = null;
        while (i < bytes.length) {
          if (bytes[i] === 0x55 && bytes[i + 1] === 0x00) {
            i += 3;
          } else if (bytes[i] === 0x55 && bytes[i + 1] === 0x01 && i + 4 < bytes.length) {
            const len = bytes[i + 3] | (bytes[i + 4] << 8);
            const end = i + 6 + len;
            if (bytes[i + 2] === arm.cmd) {
              cut = [i, end];
              break;
            }
            i = end;
          } else {
            i += 1;
          }
        }
        if (!cut) return send(data);
        window.__ccNack = null;
        arm.hits.push({ t: performance.timeOrigin + performance.now(), held: Array.from(bytes.slice(cut[0], cut[1])) });
        window.__ccNackDone = arm;
        const rest = new Uint8Array(bytes.length - (cut[1] - cut[0]));
        rest.set(bytes.slice(0, cut[0]), 0);
        rest.set(bytes.slice(cut[1]), cut[0]);
        if (rest.length) send(rest);
        else setTimeout(() => ws.onmessage?.({ data: JSON.stringify({ ack: true }) }), 1);
        const reply = arm.ack ? [0x55, 0x01, arm.cmd] : [0x55, 0x00, arm.cmd, arm.reason];
        setTimeout(() => ws.onmessage?.({ data: new Uint8Array(reply).buffer }), 15);
        return undefined;
      };
    },
    { cmd, reason, ack },
  );
}

/**
 * Arm a one-shot ACK for the next WRITE `cmd`: the frame is held back from
 * the bridge, so the machine never sees it, and [55 01 cmd] is fed to the app
 * as if the machine had accepted it (armNack's mechanism).
 */
export const armAck = (page, cmd) => armNack(page, cmd, 0, { ack: true });

/** The frame the last armed NACK held back, or null if none was hit. */
export const nackHit = (page) => page.evaluate(() => window.__ccNackDone?.hits?.[0] ?? null);
export const disarmNack = (page) => page.evaluate(() => { window.__ccNack = null; }).catch(() => {});

// ── Buttons over time ──

/**
 * Click `selector` in the page and record its text (and spinner) every 25 ms
 * for `ms`: [[ms after the click, text, spinner]] on change.
 */
export function clickAndWatchText(page, selector, ms) {
  return page.evaluate(
    async ({ selector, ms }) => {
      const el = document.querySelector(selector);
      if (!el) return { error: `no ${selector}` };
      const rows = [];
      let last = '';
      const t0 = performance.now();
      el.click();
      while (performance.now() - t0 < ms) {
        const cur = document.querySelector(selector);
        const row = [(cur?.textContent ?? '(gone)').trim(), cur ? cur.querySelectorAll('.spinner').length : 0, cur ? cur.disabled : null];
        const k = JSON.stringify(row);
        if (k !== last) {
          last = k;
          rows.push([Math.round(performance.now() - t0), ...row]);
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      return { rows };
    },
    { selector, ms },
  );
}

// ── The motion-profile editor ──

const fieldIn = (scope, label) => scope.locator('label.field').filter({ hasText: label }).locator('input, select').first();

/**
 * Build a motion profile in Motion profiles and save it.
 * sets: [{ executions, moves: [{ type: 'linear', position, velocity } |
 * { type: 'sine', amplitude, frequency } | { type: 'sigmoid', position,
 * velocity, acceleration } | { type: 'chirp', amplitude, start, end,
 * duration }] }]. `before(page)` runs once the moves are typed, before the
 * Preview (to read the editor). `startMm` is the Sample position the run
 * will start from (the plan's time and distance are planned from there, as
 * the runner plans them). Returns { id, preview, readouts, profile, time,
 * distance, durationS, extra }.
 */
export async function authorProfile(page, name, sets, { before = null, save = true, startMm = 0 } = {}) {
  await dropUnsaved(page);
  await page.goto(`${APP_URL}#/about`);
  await page.goto(`${APP_URL}#/create`);
  await page.getByRole('heading', { name: 'Motion profiles' }).waitFor({ timeout: DEVICE_WAIT_MS });
  await page.locator('label.field').filter({ hasText: /^\s*Name\s*$/ }).locator('input').fill(name);
  for (let si = 0; si < sets.length; si += 1) {
    if (si > 0) await press(page.getByRole('button', { name: '+ Add set' }));
    const card = page.locator('.set-card').nth(si);
    if ((sets[si].executions ?? 1) !== 1) await fieldIn(card, 'Executions').fill(String(sets[si].executions));
    const moves = sets[si].moves;
    for (let mi = 0; mi < moves.length; mi += 1) {
      if (mi > 0) await press(card.getByRole('button', { name: '+ Add move' }));
      const row = card.locator('.move-row').nth(mi);
      const m = moves[mi];
      if (m.type === 'linear') {
        await row.locator('select').first().selectOption('linear');
        await fieldIn(row, 'Position (mm)').fill(String(m.position));
        await fieldIn(row, 'Velocity (mm/s)').fill(String(m.velocity));
      } else {
        await row.locator('select').first().selectOption('math');
        await row.locator('label.field').filter({ hasText: 'Waveform' }).locator('select').selectOption(m.type);
        if (m.type === 'sine') {
          await fieldIn(row, 'Amplitude (mm)').fill(String(m.amplitude));
          await fieldIn(row, 'Frequency (Hz)').fill(String(m.frequency));
        } else if (m.type === 'chirp') {
          await fieldIn(row, 'Amplitude (mm)').fill(String(m.amplitude));
          await fieldIn(row, 'Start (Hz)').fill(String(m.start));
          await fieldIn(row, 'End (Hz)').fill(String(m.end));
          await fieldIn(row, 'Duration (s)').fill(String(m.duration));
        } else {
          await fieldIn(row, 'Position (mm)').fill(String(m.position));
          await fieldIn(row, 'Velocity (mm/s)').fill(String(m.velocity));
          await fieldIn(row, 'Acceleration (mm/s²)').fill(String(m.acceleration));
        }
      }
    }
  }
  // Settle every field (NumberField passes the number on blur too).
  await page.locator('h1').first().click();
  const readouts = await page.evaluate(() =>
    [...document.querySelectorAll('.move-row')].map((r) => {
      const span = [...r.querySelectorAll('span.muted')].pop();
      return span ? { text: (span.textContent ?? '').replace(/\s+/g, ' ').trim(), cls: span.className, title: span.getAttribute('title') } : null;
    }),
  );
  const extra = before ? await before(page) : null;
  await press(page.getByRole('button', { name: 'Preview G-code' }));
  const pre = page.locator('pre.code-block');
  await pre.waitFor({ timeout: DEVICE_WAIT_MS });
  const preview = (await pre.textContent()) ?? '';
  await page.keyboard.press('Escape');
  await pre.waitFor({ state: 'detached', timeout: 5000 });
  if (!save) return { preview, readouts, extra };
  await press(page.getByTestId('save-motion-profile'));
  await page.getByTestId('create-message').filter({ hasText: /^Saved/ }).waitFor({ timeout: DEVICE_WAIT_MS });
  const saved = await page.evaluate(async ({ name, startMm }) => {
    const { dataStore } = await import('/src/storage/DataStore.ts');
    const e = (await dataStore.getMotionProfiles()).find((p) => p.name === name);
    if (!e) return null;
    const { generateTestGcode } = await import('/src/domain/testProfile.ts');
    const g = generateTestGcode({ ...e.profile, sampleProfile: {} }, startMm);
    return { id: e.id, profile: e.profile, time: g.time, distance: g.distance, durationS: g.durationS };
  }, { name, startMm });
  if (!saved) throw new Error(`the saved profile '${name}' is not in the data folder`);
  return { ...saved, preview, readouts, extra };
}

/** The preview's G-code lines without comments, and the raw lines. */
export const gcodeLines = (text) => text.split('\n').map((l) => l.replace(/;.*$/, '').trim()).filter(Boolean);
export const rawLines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

// ── Small things ──

export const LOCAL_TIME = /^\d{1,2}:\d{2}:\d{2}(\s?[AaPp]\.?\s?[Mm]\.?)?$/;
export { toastsSince, pageNow, f3, msg, sleep };
