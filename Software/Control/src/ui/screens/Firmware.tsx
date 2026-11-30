import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@/store/useStore';
import { deviceClient } from '@/device/session';
import { estimateSeconds, flashWriteMs } from '@/firmware/image';
import { LOADER_BAUD_RATE } from '@/firmware/webSerialTransport';
import { programPort, type ProgramProgress, type ProgramResult } from '@/firmware/program';
import { closeFlashPort } from '@/firmware/closeFlashPort';
import { flashWithSession } from '@/firmware/flashWithSession';
import { judgeFlash, type AfterFlash } from '@/firmware/flashCheck';
import { PROGRAMMING_PORT_HINT } from '@/device/controlPort';
import { logger } from '@/diagnostics/log';
import {
  FIRMWARE_HEAD_BYTES,
  describePort,
  rememberFlashPort,
  resolveFlashPort,
  validateFirmwareFile,
} from '@/firmware/portPref';
import {
  fetchFirmwareManifest,
  fetchReleaseImage,
  recommendedRelease,
  type FirmwareManifestEntry,
} from '@/firmware/release';
import { hostingRoot } from '@/hosting';
import { PROTOCOL_VERSION } from '@/protocol/generated/protoemb';
import type { FirmwareCompat } from '@/domain';

type Status =
  | { kind: 'idle' }
  | { kind: 'downloading'; name: string }
  | { kind: 'running'; progress: ProgramProgress }
  /** Written; waiting for the board to say which firmware it now runs. */
  | { kind: 'checking' }
  | { kind: 'done'; message: string }
  | { kind: 'error'; message: string };

/**
 * The default image: the recommended firmware, the newest release that speaks
 * this app's protocol, served from this origin.
 */
type Release =
  | { kind: 'loading' }
  | { kind: 'ready'; manifest: FirmwareManifestEntry }
  | { kind: 'unavailable'; message: string };

/** Why nothing may be flashed while a test runs. */
const FLASH_DURING_TEST =
  'A test is running. Flashing restarts the machine and would end it: wait for the test to finish, or stop it first.';

/** The machine reports a test running on the connection the app holds. */
const selectTestRunning = (s: ReturnType<typeof useStore.getState>): boolean =>
  s.connection === 'connected' && Boolean(s.machineState?.testRunning);

/**
 * What the board says once the reconnect after a flash has settled: the
 * firmware version its connection reported, or that the port did not reopen.
 */
function boardAfterReconnect(): Promise<AfterFlash> {
  const settled = (s: ReturnType<typeof useStore.getState>): AfterFlash | null => {
    if (s.connection === 'connecting') return null;
    if (s.connection === 'disconnected') return { kind: 'no-connection' };
    if (s.firmwareCompat?.kind === 'checking') return null;
    return { kind: 'reconnected', version: s.firmwareVersion };
  };
  return new Promise((resolve) => {
    const now = settled(useStore.getState());
    if (now) {
      resolve(now);
      return;
    }
    const stop = useStore.subscribe((s) => {
      const after = settled(s);
      if (after) {
        stop();
        resolve(after);
      }
    });
  });
}

/** What the Protocol row says about the connected firmware. */
function protocolLabel(deviceProtocol: number | null, compat: FirmwareCompat | null): string {
  if (compat === null) return '—';
  if (compat.kind === 'checking') return 'checking…';
  if (compat.kind === 'unanswered') return 'no answer';
  return deviceProtocol === null ? 'not reported' : String(deviceProtocol);
}

