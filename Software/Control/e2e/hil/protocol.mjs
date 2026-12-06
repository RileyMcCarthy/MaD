/**
 * HIL-PROTOCOL: the serial protocol at frame level, on the real machine
 * (e2e/hil/behaviours.json: HIL-PROTO-01..03, 05..09, HIL-TEST-02, 17, 19, 20, 27).
 * Main's protocol 4: a NACK is [55 00 id reason]; WRITE 10 is the reboot.
 *
 *   HIL-PROTOCOL    Framing and reads, the app connected on Control throughout:
 *                   the fixed-size reads and the volatile sample profile
 *                   (PROTO-08, zeros after the reboot command), the text G-code
 *                   parser out of reach (PROTO-09), a bad CRC (PROTO-01),
 *                   unknown ids and wrong sizes with their reasons (PROTO-02),
 *                   an empty test_move (PROTO-06), garbage, truncated and
 *                   oversize frames (PROTO-03), a 10 KB burst (PROTO-07).
 *   HIL-PROTOCOL-2  Programs uploaded and started at protocol level: a start
 *                   naming no program (TEST-20), G2/G3 (TEST-27), no G122, a
 *                   move after G122 and no G90 after a jog (TEST-19), a start
 *                   while a test runs (TEST-17).
 *   HIL-PROTOCOL-3  Through the UI: a sample-profile write the machine NACKs
 *                   or never answers blocks Run test (TEST-02); a manual_move
 *                   whose G index is past the table (PROTO-05).
 *
 * The bridge (tools/hw-ws-bridge.mjs) has no raw, tap or dropAck channel, so
 * the harness taps the fake serial's control-port socket in the page
 * (./link-proto-tap.mjs): raw writes go out on the app's own link, and every
 * frame back is parsed.
 *
 * The bench: a free-spinning motor (1 mm = 1 rev), no endstops or specimen.
 * The control port has no reset line: a connect finds the machine as the last
 * scenario left it, and only the reboot command (H.reboot) restarts it. Never
 * WRITE 10 with an empty payload here: that IS the reboot. Every move stays
 * within 15 mm of where its scenario started, at 5 mm/s or less; motion is
 * turned off in a finally on every path.
 */
/* global document, console */
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  newSilPage,
  connectToSil,
  chooseDataFolder,
  awaitResponding,
  press,
  enableMotion,
  waitPageTime,
  readAppLog,
  APP_URL,
  BRIDGE_URL,
  DEVICE_WAIT_MS,
} from '../fixtures.mjs';
import {
  installProtoTap,
  readFrame,
  writeFrame,
  asciiId,
  encode,
  decode,
  codecConst,
  exchange,
  sendRaw,
  waitRx,
  setHold,
  armMangle,
  pageNow,
  rxLength,
  rxSince,
  txSince,
  samplesSince,
  tapStats,
  positionNow,
  stateNow,
  sampleGap,
  watchLink,
  appNotifications,
  clearToasts,
  NACK,
  nackName,
} from './link-proto-tap.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

// Command ids (Protocol/MaDProtocol.yaml `messages`).
const W = { CONFIG: 0, MOTION: 1, TEST_RUN: 2, MANUAL_MOVE: 3, TEST_MOVE: 4, SAMPLE_PROFILE: 5, GAUGE_LENGTH: 6, GAUGE_FORCE: 7, WAVEFORM: 8, FILE_DOWNLOAD: 9, REBOOT: 10 };
const R = { SAMPLE: 0, STATE: 1, CONFIG: 2, VERSION: 3, SAMPLE_PROFILE: 4, DEVICE_INFO: 5 };
// NotificationType (MaDProtocol.yaml): MESSAGE, INFO, WARNING, ERROR, SUCCESS.
const NOTE = ['MESSAGE', 'INFO', 'WARNING', 'ERROR', 'SUCCESS'];
const SAMPLE_PROFILE_WRITE_FAILED = "The sample profile couldn't be written to the machine, so the test was not started.";

const fmt = (x, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
const ms = (x) => `${Math.round(x)} ms`;
const errMsg = (e) => (e instanceof Error ? e.message : String(e));
const u32s = (bytes) => {
  const b = Buffer.from(bytes);
  const out = [];
  for (let i = 0; i + 4 <= b.length; i += 4) out.push(b.readUInt32LE(i));
  return out;
};
const stateText = (s) => `fault ${s.fault} restr ${s.restr} running ${s.running} motion ${s.motion}`;
const noteText = (n) => `${NOTE[n.level] ?? n.level} "${n.msg}"`;
const isReply = (e) => ['ack', 'nack', 'data', 'bad', 'note'].includes(e.k);
const replyText = (e) =>
  e.k === 'note'
    ? `note ${noteText(e)}`
    : `${e.k} ${e.cmd}${e.k === 'nack' ? ` ${nackName(e.reason)}` : ''}${e.n !== undefined ? ` (${e.n} B)` : ''} @${ms(e.ms ?? 0)}`;

/** A move in the app's units (mm, mm/s, ms). */
const mv = (g, x = 0, f = 0, p = 0) => ({ g, x, f, p });

/** Motion off on every path: the app's own request, then a raw one in case the app is wedged. */
async function motionOff(page) {
  try {
    await page.evaluate(async () => {
      const { useStore } = await import('/src/store/useStore.ts');
      await useStore.getState().setMotionEnabled(false);
    });
  } catch {
    /* the page is gone */
  }
  try {
    await sendRaw(page, writeFrame(W.MOTION, [0]));
  } catch {
    /* the page is gone */
  }
}

/** Poll `probe` until it returns something truthy, or throw `what`. */
async function until(page, what, probe, { timeoutMs = DEVICE_WAIT_MS, pollMs = 100 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() - t0 >= timeoutMs) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await waitPageTime(page, pollMs);
  }
}

/** Wait until the tap sees samples arriving (the app polls them at 100 Hz). */
async function awaitSamples(page) {
  await until(page, 'HARNESS: samples on the tapped socket', async () => {
    const t = await pageNow(page);
    return (await samplesSince(page, t - 500)).length >= 10;
  }, { timeoutMs: 10_000 });
}

/** A raw READ: the DATA reply, or throw. */
async function read(page, cmd, timeoutMs = 800) {
  const r = await exchange(page, readFrame(cmd), { expect: [{ k: ['data', 'nack'], cmd }], timeoutMs });
  if (!r.got) throw new Error(`READ ${cmd}: no reply within ${timeoutMs} ms`);
  const g = r.got[0];
  if (g.k !== 'data') throw new Error(`READ ${cmd} was NACKed`);
  return g;
}

/** A raw WRITE: the ACK/NACK (null when nothing answered) and every reply in the window. */
async function write(page, cmd, payload, { crcXor = 0, timeoutMs = 600, settleMs = 30 } = {}) {
  const r = await exchange(page, writeFrame(cmd, payload, { crcXor }), {
    expect: [{ k: ['ack', 'nack'], cmd }],
    timeoutMs,
    settleMs,
  });
  return { reply: r.got ? r.got[0] : null, replies: r.replies.filter(isReply), t0: r.t0, i0: r.i0 };
}

/** Wait for the machine to report motion on/off (state frames). */
async function awaitMotion(page, on, timeoutMs = 3000) {
  return until(page, `motion ${on ? 'enabled' : 'disabled'} in the machine's state`, async () => {
    const s = await stateNow(page);
    return s.motion === (on ? 1 : 0) ? s : null;
  }, { timeoutMs, pollMs: 100 });
}

/** Largest |position - p0| (mm) in the samples between page times t0 and t1. */
async function excursion(page, p0, t0, t1) {
  const s = await samplesSince(page, t0, t1);
  let max = 0;
  for (const [, p] of s) max = Math.max(max, Math.abs(p - p0));
  return { max, n: s.length };
}

