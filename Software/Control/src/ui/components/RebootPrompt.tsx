import { useState } from 'react';
import { useStore, type RebootOutcome } from '@/store/useStore';
import Modal from './Modal';

/** What the prompt says about a reboot that did not end connected to the restarted machine. */
const FAILED_TEXT: Record<Exclude<RebootOutcome, 'restarted'>, string> = {
  refused: 'The machine refused the reboot: a test is starting or running. Reboot once it has finished.',
  unanswered: 'The machine did not answer the reboot request, so it has not restarted. Try again.',
  'reconnect-failed':
    'The app could not reconnect after the reboot. Reconnect from the Connect page, or power-cycle the machine.',
  'no-connection': 'There is no connection to the machine to reboot it over. Connect from the Connect page first.',
};

/**
 * Asks to reboot the machine after settings it only loads at startup were
 * saved (the machine configuration). Shown app-wide so it follows the operator.
 */
export default function RebootPrompt() {
  const rebootNeeded = useStore((s) => s.rebootNeeded);
  const connected = useStore((s) => s.connection === 'connected');
  const testRunning = useStore((s) => Boolean(s.machineState?.testRunning));
  const dismiss = useStore((s) => s.dismissReboot);
  const rebootMachine = useStore((s) => s.rebootMachine);
  const [rebooting, setRebooting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const reboot = async () => {
    setRebooting(true);
    setFailed(null);
    const outcome = await rebootMachine();
    setRebooting(false);
    setFailed(outcome === 'restarted' ? null : FAILED_TEXT[outcome]);
  };

  return (
    <Modal
      open={rebootNeeded && (connected || rebooting || failed !== null)}
      title="Reboot needed"
      onClose={() => {
        if (rebooting) return;
        setFailed(null);
        dismiss();
      }}
      width={460}
    >
      <p>
        The machine configuration is saved to the SD card. The machine loads it when it starts, so the new
        settings apply after a reboot.
      </p>
      {testRunning && <p className="muted">A test is running. Reboot once it has finished.</p>}
      {failed !== null && (
        <p className="run-error" data-testid="reboot-failed">
          {failed}
        </p>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button
          onClick={() => {
            setFailed(null);
            dismiss();
          }}
          disabled={rebooting}
          data-testid="reboot-later"
        >
          Do it later
        </button>
        <button
          className="primary"
          onClick={() => void reboot()}
          disabled={rebooting || testRunning}
          aria-busy={rebooting}
          data-testid="reboot-now"
        >
          {rebooting ? (
            <>
              <span className="spinner" aria-hidden="true" /> Rebooting…
            </>
          ) : (
            'Reboot now'
          )}
        </button>
      </div>
    </Modal>
  );
}
