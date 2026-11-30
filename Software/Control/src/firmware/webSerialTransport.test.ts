import { describe, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import { WebSerialTransport, LOADER_BAUD_RATE } from './webSerialTransport';

/**
 * A SerialPort whose reply arrives only after `latencyMs`, so a read issued
 * before the data exists must still deliver it.
 */
function slowPort(reply: string, latencyMs: number) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const written: number[] = [];
  const port = {
    async open() {},
    readable: new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(...chunk);
        setTimeout(() => {
          controller?.enqueue(Uint8Array.from(reply, (c) => c.charCodeAt(0)));
        }, latencyMs);
      },
    }),
    async setSignals() {},
    async close() {},
  } as unknown as SerialPort;
  return { port, written };
}

describe('WebSerialTransport reads', () => {
  behaviour(
    {
      id: 'flash.read-after-timeout-still-delivers',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.read',
      given: 'a boot ROM reply that arrives after the first read has already timed out',
      expect: {
        'timed-out-read-empty': 'the read that gave up comes back with no bytes',
        'reply-delivered': 'the next read returns the reply in full',
      },
      why: {
        'reply-delivered':
          'the boot ROM\'s version reply is often slower than the first read\'s budget; those bytes must be readable',
      },
    },
    async () => {
      // The regression this guards: racing reader.read() against a timer and
      // abandoning the read leaves it pending on the stream, so the next chunk
      // resolves the orphan and is dropped. On hardware that ate the boot ROM's
      // Prop_Ver reply, because flushInput() always times out first.
      const { port } = slowPort('\r\nProp_Ver G', 60);
      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);

      await t.write(Uint8Array.from('probe', (c) => c.charCodeAt(0)));

      // First read gives up before the reply lands.
      const early = await t.read(20, 10);
      expect(early.byteLength).toBe(0);

      // A later read must still see it.
      const later = await t.read(20, 500);
      expect(new TextDecoder('latin1').decode(later)).toBe('\r\nProp_Ver G');
    },
  );

  behaviour(
    {
      id: 'flash.flush-then-read-still-delivers',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.flushInput',
      given: 'draining leftover input times out, then a probe is written and the boot ROM replies',
      expect: {
        'reply-delivered': 'the reply is delivered in full to the read that follows',
      },
      why: {
        'reply-delivered':
          'draining leftover input uses a short budget and often times out; the reply to the write that follows must be readable',
      },
    },
    async () => {
      // flushInput() drains with a 5 ms budget and normally times out; that must
      // not consume the response to the write that follows it.
      const { port } = slowPort('\r\nProp_Ver G', 40);
      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);

      await t.flushInput();
      await t.write(Uint8Array.from('probe', (c) => c.charCodeAt(0)));
      const reply = await t.read(20, 500);

      expect(new TextDecoder('latin1').decode(reply)).toBe('\r\nProp_Ver G');
    },
  );

  behaviour(
    {
      id: 'flash.read-returns-what-arrived',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.read',
      given: 'a two-byte reply when twenty bytes were requested',
      expect: {
        'returns-what-arrived': 'the read returns the two bytes that arrived without waiting for the rest',
      },
    },
    async () => {
      const { port } = slowPort('ab', 5);
      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);
      await t.write(Uint8Array.from([0x21]));
      const got = await t.read(20, 200); // asks for 20, only 2 will ever arrive
      expect(new TextDecoder('latin1').decode(got)).toBe('ab');
    },
  );

  behaviour(
    {
      id: 'flash.read-hands-remainder-to-next-call',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.read',
      given: 'a six-byte reply read first as two bytes then as four',
      expect: {
        'first-read-takes-what-it-asked-for': 'the first read returns only the two bytes it asked for',
        'remainder-kept': 'the second read returns the four bytes the first one left behind',
      },
    },
    async () => {
      const { port } = slowPort('abcdef', 5);
      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);
      await t.write(Uint8Array.from([0x21]));
      expect(new TextDecoder('latin1').decode(await t.read(2, 200))).toBe('ab');
      expect(new TextDecoder('latin1').decode(await t.read(4, 200))).toBe('cdef');
    },
  );

  behaviour(
    {
      id: 'flash.dtr-forwarded-to-serial-port',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.setDtr',
      given: 'the loader asserting then releasing the serial-port reset line',
      expect: {
        'dtr-raised-then-lowered': 'the serial port sees DTR raised, then lowered',
      },
    },
    async () => {
      const seen: boolean[] = [];
      const port = {
        async open() {},
        readable: new ReadableStream<Uint8Array>({ start() {} }),
        writable: new WritableStream<Uint8Array>({ write() {} }),
        async setSignals({ dataTerminalReady }: { dataTerminalReady?: boolean }) {
          seen.push(!!dataTerminalReady);
        },
        async close() {},
      } as unknown as SerialPort;

      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);
      await t.setDtr(true);
      await t.setDtr(false);
      expect(seen).toEqual([true, false]);
    },
  );
});

describe('WebSerialTransport when the link closes', () => {
  behaviour(
    {
      id: 'flash.write-fails-once-the-port-closes',
      covers: 'src/firmware/webSerialTransport.ts#WebSerialTransport.write',
      given: "a port whose input ends part-way through a load (the link to the board went away) while its output still takes bytes",
      expect: {
        'write-fails': 'the next write fails, saying the link to the board closed',
      },
      why: {
        'write-fails': 'an upload that keeps writing into a closed link ends as a load that cannot be confirmed, naming no step',
      },
    },
    async () => {
      let input: ReadableStreamDefaultController<Uint8Array> | undefined;
      const port = {
        async open() {},
        readable: new ReadableStream<Uint8Array>({
          start(c) {
            input = c;
          },
        }),
        writable: new WritableStream<Uint8Array>({ write() {} }),
        async setSignals() {},
        async close() {},
      } as unknown as SerialPort;
      const t = await WebSerialTransport.open(port, LOADER_BAUD_RATE);
      await t.flushInput();
      await t.write(Uint8Array.of(1, 2, 3));

      input?.close();
      await new Promise((resolve) => setTimeout(resolve, 0));

      await expect(t.write(Uint8Array.of(4, 5, 6))).rejects.toThrow(/closed/);
    },
  );
});
