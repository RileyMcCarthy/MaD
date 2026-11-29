/* global navigator, performance, CanvasRenderingContext2D, FileSystemFileHandle, DOMException, setTimeout, console, process, Buffer, URL */
/**
 * Page helpers for HIL-UI-WORKFLOWS (e2e/hil/ui-workflows.mjs): verdict
 * bookkeeping, the data folder (OPFS) as the app sees it, the screens'
 * fields and messages, every toast the store raised, the text uPlot draws on
 * its canvases, and the built, versioned app bundle (a service worker and a
 * versions.json beside it) that SET-07 and ABOUT-01 need.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, DEVICE_WAIT_MS, OPFS_DIR, press, pageClock, waitPageTime } from '../fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONTROL = resolve(HERE, '..', '..');
export const REPO = resolve(CONTROL, '..', '..');
const ARTIFACTS = join(HERE, '..', 'artifacts');

export const errText = (err) => (err instanceof Error ? err.message : String(err));
export const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Verdict bookkeeping ─────────────────────────────────────────────────────

/** One verdict per behaviour id, whatever happens: `finish` FAILs every id left without one. */
export function makeBook(v, ids) {
  const done = new Set();
  const once = (id, fn) => {
    if (!ids.includes(id)) throw new Error(`${id} is not one of this scenario's behaviours`);
    if (done.has(id)) return;
    done.add(id);
    fn();
  };
  return {
    pass: (id, note = '') => once(id, () => v.pass(id, note)),
    fail: (id, note) => once(id, () => v.fail(id, note)),
    blocked: (id, note) => once(id, () => v.blocked(id, note)),
    benchLimit: (id, note) => once(id, () => v.benchLimit(id, note)),
    has: (id) => done.has(id),
    finish(why) {
      for (const id of ids) {
        if (!done.has(id)) {
          done.add(id);
          v.fail(id, `not checked: ${why || 'the scenario ended before this check'}`);
        }
      }
    },
  };
}

/** The parts of one behaviour, judged together: PASS only when every part held. */
export function parts() {
  const list = [];
  return {
    ok(text) {
      list.push({ ok: true, text });
    },
    bad(text) {
      list.push({ ok: false, text });
    },
    /** Record `cond` as a part; returns it. */
    expect(cond, text, badText) {
      list.push({ ok: Boolean(cond), text: cond ? text : (badText ?? text) });
      return Boolean(cond);
    },
    get failed() {
      return list.some((x) => !x.ok);
    },
    /** Record the verdict of `id` in `book` from the parts. */
    record(book, id) {
      const bad = list.filter((x) => !x.ok).map((x) => x.text);
      const good = list.filter((x) => x.ok).map((x) => x.text);
      if (list.length === 0) book.fail(id, 'no part of it was checked');
      else if (bad.length) book.fail(id, `${bad.join(' | ')}${good.length ? ` [held: ${good.join('; ')}]` : ''}`);
      else book.pass(id, good.join('; '));
    },
  };
}

/** Run `fn(p)` for behaviour `id` and record its parts; a throw is a failed part, never the scenario's end. */
export async function judge(book, id, fn, p = parts()) {
  try {
    await fn(p);
  } catch (err) {
    p.bad(`stopped: ${errText(err)}`);
  }
  p.record(book, id);
}

/** Keep `data` with the scenario's artifacts (e2e/artifacts/<name>.json). Diagnostics never fail a run. */
export function saveArtifact(name, data) {
  try {
    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(join(ARTIFACTS, `${name}.json`), typeof data === 'string' ? data : JSON.stringify(data, null, 1));
  } catch {
    /* best effort */
  }
}

// ── Waiting ─────────────────────────────────────────────────────────────────

/** Poll `probe` on the page's clock until it returns something truthy. */
export async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const clock = await pageClock(page);
  for (;;) {
    const got = await probe();
    if (got) return got;
    if ((await clock.elapsed()) >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await waitPageTime(page, pollMs);
  }
}

// ── The data folder (OPFS) ──────────────────────────────────────────────────

/** The file names in `<dir>/<sub>` (none when it does not exist). */
export function opfsList(page, sub, dir = OPFS_DIR) {
  return page.evaluate(
    async ({ dir, sub }) => {
      const root = await navigator.storage.getDirectory();
      try {
        let d = await root.getDirectoryHandle(dir);
        for (const part of sub.split('/').filter(Boolean)) d = await d.getDirectoryHandle(part);
        const out = [];
        for await (const [name, h] of d.entries()) if (h.kind === 'file') out.push(name);
        return out.sort();
      } catch {
        return [];
      }
    },
    { dir, sub },
  );
}

