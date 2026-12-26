/**
 * Recorded-run analysis for HIL-GAPS-RUNS (e2e/hil/gaps-runs.mjs).
 *
 * A downloaded run is the firmware's 1 kHz record (app_monitor.c:212-223):
 * time_us since logging started, force, position and setpoint, both in the
 * SAMPLE frame (machine minus the gauge length). The setpoint column is the
 * commanded trajectory (app_motion_getCommandedPosition), in whole encoder
 * counts. Units here: t in µs, pos and sp in µm.
 */

export function parseCsv(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/);
  const header = lines[0] ?? '';
  const hdr = header.split(',');
  const ti = hdr.indexOf('time_us');
  const pi = hdr.indexOf('position_nm');
  const si = hdr.indexOf('setpoint_nm');
  const fi = hdr.indexOf('force_mN');
  const t = [];
  const pos = [];
  const sp = [];
  const f = [];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const tt = Number(c[ti]);
    const p = Number(c[pi]);
    const s = Number(c[si]);
    if (Number.isFinite(tt) && Number.isFinite(p) && Number.isFinite(s)) {
      t.push(tt);
      pos.push(p / 1000);
      sp.push(s / 1000);
      f.push(Number(c[fi]));
    }
  }
  return { header, t, pos, sp, f, rows: t.length };
}

/** Rows [i0, i1] of `s` as a series of their own. */
export function sliceRows(s, i0, i1) {
  const a = Math.max(0, i0);
  const b = Math.min(s.rows - 1, i1);
  return {
    header: s.header,
    t: s.t.slice(a, b + 1),
    pos: s.pos.slice(a, b + 1),
    sp: s.sp.slice(a, b + 1),
    f: s.f.slice(a, b + 1),
    rows: Math.max(0, b - a + 1),
  };
}

/** First row index with t >= tUs. */
export function indexAt(s, tUs) {
  let lo = 0;
  let hi = s.rows - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] < tUs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Linear interpolation of `key` at time tUs (undefined outside the record). */
export function valueAt(s, key, tUs) {
  const x = s[key];
  if (!s.rows || tUs < s.t[0] || tUs > s.t[s.rows - 1]) return undefined;
  const i = indexAt(s, tUs);
  if (s.t[i] === tUs || i === 0) return x[i];
  const w = (tUs - s.t[i - 1]) / (s.t[i] - s.t[i - 1]);
  return x[i - 1] + w * (x[i] - x[i - 1]);
}

export function monotonicTime(s) {
  for (let i = 1; i < s.rows; i++) if (!(s.t[i] > s.t[i - 1])) return false;
  return true;
}

/** Median row spacing (µs). */
export function medianDt(s) {
  const d = [];
  for (let i = 1; i < s.rows; i++) d.push(s.t[i] - s.t[i - 1]);
  d.sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : NaN;
}

/**
 * The moves in a record: runs of rows over which the setpoint changes, split
 * where it holds still for `gapMs` or more. Each: { i0 (the last still row
 * before), i1 (the last changing row), t0, t1, from, to } (µs, µm).
 */
export function movesOf(s, { gapMs = 150, stillUm = 0.05 } = {}) {
  const groups = [];
  let cur = null;
  let lastChange = -1;
  for (let i = 1; i < s.rows; i++) {
    if (Math.abs(s.sp[i] - s.sp[i - 1]) > stillUm) {
      if (cur && (s.t[i] - s.t[lastChange]) / 1000 <= gapMs) cur.last = i;
      else {
        if (cur) groups.push(cur);
        cur = { first: i, last: i };
      }
      lastChange = i;
    }
  }
  if (cur) groups.push(cur);
  return groups.map((g) => ({
    i0: g.first - 1,
    i1: g.last,
    t0: s.t[g.first - 1],
    t1: s.t[g.last],
    from: s.sp[g.first - 1],
    to: s.sp[g.last],
  }));
}

