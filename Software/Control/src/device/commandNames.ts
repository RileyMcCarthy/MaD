/**
 * Command id → human-readable name, for the session log.
 *
 * A frame log full of bare numbers ("tx 34, rx 34, nack 12") is unreadable in a
 * bug report; the whole point of logging protocol traffic is that someone can
 * skim it. Kept next to the worker rather than in `diagnostics/` because it is
 * protocol knowledge, not logging machinery.
 *
 * Derived from the generated codec's constants, so it cannot drift from the
 * wire format the way a hand-written table would.
 */

import {
  MSG_READ_SAMPLE,
  MSG_READ_STATE,
  MSG_READ_MACHINE_CONFIGURATION,
  MSG_READ_FIRMWARE_VERSION,
  MSG_READ_SAMPLE_PROFILE,
  MSG_READ_DEVICE_INFO,
  MSG_READ_SD_CARD_ERASE_STATUS,
  MSG_READ_PROGRAM_CHECK,
  MSG_WRITE_MACHINE_CONFIGURATION_WRITE,
  MSG_WRITE_MOTION_ENABLE,
  MSG_WRITE_TEST_RUN,
  MSG_WRITE_MANUAL_MOVE,
  MSG_WRITE_TEST_MOVE,
  MSG_WRITE_TEST_WAVEFORM,
  MSG_WRITE_SAMPLE_PROFILE_WRITE,
  MSG_WRITE_GAUGE_LENGTH,
  MSG_WRITE_GAUGE_FORCE,
  MSG_WRITE_REBOOT,
  MSG_WRITE_SD_CARD_ERASE,
  MSG_WRITE_FILE_DOWNLOAD,
} from '@/protocol/generated/protoemb';

/**
 * Reads and writes share the id space — `READ_MACHINE_CONFIGURATION` and
 * `WRITE_TEST_RUN` are both command 2 — so a single id→name map silently
 * mislabels half the traffic. Keep them apart and resolve with the direction
 * the call site knows.
 */
const READ_NAMES = new Map<number, string>([
  [MSG_READ_SAMPLE, 'READ_SAMPLE'],
  [MSG_READ_STATE, 'READ_STATE'],
  [MSG_READ_MACHINE_CONFIGURATION, 'READ_MACHINE_CONFIGURATION'],
  [MSG_READ_FIRMWARE_VERSION, 'READ_FIRMWARE_VERSION'],
  [MSG_READ_SAMPLE_PROFILE, 'READ_SAMPLE_PROFILE'],
  [MSG_READ_DEVICE_INFO, 'READ_DEVICE_INFO'],
  [MSG_READ_SD_CARD_ERASE_STATUS, 'READ_SD_CARD_ERASE_STATUS'],
  [MSG_READ_PROGRAM_CHECK, 'READ_PROGRAM_CHECK'],
]);

const WRITE_NAMES = new Map<number, string>([
  [MSG_WRITE_MACHINE_CONFIGURATION_WRITE, 'WRITE_MACHINE_CONFIGURATION'],
  [MSG_WRITE_MOTION_ENABLE, 'WRITE_MOTION_ENABLE'],
  [MSG_WRITE_TEST_RUN, 'WRITE_TEST_RUN'],
  [MSG_WRITE_MANUAL_MOVE, 'WRITE_MANUAL_MOVE'],
  [MSG_WRITE_TEST_MOVE, 'WRITE_TEST_MOVE'],
  [MSG_WRITE_TEST_WAVEFORM, 'WRITE_TEST_WAVEFORM'],
  [MSG_WRITE_SAMPLE_PROFILE_WRITE, 'WRITE_SAMPLE_PROFILE'],
  [MSG_WRITE_GAUGE_LENGTH, 'WRITE_GAUGE_LENGTH'],
  [MSG_WRITE_GAUGE_FORCE, 'WRITE_GAUGE_FORCE'],
  [MSG_WRITE_REBOOT, 'WRITE_REBOOT'],
  [MSG_WRITE_SD_CARD_ERASE, 'WRITE_SD_CARD_ERASE'],
  [MSG_WRITE_FILE_DOWNLOAD, 'WRITE_FILE_DOWNLOAD'],
]);

