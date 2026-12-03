import { describe, expect, beforeEach } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  describePort,
  forgetFlashPort,
  readFlashPortPref,
  rememberFlashPort,
  resolveFlashPort,
  validateFirmwareFile,
  FIRMWARE_HEAD_BYTES,
  MAX_IMAGE_BYTES,
} from './portPref';

/** Minimal stand-in — resolution only ever consults getInfo(). */
const fakePort = (usbVendorId?: number, usbProductId?: number) =>
  ({ getInfo: () => ({ usbVendorId, usbProductId }) }) as unknown as SerialPort;

const FTDI = [0x0403, 0x6015] as const;
/** The first bytes of a P2 image: an instruction (here a jump), with no signature. */
const CODE = Uint8Array.of(0x5c, 0x00, 0x90, 0xfd, 0x00, 0x00, 0x00, 0x00);
const CP210X = [0x10c4, 0xea60] as const;

describe('describePort', () => {
  behaviour(
    {
      id: 'flash.port-label-shows-usb-ids',
      covers: 'src/firmware/portPref.ts#describePort',
      given: 'a serial port whose adapter reports USB vendor 0403 and product 6015',
      expect: { 'usb-ids-shown': 'the port is labelled USB 0403:6015' },
    },
    () => {
      expect(describePort(fakePort(...FTDI))).toBe('USB 0403:6015');
    },
  );

  behaviour(
    {
      id: 'flash.port-label-without-usb-ids',
      covers: 'src/firmware/portPref.ts#describePort',
      given: 'a serial port whose adapter reports no USB identifiers, listed as the third device',
      expect: { 'device-number-shown': 'the port is labelled Serial device 3' },
    },
    () => {
      expect(describePort(fakePort(), 2)).toBe('Serial device 3');
    },
  );
});