/** Wait until the axis is still (moved < stillMm over 300 ms), and return the position. */
async function awaitStill(page, { stillMm = 0.01, timeoutMs = 15_000 } = {}) {
  let last = await positionNow(page);
  return until(page, 'the axis coming to rest', async () => {
    await waitPageTime(page, 300);
    const p = await positionNow(page);
    const still = Math.abs(p - last) < stillMm;
    last = p;
    return still ? { p } : null;
  }, { timeoutMs, pollMs: 0 }).then((x) => x.p);
}

// ── Raw programs ──

/**
 * Upload `moves` as program `name` (6-char id): open by name, then the moves in
 * one test_move frame at program position 0 (protocol 5: the batch starts with
 * the position of its first move, a little-endian uint32).
 */
async function upload(page, name, moves) {
  const open = await write(page, W.TEST_MOVE, asciiId(name), { timeoutMs: 2000 });
  if (open.reply?.k !== 'ack') throw new Error(`HARNESS: opening program ${name} was ${open.reply?.k ?? 'unanswered'}`);
  const bytes = [0, 0, 0, 0];
  for (const m of moves) bytes.push(...(await encode(page, 'Move', m)));
  const up = await write(page, W.TEST_MOVE, bytes, { timeoutMs: 2000 });
  if (up.reply?.k !== 'ack') throw new Error(`HARNESS: the ${moves.length} moves of ${name} were ${up.reply?.k ?? 'unanswered'}`);
}

/** Send a raw test_run; the reply, and (when ACKed) the first notification after it. */
async function startRaw(page, gcodeId, testDataId, { noteMs = 15_000 } = {}) {
  const payload = await encode(page, 'TestRun', { gcodeId, testDataId });
  const r = await exchange(page, writeFrame(W.TEST_RUN, payload), { expect: [{ k: ['ack', 'nack'], cmd: W.TEST_RUN }], timeoutMs: 4000 });
  if (!r.got) throw new Error(`test_run ${gcodeId}: no reply within 4 s`);
  const reply = r.got[0];
  const out = { reply, sentT: r.t0, ackMs: reply.ms };
  if (reply.k !== 'ack' || noteMs === 0) return out;
  out.note = await waitRx(page, reply.i + 1, { k: 'note' }, noteMs);
  out.durMs = out.note ? out.note.t - reply.t : null;
  return out;
}

/** Run program `name` start to finish: start position, end position, duration, notes. */
async function runProgram(page, name, dataId, { noteMs = 15_000 } = {}) {
  const p0 = await positionNow(page);
  const run = await startRaw(page, name, dataId, { noteMs });
  if (run.reply.k !== 'ack') throw new Error(`test_run ${name} was NACKed`);
  if (!run.note) throw new Error(`test_run ${name}: no notification within ${noteMs} ms of its ACK`);
  await waitPageTime(page, 300);
  const pEnd = await awaitStill(page);
  const st = await stateNow(page);
  return { ...run, p0, pEnd, state: st };
}

// ── UI helpers ──

const runnerMessage = (page) =>
  page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find((p) => /New test/i.test(p.querySelector('h2')?.textContent ?? ''));
    const spans = panel ? [...panel.querySelectorAll('span.muted')] : [];
    return spans.length ? (spans[spans.length - 1].textContent ?? '').trim() : '';
  });
const historyRows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('tbody tr')].map((tr) => ({
      name: (tr.cells[0]?.textContent ?? '').trim(),
      status: (tr.querySelector('.badge')?.textContent ?? '').trim(),
    })),
  );

const SAMPLE = { serial: 'Proto-Sample', maxForce: 500, maxVelocity: 25, maxDisplacement: 100, sampleWidth: 4, sampleThickness: 1.5 };
/**
 * 3 mm up from where the sample is now, at 1 mm/s: it never runs here (the
 * sample-profile write fails first), and if it did it would be harmless and
 * plain. Main's format: absolute, in Sample coordinates.
 */
const motionFrom = (samplePosMm) => ({
  name: 'Proto-Move',
  moves: [{ moveType: 'linear', moveParameters: { position: Math.round((samplePosMm + 3) * 1000) / 1000, velocity: 1, time: 0 } }],
});