/** Which side of the protocol a command id should be read against. */
export type CommandDir = 'read' | 'write';

/**
 * The type byte of a host→device request, from the framing layer
 * (Protocol/ProtoEmb/framing): `[0x55] [0x00] [cmd]` is a read,
 * `[0x55] [0x01] [cmd] [len] [data] [crc]` a write.
 */
const REQUEST_TYPE_READ = 0x00;
const REQUEST_TYPE_WRITE = 0x01;

/**
 * The command and direction of a request frame, e.g. the one the protocol core
 * hands back when it gives up waiting for a reply.
 *
 * The command id alone is ambiguous (see above); the type byte is what says
 * whether a lost command-1 frame was a READ_STATE poll or a
 * WRITE_MOTION_ENABLE. `undefined` for anything too short or of another type.
 */
export function requestOf(frame: ArrayLike<number>): { command: number; dir: CommandDir } | undefined {
  if (frame.length < 3) return undefined;
  const type = frame[1];
  if (type === REQUEST_TYPE_READ) return { command: frame[2], dir: 'read' };
  if (type === REQUEST_TYPE_WRITE) return { command: frame[2], dir: 'write' };
  return undefined;
}

/**
 * `'WRITE_MOTION_ENABLE(1)'` when the direction is known.
 *
 * Without one, an id that exists on both sides renders as
 * `'READ_STATE|WRITE_MOTION_ENABLE(1)'` — honest ambiguity, because a
 * confidently wrong name is worse in a bug report than a hedged one.
 */
export function commandName(command: number, dir?: CommandDir): string {
  const read = READ_NAMES.get(command);
  const write = WRITE_NAMES.get(command);
  if (dir === 'read') return read ? `${read}(${command})` : `cmd(${command})`;
  if (dir === 'write') return write ? `${write}(${command})` : `cmd(${command})`;
  if (read && write) return `${read}|${write}(${command})`;
  const only = read ?? write;
  return only ? `${only}(${command})` : `cmd(${command})`;
}

/**
 * The periodics. Samples arrive at ~100 Hz and the machine state every second
 * (MaDProtocol.yaml, period_ms); neither gets a log entry each — call sites
 * aggregate them instead.
 */
export function isPeriodicCommand(command: number): boolean {
  return command === MSG_READ_SAMPLE || command === MSG_READ_STATE;
}

/**
 * Summarise a G-code program for the log.
 *
 * The full program can be thousands of lines, so this keeps what actually
 * answers "did we upload the right thing": size, a content hash (two runs of
 * the same profile must produce the same digest — if they don't, the transform
 * is non-deterministic), and a per-opcode histogram. The histogram makes the
 * project's classic footgun visible at a glance: a program missing its trailing
 * `G122` never signals completion to the firmware.
 *
 * `lines` and the histogram count the program as it runs, each repeated block
 * as many times as it repeats; `bytes` and the hash are of the text as written.
 */
export function summariseGcode(lines: readonly string[]): Record<string, unknown> {
  const opcodes: Record<string, number> = {};
  let bytes = 0;
  let runs = 0;
  let times = 1;
  // FNV-1a: tiny, dependency-free, and only needs to detect difference.
  let hash = 0x811c9dc5;
  for (const line of lines) {
    bytes += line.length + 1;
    for (let i = 0; i < line.length; i++) {
      hash ^= line.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    const repeat = /^\s*O\d+\s+REPEAT\s*\[\s*(\d+)\s*\]/i.exec(line);
    if (repeat) {
      times = Number(repeat[1]);
      continue;
    }
    if (/^\s*O\d+\s+ENDREPEAT\b/i.test(line)) {
      times = 1;
      continue;
    }
    runs += times;
    const op = /^\s*([GM]\d+)/i.exec(line)?.[1]?.toUpperCase();
    if (op !== undefined) opcodes[op] = (opcodes[op] ?? 0) + times;
  }
  return {
    lines: runs,
    bytes,
    hash: (hash >>> 0).toString(16).padStart(8, '0'),
    opcodes,
    endsWithG122: /^\s*G122\b/i.test(lines[lines.length - 1] ?? ''),
  };
}