describe('resolveFlashPort', () => {
  behaviour(
    {
      id: 'flash.port-none-when-ungranted',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'no serial ports have been granted',
      expect: {
        'no-port-offered': 'no port is offered for the load, and the operator is not asked to choose',
      },
    },
    () => {
      expect(resolveFlashPort([], null)).toEqual({ kind: 'none' });
    },
  );

  behaviour(
    {
      id: 'flash.port-only-granted-is-used',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'exactly one granted serial port and no remembered choice',
      expect: { 'only-port-used': 'that port is used for the load, with no prompt to choose' },
    },
    () => {
      const port = fakePort(...FTDI);
      expect(resolveFlashPort([port], null)).toMatchObject({
        kind: 'resolved',
        port,
        reason: 'only-port',
      });
    },
  );

  behaviour(
    {
      id: 'flash.port-two-without-preference-asks',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two granted serial ports and no remembered choice',
      expect: { 'operator-asked': 'the operator is asked to pick which port to program' },
      why: {
        'operator-asked': 'programming is destructive; choosing silently would load the wrong device',
      },
    },
    () => {
      const ports = [fakePort(...FTDI), fakePort(...CP210X)];
      expect(resolveFlashPort(ports, null)).toEqual({ kind: 'ambiguous', ports });
    },
  );

  behaviour(
    {
      id: 'flash.port-remembered-ids-selected',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two granted serial ports, and a remembered choice matching one adapter\'s USB identifiers',
      expect: {
        'remembered-adapter-used': 'that adapter is used for the load, whichever slot it now sits in',
      },
    },
    () => {
      const ftdi = fakePort(...FTDI);
      const cp = fakePort(...CP210X);
      const got = resolveFlashPort([cp, ftdi], {
        vendorId: FTDI[0],
        productId: FTDI[1],
        index: 0,
      });
      expect(got).toMatchObject({ kind: 'resolved', port: ftdi, index: 1, reason: 'remembered' });
    },
  );

  behaviour(
    {
      id: 'flash.port-identical-adapters-use-slot',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two identical adapters, with the remembered choice pointing at the second one',
      expect: {
        'remembered-slot-used': 'the second adapter is used for the load, with no prompt to choose',
      },
    },
    () => {
      const a = fakePort(...FTDI);
      const b = fakePort(...FTDI);
      const got = resolveFlashPort([a, b], { vendorId: FTDI[0], productId: FTDI[1], index: 1 });
      expect(got).toMatchObject({ kind: 'resolved', port: b, index: 1 });
    },
  );

  behaviour(
    {
      id: 'flash.port-missing-slot-asks',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two identical adapters, with the remembered choice pointing at a slot that is not present',
      expect: { 'operator-asked': 'the operator is asked to pick which adapter to program' },
    },
    () => {
      const a = fakePort(...FTDI);
      const b = fakePort(...FTDI);
      // Remembered slot 5, but only two ports are present.
      const got = resolveFlashPort([a, b], { vendorId: FTDI[0], productId: FTDI[1], index: 5 });
      expect(got.kind).toBe('ambiguous');
    },
  );

  behaviour(
    {
      id: 'flash.port-remembered-absent-asks',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two granted serial ports, neither matching the remembered adapter\'s USB identifiers',
      expect: { 'operator-asked': 'the operator is asked to pick which port to program' },
    },
    () => {
      const got = resolveFlashPort([fakePort(...CP210X), fakePort(0x1a86, 0x7523)], {
        vendorId: FTDI[0],
        productId: FTDI[1],
        index: 0,
      });
      expect(got.kind).toBe('ambiguous');
    },
  );

  behaviour(
    {
      id: 'flash.port-preference-without-ids-asks',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two granted serial ports and a remembered choice that has a slot but no USB identifiers',
      expect: { 'operator-asked': 'the operator is asked to pick which port to program' },
      why: { 'operator-asked': 'a slot index alone is not a stable identity for a serial port' },
    },
    () => {
      const ports = [fakePort(...FTDI), fakePort(...CP210X)];
      expect(resolveFlashPort(ports, { index: 0 }).kind).toBe('ambiguous');
    },
  );

  behaviour(
    {
      id: 'flash.port-control-port-skipped',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'two granted serial ports, one of them the control port the app is connected through',
      expect: {
        'other-port-used': 'the other port is the one to program, as the only candidate',
        'control-only-named': 'with the control port granted alone, the operator is told it cannot program the board',
      },
      why: { 'other-port-used': 'the machine is programmed through J1, never through the control port' },
    },
    () => {
      const control = fakePort(...FTDI);
      const programming = fakePort(...FTDI);
      expect(resolveFlashPort([control, programming], null, control)).toMatchObject({
        kind: 'resolved',
        port: programming,
        index: 1,
        reason: 'only-port',
      });
      expect(resolveFlashPort([control], null, control)).toEqual({ kind: 'control-only' });
    },
  );

  behaviour(
    {
      id: 'flash.port-held-programming-port-not-passed-over',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given:
        'two granted serial ports, the app connected through one of them to firmware that speaks its protocol on the programming port (0.14 or earlier)',
      expect: {
        'no-port-offered': 'no port is offered: the one to program is the one the app holds',
      },
      why: {
        'no-port-offered':
          'the other port is the control adapter, which has no reset line to the board; the operator disconnects and flashes the held port',
      },
    },
    () => {
      const programming = fakePort(...FTDI);
      const control = fakePort(0x0403, 0x6001);
      expect(resolveFlashPort([control, programming], null, programming, null, true)).toEqual({ kind: 'held-programming' });
    },
  );
});

describe('flash port preference storage', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage;
  });

  behaviour(
    {
      id: 'flash.port-choice-round-trips',
      covers: 'src/firmware/portPref.ts#rememberFlashPort',
      given: 'a serial port remembered at slot 3',
      expect: {
        'ids-and-slot-returned':
          'reading the remembered choice returns that adapter\'s USB vendor and product identifiers and slot 3',
      },
    },
    () => {
      rememberFlashPort(fakePort(...FTDI), 3);
      expect(readFlashPortPref()).toEqual({ vendorId: 0x0403, productId: 0x6015, index: 3 });
    },
  );

  behaviour(
    {
      id: 'flash.port-choice-forgotten',
      covers: 'src/firmware/portPref.ts#forgetFlashPort',
      given: 'a remembered serial-port choice that the operator then forgets',
      expect: { 'nothing-remembered': 'reading the remembered choice afterwards returns nothing' },
    },
    () => {
      rememberFlashPort(fakePort(...FTDI), 0);
      forgetFlashPort();
      expect(readFlashPortPref()).toBeNull();
    },
  );

  behaviour(
    {
      id: 'flash.port-unreadable-choice-is-empty',
      covers: 'src/firmware/portPref.ts#readFlashPortPref',
      given: 'stored serial-port preference data that is not valid JSON',
      expect: { 'no-remembered-choice': 'reading it back gives no remembered choice' },
      why: {
        'no-remembered-choice': 'a corrupt preference must still let the operator pick a serial port',
      },
    },
    () => {
      localStorage.setItem('mad.flashPort', '{not json');
      expect(readFlashPortPref()).toBeNull();
    },
  );
});

