/**
 * Per-behaviour verdicts for the HIL suite (E2E_ROUTE=hil).
 *
 * A HIL scenario covers several behaviours of docs/HIL-BEHAVIOURS.json (ids
 * HIL-<AREA>-NN), so a pass/fail per scenario says too little: each behaviour
 * gets its own verdict, appended as one JSON line to E2E_HIL_RESULTS
 * (default e2e/artifacts/hil-results.jsonl), which tools/hil-report.mjs
 * turns into the pass/fail list.
 *
 *   PASS         the machine did what the behaviour says
 *   FAIL         it did not; `note` says what it did instead
 *   BLOCKED      not checkable on this bench without a person or hardware
 *                it lacks (an SD card pull, a load, a relay); `note` says what
 *   BENCH-LIMIT  checked, and the bench's own profile or hardware decides the
 *                outcome (a refusal the profile's limits require)
 *
 * A check that throws a `BenchFault` is BLOCKED. While the run's bench-motion
 * probe found the motor degraded, every FAIL note says so.
 *
 * `check` runs one step and records it; a failing step does not stop the
 * scenario, so one broken behaviour does not hide the ones after it.
 * `settle()` at the end of a scenario throws if any of its checks failed.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE =
  process.env.E2E_HIL_RESULTS || join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts', 'hil-results.jsonl');

function record(row) {
  mkdirSync(dirname(FILE), { recursive: true });
  appendFileSync(FILE, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
}

/**
 * A check the bench's own hardware stopped, not the machine or the app (the
 * bare motor losing steps, a SERVO_STALL on a move well inside the profile's
 * limits): `check` records it BLOCKED, never PASS or FAIL. The message says
 * what a person must do and what should then happen.
 */
export class BenchFault extends Error {
  constructor(message) {
    super(message);
    this.name = 'BenchFault';
  }
}

/**
 * The run's bench-motion probe (run-all.mjs `benchMotion`, once per run in
 * the preflight): `{ degraded, summary, note }`. While it says degraded, every FAIL
 * note carries it, so a motion verdict that failed on a slipping motor says
 * so where it is read.
 */
let benchHealth = null;
export function setBenchHealth(h) {
  benchHealth = h;
}
export const getBenchHealth = () => benchHealth;
const withBench = (msg) =>
  benchHealth?.degraded ? `${msg} [bench motor degraded this run (preflight probe: ${benchHealth.summary})]` : msg;

/** A verdict book for one scenario run. */
export function verdicts(scenario) {
  const failed = [];
  return {
    /** Run `fn` as the check of behaviour `id`; record PASS, or FAIL with its error. Returns fn's value or undefined. */
    async check(id, fn, { note = '' } = {}) {
      try {
        const out = await fn();
        const extra = typeof out === 'string' ? out : note;
        record({ id, scenario, status: 'PASS', note: extra });
        console.log(`    ✓ ${id}${extra ? ` — ${extra}` : ''}`);
        return out;
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (err instanceof BenchFault) {
          record({ id, scenario, status: 'BLOCKED', note: raw });
          console.log(`    ~ ${id} — blocked: ${raw}`);
          return undefined;
        }
        const msg = withBench(raw);
        record({ id, scenario, status: 'FAIL', note: msg });
        console.log(`    ✗ ${id} — ${msg}`);
        failed.push(`${id}: ${msg}`);
        return undefined;
      }
    },
    pass(id, note = '') {
      record({ id, scenario, status: 'PASS', note });
      console.log(`    ✓ ${id}${note ? ` — ${note}` : ''}`);
    },
    fail(id, raw) {
      const note = withBench(raw);
      record({ id, scenario, status: 'FAIL', note });
      console.log(`    ✗ ${id} — ${note}`);
      failed.push(`${id}: ${note}`);
    },
    blocked(id, note) {
      record({ id, scenario, status: 'BLOCKED', note });
      console.log(`    ~ ${id} — blocked: ${note}`);
    },
    benchLimit(id, note) {
      record({ id, scenario, status: 'BENCH-LIMIT', note });
      console.log(`    ≈ ${id} — bench limit: ${note}`);
    },
    /** Throw if any check of this scenario failed. */
    settle() {
      if (failed.length) throw new Error(`${failed.length} behaviour(s) failed: ${failed.join(' | ')}`);
    },
  };
}

/** Record a whole existing scenario's verdict against the behaviours it covers. */
export function recordScenario(scenario, ids, status, note = '') {
  for (const id of ids) record({ id, scenario, status, note });
}