/** Runs of a constant setpoint lasting `minMs` or more: { i0, i1, t0, t1, ms, v }. */
export function plateausOf(s, { minMs = 50, tolUm = 0.05, i0 = 0, i1 = s.rows - 1 } = {}) {
  const out = [];
  let a = i0;
  for (let i = i0 + 1; i <= i1 + 1; i++) {
    if (i === i1 + 1 || Math.abs(s.sp[i] - s.sp[a]) > tolUm) {
      const dur = (s.t[i - 1] - s.t[a]) / 1000;
      if (dur >= minMs) out.push({ i0: a, i1: i - 1, t0: s.t[a], t1: s.t[i - 1], ms: dur, v: s.sp[a] });
      a = i;
    }
  }
  return out;
}

/**
 * How the encoder settled on the record's last target. From the row where the
 * setpoint reaches its final value and stays there (the command has reached
 * its target), `settleMs` is the time until the encoder is first inside
 * `windowUm` of it (null if never), `overshootUm` how far it went past the
 * target in the direction of travel after that row, and `endOffUm` where the
 * last row sits from it.
 */
export function settleOnTarget(s, windowUm) {
  const last = s.rows - 1;
  const target = s.sp[last];
  let iArrive = last;
  while (iArrive > 0 && Math.abs(s.sp[iArrive - 1] - target) <= 0.001) iArrive -= 1;
  const dir = Math.sign(target - s.sp[Math.max(0, iArrive - 50)]) || 1;
  let iIn = iArrive;
  while (iIn <= last && Math.abs(s.pos[iIn] - target) > windowUm + 1e-6) iIn += 1;
  let overshootUm = 0;
  for (let i = iArrive; i <= last; i++) overshootUm = Math.max(overshootUm, dir * (s.pos[i] - target));
  return {
    target,
    iArrive,
    settleMs: iIn <= last ? (s.t[iIn] - s.t[iArrive]) / 1000 : null,
    overshootUm,
    endOffUm: s.pos[last] - target,
  };
}

/** Times (µs) at which `key` crosses `level`, interpolated: [{ t, dir: 'up'|'down' }]. */
export function crossings(s, level, { key = 'sp', i0 = 0, i1 = s.rows - 1 } = {}) {
  const x = s[key];
  const out = [];
  for (let i = Math.max(1, i0 + 1); i <= i1; i++) {
    const a = x[i - 1] - level;
    const b = x[i] - level;
    if ((a < 0 && b >= 0) || (a > 0 && b <= 0)) {
      const w = a === b ? 0 : a / (a - b);
      out.push({ t: s.t[i - 1] + w * (s.t[i] - s.t[i - 1]), dir: a < 0 ? 'up' : 'down' });
    }
  }
  return out;
}

/**
 * The traverses of a waveform about centre `c` (µm) with amplitude `A` (µm),
 * from the setpoint: a down traverse crosses c+A/2 then c-A/2, an up traverse
 * the reverse. Their start, end and duration follow from the two crossing
 * times and the traverse's shape (dev_servo_private_traverse): a half-cosine
 * crosses ±A/2 at a third and two thirds of the way; the triangle's trapezoid
 * of rate, whose ramps take a share `ramp` of it, at (1+r)/4 and (3-r)/4.
 * A pair counts only when the setpoint is at one peak at its start and at the
 * other at its end (within 2% of A), so an approach or a return, which runs
 * from or to the centre, is never taken for one. Times in seconds.
 */
export function traversesOf(s, c, A, { shape = 'sine', ramp = 0, i0 = 0, i1 = s.rows - 1 } = {}) {
  const hi = crossings(s, c + A / 2, { i0, i1 }).map((e) => ({ ...e, lvl: 'hi' }));
  const lo = crossings(s, c - A / 2, { i0, i1 }).map((e) => ({ ...e, lvl: 'lo' }));
  const ev = [...hi, ...lo].sort((a, b) => a.t - b.t);
  const [fFirst, fGap] = shape === 'sine' ? [1 / 3, 1 / 3] : [(1 + ramp) / 4, (1 - ramp) / 2];
  const near = (tS, want) => {
    const v = valueAt(s, 'sp', tS * 1e6);
    return v !== undefined && Math.abs(v - want) <= 0.02 * A;
  };
  const down = [];
  const up = [];
  for (let k = 0; k + 1 < ev.length; k++) {
    const a = ev[k];
    const b = ev[k + 1];
    if (a.dir !== b.dir) continue;
    const isDown = a.dir === 'down' && a.lvl === 'hi' && b.lvl === 'lo';
    const isUp = a.dir === 'up' && a.lvl === 'lo' && b.lvl === 'hi';
    if (!isDown && !isUp) continue;
    const tau = (b.t - a.t) / 1e6 / fGap;
    const start = a.t / 1e6 - fFirst * tau;
    const end = start + tau;
    const okEnds = isDown ? near(start, c + A) && near(end, c - A) : near(start, c - A) && near(end, c + A);
    if (!okEnds) continue;
    (isDown ? down : up).push({ start, end, tau, tA: a.t / 1e6, tB: b.t / 1e6 });
  }
  return { down, up };
}

