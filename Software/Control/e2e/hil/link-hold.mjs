/**
 * Holding the P2 in reset from the programming port (J1), with USB up, for
 * the HIL scenarios that need a machine that does not answer (HIL-LINK-2,
 * HIL-CONFIG-FORM's CFG-12).
 *
 * On the two-port bench the control port's DTR reaches nothing (its FTDI is on
 * P53/P55, no reset wiring). J1 is the P2-EVAL's own FT231X, whose DTR edge
 * resets the P2 into the ROM loader. So this opens J1's bridge
 * (`PROG_BRIDGE_URL`, the open is itself a reset) and pulses DTR false/true
 * about every 20 ms: the P2 restarts before the ROM can boot the flash, and
 * the firmware never runs while the hold lasts. The app's own session on the
 * control port stays open throughout. Releasing closes the J1 socket; the P2
 * then boots from flash as after any reset.
 *
 * The bytes J1 carries (the ROM's, and the debug build's log, at 230400) are
 * kept, so a hold that let the debug build boot shows its boot line.
 *
 * Only inside a scenario that sets `opensProgrammingPort: true`, under the
 * bench lock.
 */
/* global setTimeout, URL */
import { Buffer } from 'node:buffer';
import WebSocket from 'ws';
import { PROG_BRIDGE_URL } from '../fixtures.mjs';

const hostSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The firmware's boot line on its debug log. */
const BOOT_LINE = /Starting MaD Board (\S+)/;

/**
 * Start the hold. Resolves once the J1 socket is open and the first pulse has
 * been applied. Returns `{ stop }`: `stop()` ends the pulses, closes J1 and
 * resolves `{ pulses, ms, err, bootLines, text }`.
 */
export async function startJ1Hold({ periodMs = 18 } = {}) {
  const url = new URL(PROG_BRIDGE_URL);
  url.searchParams.set('baud', '230400');
  const ws = new WebSocket(url.href);
  const chunks = [];
  const pending = [];
  const t0 = Date.now();
  const hold = { on: true, pulses: 0, err: null, done: null };
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('error', (err) => {
    hold.err = String(err?.message ?? err);
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (chunks.length < 20000) chunks.push(Buffer.from(data));
      return;
    }
    try {
      if (JSON.parse(data.toString()).ack) pending.shift()?.();
    } catch {
      /* not the bridge's control channel */
    }
  });
  const signals = (s) =>
    new Promise((resolve) => {
      pending.push(resolve);
      ws.send(JSON.stringify({ signals: s }));
      setTimeout(resolve, 1000);
    });
  let first;
  const firstPulse = new Promise((r) => {
    first = r;
  });
  hold.done = (async () => {
    try {
      while (hold.on && ws.readyState === WebSocket.OPEN) {
        await signals({ dataTerminalReady: false });
        await hostSleep(2);
        await signals({ dataTerminalReady: true });
        hold.pulses += 1;
        if (hold.pulses === 1) first();
        await hostSleep(periodMs);
      }
    } catch (err) {
      hold.err = String(err?.message ?? err);
    }
    first();
  })();
  await firstPulse;
  return {
    pulses: () => hold.pulses,
    async stop() {
      hold.on = false;
      await hold.done;
      ws.close();
      await new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) resolve();
        else ws.once('close', resolve);
        setTimeout(resolve, 2000);
      });
      const text = Buffer.concat(chunks).toString('latin1');
      return {
        pulses: hold.pulses,
        ms: Date.now() - t0,
        err: hold.err,
        bootLines: (text.match(new RegExp(BOOT_LINE.source, 'g')) ?? []).length,
        text: text.replace(/[^\x20-\x7e\n]/g, '.').slice(-600),
      };
    },
  };
}