/** The text of `<dir>/<path>`, or null. */
export function opfsRead(page, path, dir = OPFS_DIR) {
  return page.evaluate(
    async ({ dir, path }) => {
      const root = await navigator.storage.getDirectory();
      try {
        let d = await root.getDirectoryHandle(dir);
        const parts = path.split('/');
        const file = parts.pop();
        for (const part of parts) d = await d.getDirectoryHandle(part);
        return await (await (await d.getFileHandle(file)).getFile()).text();
      } catch {
        return null;
      }
    },
    { dir, path },
  );
}

/** Write `text` to `<dir>/<path>`, creating folders. Uses the ORIGINAL createWritable, even while a test swaps it. */
export function opfsWrite(page, path, text, dir = OPFS_DIR) {
  return page.evaluate(
    async ({ dir, path, text }) => {
      const root = await navigator.storage.getDirectory();
      let d = await root.getDirectoryHandle(dir, { create: true });
      const parts = path.split('/');
      const file = parts.pop();
      for (const part of parts) d = await d.getDirectoryHandle(part, { create: true });
      const fh = await d.getFileHandle(file, { create: true });
      const create = globalThis.__uiwCreateWritable ?? FileSystemFileHandle.prototype.createWritable;
      const w = await create.call(fh);
      await w.write(text);
      await w.close();
    },
    { dir, path, text },
  );
}

/** Remove `<dir>/<path>`; true when it was there. */
export function opfsRemove(page, path, dir = OPFS_DIR) {
  return page.evaluate(
    async ({ dir, path }) => {
      const root = await navigator.storage.getDirectory();
      try {
        let d = await root.getDirectoryHandle(dir);
        const parts = path.split('/');
        const file = parts.pop();
        for (const part of parts) d = await d.getDirectoryHandle(part);
        await d.removeEntry(file);
        return true;
      } catch {
        return false;
      }
    },
    { dir, path },
  );
}

/** Every `<sub>/*.json` in the folder, parsed (unparseable files as null). */
export async function opfsJsonAll(page, sub, dir = OPFS_DIR) {
  const out = {};
  for (const name of await opfsList(page, sub, dir)) {
    if (!name.endsWith('.json')) continue;
    const text = await opfsRead(page, `${sub}/${name}`, dir);
    try {
      out[name] = JSON.parse(text);
    } catch {
      out[name] = null;
    }
  }
  return out;
}

/**
 * Make every file write in the page fail, as a full disk or a revoked
 * permission does: `createWritable` rejects with a QuotaExceededError.
 * `restoreWrites` puts the real one back.
 */
export const INJECTED_STORAGE_ERROR = 'HIL injected storage failure (disk full)';
export function breakWrites(page) {
  return page.evaluate((message) => {
    globalThis.__uiwCreateWritable ??= FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function createWritable() {
      throw new DOMException(message, 'QuotaExceededError');
    };
  }, INJECTED_STORAGE_ERROR);
}
export function restoreWrites(page) {
  return page
    .evaluate(() => {
      if (globalThis.__uiwCreateWritable) FileSystemFileHandle.prototype.createWritable = globalThis.__uiwCreateWritable;
    })
    .catch(() => {});
}

// ── Screens ─────────────────────────────────────────────────────────────────

/** A `label.field` control by the start of its label text. */
export const fieldIn = (scope, label) =>
  scope.locator('label.field', { hasText: new RegExp(`^\\s*${esc(label)}`) }).locator('input, select, textarea').first();