export default function Firmware() {
  const fw = useStore((s) => s.firmwareVersion);
  const deviceProtocol = useStore((s) => s.deviceProtocol);
  const compat = useStore((s) => s.firmwareCompat);
  const connection = useStore((s) => s.connection);
  const responding = useStore((s) => s.responding);
  const connect = useStore((s) => s.connect);
  const disconnect = useStore((s) => s.disconnect);
  const testRunning = useStore(selectTestRunning);

  const [release, setRelease] = useState<Release>({ kind: 'loading' });
  // A local file, when chosen, replaces the release until it is cleared.
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [target, setTarget] = useState<{ port: SerialPort; label: string } | null>(null);
  const [needsChoice, setNeedsChoice] = useState(false);
  // The port the session is connected through has not shown itself to be the
  // control port, so it may be the programming port.
  const [heldProgramming, setHeldProgramming] = useState(false);
  // The only granted port is the control port, which cannot program the board.
  const [controlOnly, setControlOnly] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const fileInput = useRef<HTMLInputElement>(null);

  const connected = connection === 'connected';
  const busy = status.kind === 'running' || status.kind === 'downloading' || status.kind === 'checking';
  const manifest = release.kind === 'ready' ? release.manifest : null;
  // What "Write to flash" would program: the chosen file, else the release.
  const source = file
    ? { name: file.name, size: file.size }
    : manifest
      ? { name: `${manifest.assetName} (${manifest.tag})`, size: manifest.size }
      : null;

  useEffect(() => {
    let live = true;
    fetchFirmwareManifest(hostingRoot(import.meta.env.BASE_URL)).then(
      (m) => {
        if (!live) return;
        const recommended = recommendedRelease(m, PROTOCOL_VERSION);
        setRelease(
          recommended
            ? { kind: 'ready', manifest: recommended }
            : {
                kind: 'unavailable',
                message: `No firmware release speaks this app's protocol (${PROTOCOL_VERSION}) yet.`,
              },
        );
      },
      (err: unknown) =>
        live &&
        setRelease({ kind: 'unavailable', message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
  }, []);

  /** The latest pick; an earlier pick's check that finishes after it is dropped. */
  const pickSeq = useRef(0);
  /** Take a picked file once its size and first bytes are checked, with why it is refused, if it is. */
  const checkPicked = async (picked: File | null) => {
    const seq = (pickSeq.current += 1);
    const error = picked
      ? validateFirmwareFile(picked.size, new Uint8Array(await picked.slice(0, FIRMWARE_HEAD_BYTES).arrayBuffer()))
      : null;
    if (seq !== pickSeq.current) return;
    setFile(picked);
    setFileError(error);
    setStatus({ kind: 'idle' });
  };

  const clearFile = () => {
    pickSeq.current += 1;
    setFile(null);
    setFileError(null);
    if (fileInput.current) fileInput.current.value = '';
  };

  /**
   * Work out which port we'd program, so it can be shown before anything is
   * written. Never the control port the session holds, and never picked
   * arbitrarily — an ambiguous set asks the user instead.
   */
  const refreshTarget = useCallback(async () => {
    let ports: SerialPort[] = [];
    try {
      ports = await deviceClient.getPorts();
    } catch {
      ports = [];
    }
    const held = deviceClient.heldPort();
    // The held port is the control port only once its firmware has reported a
    // protocol there: two-port firmware does, on the control port alone. Until
    // then (still checking, no answer, or 0.14 and earlier, which speaks on the
    // programming port) it may be J1, and the other port the control adapter.
    const compatNow = useStore.getState().firmwareCompat;
    const heldIsControl =
      compatNow !== null &&
      (compatNow.kind === 'ok' ||
        compatNow.kind === 'appTooOld' ||
        compatNow.kind === 'belowMinFirmware' ||
        (compatNow.kind === 'firmwareTooOld' && compatNow.deviceProtocol !== null));
    const heldIsProgramming = !heldIsControl;
    const resolution = resolveFlashPort(ports, undefined, held, undefined, heldIsProgramming);
    setHeldProgramming(resolution.kind === 'held-programming');
    setControlOnly(resolution.kind === 'control-only');
    if (resolution.kind === 'resolved') {
      setTarget({ port: resolution.port, label: describePort(resolution.port, resolution.index) });
      setNeedsChoice(false);
    } else {
      setTarget(null);
      setNeedsChoice(resolution.kind === 'ambiguous');
    }
  }, []);

  useEffect(() => {
    void refreshTarget();
  }, [refreshTarget, connection, compat]);

  /** Explicit port pick — the browser chooser, then remember the choice. */
  const choosePort = async () => {
    try {
      const port = await deviceClient.requestPort();
      const ports = await deviceClient.getPorts();
      const index = Math.max(0, ports.indexOf(port));
      rememberFlashPort(port, index);
      setTarget({ port, label: describePort(port, index) });
      setNeedsChoice(false);
      setStatus({ kind: 'idle' });
    } catch {
      /* user dismissed the chooser */
    }
  };

  /**
   * Program the chosen source, or (`recommended`) the recommended release
   * whatever file is chosen: the one-click update.
   */
  const program = async (use: 'chosen' | 'recommended' = 'chosen') => {
    const local = use === 'chosen' ? file : null;
    const chosen = local
      ? { name: local.name, size: local.size }
      : manifest
        ? { name: `${manifest.assetName} (${manifest.tag})`, size: manifest.size }
        : null;
    if (!chosen || !target) return;
    // Name the port in the prompt: a wrong target is the expensive mistake, and
    // this is the last point at which the user can catch it.
    const ok = window.confirm(
      `Write "${chosen.name}" to the SPI flash of ${target.label}?\n\n` +
        'This replaces the firmware permanently. Do not disconnect until it finishes.',
    );
    if (!ok) return;
    if (use === 'recommended') clearFile();

    // Which port the main session holds, and the firmware it reported, read
    // before anything is awaited.
    const heldPort = deviceClient.heldPort();
    const before = useStore.getState().firmwareVersion;
    // Fetch (and check) the release before touching the board, so a failed
    // download leaves the live session and the flash as they were.
    let firmware: Uint8Array;
    try {
      if (local) {
        firmware = new Uint8Array(await local.arrayBuffer());
      } else if (manifest) {
        setStatus({ kind: 'downloading', name: manifest.assetName });
        firmware = await fetchReleaseImage(hostingRoot(import.meta.env.BASE_URL), manifest);
      } else {
        return;
      }
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      return;
    }
    // Checked at the last moment before the board is touched: a test can
    // start while the release downloads.
    if (selectTestRunning(useStore.getState())) {
      setStatus({ kind: 'error', message: FLASH_DURING_TEST });
      return;
    }

    setStatus({ kind: 'running', progress: { phase: 'resetting' } });
    let written: ProgramResult | undefined;
    // Stops the control session for the flash and reconnects it to the control port.
    await flashWithSession({
      heldPort,
      target: target.port,
      targetLabel: target.label,
      disconnect,
      program: (port) =>
        programPort(port, firmware, {
          // The P2 Edge boots from SPI flash, so that is the only thing the app
          // offers. RAM loading stays available to tools/hw-p2load.mts, where
          // running a build without committing it is a bring-up convenience.
          mode: 'flash',
          onProgress: (progress) => setStatus({ kind: 'running', progress }),
        }),
      closePort: closeFlashPort,
      connect: (port) => connect({ port }),
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: logger('flash'),
      onDone: (result) => {
        written = result;
        setStatus({ kind: 'checking' });
      },
      onError: (err) => setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) }),
    });
    if (!written) return;
    // The flash loader acknowledges nothing: whether the image took is
    // whatever firmware the board reports once it is back.
    const after: AfterFlash = heldPort === null ? { kind: 'not-asked' } : await boardAfterReconnect();
    const verdict = judgeFlash(firmware, written.imageBytes, before, after);
    setStatus({ kind: verdict.ok ? 'done' : 'error', message: verdict.message });
  };

  const pct =
    status.kind === 'running' && status.progress.total
      ? Math.floor(((status.progress.sent ?? 0) / status.progress.total) * 100)
      : null;

  // The handshake's answers stand once it has a verdict, even when no sample
  // arrives: firmware on another protocol sends samples this app cannot read,
  // and this is the screen its operator comes to for the update.
  const heard = connected && (responding || (compat !== null && compat.kind !== 'checking'));
  const installed = heard ? (fw ?? 'Unknown') : null;
  // The firmware cannot be driven by this app (the banner says why); this
  // app's firmware is the way out, so the install button leads. On firmware a
  // protocol ahead that is a step back to this app's protocol.
  const mismatched =
    compat?.kind === 'firmwareTooOld' || compat?.kind === 'appTooOld' || compat?.kind === 'unanswered';
  const installWanted = mismatched || compat?.kind === 'belowMinFirmware';
  const releaseDate = manifest?.publishedAt
    ? new Date(manifest.publishedAt).toLocaleDateString()
    : null;

  return (
    <div>
      <h1>Firmware</h1>

      <div className="panel">
        <table>
          <tbody>
            <tr>
              <td>Installed</td>
              <td data-testid="fw-version">{installed ?? <span className="muted">— connect to read</span>}</td>
              <td />
            </tr>
            <tr>
              <td>Protocol</td>
              <td data-testid="fw-protocol" className={mismatched ? 'error' : undefined}>
                {heard ? (
                  protocolLabel(deviceProtocol, compat)
                ) : (
                  <span className="muted">— connect to read</span>
                )}
                <span className="muted"> · this app speaks {PROTOCOL_VERSION}</span>
              </td>
              <td />
            </tr>
            <tr>
              <td>Recommended</td>
              <td data-testid="fw-latest">
                {release.kind === 'ready' ? (
                  <>
                    <a href={release.manifest.htmlUrl} target="_blank" rel="noreferrer">
                      {release.manifest.version}
                    </a>
                    {releaseDate && <span className="muted"> · {releaseDate}</span>}
                    <span className="muted"> · the newest release for protocol {release.manifest.protocolVersion}</span>
                  </>
                ) : (
                  <span className="muted">
                    {release.kind === 'loading' ? 'Checking…' : release.message}
                  </span>
                )}
              </td>
              <td />
            </tr>
            <tr>
              <td>Will flash</td>
              <td data-testid="firmware-source">
                {file ? (
                  <>
                    <strong>{file.name}</strong> <span className="muted">(local file)</span>
                  </>
                ) : manifest ? (
                  <>
                    <strong>{manifest.version}</strong> <span className="muted">(recommended release)</span>
                  </>
                ) : (
                  <span className="muted">
                    {release.kind === 'loading'
                      ? 'Checking for the recommended release…'
                      : 'No recommended release — choose a local file.'}
                  </span>
                )}
                {source && !fileError && (
                  <span className="muted"> · {source.size.toLocaleString()} bytes</span>
                )}
              </td>
              <td style={{ textAlign: 'right' }}>
                {manifest && (
                  <button
                    type="button"
                    className={installWanted ? 'primary' : undefined}
                    onClick={() => void program('recommended')}
                    disabled={busy || !target || testRunning}
                    data-testid="install-recommended"
                  >
                    Install recommended firmware ({manifest.version})
                  </button>
                )}{' '}
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  disabled={busy}
                  data-testid="choose-local-file"
                >
                  {file ? 'Choose another file' : 'Use a local file…'}
                </button>
                {/* No `accept` filter: PlatformIO's build is an extensionless
                    `program` file, which a .bin filter would hide. */}
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  disabled={busy}
                  data-testid="firmware-file"
                  onChange={(e) => {
                    const picked = e.target.files?.[0] ?? null;
                    void checkPicked(picked);
                  }}
                />
              </td>
            </tr>
            <tr>
              <td>Programming port</td>
              <td data-testid="flash-target" className={target ? undefined : 'error'}>
                {target
                  ? target.label
                  : needsChoice
                    ? 'Several serial devices — choose which one is the programming port (J1).'
                    : heldProgramming
                      ? 'MaD Control is connected through a port that has not shown itself to be the control port, so it may be the programming port: disconnect on the Connect page, then flash it.'
                      : controlOnly
                        ? 'The only serial device granted is the control port, which has no reset line to the board and cannot program it. Choose the programming port: the Prop Plug on J1 or the P2-EVAL USB.'
                        : 'No serial device yet — choose the programming port: the Prop Plug on J1 or the P2-EVAL USB.'}
              </td>
              <td style={{ textAlign: 'right' }}>
                <button onClick={() => void choosePort()} disabled={busy} data-testid="choose-flash-port">
                  {target ? 'Change' : 'Choose port'}
                </button>
              </td>
            </tr>
          </tbody>
        </table>

        {fileError && (
          <p className="error" data-testid="file-error">
            {fileError}
          </p>
        )}

        <button
          className="primary"
          onClick={() => void program('chosen')}
          disabled={!source || !!fileError || !target || busy || testRunning}
          data-testid="flash-firmware"
          style={{ marginTop: 12 }}
        >
          {busy ? 'Programming…' : 'Write to flash'}
        </button>
        {source && !busy && !fileError && (
          <span className="muted" style={{ marginLeft: 12 }}>
            about {(estimateSeconds(source.size, LOADER_BAUD_RATE) + flashWriteMs(source.size) / 1000).toFixed(0)}s
          </span>
        )}
        {testRunning && !busy && (
          <p className="error" data-testid="flash-blocked" style={{ marginTop: 12 }}>
            {FLASH_DURING_TEST}
          </p>
        )}

        {status.kind === 'downloading' && (
          <p data-testid="flash-status" style={{ marginTop: 12 }}>
            Downloading {status.name}…
          </p>
        )}
        {status.kind === 'running' && (
          <p data-testid="flash-status" style={{ marginTop: 12 }}>
            {status.progress.phase === 'uploading' && pct !== null
              ? `Uploading… ${pct}%`
              : status.progress.phase === 'resetting'
                ? 'Resetting the board…'
                : status.progress.phase === 'writing'
                  ? `Writing flash… about ${Math.ceil((status.progress.writeMs ?? 0) / 1000)}s. Do not disconnect or reset the board.`
                  : 'Finishing…'}
          </p>
        )}
        {status.kind === 'checking' && (
          <p data-testid="flash-status" style={{ marginTop: 12 }}>
            Checking which firmware the board now runs…
          </p>
        )}
        {status.kind === 'done' && (
          <p data-testid="flash-status" style={{ marginTop: 12 }}>
            {status.message}
          </p>
        )}
        {status.kind === 'error' && (
          <p className="error" data-testid="flash-status" style={{ marginTop: 12 }}>
            {status.message}
          </p>
        )}

        <p className="muted" style={{ marginTop: 16 }} data-testid="programming-port-hint">
          {PROGRAMMING_PORT_HINT}
        </p>
      </div>
    </div>
  );
}