/** Every firmware source that names `pattern`, outside the files in `except`. */
function firmwareRefs(pattern, except) {
  const root = join(REPO, 'Firmware', 'MaDCore', 'src');
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.[ch]$/.test(name) && !except.includes(name)) {
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (pattern.test(line)) hits.push(`${relative(REPO, p)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  walk(root);
  return hits;
}

/** @param {object} H the runner's helpers (e2e/run-all.mjs, `HIL_HELPERS`) */
export default function scenarios(H) {
  /**
   * One scenario: a page with the tap, connected; every id in `ids` ends with
   * exactly one verdict. `book.judge(id, fn)`: fn returns a string (PASS
   * note) or { status, note }, or throws (FAIL).
   */
  function scenario(id, name, ids, body) {
    return {
      id,
      name,
      async run() {
        const v = H.verdicts(id);
        const judged = new Set();
        const book = {
          async judge(bid, fn) {
            if (judged.has(bid)) throw new Error(`HARNESS: ${bid} judged twice`);
            judged.add(bid);
            try {
              const out = await fn();
              if (typeof out === 'string') v.pass(bid, out);
              else if (out.status === 'BENCH-LIMIT') v.benchLimit(bid, out.note);
              else if (out.status === 'BLOCKED') v.blocked(bid, out.note);
              else if (out.status === 'FAIL') v.fail(bid, out.note);
              else v.pass(bid, out.note);
            } catch (err) {
              v.fail(bid, errMsg(err));
            }
          },
        };
        const { browser, page, errors } = await newSilPage();
        let crash = null;
        try {
          await page.addInitScript(installProtoTap, BRIDGE_URL);
          await connectToSil(page);
          await page.goto(`${APP_URL}#/control`);
          await page.getByText(/Motion: (enabled|disabled)/).waitFor({ timeout: DEVICE_WAIT_MS });
          await awaitSamples(page);
          await body(page, book);
        } catch (err) {
          crash = err;
          console.log(`    scenario stopped: ${errMsg(err)}`);
        } finally {
          await motionOff(page);
          try {
            console.log(`    tap: ${JSON.stringify(await tapStats(page))}`);
          } catch {
            /* the page is gone */
          }
          if (errors.length) console.log(`    page errors: ${errors.join(' | ')}`);
          await browser.close().catch(() => {});
        }
        for (const bid of ids) {
          if (!judged.has(bid)) v.fail(bid, crash ? `not reached: ${errMsg(crash)}` : 'HARNESS: the scenario never judged it');
        }
        if (crash) throw crash;
        v.settle();
      },
    };
  }

  // ── HIL-PROTOCOL ──

  async function proto08(page) {
    const cfg = H.machine().config ?? {};
    const out = [];
    const size = await codecConst(page, 'MACHINECONFIGURATION_WIRE_SIZE');
    const c = await read(page, R.CONFIG);
    H.assert(c.n === size, `READ 2 returned ${c.n} bytes, not ${size}`);
    const conf = await decode(page, 'MachineConfiguration', c.d.slice(0, size));
    const want = [
      ['encoderStepsPerMM', 'Encoder (step/mm)'],
      ['servoStepsPerMM', 'Servo (step/mm)'],
      ['maxPosition', 'Position Max (mm)'],
      ['maxVelocity', 'Velocity Max (mm/s)'],
      ['maxAcceleration', 'Acceleration Max (mm/s^2)'],
    ];
    const off = want.filter(([k, label]) => cfg[label] !== undefined && Number(conf[k]) !== Number(cfg[label]));
    H.assert(off.length === 0, `READ 2 decoded ${off.map(([k, l]) => `${k} ${conf[k]} (profile ${cfg[l]})`).join(', ')}`);
    out.push(`READ 2: ${size} B in ${ms(c.ms)} ("${conf.name}", encoder ${conf.encoderStepsPerMM}, servo ${conf.servoStepsPerMM}, vmax ${conf.maxVelocity}, as Settings reads)`);

    const ver = await read(page, R.VERSION);
    H.assert(ver.n === 16, `READ 3 returned ${ver.n} bytes, not 16`);
    const version = (await decode(page, 'FirmwareVersion', ver.d.slice(0, 16))).version;
    H.assert(version === H.machine().firmware, `READ 3 says "${version}", the app read "${H.machine().firmware}"`);
    out.push(`READ 3: 16 B "${version}"`);

    // The machine keeps a sample profile in RAM until it reboots (the boot
    // marker of an earlier reboot, or the last test's): only its size here.
    const sp0 = await read(page, R.SAMPLE_PROFILE);
    H.assert(sp0.n === 20, `READ 4 returned ${sp0.n} bytes, not 20`);
    out.push(`READ 4: 20 B (${JSON.stringify(u32s(sp0.d))} held from before)`);

    const di = await read(page, R.DEVICE_INFO);
    H.assert(di.n === 4, `READ 5 returned ${di.n} bytes, not 4`);
    const proto = u32s(di.d)[0];
    const want5 = await codecConst(page, 'PROTOCOL_VERSION');
    H.assert(proto === want5, `READ 5 says protocol ${proto}, the app speaks ${want5}`);
    out.push(`READ 5: 4 B, protocol ${proto}`);

    const profile = { maxForce: 4.321, maxVelocity: 7, maxDisplacement: 33, sampleWidth: 5, sampleThickness: 2 };
    const bytes = await encode(page, 'SampleProfile', profile);
    H.assert(bytes.length === 20, `HARNESS: the codec encoded a ${bytes.length}-byte sample profile`);
    const w = await write(page, W.SAMPLE_PROFILE, bytes);
    H.assert(w.reply?.k === 'ack', `WRITE 5 (20 B) was ${w.reply ? replyText(w.reply) : 'unanswered'}`);
    await waitPageTime(page, 150);
    // Protocol 5: force in mN, speed in um/s, displacement in nm, width and thickness in um.
    const sp1 = u32s((await read(page, R.SAMPLE_PROFILE)).d);
    H.assert(JSON.stringify(sp1) === JSON.stringify([4321, 7000, 33000000, 5000, 2000]), `READ 4 after the write is ${JSON.stringify(sp1)}, want [4321,7000,33000000,5000,2000]`);
    out.push(`WRITE 5 (20 B) ACKed in ${ms(w.reply.ms)}; READ 4 then [4321 mN, 7000 um/s, 33000000 nm, 5000 um, 2000 um]`);

    // A Disconnect + Connect keeps it (the control port has no reset line)...
    const before = (await tapStats(page)).sockets;
    await H.reopenSession(page);
    await awaitResponding(page);
    await until(page, 'HARNESS: the tap on the new socket', async () => (await tapStats(page)).sockets > before, { timeoutMs: 5000 });
    await awaitSamples(page);
    const sp2 = u32s((await read(page, R.SAMPLE_PROFILE)).d);
    H.assert(JSON.stringify(sp2) === JSON.stringify([4321, 7000, 33000000, 5000, 2000]), `READ 4 after Disconnect + Connect is ${JSON.stringify(sp2)}: the reconnect lost it`);
    out.push('after Disconnect + Connect READ 4 still holds it (no reboot)');

    // ...and the reboot command clears it. H.reboot arms its own marker
    // profile and proves the restart; the raw READ 4 after it is the check.
    const sockets = (await tapStats(page)).sockets;
    const rb = await H.reboot(page, { via: 'app', j1Fallback: false });
    await until(page, 'HARNESS: the tap on the rebooted session', async () => (await tapStats(page)).sockets > sockets, { timeoutMs: 5000 });
    await awaitSamples(page);
    const sp3 = await read(page, R.SAMPLE_PROFILE);
    H.assert(sp3.n === 20 && sp3.d.every((b) => b === 0), `READ 4 after the reboot command is ${JSON.stringify(u32s(sp3.d))}, not zeros`);
    out.push(`after the reboot command (${rb.used}, ${rb.ms} ms to booted) READ 4 is zeros`);
    return out.join('; ');
  }

  async function proto09(page) {
    // Source: nothing on the shipped path calls the text parser.
    const calls = firmwareRefs(/\bIO_gcode_\w+\s*\(/, ['IO_gcode.c', 'IO_gcode.h']);
    H.assert(calls.length === 0, `IO_gcode is called from ${calls.join(' | ')}`);
    const proto = firmwareRefs(/\bIO_protocol_\w+\s*\(/, ['IO_protocol.c', 'IO_protocol.h']);
    H.assert(proto.every((l) => /IO_protocol_init\s*\(/.test(l)), `IO_protocol is used beyond its init: ${proto.join(' | ')}`);
    // The wire: G-code as text gets no answer and changes nothing.
    const text = [...Buffer.from('G91\nG1 X5 F5\nG122\n', 'ascii')];
    H.assert(!text.includes(0x55), 'HARNESS: the text holds a sync byte');
    const s0 = await stateNow(page);
    const p0 = await positionNow(page);
    const r = await exchange(page, text, { timeoutMs: 0, settleMs: 500 });
    const replies = r.replies.filter(isReply);
    const s1 = await stateNow(page);
    const p1 = await positionNow(page);
    H.assert(replies.length === 0, `text G-code got replies: ${replies.map(replyText).join(', ')}`);
    H.assert(stateText(s0) === stateText(s1), `state went ${stateText(s0)} → ${stateText(s1)}`);
    H.assert(Math.abs(p1 - p0) < 0.05, `position moved ${fmt(p1 - p0)} mm`);
    return `N/A on HIL, confirmed: no firmware source outside IO_gcode.c calls IO_gcode_* (IO_protocol only IO_protocol_init, dev_cogManager_config.c:88); ` +
      `"G91/G1 X5 F5/G122" sent as text got no reply in 500 ms and changed nothing (${stateText(s1)}); the parser's own cases stay with the native Unity tests (test_IO_gcode)`;
  }

  async function proto01(page) {
    let s0 = await stateNow(page);
    if (s0.motion !== 0) {
      await write(page, W.MOTION, [0]);
      s0 = await awaitMotion(page, false);
    }
    H.assert(s0.motion === 0, `HARNESS: motion is on before the check (${stateText(s0)})`);
    const bad = await write(page, W.MOTION, [1], { crcXor: 0xff, settleMs: 100 });
    const extra = bad.replies.filter((e) => !(e.k === 'nack' && e.cmd === W.MOTION));
    await waitPageTime(page, 300);
    const s1 = await stateNow(page);
    const good = await write(page, W.MOTION, [1]);
    let s2 = null;
    try {
      s2 = await awaitMotion(page, true, 2000);
    } catch {
      s2 = await stateNow(page);
    }
    const problems = [];
    if (bad.reply?.k !== 'nack') problems.push(`the bad-CRC motion_enable(true) was ${bad.reply ? replyText(bad.reply) : 'unanswered'}, not NACKed`);
    else if (bad.reply.reason !== NACK.BAD_CRC) problems.push(`the NACK's reason is ${nackName(bad.reply.reason)}, not BAD_CRC (0x02)`);
    if (extra.length) problems.push(`other replies: ${extra.map(replyText).join(', ')}`);
    if (s1.motion !== 0) problems.push(`motion went on anyway (${stateText(s1)})`);
    if (good.reply?.k !== 'ack') problems.push(`the next valid frame (the same write, right CRC) was ${good.reply ? replyText(good.reply) : 'unanswered'}`);
    if (s2.motion !== 1) problems.push(`the valid write did not enable motion (${stateText(s2)})`);
    if (problems.length) throw new Error(problems.join('; '));
    return `motion_enable(true) with CRC^0xFF: NACK [55 00 01 02] (${nackName(bad.reply.reason)}) in ${ms(bad.reply.ms)}, nothing else; ` +
      `300 ms later still ${stateText(s1)}; the same frame with its CRC: ACK in ${ms(good.reply.ms)} and motion enabled`;
  }

  async function proto02(page, cfgBytes) {
    const s0 = await stateNow(page);
    H.assert(s0.motion === 1, `HARNESS: motion should be on for the check (${stateText(s0)})`);
    const p0 = await positionNow(page);
    const t0 = await pageNow(page);
    const i0 = await rxLength(page);
    const z = (n) => new Array(n).fill(0);
    const dl = (count) => [...asciiId('PRNONE', 16), 0, 0, 0, 0, count & 0xff, 0, 0, 0];
    const { UNKNOWN_COMMAND: UNK, BAD_SIZE: SIZE, SD_READ_FAILED: SDR } = NACK;
    // READ 0-7 and WRITE 0-11 are commands. Never WRITE 10 empty: that is the
    // reboot; with a byte it is a wrong size. WRITE 11 erases the SD card: never sent.
    const cases = [
      ...[8, 9, 10, 0x55, 0xff].map((id) => ({ label: `READ ${id}`, bytes: readFrame(id), cmd: id, want: UNK })),
      { label: 'WRITE 10 (reboot) 1 B', bytes: writeFrame(W.REBOOT, [0]), cmd: W.REBOOT, want: SIZE },
      ...[12, 42, 0xff].map((id) => ({ label: `WRITE ${id}`, bytes: writeFrame(id, [0]), cmd: id, want: UNK })),
      { label: 'config 0 B', bytes: writeFrame(W.CONFIG, []), cmd: W.CONFIG, want: SIZE },
      // The machine's own profile, one byte short and one long: if a wrong size were taken, nothing would change.
      { label: `config ${cfgBytes.length - 1} B`, bytes: writeFrame(W.CONFIG, cfgBytes.slice(0, -1)), cmd: W.CONFIG, want: SIZE },
      { label: `config ${cfgBytes.length + 1} B`, bytes: writeFrame(W.CONFIG, [...cfgBytes, 0]), cmd: W.CONFIG, want: SIZE },
      ...[0, 7, 9, 16].map((n) => ({ label: `manual_move ${n} B`, bytes: writeFrame(W.MANUAL_MOVE, z(n)), cmd: W.MANUAL_MOVE, want: SIZE })),
      ...[19, 21].map((n) => ({ label: `sample_profile ${n} B`, bytes: writeFrame(W.SAMPLE_PROFILE, z(n)), cmd: W.SAMPLE_PROFILE, want: SIZE })),
      ...[13, 15].map((n) => ({ label: `test_run ${n} B`, bytes: writeFrame(W.TEST_RUN, z(n)), cmd: W.TEST_RUN, want: SIZE })),
      // A waveform is 25 B (its program position, then a 21-byte WaveformMove).
      ...[24, 26].map((n) => ({ label: `waveform ${n} B`, bytes: writeFrame(W.WAVEFORM, z(n)), cmd: W.WAVEFORM, want: SIZE })),
      { label: 'gauge_length 1 B', bytes: writeFrame(W.GAUGE_LENGTH, [0]), cmd: W.GAUGE_LENGTH, want: SIZE },
      { label: 'gauge_force 1 B', bytes: writeFrame(W.GAUGE_FORCE, [0]), cmd: W.GAUGE_FORCE, want: SIZE },
      { label: 'motion_enable 0 B', bytes: writeFrame(W.MOTION, []), cmd: W.MOTION, want: SIZE },
      { label: 'file_download 23 B', bytes: writeFrame(W.FILE_DOWNLOAD, dl(0).slice(0, 23)), cmd: W.FILE_DOWNLOAD, want: SIZE },
      { label: 'file_download count 0', bytes: writeFrame(W.FILE_DOWNLOAD, dl(0)), cmd: W.FILE_DOWNLOAD, want: SDR },
    ];
    const bad = [];
    const seen = [];
    for (const c of cases) {
      const r = await exchange(page, c.bytes, { expect: [{ k: ['ack', 'nack', 'data'], cmd: c.cmd }], timeoutMs: 600, settleMs: 30 });
      const replies = r.replies.filter(isReply);
      const got = r.got ? r.got[0] : null;
      const others = replies.filter((e) => !(got && e.i === got.i));
      if (!got || got.k !== 'nack' || got.reason !== c.want || others.length) {
        bad.push(`${c.label}: ${got ? replyText(got) : 'no reply'} (want NACK ${nackName(c.want)})${others.length ? ` + ${others.map(replyText).join(', ')}` : ''}`);
      } else seen.push(`${c.label} ${nackName(got.reason).split(' ')[0]} ${ms(got.ms)}`);
    }
    await waitPageTime(page, 300);
    const s1 = await stateNow(page);
    const p1 = await positionNow(page);
    const exc = await excursion(page, p0, t0, await pageNow(page));
    const notes = (await rxSince(page, i0)).filter((e) => e.k === 'note');
    if (stateText(s1) !== stateText(s0)) bad.push(`state went ${stateText(s0)} → ${stateText(s1)}`);
    if (Math.abs(p1 - p0) >= 0.05 || exc.max >= 0.05) bad.push(`position moved (end ${fmt(p1 - p0)} mm, max ${fmt(exc.max)} mm)`);
    if (notes.length) bad.push(`notifications: ${notes.map(noteText).join(', ')}`);
    if (bad.length) throw new Error(`${bad.join('; ')} (NACKed as expected: ${seen.length}/${cases.length})`);
    return `${cases.length} malformed frames, each answered by exactly one 4-byte NACK [55 00 id reason] with the expected reason (${seen.join(', ')}); ` +
      `state unchanged (${stateText(s1)}), position within ${fmt(exc.max)} mm over ${exc.n} samples, no notification`;
  }

  async function proto06(page) {
    const s0 = await stateNow(page);
    const w = await write(page, W.TEST_MOVE, [], { settleMs: 100 });
    const s1 = await stateNow(page);
    H.assert(w.reply, 'an empty test_move [55 01 04 00 00 00] got no reply at all');
    H.assert(stateText(s0) === stateText(s1), `state went ${stateText(s0)} → ${stateText(s1)}`);
    // What the documents say an empty test_move does.
    const yaml = readFileSync(join(REPO, 'Protocol', 'MaDProtocol.yaml'), 'utf8').split('\n');
    const yamlAt = yaml.findIndex((l) => /Empty payload opens gcode channel/i.test(l));
    const docPath = join(REPO, 'docs', 'dev', 'protocol-messages.md');
    const doc = existsSync(docPath) ? readFileSync(docPath, 'utf8').split('\n') : [];
    // 'empty' as a word of its own: "non-empty payload ... opens a new program" says the opposite.
    const docEmpty = doc.findIndex((l) => /(^|[^-\w])empty\b/i.test(l) && /open/i.test(l) && /gcode|g-code|channel|program/i.test(l));
    const docsSayEmptyOpens = yamlAt >= 0 || docEmpty >= 0;
    const where = [
      yamlAt >= 0 ? `Protocol/MaDProtocol.yaml:${yamlAt + 1} "${yaml[yamlAt].trim()}"` : null,
      docEmpty >= 0 ? `docs/dev/protocol-messages.md:${docEmpty + 1} "${doc[docEmpty].trim().slice(0, 120)}"` : null,
    ].filter(Boolean).join('; ');
    const reply = replyText(w.reply);
    if (w.reply.k === 'nack' && w.reply.reason === NACK.BAD_SIZE) {
      if (!docsSayEmptyOpens) return `[55 01 04 00 00 00] was NACKed BAD_SIZE in ${ms(w.reply.ms)} (state unchanged), and the docs no longer say an empty payload opens the channel`;
      return {
        status: 'FAIL',
        note: `BUG-69: the firmware refuses an empty test_move with the 4-byte NACK [55 00 04 03] (${reply}; state unchanged, ` +
          `nothing opened), but the docs still say an empty payload opens the gcode channel (${where}); expected the docs and ` +
          'the firmware to agree (the shipped app opens the channel with the 6-byte program id, DeviceSession.worker.ts runTest)',
      };
    }
    return {
      status: 'FAIL',
      note: `[55 01 04 00 00 00] was answered ${reply}, not the NACK BAD_SIZE (app_messageSlave.c returns NACK_BAD_SIZE for an empty test_move); docs: ${where || 'silent'}`,
    };
  }

  async function proto03(page) {
    const stop = await watchLink(page);
    const tStart = await pageNow(page);
    const probe = readFrame(R.DEVICE_INFO);
    const res = [];
    const bad = [];
    const others = (r, keep) => r.replies.filter(isReply).filter((e) => !keep.includes(e.i));
    const check = (label, r, { answered = true } = {}) => {
      const g = r.got ? r.got[0] : null;
      const rest = others(r, g ? [g.i] : []);
      if (rest.length) bad.push(`${label}: the garbage got ${rest.map(replyText).join(', ')}`);
      if (answered && !g) bad.push(`${label}: the read after it was never answered`);
      else if (answered && g.ms > 150) bad.push(`${label}: the read after it took ${ms(g.ms)} (> 150 ms)`);
      if (!answered && g) bad.push(`${label}: a read 20 ms after a lone sync was answered (${ms(g.ms)})`);
      res.push(`${label}: ${g ? `read answered in ${ms(g.ms)}` : 'read swallowed'}`);
    };
    const want = { expect: [{ k: 'data', cmd: R.DEVICE_INFO }], timeoutMs: 300, settleMs: 50 };

    // 1. Noise (no sync byte in it) before a frame.
    const noise = Array.from({ length: 64 }, (_, i) => (i * 37 + 11) & 0xff).map((b) => (b === 0x55 ? 0x54 : b));
    check('64 B of noise then a read', await exchange(page, [...noise, ...probe], want));
    await waitPageTime(page, 100);

    // 2. A lone sync byte, the app's writes held so nothing else reaches the parser.
    await setHold(page, true);
    try {
      await waitPageTime(page, 30);
      await sendRaw(page, [0x55]);
      await waitPageTime(page, 20);
      check('lone 0x55, read 20 ms later', await exchange(page, probe, { ...want, timeoutMs: 120 }), { answered: false });
      await sendRaw(page, [0x55]);
      await waitPageTime(page, 150);
      check('lone 0x55, read 150 ms later (the 100 ms frame timeout)', await exchange(page, probe, { ...want, timeoutMs: 200 }));
    } finally {
      await setHold(page, false);
    }
    await waitPageTime(page, 100);

    // 3. A length over 4096 (4097 and 65535), a few payload bytes after it.
    for (const [lo, hi] of [[0x01, 0x10], [0xff, 0xff]]) {
      const frame = [0x55, 0x01, W.MANUAL_MOVE, lo, hi, ...new Array(32).fill(0)];
      check(`length ${lo | (hi << 8)}`, await exchange(page, [...frame, ...probe], want));
      await waitPageTime(page, 100);
    }

    // 4. A frame type other than 0 or 1.
    for (const frame of [[0x55, 0x07, 0x05], [0x55, 0x02, 0x05, 0x00, 0x00, 0x00], [0x55, 0xff, 0x00]]) {
      check(`type 0x${frame[1].toString(16).padStart(2, '0')}`, await exchange(page, [...frame, ...probe], want));
      await waitPageTime(page, 100);
    }

    await waitPageTime(page, 1000);
    const tEnd = await pageNow(page);
    const link = await stop();
    const gap = await sampleGap(page, tStart, tEnd);
    const last = await sampleGap(page, tEnd - 1000, tEnd);
    const drops = link.changes.filter((c) => c.connection !== 'connected' || c.responding !== true);
    if (link.start.connection !== 'connected' || link.start.responding !== true) bad.push(`HARNESS: the link was ${JSON.stringify(link.start)} at the start`);
    if (drops.length) bad.push(`the UI's link went ${drops.map((c) => `${c.connection}/${c.responding ? 'Responding' : 'Not responding'}`).join(', ')}`);
    if (last.count < 30) bad.push(`live data did not resume: ${last.count} samples in the last second`);
    if (bad.length) throw new Error(bad.join('; '));
    return `${res.join('; ')}; no reply to any of the garbage; the UI stayed connected and Responding; ` +
      `the largest sample gap over the ${fmt((tEnd - tStart) / 1000, 1)} s was ${ms(gap.gap)} (${gap.count} samples), ${last.count} in the last second ` +
      '(reads probed with READ 5: the app polls READ 0/1 itself, so a sample reply cannot be told apart)';
  }

  async function proto07(page) {
    const s0 = await stateNow(page);
    H.assert(s0.motion === 1, `HARNESS: motion should be on for the reboot check (${stateText(s0)})`);
    const stop = await watchLink(page);
    const timeoutCount = async () => (await readAppLog(page))?.counters?.['proto:timeout'] ?? 0;
    const logBefore = await timeoutCount();
    const N = 3414;
    const burst = [];
    for (let i = 0; i < N; i += 1) burst.push(...readFrame(R.DEVICE_INFO));
    const i0 = await rxLength(page);
    const t0 = await pageNow(page);
    H.assert(await sendRaw(page, burst), 'HARNESS: the burst did not go out');
    // Until the replies stop coming.
    let lastLen = -1;
    let quietSince = Date.now();
    const tLimit = Date.now() + 8000;
    while (Date.now() < tLimit) {
      await waitPageTime(page, 100);
      const len = await rxLength(page);
      if (len !== lastLen) {
        lastLen = len;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 500) break;
    }
    const rows = await rxSince(page, i0);
    const data5 = rows.filter((e) => e.k === 'data' && e.cmd === R.DEVICE_INFO && e.n === 4);
    const badRows = rows.filter((e) => e.k === 'bad');
    const other = rows.filter((e) => isReply(e) && !(e.k === 'data' && e.cmd === R.DEVICE_INFO) && e.k !== 'bad');
    const tDone = data5.length ? data5[data5.length - 1].t : t0;
    await waitPageTime(page, 300);
    const after = await exchange(page, readFrame(R.DEVICE_INFO), { expect: [{ k: 'data', cmd: R.DEVICE_INFO }], timeoutMs: 500 });
    const s1 = await stateNow(page);
    await waitPageTime(page, 1000);
    const tEnd = await pageNow(page);
    const link = await stop();
    const gap = await sampleGap(page, t0, tEnd);
    const last = await sampleGap(page, tEnd - 1000, tEnd);
    const timeouts = (await timeoutCount()) - logBefore;
    const drops = link.changes.filter((c) => c.connection !== 'connected' || c.responding !== true);
    const facts = `${N} READ 5 (${burst.length} B) in one write: ${data5.length} answered (last ${ms(tDone - t0)} after the send), ` +
      `${badRows.length} frame(s) failed CRC/length, ${other.length} other repl${other.length === 1 ? 'y' : 'ies'}` +
      `${other.length ? ` (${other.slice(0, 8).map(replyText).join(', ')})` : ''}; ` +
      `the app logged ${timeouts} poll timeout(s); largest sample gap ${ms(gap.gap)}`;
    const bad = [];
    if (!after.got) bad.push('a READ 5 after the burst was not answered within 500 ms');
    if (s1.fault !== 0) bad.push(`the machine faulted (${stateText(s1)})`);
    if (s1.motion !== 1) bad.push(`motion went off (a reboot?) (${stateText(s1)})`);
    if (drops.length) bad.push(`the UI's link went ${drops.map((c) => `${c.connection}/${c.responding ? 'Responding' : 'Not responding'}`).join(', ')}`);
    if (last.count < 30) bad.push(`live data did not resume: ${last.count} samples in the last second`);
    if (bad.length) throw new Error(`${bad.join('; ')} (${facts})`);
    return `${facts}; afterwards a READ 5 answered in ${ms(after.got[0].ms)}, ${stateText(s1)} (no fault, no reboot: motion still on), the UI connected and Responding throughout`;
  }

  // ── HIL-PROTOCOL-2 ──

  async function test20(page) {
    const ghost = `Z${Date.now().toString(36).slice(-5).toUpperCase()}`;
    const p0 = await positionNow(page);
    const before = new Set((await appNotifications(page)).map((n) => n.id));
    const run = await startRaw(page, ghost, 'PRZ', { noteMs: 5000 });
    await waitPageTime(page, 1500);
    const st = await stateNow(page);
    const exc = await excursion(page, p0, run.sentT, await pageNow(page));
    const badge = ((await page.getByText(/^Test: /).first().textContent()) ?? '').trim();
    const toasts = (await appNotifications(page)).filter((n) => !before.has(n.id) && /Failed to open/.test(n.msg));
    const want = `Failed to open test gcode '${ghost}'`;
    const problems = [];
    if (run.reply.k !== 'ack') problems.push(`the test_run was ${run.reply.k}`);
    if (!run.note) problems.push('no notification within 5 s');
    else if (run.note.msg !== want || NOTE[run.note.level] !== 'ERROR') problems.push(`the firmware said ${noteText(run.note)}`);
    if (st.running) problems.push(`the machine still reports a test running (${stateText(st)})`);
    if (badge !== 'Test: idle') problems.push(`Live shows "${badge}"`);
    if (exc.max >= 0.05) problems.push(`the axis moved ${fmt(exc.max)} mm`);
    if (!toasts.some((n) => n.msg === want)) problems.push(`no toast "${want}" (new: ${JSON.stringify(toasts)})`);
    if (st.running) {
      // Stuck: only motion off ends it (app_testManagement RUNNING). Put the
      // machine back to idle with motion on, or every later start here would
      // first end this test, and the GCODE channel it holds swallows uploads.
      const i1 = await rxLength(page);
      const tStuck = await pageNow(page);
      await write(page, W.MOTION, [0]);
      const ended = await waitRx(page, i1, { k: 'note' }, 3000);
      await awaitMotion(page, false);
      const idle = await stateNow(page);
      await write(page, W.MOTION, [1]);
      await awaitMotion(page, true);
      problems.push(`BUG-24: still running ${ms(tStuck - run.reply.t)} after its ACK, nothing moving (expected 'Test: idle' ` +
        `with the ERROR toast); motion off ended it with ${ended ? noteText(ended) : 'no notification'} (${stateText(idle)})`);
    }
    if (problems.length) throw new Error(problems.join('; '));
    return `test_run '${ghost}' (never uploaded): ACK in ${ms(run.ackMs)}, then ERROR "${run.note.msg}" ${ms(run.note.t - run.reply.t)} after it, ` +
      `the toast shown; 1.5 s later ${stateText(st)}, Live "${badge}", the axis within ${fmt(exc.max)} mm`;
  }

  async function test27(page) {
    const runs = {};
    const progs = {
      PDW0: [mv(91), mv(4, 0, 0, 1500), mv(122)],
      PDW2: [mv(91), mv(4, 0, 0, 1500), mv(2, 5, 5, 1000), mv(122)],
      PDW3: [mv(91), mv(4, 0, 0, 1500), mv(3, 5, 5, 1000), mv(122)],
    };
    for (const [name, moves] of Object.entries(progs)) {
      await upload(page, name, moves);
      const r = await runProgram(page, name, `D${name.slice(3)}`, { noteMs: 10_000 });
      const exc = await excursion(page, r.p0, r.reply.t, r.note.t + 300);
      runs[name] = { ...r, exc: exc.max };
    }
    const d = (n) => runs[n].durMs;
    const problems = [];
    for (const [n, r] of Object.entries(runs)) {
      if (r.note.msg !== 'Test Complete!') problems.push(`${n} ended with ${noteText(r.note)}`);
      if (r.exc >= 0.05) problems.push(`${n} moved ${fmt(r.exc)} mm`);
    }
    if (Math.abs(d('PDW0') - 1500) > 300) problems.push(`the baseline (G4 P1500) ran ${ms(d('PDW0'))}, not ~1500 ms`);
    const d2 = d('PDW2') - d('PDW0');
    const d3 = d('PDW3') - d('PDW0');
    if (Math.abs(d2 - 1000) > 250) problems.push(`G2 P1000 added ${ms(d2)}, not ~1000 ms`);
    if (Math.abs(d3 - 1000) > 250) problems.push(`G3 P1000 added ${ms(d3)}, not ~1000 ms`);
    const facts = `G91, G4 P1500, G122 ran ${ms(d('PDW0'))}; with G2 X5 F5 P1000 ${ms(d('PDW2'))} (+${ms(d2)}), ` +
      `with G3 X5 F5 P1000 ${ms(d('PDW3'))} (+${ms(d3)}); the axis within ${fmt(Math.max(runs.PDW2.exc, runs.PDW3.exc))} mm (X5 never moved it)`;
    if (problems.length) throw new Error(`${problems.join('; ')} (${facts})`);
    return `${facts}; each "Test Complete!"`;
  }

  async function test19(page) {
    const base = Math.round(await positionNow(page));
    const parts = [];
    const problems = [];
    // (a) No G122: the reader's EOF ends it.
    await upload(page, 'PNOEND', [mv(90), mv(1, base + 3, 1.2), mv(4, 0, 0, 300)]);
    const a = await runProgram(page, 'PNOEND', 'DNOEND');
    if (a.note.msg !== 'Test Complete!') problems.push(`(a) without G122 it ended with ${noteText(a.note)}`);
    if (Math.abs(a.pEnd - (base + 3)) > 0.1) problems.push(`(a) ended at ${fmt(a.pEnd)} mm, not ${base + 3}`);
    if (a.state.running) problems.push('(a) still running');
    parts.push(`(a) no G122: "${a.note.msg}" ${ms(a.durMs)} after the ACK, at ${fmt(a.pEnd)} mm (target ${base + 3})`);

    // (b) A G1 after G122 never runs.
    await upload(page, 'PAFTER', [mv(90), mv(1, base, 1.2), mv(122), mv(1, base + 20, 5)]);
    const b = await runProgram(page, 'PAFTER', 'DAFTER');
    await waitPageTime(page, 2000);
    const bTop = (await samplesSince(page, b.reply.t)).reduce((m, [, p]) => Math.max(m, p), -Infinity);
    const bNow = await positionNow(page);
    if (b.note.msg !== 'Test Complete!') problems.push(`(b) ended with ${noteText(b.note)}`);
    if (Math.abs(b.pEnd - base) > 0.1 || Math.abs(bNow - base) > 0.1) problems.push(`(b) ended at ${fmt(b.pEnd)} mm then ${fmt(bNow)} mm, not ${base}`);
    if (bTop > base + 3.2) problems.push(`(b) went up to ${fmt(bTop)} mm: the G1 X${base + 20} after G122 ran`);
    parts.push(`(b) G1 X${base + 20} after G122: "${b.note.msg}" at ${fmt(b.pEnd)} mm, highest ${fmt(bTop)} mm, still ${fmt(bNow)} mm 2 s later`);

    // (c) After a jog (G91 + G0 from the app), a program with no G90.
    await clearToasts(page);
    await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill('5');
    await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill('2');
    const pj0 = await positionNow(page);
    await press(page.getByRole('button', { name: '+ Jog up' }));
    await until(page, 'the 2 mm jog', async () => (await positionNow(page)) > pj0 + 1.9, { timeoutMs: 6000 });
    const pj = await awaitStill(page);
    await upload(page, 'PNOG90', [mv(1, base + 3, 1), mv(4, 0, 0, 500), mv(122)]);
    const c = await runProgram(page, 'PNOG90', 'DNOG90');
    const absEnd = base + 3;
    const relEnd = pj + base + 3;
    const mode = Math.abs(c.pEnd - absEnd) <= 0.1 ? 'absolute' : Math.abs(c.pEnd - relEnd) <= 0.1 ? 'relative' : 'neither';
    parts.push(`(c) '+ Jog up' 2 mm (to ${fmt(pj)} mm), then "G1 X${absEnd} F1, G4 P500, G122" with no G90: ended at ${fmt(c.pEnd)} mm ` +
      `(absolute would be ${fmt(absEnd)}, relative ${fmt(relEnd)}): ${mode}`);
    if (c.note.msg !== 'Test Complete!') problems.push(`(c) ended with ${noteText(c.note)}`);
    if (mode !== 'absolute') {
      problems.push(`(c) DQ-9 (design question): the program ran ${mode}: absoluteMode persists from the jog's G91 into the test ` +
        '(app_motion.c:365-372; a test start does not reset it, app_testManagement.c processRequests), so a raw program without G90 ' +
        'moves relative to wherever the last jog left the axis, unlike what the host assumes (programs built in the app always start with G90, testProfile.ts)');
    }
    if (problems.length) return { status: 'FAIL', note: `${problems.join('; ')} — ${parts.join('; ')}` };
    return parts.join('; ');
  }

  /**
   * TEST-17: a raw test_run during a run. The firmware refuses a test start
   * while a test is busy (NACK BUSY, the BUG-1 fix): the running test carries
   * on untouched to its end, no second test starts, and the link keeps
   * answering through it.
   */
  async function test17(page) {
    const ps = await positionNow(page);
    await upload(page, 'PLONG', [mv(91), mv(1, 8, 2), mv(122)]);
    const i0 = await rxLength(page);
    const first = await startRaw(page, 'PLONG', 'DLONG', { noteMs: 0 });
    H.assert(first.reply.k === 'ack', `HARNESS: the first test_run (PLONG) was ${replyText(first.reply)}`);
    await until(page, 'the first test moving 1 mm', async () => (await positionNow(page, 100)) > ps + 1, { timeoutMs: 4000, pollMs: 50 });
    const pSwitch = await positionNow(page, 60);
    const second = await startRaw(page, 'PDW0', 'DSECND', { noteMs: 0 });
    // The first test's own end: 8 mm at 2 mm/s from ps, so within ~4 s more.
    const end = await waitRx(page, second.reply.i + 1, { k: 'note' }, 12_000);
    await waitPageTime(page, 500);
    const pEnd = await awaitStill(page);
    const st = await stateNow(page);
    const notes = (await rxSince(page, i0)).filter((e) => e.k === 'note');
    const gap = await sampleGap(page, second.sentT - 300, (end?.t ?? second.reply.t + 600) + 100);
    const problems = [];
    if (!(second.reply.k === 'nack' && second.reply.reason === NACK.BUSY)) {
      problems.push(`the second test_run was ${replyText(second.reply)} (want the NACK [55 00 02 22] BUSY)`);
    } else if (!(second.reply.ms <= 50)) {
      problems.push(`the BUSY NACK took ${ms(second.reply.ms)} (want a few ms)`);
    }
    if (!end) problems.push('the running test never ended (no notification within 12 s of the second start)');
    else if (end.msg !== 'Test Complete!') problems.push(`the running test ended with ${noteText(end)}`);
    if (notes.length !== 1) problems.push(`${notes.length} notifications: ${notes.map(noteText).join(', ')} (want the first test's "Test Complete!" only)`);
    if (Math.abs(pEnd - (ps + 8)) > 0.05) problems.push(`the first test ended at ${fmt(pEnd)} mm, not its +8 mm end ${fmt(ps + 8)} mm`);
    if (st.running) problems.push(`a test still runs (${stateText(st)})`);
    // The live stream shows gaps of up to about 35 ms at idle on this bench: 50 ms is a stall.
    if (gap.gap > 50) problems.push(`a ${ms(gap.gap)} gap in the samples around the second start (want none over 50 ms)`);
    const facts = `PLONG (G91 G1 X8 F2) started at ${fmt(ps)} mm; at ${fmt(pSwitch)} mm a raw test_run PDW0: ${replyText(second.reply)} in ${ms(second.reply.ms)}; ` +
      `largest sample gap from then to the end ${ms(gap.gap)} over ${gap.count} samples; the axis stopped at ${fmt(pEnd)} mm; ` +
      `notifications: ${notes.map(noteText).join(', ') || 'none'}; ${stateText(st)}`;
    if (problems.length) throw new Error(`${problems.join('; ')} (${facts})`);
    return facts;
  }

  // ── HIL-PROTOCOL-3 ──

  async function test02(page) {
    const parts = [];
    const problems = [];
    for (const mode of ['crc', 'drop']) {
      const label = mode === 'crc' ? 'NACKed (CRC inverted)' : 'unanswered (frame replaced by zeros)';
      // Control holds the runner (#344); the seeded profiles are the only ones.
      await clearToasts(page);
      await page.goto(`${APP_URL}#/runs`);
      await page.getByRole('heading', { name: 'Test runs' }).waitFor({ timeout: DEVICE_WAIT_MS });
      await waitPageTime(page, 500);
      const rowsBefore = new Set((await historyRows(page)).map((r) => r.name));
      await H.selectSeeded(page);
      const p0 = await positionNow(page);
      const t0 = await pageNow(page);
      const i0 = await rxLength(page);
      const mangledBefore = (await tapStats(page)).mangled.length;
      await armMangle(page, W.SAMPLE_PROFILE, mode);
      // The bench's Tensile Force Max (5 N) is under the sample's 500 N: the
      // limit dialog asks, and startRun answers Run anyway.
      // The run's own outcome, from the store: until the new run is followed
      // the runner still shows the previous one's text (the 'crc' leg's failure).
      const { prevRunName } = await H.startRun(page);
      let message = '';
      try {
        const named = await H.awaitRunName(page, prevRunName, { timeoutMs: 10_000 });
        message = named.name === null ? named.message : await until(page, `run ${named.name} starting or failing`, async () => {
          const run = await page.evaluate(async () => {
            const { useStore } = await import('/src/store/useStore.ts');
            return useStore.getState().run;
          });
          if (run?.testName !== named.name || run.phase === 'starting') return null;
          return run.phase === 'failed' ? run.reason : await runnerMessage(page);
        }, { timeoutMs: 10_000 });
      } catch {
        message = await runnerMessage(page);
      }
      await waitPageTime(page, 2500);
      const t1 = await pageNow(page);
      const tx = await txSince(page, t0);
      const rx = (await rxSince(page, i0)).filter((e) => e.k === 'ack' || e.k === 'nack');
      const mangled = (await tapStats(page)).mangled.slice(mangledBefore);
      const exc = await excursion(page, p0, t0, t1);
      const motionAfter = (await stateNow(page)).motion;
      await page.goto(`${APP_URL}#/runs`);
      await page.getByRole('heading', { name: 'Test runs' }).waitFor({ timeout: DEVICE_WAIT_MS });
      await waitPageTime(page, 800);
      const rows = await historyRows(page);
      const fresh = rows.filter((r) => !rowsBefore.has(r.name));
      const runs = tx.filter((e) => e.k === 'write' && (e.cmd === W.TEST_RUN || e.cmd === W.TEST_MOVE));
      const sp = rx.filter((e) => e.cmd === W.SAMPLE_PROFILE);
      const mine = [];
      if (mangled.length !== 1) mine.push(`HARNESS: ${mangled.length} sample-profile write(s) were mangled`);
      if (!message.startsWith(SAMPLE_PROFILE_WRITE_FAILED)) mine.push(`the runner said "${message}"`);
      if (fresh.length !== 1 || fresh[0].status !== 'error') mine.push(`History's new row(s): ${JSON.stringify(fresh)}`);
      if (runs.length) mine.push(`${runs.map((e) => (e.cmd === W.TEST_RUN ? 'TEST_RUN' : 'TEST_MOVE')).join(', ')} went out`);
      if (mode === 'crc' && !(sp.length === 1 && sp[0].k === 'nack' && sp[0].reason === NACK.BAD_CRC)) {
        mine.push(`the machine answered the write with ${sp.map(replyText).join(', ') || 'nothing'} (want one NACK BAD_CRC)`);
      }
      if (mode === 'drop' && sp.length) mine.push(`the zeroed write was answered: ${sp.map(replyText).join(', ')}`);
      if (exc.max >= 0.05) mine.push(`the axis moved ${fmt(exc.max)} mm`);
      if (mine.length) problems.push(`${label}: ${mine.join('; ')}`);
      parts.push(`${label}: "${message}", row ${fresh.map((r) => `${r.name} '${r.status}'`).join(', ')}, ` +
        `${runs.length ? 'TEST_RUN/TEST_MOVE sent' : 'no TEST_MOVE/TEST_RUN sent'}, the axis within ${fmt(exc.max)} mm, ` +
        `motion ${motionAfter ? 'left on (BUG-19)' : 'off'} after it`);
      await motionOff(page);
      await waitPageTime(page, 500);
    }
    if (problems.length) throw new Error(`${problems.join(' | ')} — ${parts.join(' | ')}`);
    return parts.join(' | ');
  }

  async function proto05(page) {
    await clearToasts(page);
    // TEST-02 ends with motion turned off, and Control's Motion badge follows
    // the 1 Hz state poll: prepareManualControl could read the stale
    // 'Motion: enabled' and skip Enable, leaving every jog field locked. Give
    // the poll a cycle, then make sure motion really is on.
    await waitPageTime(page, 1500);
    await H.prepareManualControl(page);
    if ((await stateNow(page)).motion !== 1 || !(await page.getByText('Motion: enabled').first().isVisible())) {
      await enableMotion(page);
      await awaitMotion(page, true);
      await page.getByText('Motion: enabled').first().waitFor({ timeout: DEVICE_WAIT_MS });
    }
    // The jog fields unlock once motion is on (#344).
    const speed = page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input');
    const jog = page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input');
    await speed.fill('5');
    await jog.fill('2');
    const p0 = await awaitStill(page);
    // Relative first, so whatever the bad index decodes to moves from here.
    // A manual move is NACKed BUSY while the slots hold earlier moves: retry.
    let g91 = null;
    const g91Tries = [];
    for (let i = 0; i < 5; i += 1) {
      g91 = await write(page, W.MANUAL_MOVE, await encode(page, 'Move', mv(91)));
      g91Tries.push(g91.reply ? replyText(g91.reply) : 'unanswered');
      if (g91.reply?.k === 'ack') break;
      await waitPageTime(page, 400);
    }
    H.assert(g91.reply?.k === 'ack', `HARNESS: a valid G91 manual_move was refused ${g91Tries.length}x: ${g91Tries.join(', ')} (${stateText(await stateNow(page))})`);
    await waitPageTime(page, 200);
    // x = +1 mm at 2 mm/s; the G index (bits 0-3 of byte 0) set to 12, past the 11-entry table.
    const bytes = await encode(page, 'Move', mv(0, 1, 2));
    bytes[0] = (bytes[0] & 0xf0) | 12;
    const tBad = await pageNow(page);
    const bad = await write(page, W.MANUAL_MOVE, bytes, { timeoutMs: 1000 });
    await waitPageTime(page, 2000);
    const p1 = await awaitStill(page);
    const badMoved = p1 - p0;
    const badExc = await excursion(page, p0, tBad, await pageNow(page));
    // The UI's jog.
    await clearToasts(page);
    const pj0 = p1;
    await press(page.getByRole('button', { name: '+ Jog up' }));
    let jogged = 0;
    try {
      await until(page, 'the jog', async () => (await positionNow(page)) > pj0 + 1.9, { timeoutMs: 5000 });
      jogged = (await awaitStill(page)) - pj0;
    } catch {
      jogged = (await positionNow(page)) - pj0;
    }
    // Recover: Disable, then Enable; nothing queued may replay, and a jog must work.
    await clearToasts(page);
    await press(page.getByRole('button', { name: 'Disable motion' }));
    await page.getByText('Motion: disabled').waitFor({ timeout: DEVICE_WAIT_MS });
    await enableMotion(page);
    const pr0 = await awaitStill(page);
    await waitPageTime(page, 1000);
    const replay = (await positionNow(page)) - pr0;
    await clearToasts(page);
    await press(page.getByRole('button', { name: '− Jog down' }));
    let recovered = 0;
    try {
      await until(page, 'the jog after recovery', async () => (await positionNow(page)) < pr0 - 1.9, { timeoutMs: 5000 });
      recovered = (await awaitStill(page)) - pr0;
    } catch {
      recovered = (await positionNow(page)) - pr0;
    }
    const decoded = Math.abs(badMoved - 1) < 0.1 ? 'executed as G0 X+1 F2 (a rapid move)' : Math.abs(badMoved) < 0.05 ? 'did not move' : `moved ${fmt(badMoved)} mm`;
    const facts = `manual_move with G index 12 (x +1 mm, f 2 mm/s, after G91): ${bad.reply ? replyText(bad.reply) : 'no reply'}` +
      `, then the axis ${decoded} (max ${fmt(badExc.max)} mm); ` +
      `'+ Jog up' 2 mm then moved ${fmt(jogged)} mm${jogged < 0.5 ? ' (wedged: ACKed, never ran)' : ''}; ` +
      `after Disable + Enable nothing replayed (${fmt(replay)} mm) and '− Jog down' moved ${fmt(recovered)} mm`;
    const safe = bad.reply?.k === 'nack' && Math.abs(badMoved) < 0.05 && jogged > 1.9;
    if (recovered > -1.9) return { status: 'FAIL', note: `the machine did not recover after Disable + Enable — ${facts}` };
    if (safe) return facts;
    return {
      status: 'FAIL',
      note: `BUG-28: an invalid G index is not refused (expected a NACK and later jogs working) — ${facts}. ProtoEmb_Move_decode ` +
        '(Generated/protoemb.c) indexes the 11-entry PROTOEMB_GCODE_WIRE_TO_VALUE with the 4-bit wire value unchecked and ' +
        'the runtime ACKs whatever it decodes',
    };
  }

  return [
    scenario('HIL-PROTOCOL', 'Protocol framing: reads, bad CRC, unknown ids, garbage, bursts',
      ['HIL-PROTO-08', 'HIL-PROTO-09', 'HIL-PROTO-01', 'HIL-PROTO-02', 'HIL-PROTO-06', 'HIL-PROTO-03', 'HIL-PROTO-07'],
      async (page, book) => {
        let cfgBytes = null;
        await book.judge('HIL-PROTO-08', async () => {
          const note = await proto08(page);
          return note;
        });
        cfgBytes = (await read(page, R.CONFIG)).d.slice(0, await codecConst(page, 'MACHINECONFIGURATION_WIRE_SIZE'));
        await book.judge('HIL-PROTO-09', () => proto09(page));
        await book.judge('HIL-PROTO-01', () => proto01(page));
        // PROTO-01 leaves motion on; the rest want it on (a reboot would turn it off).
        const s = await stateNow(page);
        if (s.motion !== 1) {
          await write(page, W.MOTION, [1]);
          await awaitMotion(page, true);
        }
        await book.judge('HIL-PROTO-02', () => proto02(page, cfgBytes));
        await book.judge('HIL-PROTO-06', () => proto06(page));
        await book.judge('HIL-PROTO-03', () => proto03(page));
        await book.judge('HIL-PROTO-07', () => proto07(page));
      }),
    scenario('HIL-PROTOCOL-2', 'Raw programs: unknown program, G2/G3, no G122, after G122, no G90, start during a test',
      ['HIL-TEST-20', 'HIL-TEST-27', 'HIL-TEST-19', 'HIL-TEST-17'],
      async (page, book) => {
        await H.prepareManualControl(page);
        await book.judge('HIL-TEST-20', () => test20(page));
        await book.judge('HIL-TEST-27', () => test27(page));
        await book.judge('HIL-TEST-19', () => test19(page));
        await book.judge('HIL-TEST-17', () => test17(page));
      }),
    scenario('HIL-PROTOCOL-3', 'Through the UI: a failed sample-profile write; a G index past the table',
      ['HIL-TEST-02', 'HIL-PROTO-05'],
      async (page, book) => {
        await chooseDataFolder(page);
        await awaitResponding(page);
        const s0 = await page.evaluate(() => globalThis.__madLive?.latest()?.samplePosition ?? null);
        H.assert(Number.isFinite(s0), 'HARNESS: no live Sample Position to place the motion profile from');
        await H.seedProfiles(page, { sample: SAMPLE, motion: motionFrom(s0) });
        await book.judge('HIL-TEST-02', () => test02(page));
        await book.judge('HIL-PROTO-05', () => proto05(page));
      }),
  ];
}