/** The direct text of each `label.field` in `scope` (the label, not its control). */
export function fieldLabels(scope) {
  return scope.evaluate((el) =>
    [...el.querySelectorAll('label.field')].map((l) =>
      [...l.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join('')
        .trim(),
    ),
  );
}

export const navTo = async (page, route) => {
  await page.goto(`${APP_URL}#/${route}`);
  await page.locator('nav.nav').waitFor({ timeout: DEVICE_WAIT_MS });
};

/** Leave and come back, so a screen mounts afresh (its local state and its lists reload). */
export async function remount(page, route) {
  const other = route === 'about' ? 'settings' : 'about';
  await navTo(page, other);
  await page.locator('h1', { hasText: other === 'about' ? 'About' : 'Settings' }).waitFor({ timeout: DEVICE_WAIT_MS });
  await navTo(page, route);
}

/** The panel whose h2 is exactly `title`. */
export const panelTitled = (page, title) =>
  page.locator('.panel').filter({ has: page.locator('h2', { hasText: new RegExp(`^${esc(title)}$`) }) });

/** The Test runner's panel on Runs. */
export const runnerPanel = (page) => panelTitled(page, 'New test');

/** History's row for run `testName`. */
export const runRow = (page, testName) =>
  page.locator('tbody tr', { has: page.locator('td:first-child', { hasText: new RegExp(`^${esc(testName)}$`) }) });

/** Choose the option of `select` whose text contains `text`; returns its text. */
export async function selectByText(select, text) {
  const option = select.locator('option', { hasText: text }).first();
  await option.waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
  const value = await option.getAttribute('value');
  await select.selectOption(value ?? '');
  return (await option.textContent())?.trim();
}

/** The texts of a select's options. */
export const optionTexts = (select) => select.locator('option').allTextContents();

/** Open the G-code preview with `button`, read it, and close it again. */
export async function readPreview(page, button) {
  await press(button);
  const code = page.locator('.modal pre.code-block').first();
  await code.waitFor({ timeout: DEVICE_WAIT_MS });
  const text = await code.innerText();
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
  return text;
}

/** The G-code lines that move or wait, comments dropped. */
export const motionLines = (gcode) =>
  gcode
    .split('\n')
    .map((l) => l.replace(/;.*$/, '').trim())
    .filter((l) => /^G(0|1|4|90|91|123)\b/.test(l));

// ── Dialogs, downloads, toasts ──────────────────────────────────────────────

/**
 * Answer every `window.confirm`/`alert` from a plan (accept or dismiss, in
 * order; dismiss when the plan is empty) and remember each one.
 */
export function dialogRecorder(page) {
  const seen = [];
  const plan = [];
  page.on('dialog', async (d) => {
    const answer = plan.length ? plan.shift() : 'dismiss';
    seen.push({ type: d.type(), message: d.message(), answer });
    try {
      if (answer === 'accept') await d.accept();
      else await d.dismiss();
    } catch {
      /* the page went away */
    }
  });
  return {
    seen,
    /** Queue answers for the next dialogs. */
    plan: (...answers) => plan.push(...answers),
    /** Drop answers no dialog used. */
    clearPlan: () => plan.splice(0),
    since: (n) => seen.slice(n),
    get count() {
      return seen.length;
    },
  };
}

/** Every download the page starts, as `{ name, text }` (read at once: Playwright deletes it on close). */
export function downloadRecorder(page) {
  const seen = [];
  page.on('download', async (d) => {
    const row = { name: d.suggestedFilename(), text: null };
    seen.push(row);
    try {
      const path = await d.path();
      row.text = path ? readFileSync(path, 'utf8') : null;
    } catch (err) {
      row.error = errText(err);
    }
  });
  return {
    seen,
    since: (n) => seen.slice(n),
    get count() {
      return seen.length;
    },
  };
}

/** Record every notification the store raises from now on (a toast dismisses itself after 4-8 s). */
export async function installToastProbe(page) {
  await page.evaluate(async () => {
    if (globalThis.__uiwToasts) return;
    const { useStore } = await import('/src/store/useStore.ts');
    const list = [];
    globalThis.__uiwToasts = list;
    const seen = new Set();
    const take = (s) => {
      for (const n of s.notifications) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        list.push({ type: n.Type, msg: n.Message, t: performance.timeOrigin + performance.now() });
      }
    };
    take(useStore.getState());
    useStore.subscribe(take);
  });
}
export const pageNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());
/** Toasts raised since page time `t0`. */
export const toastsSince = (page, t0) =>
  page.evaluate((t) => (globalThis.__uiwToasts ?? []).filter((x) => x.t >= t), t0);

/** The store, as the screens render it (dev-server pages only). */
export function storeView(page) {
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    const s = useStore.getState();
    return {
      connection: s.connection,
      responding: s.responding,
      config: s.config,
      sampleProfile: s.sampleProfile,
      machineState: s.machineState,
      latest: s.latestSample,
      updateReady: s.updateReady,
      dataFolder: s.dataFolder,
    };
  });
}

/** Motion off through the device client (dev-server pages), else STOP on screen. Best effort. */
export async function motionOff(page) {
  try {
    if (!page || page.isClosed()) return;
    const viaClient = await Promise.race([
      page
        .evaluate(async () => {
          const { deviceClient } = await import('/src/device/session.ts');
          await deviceClient.setMotionEnabled(false);
          return true;
        })
        .catch(() => false),
      hostSleep(5000).then(() => false),
    ]);
    if (!viaClient && (await page.getByTestId('estop').count())) {
      await page.getByTestId('estop').click({ timeout: 3000 });
    }
  } catch {
    /* recovery must never mask the scenario's own failure */
  }
}

