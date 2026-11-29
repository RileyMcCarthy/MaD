/**
 * Raw serial byte tail (worker side).
 *
 * The single highest-value artifact for protocol debugging is what was actually
 * on the wire: framing, CRC, baud and partial-frame bugs are all invisible in a
 * decoded event log but obvious in the bytes. This keeps a fixed-size circular
 * window of the most recent RX + TX traffic, plus per-chunk metadata so chunk
 * boundaries and inter-chunk timing survive instead of collapsing into a flat
 * byte soup (a frame split across two reads looks very different from one that
 * arrived whole, and that difference is usually the bug).
 *
 * `push()` sits directly in the ~100 Hz read path, so it is one `set()` memcpy
 * plus a handful of typed-array stores: no allocation, no GC pressure, and a
 * hard memory ceiling that never moves. At export time the worker hands over
 * `window()`, one copy of the resident bytes and per-chunk numbers; the
 * expensive work (base64, an object per chunk) is `snapshotInSlices` on the
 * main thread, so the read loop beside the ring never waits on it.
 *
 * Residency is tracked with ABSOLUTE byte offsets rather than ring indices.
 * That is what lets `snapshot()` tell "this chunk's bytes are still here" from
 * "these bytes were overwritten three wraps ago", and lets a chunk that was
 * only partially overwritten be reported clipped rather than silently corrupt.
 */

import { nowMs } from './log';

export type ByteDir = 'rx' | 'tx';

export interface ByteChunk {
  /** Wall-clock ms (same time base as LogEntry.t), so chunks interleave with the log. */
  at: number;
  dir: ByteDir;
  /** Bytes still resident for this chunk (≤ the length originally pushed). */
  len: number;
  /** Payload, base64 — 4/3 expansion vs hex's 2×, which matters before gzip. */
  b64: string;
  /** Present when the front of the chunk was overwritten: bytes lost. */
  clipped?: number;
}

/**
 * The resident window as copied out of the ring: the bytes of every resident
 * chunk back to back, oldest first, and one entry per chunk in each array.
 * Typed arrays only, so taking it is a few memcpys and it crosses to the main
 * thread as a structured clone of a few buffers.
 */
export interface RawByteWindow {
  bytes: Uint8Array;
  at: Float64Array;
  /** 0 received, 1 sent. */
  dir: Uint8Array;
  len: Int32Array;
  /** Bytes lost off the front of each chunk (0 when it is whole). */
  clipped: Int32Array;
  droppedChunks: number;
  totalRxBytes: number;
  totalTxBytes: number;
  capacityBytes: number;
}

export interface ByteRingSnapshot {
  /** Oldest → newest, resident chunks only. */
  chunks: ByteChunk[];
  /** Chunks pushed but no longer representable (metadata or bytes evicted). */
  droppedChunks: number;
  /** Lifetime totals, unaffected by eviction. */
  totalRxBytes: number;
  totalTxBytes: number;
  capacityBytes: number;
}

/*
 * Sized for about five minutes of a streaming session, because a report is
 * usually filed minutes after the failure it is about. Measured on a bench
 * session streaming samples at ~60 Hz: ~1.7 KB/s of traffic in ~130 chunks/s,
 * so five minutes is ~510 KB and ~39 k chunks. Both limits carry headroom, and
 * whichever fills first sets the window. ~2 MiB of fixed worker heap; the
 * exported window is a few MB of JSON.
 */
/** 1 MiB ≈ six minutes of streaming at the measured rate. */
export const BYTE_RING_CAPACITY = 1024 * 1024;
/** Chunk-metadata slots: ≈ six minutes of read/write boundaries at ~130 chunks/s. */
export const CHUNK_META_CAPACITY = 48 * 1024;

const DIR_RX = 0;
const DIR_TX = 1;

/** Base64 conversion is done in slices — `apply` on a 64 K array can blow the
 *  argument-count limit on some engines. */
const B64_SLICE = 0x8000;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_SLICE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + B64_SLICE));
  }
  return btoa(binary);
}

/** Space-separated lowercase hex, the same shape `tailHex` prints. */
export function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
    if (i + 1 < bytes.length) out += ' ';
  }
  return out;
}

/**
 * Log data for a command the device refused or never answered: its length and
 * its bytes. Logged with the failure itself, so the evidence survives however
 * long after it the report is filed, which the ring above cannot promise.
 */
export function failedPayload(bytes: Uint8Array): { bytes: number; payloadHex: string } {
  return { bytes: bytes.length, payloadHex: hexOf(bytes) };
}

