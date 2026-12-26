import { useEffect, useState } from 'react';
import { useStore } from '@/store/useStore';
import { deviceClient, DEFAULT_BAUD_RATE } from '@/device/session';
import { CONTROL_PORT_HINT, portMatchesUsbId } from '@/device/controlPort';
import { readFlashPortPref } from '@/firmware/portPref';
import { runInProgress } from '@/domain/runTracking';
import Modal from '@/ui/components/Modal';

const BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 2000000];

export default function Connect() {
  const connection = useStore((s) => s.connection);
  const responding = useStore((s) => s.responding);
  const error = useStore((s) => s.error);
  const portLabel = useStore((s) => s.portLabel);
  const fw = useStore((s) => s.firmwareVersion);
  const connect = useStore((s) => s.connect);
  const disconnect = useStore((s) => s.disconnect);
  const reconnect = useStore((s) => s.reconnect);
  const canReconnect = useStore((s) => s.canReconnect);
  // Disconnecting never stops a test: the machine runs it from its SD card.
  const testUnderWay = useStore((s) => Boolean(s.machineState?.testRunning) || runInProgress(s.run));

  const [baud, setBaud] = useState(DEFAULT_BAUD_RATE);
  const [grantedPorts, setGrantedPorts] = useState<SerialPort[]>([]);
  // The programming port Connect was pressed on, waiting for the operator to confirm.
  const [confirmPort, setConfirmPort] = useState<SerialPort | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const connected = connection === 'connected';
  const connecting = connection === 'connecting';

  const refreshPorts = async () => {
    try {
      setGrantedPorts(await deviceClient.getPorts());
    } catch {
      setGrantedPorts([]);
    }
  };
  useEffect(() => {
    void refreshPorts();
  }, []);

  const portName = (p: SerialPort, i: number) => {
    const info = p.getInfo();
    return info.usbVendorId !== undefined
      ? `USB ${info.usbVendorId.toString(16)}:${(info.usbProductId ?? 0).toString(16)}`
      : `Serial device ${i + 1}`;
  };
  // The port the Firmware page programs through, when its USB id is known:
  // connecting there would restart the machine and find no protocol.
  const flashPref = readFlashPortPref();
  const isProgrammingPort = (p: SerialPort) => portMatchesUsbId(p, flashPref);
  const connectGranted = (p: SerialPort) => {
    if (isProgrammingPort(p)) setConfirmPort(p);
    else void connect({ port: p, baud });
  };

  const forgetPort = async (p: SerialPort) => {
    const withForget = p as SerialPort & { forget?: () => Promise<void> };
    try {
      await withForget.forget?.();
    } catch {
      /* not supported / already gone */
    }
    await refreshPorts();
  };
  const canForget = typeof (SerialPort.prototype as { forget?: unknown }).forget === 'function';

  return (
    <div>
      <h1>Connect</h1>
      <div className="panel">
        <h2>Device</h2>
        <p className="muted" data-testid="control-port-hint">
          {CONTROL_PORT_HINT}
        </p>
        <p className="muted">
          Pick a baud rate, then connect to a previously granted device or add a new one (the browser shows a
          chooser).
        </p>

        <div className="row" style={{ marginBottom: 12 }}>
          <label className="field">
            Baud rate
            <select value={baud} onChange={(e) => setBaud(Number(e.target.value))} disabled={connected}>
              {BAUD_RATES.map((b) => (
                <option key={b} value={b}>
                  {b.toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          {baud !== DEFAULT_BAUD_RATE && (
            <span className="muted" style={{ alignSelf: 'flex-end' }}>
              Hardware contract is {DEFAULT_BAUD_RATE.toLocaleString()} baud.
            </span>
          )}
        </div>

        {!connected ? (
          <>
            {canReconnect && (
              <div className="row" style={{ marginBottom: 12 }}>
                <span className="fault" style={{ flex: 1 }}>
                  Connection to the device was lost.
                </span>
                <button className="primary" onClick={() => void reconnect()} disabled={connecting}>
                  Reconnect
                </button>
              </div>
            )}
            {grantedPorts.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div className="muted" style={{ marginBottom: 6 }}>Previously granted devices</div>
                {grantedPorts.map((p, i) => (
                  <div className="row" key={i} style={{ marginBottom: 6 }}>
                    <span style={{ flex: 1 }}>
                      {portName(p, i)}
                      {isProgrammingPort(p) && (
                        <span className="muted" data-testid="granted-programming-port">
                          {' '}
                          · the Firmware page&apos;s programming port
                        </span>
                      )}
                    </span>
                    <button
                      onClick={() => connectGranted(p)}
                      disabled={connecting}
                      data-testid="connect-granted"
                    >
                      Connect
                    </button>
                    {canForget && (
                      <button onClick={() => void forgetPort(p)} disabled={connecting} title="Revoke this device's permission">
                        Forget
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="row">
              <button
                className="primary"
                onClick={() => connect({ baud }).then(refreshPorts)}
                disabled={connecting}
                data-testid="connect-device"
              >
                {connecting ? 'Connecting…' : grantedPorts.length ? 'Add device…' : 'Connect device'}
              </button>
              <button onClick={refreshPorts} disabled={connecting}>
                Refresh
              </button>
            </div>
          </>
        ) : (
          <div className="row">
            <button
              className="danger"
              data-testid="disconnect"
              onClick={() => {
                if (testUnderWay) setConfirmDisconnect(true);
                else void disconnect();
              }}
            >
              Disconnect
            </button>
            <span
              className={`badge ${responding ? 'downloaded' : 'error'}`}
            >
              {responding ? 'Responding' : 'Not responding'}
            </span>
          </div>
        )}

        {error && (
          <p className="fault" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}
        {connected && (
          <p className="muted" style={{ marginTop: 12 }}>
            {portLabel} {fw ? `· firmware ${fw}` : ''}
          </p>
        )}
      </div>
      <Modal
        open={confirmDisconnect}
        title="Disconnect while a test is running?"
        onClose={() => setConfirmDisconnect(false)}
        width={520}
      >
        <p data-testid="disconnect-test-warning">
          The test keeps running on the machine: disconnecting does not stop it, and STOP is not available until you
          connect again. After reconnecting, the app follows the run again and records how it ends.
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={() => setConfirmDisconnect(false)}>Cancel</button>
          <button
            className="danger"
            data-testid="confirm-disconnect"
            onClick={() => {
              setConfirmDisconnect(false);
              void disconnect();
            }}
          >
            Disconnect
          </button>
        </div>
      </Modal>
      <Modal open={confirmPort !== null} title="Connect to the programming port?" onClose={() => setConfirmPort(null)} width={520}>
        <p data-testid="programming-port-warning">
          This is the Firmware page&apos;s programming port (header J1). Opening it restarts the machine, stopping
          anything it is doing, and the machine does not answer MaD Control there. Connect through the control port
          instead.
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={() => setConfirmPort(null)}>Cancel</button>
          <button
            className="danger"
            data-testid="connect-programming-port"
            onClick={() => {
              const port = confirmPort;
              setConfirmPort(null);
              if (port) void connect({ port, baud });
            }}
          >
            Connect anyway
          </button>
        </div>
      </Modal>
    </div>
  );
}