/**
 * Reversals of `x` that swing at least `threshold` (a zigzag): the confirmed
 * extremes, [{ i, t, v, kind: 'max'|'min' }]. The extreme the record ends on
 * is not confirmed and not returned.
 */
export function extremes(t, x, threshold) {
  const out = [];
  let dir = 0;
  let lo = 0;
  let hi = 0;
  let ext = 0;
  for (let i = 1; i < x.length; i++) {
    if (dir === 0) {
      if (x[i] > x[hi]) hi = i;
      if (x[i] < x[lo]) lo = i;
      if (x[hi] - x[lo] >= threshold) {
        dir = hi > lo ? 1 : -1;
        ext = hi > lo ? hi : lo;
      }
    } else if (dir === 1) {
      if (x[i] > x[ext]) ext = i;
      else if (x[ext] - x[i] >= threshold) {
        out.push({ i: ext, t: t[ext], v: x[ext], kind: 'max' });
        dir = -1;
        ext = i;
      }
    } else if (x[i] < x[ext]) ext = i;
    else if (x[i] - x[ext] >= threshold) {
      out.push({ i: ext, t: t[ext], v: x[ext], kind: 'min' });
      dir = 1;
      ext = i;
    }
  }
  return out;
}

export function linFit(xs, ys) {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let ssr = 0;
  for (let i = 0; i < n; i++) {
    const e = ys[i] - (intercept + slope * xs[i]);
    ssr += e * e;
  }
  return { slope, intercept, r2: syy > 0 ? 1 - ssr / syy : 1, n };
}

/**
 * Least-squares sinusoid at `fHz` through rows [i0, i1] of `key` (µm), about
 * the mean: R², the fitted amplitude, the 3rd/1st harmonic ratio and the mean
 * (waveformMetrics.mjs assertSineMatch, same maths, numbers returned).
 */
export function sineFit(s, fHz, { key = 'pos', i0 = 0, i1 = s.rows - 1 } = {}) {
  const x = s[key].slice(i0, i1 + 1);
  const tt = s.t.slice(i0, i1 + 1).map((v) => v / 1e6);
  const n = x.length;
  const mean = x.reduce((a, b) => a + b, 0) / n;
  const fit = (h) => {
    const w = 2 * Math.PI * fHz * h;
    let Scc = 0;
    let Sss = 0;
    let Scs = 0;
    let Sxc = 0;
    let Sxs = 0;
    for (let i = 0; i < n; i++) {
      const c = Math.cos(w * (tt[i] - tt[0]));
      const sn = Math.sin(w * (tt[i] - tt[0]));
      const v = x[i] - mean;
      Scc += c * c;
      Sss += sn * sn;
      Scs += c * sn;
      Sxc += v * c;
      Sxs += v * sn;
    }
    const det = Scc * Sss - Scs * Scs;
    const a = (Sxc * Sss - Scs * Sxs) / det;
    const b = (Scc * Sxs - Scs * Sxc) / det;
    return { a, b, w };
  };
  const h1 = fit(1);
  const h3 = fit(3);
  let SStot = 0;
  let SSres = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i] - mean;
    const m = h1.a * Math.cos(h1.w * (tt[i] - tt[0])) + h1.b * Math.sin(h1.w * (tt[i] - tt[0]));
    SStot += v * v;
    SSres += (v - m) * (v - m);
  }
  const amp = Math.hypot(h1.a, h1.b);
  return { r2: 1 - SSres / SStot, amp, h3ratio: amp > 0 ? Math.hypot(h3.a, h3.b) / amp : 0, mean, n };
}