export class ByteRing {
  private readonly buf: Uint8Array;

  /** Next write index into `buf`. */
  private head = 0;

  /** Total bytes ever written. Absolute offsets are relative to this. */
  private written = 0;

  // Chunk metadata as parallel typed arrays: a struct-of-arrays layout keeps
  // `push` allocation-free (an object per chunk at 100 Hz would not be).
  /** Absolute offset of each chunk's first byte. Float64 holds ints to 2^53. */
  private readonly metaAbs: Float64Array;

  private readonly metaLen: Int32Array;

  private readonly metaAt: Float64Array;

  private readonly metaDir: Uint8Array;

  private metaHead = 0;

  private metaCount = 0;

  private chunksPushed = 0;

  private rxBytes = 0;

  private txBytes = 0;

  constructor(
    readonly capacity: number = BYTE_RING_CAPACITY,
    readonly metaCapacity: number = CHUNK_META_CAPACITY,
  ) {
    this.buf = new Uint8Array(capacity);
    this.metaAbs = new Float64Array(metaCapacity);
    this.metaLen = new Int32Array(metaCapacity);
    this.metaAt = new Float64Array(metaCapacity);
    this.metaDir = new Uint8Array(metaCapacity);
  }

  /**
   * Record a chunk of traffic. Hot path — keep it boring.
   *
   * The non-wrapping case (overwhelmingly the common one) is a single
   * `Uint8Array.set`. Wrapping costs two `set`s and the two `subarray` views
   * they need; that happens once per full lap of the ring, not per chunk.
   */
  push(dir: ByteDir, bytes: Uint8Array): void {
    const n = bytes.length;
    if (n === 0) return;

    this.chunksPushed += 1;
    if (dir === 'rx') this.rxBytes += n;
    else this.txBytes += n;

    // A chunk bigger than the whole ring can only be represented by its tail.
    const src = n > this.capacity ? bytes.subarray(n - this.capacity) : bytes;
    const len = src.length;
    const start = this.head;
    const firstRun = this.capacity - start;

    if (len <= firstRun) {
      this.buf.set(src, start);
    } else {
      this.buf.set(src.subarray(0, firstRun), start);
      this.buf.set(src.subarray(firstRun), 0);
    }

    const i = this.metaHead;
    this.metaAbs[i] = this.written;
    this.metaLen[i] = len;
    this.metaAt[i] = nowMs();
    this.metaDir[i] = dir === 'rx' ? DIR_RX : DIR_TX;
    this.metaHead = (i + 1) % this.metaCapacity;
    if (this.metaCount < this.metaCapacity) this.metaCount += 1;

    this.head = (start + len) % this.capacity;
    this.written += len;
  }

  /** The resident window, oldest → newest, as raw bytes and numbers (see RawByteWindow). */
  window(): RawByteWindow {
    // Bytes below this absolute offset have been overwritten by later writes.
    const oldestResident = Math.max(0, this.written - this.capacity);
    const first = (this.metaHead - this.metaCount + this.metaCapacity) % this.metaCapacity;
    const slot = (k: number) => (first + k) % this.metaCapacity;
    // Chunks fully overwritten are the oldest ones: skip past them.
    let skip = 0;
    while (skip < this.metaCount && this.metaAbs[slot(skip)] + this.metaLen[slot(skip)] <= oldestResident) skip += 1;
    const count = this.metaCount - skip;
    const fromAbs = count > 0 ? Math.max(this.metaAbs[slot(skip)], oldestResident) : this.written;

    const raw: RawByteWindow = {
      bytes: this.read(fromAbs, this.written - fromAbs).slice(),
      at: new Float64Array(count),
      dir: new Uint8Array(count),
      len: new Int32Array(count),
      clipped: new Int32Array(count),
      droppedChunks: this.chunksPushed - count,
      totalRxBytes: this.rxBytes,
      totalTxBytes: this.txBytes,
      capacityBytes: this.capacity,
    };
    for (let k = 0; k < count; k++) {
      const i = slot(skip + k);
      const abs = this.metaAbs[i];
      const from = Math.max(abs, oldestResident);
      raw.at[k] = this.metaAt[i];
      raw.dir[k] = this.metaDir[i];
      raw.len[k] = abs + this.metaLen[i] - from;
      raw.clipped[k] = from - abs;
    }
    return raw;
  }

  /** The resident window in report form, at once. Allocates freely: for tests and small rings. */
  snapshot(): ByteRingSnapshot {
    return snapshotOf(this.window());
  }