describe('validateFirmwareFile', () => {
  behaviour(
    {
      id: 'flash.file-plausible-size-accepted',
      covers: 'src/firmware/portPref.ts#validateFirmwareFile',
      given: 'a 300,000-byte firmware file',
      expect: { 'file-accepted': 'the file is accepted for loading' },
    },
    () => {
      expect(validateFirmwareFile(300_000, CODE)).toBeNull();
    },
  );

  behaviour(
    {
      id: 'flash.file-empty-refused',
      covers: 'src/firmware/portPref.ts#validateFirmwareFile',
      given: 'an empty firmware file chosen by the operator',
      expect: { 'refused-as-empty': 'the file is refused as empty before the chip is reset' },
    },
    () => {
      expect(validateFirmwareFile(0, new Uint8Array(0))).toMatch(/empty/i);
    },
  );

  behaviour(
    {
      id: 'flash.file-larger-than-chip-memory-refused',
      covers: 'src/firmware/portPref.ts#validateFirmwareFile',
      given: 'a firmware file one byte over the Propeller 2\'s 512 KiB of hub RAM, and one of exactly 512 KiB',
      expect: {
        'over-limit-refused': 'the oversized file is refused for exceeding hub RAM',
        'exact-limit-accepted': 'the exactly-sized file is accepted',
      },
      why: {
        'over-limit-refused': 'the Propeller 2 has 512 KiB of hub memory; a larger file cannot be loaded',
      },
    },
    () => {
      expect(validateFirmwareFile(MAX_IMAGE_BYTES + 1, CODE)).toMatch(/hub RAM/i);
      expect(validateFirmwareFile(MAX_IMAGE_BYTES, CODE)).toBeNull();
    },
  );

  behaviour(
    {
      id: 'flash.file-recognisably-not-firmware-refused',
      covers: 'src/firmware/portPref.ts#validateFirmwareFile',
      given:
        'a picked file of plausible size that opens with the signature of a PNG, JPEG or GIF image, a ZIP or gzip archive, a PDF or an ELF executable',
      expect: {
        'refused-naming-kind': 'each is refused, saying what kind of file it is and which file to choose instead',
      },
      why: {
        'refused-naming-kind':
          'a firmware image has no signature of its own, so only a file that announces itself as something else can be told apart',
      },
    },
    () => {
      const heads: [string, number[]][] = [
        ['PNG image', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
        ['JPEG image', [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]],
        ['GIF image', [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0]],
        ['ZIP archive', [0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]],
        ['gzip archive', [0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0]],
        ['PDF document', [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]],
        ['ELF executable', [0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0]],
      ];
      for (const [kind, head] of heads) {
        expect(head).toHaveLength(FIRMWARE_HEAD_BYTES);
        const refusal = validateFirmwareFile(20_000, Uint8Array.from(head));
        expect(refusal).toContain(kind);
        expect(refusal).toContain('not a firmware image');
      }
    },
  );

  behaviour(
    {
      id: 'flash.file-without-signature-accepted',
      covers: 'src/firmware/portPref.ts#validateFirmwareFile',
      given: 'a 64-byte build file opening with code, and a one-byte file holding only the first byte of a PNG signature',
      expect: { 'accepted': 'both are accepted for loading' },
    },
    () => {
      expect(validateFirmwareFile(64, CODE)).toBeNull();
      expect(validateFirmwareFile(1, Uint8Array.of(0x89))).toBeNull();
    },
  );

  behaviour(
    {
      id: 'flash.port-control-adapter-not-proposed',
      covers: 'src/firmware/portPref.ts#resolveFlashPort',
      given: 'the app not connected, and the only granted serial port the one the machine last answered on as its control port',
      expect: {
        'not-proposed': 'that port is not proposed for the load; the operator is asked for the programming port instead',
      },
      why: { 'not-proposed': 'the control port has no reset line to the board, so a load through it cannot start' },
    },
    () => {
      const control = fakePort(0x0403, 0x6001);
      expect(resolveFlashPort([control], null, null, { vendorId: 0x0403, productId: 0x6001 })).toEqual({
        kind: 'control-only',
      });
      const programming = fakePort(...FTDI);
      expect(
        resolveFlashPort([control, programming], null, null, { vendorId: 0x0403, productId: 0x6001 }),
      ).toMatchObject({ kind: 'resolved', port: programming, reason: 'only-port' });
    },
  );
});