// ── What uPlot draws ────────────────────────────────────────────────────────

/**
 * Record every `fillText` (with its fill colour) and every dashed horizontal
 * one-segment stroke (with its stroke colour) on every canvas, per canvas,
 * since its last full clear: uPlot clears the whole canvas before each
 * redraw, then draws the axis tick labels and, through the app's ref-lines
 * plugin, each limit line as a dashed horizontal line in its colour with its
 * label in the same colour (src/ui/components/uplotRef.ts). Labels of lines
 * that share a row are stacked away from the line (refLineLayout.ts), so a
 * line's value is read off the line itself, not off its label. Positions are
 * in canvas pixels, the frame both use.
 */
export function installCanvasCapture(page) {
  return page.evaluate(() => {
    if (globalThis.__uiwCanvas) return;
    const frames = new Map();
    globalThis.__uiwCanvas = frames;
    const proto = CanvasRenderingContext2D.prototype;
    const clear = proto.clearRect;
    const fill = proto.fillText;
    const begin = proto.beginPath;
    const moveTo = proto.moveTo;
    const lineTo = proto.lineTo;
    const stroke = proto.stroke;
    const paths = new WeakMap();
    const at = (ctx, x, y) => {
      const m = ctx.getTransform();
      return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
    };
    const push = (canvas, e) => {
      const list = frames.get(canvas) ?? [];
      list.push(e);
      frames.set(canvas, list);
    };
    proto.clearRect = function clearRect(x, y, w, h) {
      if (x <= 0 && y <= 0 && w >= this.canvas.width && h >= this.canvas.height) frames.set(this.canvas, []);
      return clear.call(this, x, y, w, h);
    };
    proto.fillText = function fillText(text, x, y, ...rest) {
      push(this.canvas, { text: String(text), ...at(this, x, y), align: this.textAlign, color: String(this.fillStyle) });
      return fill.call(this, text, x, y, ...rest);
    };
    proto.beginPath = function beginPath(...args) {
      paths.set(this, []);
      return begin.apply(this, args);
    };
    proto.moveTo = function mt(x, y) {
      paths.get(this)?.push({ op: 'M', ...at(this, x, y) });
      return moveTo.call(this, x, y);
    };
    proto.lineTo = function lt(x, y) {
      paths.get(this)?.push({ op: 'L', ...at(this, x, y) });
      return lineTo.call(this, x, y);
    };
    proto.stroke = function st(...args) {
      const path = args.length === 0 ? paths.get(this) : null;
      if (path && path.length === 2 && path[0].op === 'M' && path[1].op === 'L' && Math.abs(path[0].y - path[1].y) < 0.01 && this.getLineDash().length > 0) {
        push(this.canvas, { line: true, y: path[0].y, x0: path[0].x, x1: path[1].x, color: String(this.strokeStyle) });
      }
      return stroke.apply(this, args);
    };
  });
}

/**
 * The value of each limit line labelled `labels` on the canvas that draws
 * them, read off its axes: each y axis's tick labels share one x, so a straight
 * fit of their values against their y gives the axis; the line is the dashed
 * horizontal stroke in its label's colour. Returns
 * `{ label: { left, right, leftPerPx, rightPerPx } }` (the line's value on
 * each axis), or null while no canvas draws all of `labels` and their lines.
 */
export function readRefLines(page, labels) {
  return page.evaluate((want) => {
    const frames = globalThis.__uiwCanvas;
    if (!frames) return null;
    for (const [canvas, calls] of frames) {
      if (!canvas.isConnected) continue;
      const texts = calls.filter((c) => !c.line).map((c) => c.text);
      if (!want.every((l) => texts.includes(l))) continue;
      const numeric = calls.filter((c) => !c.line && /^-?[\d,]*\.?\d+$/.test(c.text.trim()));
      const byX = new Map();
      for (const c of numeric) {
        const k = Math.round(c.x * 10) / 10;
        if (!byX.has(k)) byX.set(k, []);
        byX.get(k).push({ v: Number(c.text.replace(/,/g, '')), y: c.y });
      }
      const axes = [...byX.entries()].filter(([, pts]) => pts.length >= 2).sort((a, b) => a[0] - b[0]);
      if (axes.length < 2) return null;
      const fit = (pts) => {
        const n = pts.length;
        const my = pts.reduce((s, p) => s + p.y, 0) / n;
        const mv = pts.reduce((s, p) => s + p.v, 0) / n;
        let sxy = 0;
        let sxx = 0;
        for (const p of pts) {
          sxy += (p.y - my) * (p.v - mv);
          sxx += (p.y - my) ** 2;
        }
        const a = sxx > 0 ? sxy / sxx : 0;
        return { at: (y) => mv + a * (y - my), perPx: Math.abs(a) };
      };
      const left = fit(axes[0][1]);
      const right = fit(axes[axes.length - 1][1]);
      const out = {};
      for (const l of want) {
        const c = calls.filter((x) => !x.line && x.text === l).pop();
        const line = calls.filter((x) => x.line && x.color === c.color).pop();
        if (!line) return null;
        out[l] = { left: left.at(line.y), right: right.at(line.y), leftPerPx: left.perPx, rightPerPx: right.perPx };
      }
      return out;
    }
    return null;
  }, labels);
}