  /** Copy `len` bytes starting at absolute offset `from`, un-wrapping as needed. */
  private read(from: number, len: number): Uint8Array {
    const start = from % this.capacity;
    const firstRun = this.capacity - start;
    if (len <= firstRun) return this.buf.subarray(start, start + len);
    const out = new Uint8Array(len);
    out.set(this.buf.subarray(start, this.capacity), 0);
    out.set(this.buf.subarray(0, len - firstRun), firstRun);
    return out;
  }

  /**
   * Hex of the most recent `n` resident bytes, oldest → newest.
   *
   * For attaching to a decode failure: when the protocol core rejects a frame,
   * the bytes that caused it are the whole story, and by export time they may
   * be long gone. Small and bounded, so it is safe to inline in a log entry —
   * unlike `snapshot()`, which materialises the entire window.
   */
  tailHex(n = 64): string {
    const len = Math.min(n, this.written, this.capacity);
    if (len <= 0) return '';
    return hexOf(this.read(this.written - len, len));
  }

  /** Cheap counters for the bundle header — no allocation of payload data. */
  stats(): {
    chunksPushed: number;
    chunksResident: number;
    rxBytes: number;
    txBytes: number;
    bytesResident: number;
  } {
    return {
      chunksPushed: this.chunksPushed,
      chunksResident: this.metaCount,
      rxBytes: this.rxBytes,
      txBytes: this.txBytes,
      bytesResident: Math.min(this.written, this.capacity),
    };
  }

  /**
   * Total heap held by this ring. Fixed at construction and asserted in tests —
   * the whole point of the preallocated design is that it cannot creep.
   */
  footprintBytes(): number {
    return (
      this.buf.byteLength +
      this.metaAbs.byteLength +
      this.metaLen.byteLength +
      this.metaAt.byteLength +
      this.metaDir.byteLength
    );
  }

  reset(): void {
    this.head = 0;
    this.written = 0;
    this.metaHead = 0;
    this.metaCount = 0;
    this.chunksPushed = 0;
    this.rxBytes = 0;
    this.txBytes = 0;
    // The backing arrays are intentionally NOT reallocated or zeroed: stale
    // bytes are unreachable (nothing references them) and zeroing 1 MiB is
    // pointless work.
  }
}

function chunkAt(raw: RawByteWindow, k: number, offset: number): ByteChunk {
  const chunk: ByteChunk = {
    at: raw.at[k],
    dir: raw.dir[k] === DIR_RX ? 'rx' : 'tx',
    len: raw.len[k],
    b64: toBase64(raw.bytes.subarray(offset, offset + raw.len[k])),
  };
  if (raw.clipped[k] > 0) chunk.clipped = raw.clipped[k];
  return chunk;
}

function emptySnapshot(raw: RawByteWindow): ByteRingSnapshot {
  return {
    chunks: [],
    droppedChunks: raw.droppedChunks,
    totalRxBytes: raw.totalRxBytes,
    totalTxBytes: raw.totalTxBytes,
    capacityBytes: raw.capacityBytes,
  };
}

/** A raw window in report form, all at once. */
export function snapshotOf(raw: RawByteWindow): ByteRingSnapshot {
  const out = emptySnapshot(raw);
  let offset = 0;
  for (let k = 0; k < raw.len.length; k++) {
    out.chunks.push(chunkAt(raw, k, offset));
    offset += raw.len[k];
  }
  return out;
}

/** Yield to the event loop, so samples and clicks are handled between slices. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * A raw window in report form, `sliceChunks` chunks at a time with `yieldNow`
 * between slices: a full window is tens of thousands of chunks, and turning
 * them to text in one go would hold up the thread that does it.
 */
export async function snapshotInSlices(
  raw: RawByteWindow,
  sliceChunks = 2000,
  yieldNow: () => Promise<void> = nextTask,
): Promise<ByteRingSnapshot> {
  const out = emptySnapshot(raw);
  let offset = 0;
  for (let k = 0; k < raw.len.length; k++) {
    if (k > 0 && k % sliceChunks === 0) await yieldNow();
    out.chunks.push(chunkAt(raw, k, offset));
    offset += raw.len[k];
  }
  return out;
}

/**
 * The worker's ring. Hook points are two lines in DeviceSession.worker.ts:
 * `byteRing.push('rx', value)` beside the `bytesIn` counter and
 * `byteRing.push('tx', out)` beside `bytesOut`.
 */
export const byteRing = new ByteRing();