/** The fundamental's amplitude over the commanded peak (waveformMetrics.mjs assertWaveformExcursion's ratio). */
export function fundamentalRatio(s, fHz, A, { key = 'pos', i0 = 0, i1 = s.rows - 1 } = {}) {
  const x = s[key].slice(i0, i1 + 1);
  const tt = s.t.slice(i0, i1 + 1).map((v) => v / 1e6);
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  const w = 2 * Math.PI * fHz;
  let Sc = 0;
  let Ss = 0;
  let Scc = 0;
  let Sss = 0;
  for (let i = 0; i < x.length; i++) {
    const c = Math.cos(w * (tt[i] - tt[0]));
    const sn = Math.sin(w * (tt[i] - tt[0]));
    Sc += (x[i] - mean) * c;
    Ss += (x[i] - mean) * sn;
    Scc += c * c;
    Sss += sn * sn;
  }
  return Math.hypot(Sc / Scc, Ss / Sss) / A;
}

/**
 * The acceleration of a move's ramps, fitted on the setpoint's velocity
 * (central differences over ±2 rows): a straight line through the rows
 * between 10% and 90% of the cruise rate on the way up, and on the way down
 * until the setpoint first reaches the target. Also how far the setpoint ran
 * past the target before it settled there. Returns { acc, dec (mm/s^2),
 * t0 (s, where the ramp-up line meets zero), overshootUm, nAcc, nDec }.
 */
export function rampFit(s, mv, cruiseMmS) {
  const from = s.sp[mv.i0];
  const to = s.sp[mv.i1];
  const dir = Math.sign(to - from) || 1;
  const vel = (i) => {
    const a = Math.max(0, i - 2);
    const b = Math.min(s.rows - 1, i + 2);
    return ((dir * (s.sp[b] - s.sp[a])) / (s.t[b] - s.t[a])) * 1e3; // µm/µs -> mm/s
  };
  let iCruiseEnd = mv.i0;
  for (let i = mv.i0; i <= mv.i1; i++) if (vel(i) >= 0.9 * cruiseMmS) iCruiseEnd = i;
  const accT = [];
  const accV = [];
  for (let i = mv.i0 + 1; i <= mv.i1; i++) {
    const v = vel(i);
    if (v >= 0.9 * cruiseMmS) break;
    if (v > 0.1 * cruiseMmS) {
      accT.push(s.t[i] / 1e6);
      accV.push(v);
    }
  }
  const decT = [];
  const decV = [];
  for (let i = iCruiseEnd + 1; i <= mv.i1; i++) {
    if (dir * (to - s.sp[i]) <= 0) break; // reached the target
    const v = vel(i);
    if (v < 0.9 * cruiseMmS && v > 0.1 * cruiseMmS) {
      decT.push(s.t[i] / 1e6);
      decV.push(v);
    }
  }
  const fa = accT.length >= 5 ? linFit(accT, accV) : null;
  const fd = decT.length >= 5 ? linFit(decT, decV) : null;
  let overshootUm = 0;
  for (let i = mv.i0; i <= mv.i1; i++) overshootUm = Math.max(overshootUm, dir * (s.sp[i] - to));
  return {
    acc: fa ? fa.slope : NaN,
    dec: fd ? -fd.slope : NaN,
    t0: fa ? -fa.intercept / fa.slope : NaN,
    overshootUm,
    nAcc: accT.length,
    nDec: decT.length,
  };
}

/** Max |pos - sp| over rows [i0, i1] (µm). */
export function maxTracking(s, i0 = 0, i1 = s.rows - 1) {
  let m = 0;
  for (let i = i0; i <= i1; i++) m = Math.max(m, Math.abs(s.pos[i] - s.sp[i]));
  return m;
}

export function distinctCount(xs) {
  return new Set(xs.map((v) => Math.round(v * 1000))).size;
}

export const median = (xs) => {
  const a = [...xs].sort((p, q) => p - q);
  return a.length ? a[a.length >> 1] : NaN;
};
