/**
 * What a diagnostics bundle carries of the bytes commands sent. The store,
 * device client, log persistence and previous session are stood in with
 * `vi.mock`; the session log is the real one.
 */
import { beforeEach, describe, expect, vi } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { clearLog, logger } from './log';

vi.mock('@/store/useStore', () => ({
  useStore: { getState: () => ({ connection: 'connected', responding: true, firmwareVersion: '0.16', portLabel: 'USB' }) },
}));
vi.mock('@/device/session', () => ({
  deviceClient: {
    getDiagnostics: async () => ({}),
    getByteTail: async () => new (await import('@/diagnostics/byteRing')).ByteRing(16, 4).window(),
  },
}));
vi.mock('./boot', () => ({ logPersistence: () => null, SESSION_ID: 'session' }));
vi.mock('./persist', () => ({
  readPreviousSession: async () => ({
    id: 'before',
    startedAt: 0,
    updatedAt: 0,
    closed: false,
    entries: [{ t: 1, level: 'error', cat: 'device', tag: 'tx-failed', data: { bytes: 2, payloadHex: '41 42' } }],
  }),
}));

const { buildDiagnosticsBundle } = await import('./exportBundle');

beforeEach(() => {
  clearLog();
  logger('device').error('tx-failed', 'WRITE_MACHINE_CONFIGURATION', { bytes: 2, payloadHex: '48 49' });
});

const payloads = (entries: Array<{ data?: Record<string, unknown> }>) =>
  entries.filter((e) => e.data !== undefined && 'payloadHex' in e.data);

describe('command bytes in a diagnostics bundle', () => {
  behaviour(
    {
      id: 'diagnostics.command-bytes-only-with-serial-window',
      covers: 'src/diagnostics/exportBundle.ts#buildDiagnosticsBundle',
      given: 'log entries that carry the bytes a command sent, in this session and the one before it',
      expect: {
        'left-out-by-default': "without 'Include the raw serial window' no entry in the bundle carries the bytes",
        'size-kept': 'the number of bytes stays on each entry',
        'kept-when-asked': "with 'Include the raw serial window' the entries keep their bytes",
      },
      why: {
        'left-out-by-default': 'command bytes can spell out text the operator typed, such as a machine name',
      },
    },
    async () => {
      const plain = await buildDiagnosticsBundle({ includeSerialTail: false });
      expect(payloads(plain.log.entries)).toEqual([]);
      expect(payloads(plain.previousSession?.entries ?? [])).toEqual([]);
      expect(plain.log.entries.find((e) => e.tag === 'tx-failed')?.data?.bytes).toBe(2);

      const raw = await buildDiagnosticsBundle({ includeSerialTail: true });
      expect(payloads(raw.log.entries)).toHaveLength(1);
      expect(payloads(raw.previousSession?.entries ?? [])).toHaveLength(1);
    },
  );
});