/** The texts drawn on the canvases now on screen. */
export function canvasTexts(page) {
  return page.evaluate(() => {
    const out = [];
    for (const [canvas, calls] of globalThis.__uiwCanvas ?? []) if (canvas.isConnected) out.push(...calls.map((c) => c.text));
    return out;
  });
}

// ── The built, versioned bundle (SET-07, ABOUT-01) ──────────────────────────

/** What the build depends on: HEAD, the uncommitted changes to it, the untracked sources. */
function sourceStamp(base) {
  const git = (...args) => execFileSync('git', args, { cwd: CONTROL, encoding: 'utf8', maxBuffer: 64 << 20 });
  const paths = ['src', 'index.html', 'vite.config.ts', 'package.json', 'public', 'tools/firmwareRelease.ts'];
  const h = createHash('sha256');
  h.update(base);
  h.update(git('rev-parse', 'HEAD'));
  h.update(git('diff', 'HEAD', '--', ...paths));
  for (const f of git('ls-files', '--others', '--exclude-standard', '--', ...paths).split('\n').filter(Boolean)) {
    h.update(f);
    try {
      h.update(readFileSync(join(CONTROL, f)));
    } catch {
      /* gone meanwhile */
    }
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * Build the app as a published release is built (`vite build`), with the base
 * a release has on the site: `/app/v<version>/` (src/hosting.ts). Reused while
 * its sources are unchanged. Returns `{ dir, base, note }`.
 */
export function buildVersionedBundle(version) {
  const base = `/app/v${version}/`;
  const dir = join(tmpdir(), 'mad-hil-ui-workflows-bundle');
  const stampFile = join(dir, '.hil-stamp');
  const stamp = sourceStamp(base);
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp && existsSync(join(dir, 'sw.js'))) {
    return { dir, base, note: `reused the build of these sources (${stamp})` };
  }
  const t0 = Date.now();
  execFileSync('npx', ['vite', 'build', '--base', base, '--outDir', dir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: CONTROL,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 240_000,
    env: { ...process.env, MAD_COVERAGE: '' },
  });
  writeFileSync(stampFile, stamp);
  return { dir, base, note: `built in ${((Date.now() - t0) / 1000).toFixed(1)} s` };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
};

/**
 * Serve the bundle as the site does (src/hosting.ts): the release at
 * `/app/v<version>/`, the list of releases at `/app/versions.json`, the
 * shared firmware folder at `/app/firmware/`. `publish()` makes the next
 * fetch of the service worker a new build of it (its bytes change), which is
 * what a newly published release looks like to an open page.
 */
export async function serveVersioned(dir, version, versions) {
  const root = resolve(dir);
  const sockets = new Set();
  let swGeneration = 1;
  const swFetches = [];
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (path === '/app/versions.json') {
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(versions));
        return;
      }
      let rel = null;
      const release = `/app/v${version}/`;
      if (path.startsWith(release)) rel = path.slice(release.length) || 'index.html';
      else if (path.startsWith('/app/firmware/')) rel = path.slice('/app/'.length);
      const file = rel === null ? null : normalize(join(root, rel));
      if (!file || !file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      let body = await readFile(file);
      if (rel === 'sw.js') {
        swFetches.push(swGeneration);
        if (swGeneration > 1) body = Buffer.concat([body, Buffer.from(`\n// published again: generation ${swGeneration}\n`)]);
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  let closed = false;
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    publish() {
      swGeneration += 1;
    },
    swFetches,
    close: () =>
      closed
        ? Promise.resolve()
        : new Promise((r) => {
            closed = true;
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
  };
}

/** Log a line under the scenario's bullet. */
export const say = (text) => console.log(`    · ${text}`);
