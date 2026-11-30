import { useState } from 'react';
import { useStore } from '@/store/useStore';
import { dataStore } from '@/storage/DataStore';
import { blocksMotion } from '@/domain';
import Modal from './Modal';

/** At most this many run names are listed in the dialog; the rest are counted. */
const LISTED_RUNS = 10;

/**
 * Why Erase SD card cannot be pressed now, or null when it can. The machine
 * refuses an erase while motion is on or a test is busy, and the app erases
 * only firmware that has confirmed it speaks this app's protocol.
 */
export function eraseSdCardBlocked(s: {
  connected: boolean;
  firmwareBlocks: boolean;
  motionEnabled: boolean | null;
  testRunning: boolean | null;
}): string | null {
  if (!s.connected) return 'Connect to the machine to erase its SD card.';
  if (s.firmwareBlocks) {
    return "MaD Control erases the SD card only on firmware that has confirmed it speaks this app's protocol (the banner above says what to do).";
  }
  if (s.motionEnabled === null || s.testRunning === null) return 'Waiting for the machine to report its state.';
  if (s.testRunning) return 'A test is running. Erase the SD card once it has finished.';
  if (s.motionEnabled) return 'Motion is on. Turn motion off on the Control page first.';
  return null;
}

/** What the dialog says about the runs this data folder knows of that are not downloaded. */
export function notDownloadedText(names: readonly string[] | null): string {
  if (names === null) {
    return 'No data folder is open, so MaD Control cannot check which runs have not been downloaded.';
  }
  if (names.length === 0) return 'Every run in this data folder has been downloaded.';
  const listed = names.slice(0, LISTED_RUNS).join(', ');
  const more = names.length > LISTED_RUNS ? ` and ${names.length - LISTED_RUNS} more` : '';
  const runs = names.length === 1 ? '1 run in this data folder has' : `${names.length} runs in this data folder have`;
  return `${runs} not been downloaded: ${listed}${more}.`;
}

/**
 * The SD card's danger zone in Settings: Erase SD card, which asks first and
 * then follows the machine's erase to its end. The machine tells how it ended
 * in a notification.
 */
export default function EraseSdCard() {
  const connected = useStore((s) => s.connection === 'connected');
  const firmwareBlocks = useStore((s) => blocksMotion(s.firmwareCompat));
  const motionEnabled = useStore((s) => s.machineState?.motionEnabled ?? null);
  const testRunning = useStore((s) => s.machineState?.testRunning ?? null);
  const folderReady = useStore((s) => s.dataFolderReady);
  const erase = useStore((s) => s.eraseSdCard);

  const [asking, setAsking] = useState(false);
  const [notDownloaded, setNotDownloaded] = useState<string[] | null>(null);
  const [erasing, setErasing] = useState(false);
  const [filesRemoved, setFilesRemoved] = useState<number | null>(null);

  const blocked = eraseSdCardBlocked({ connected, firmwareBlocks, motionEnabled, testRunning });

  // The runs this data folder knows of whose data is only on the card, read
  // afresh each time the dialog opens. Null: no data folder to check.
  const ask = async () => {
    const rows = folderReady && dataStore.connected ? await dataStore.getTestRunIndex() : null;
    setNotDownloaded(
      rows === null
        ? null
        : rows
            .filter((r) => !r.downloaded && !r.erasedFromMachine)
            .map((r) => r.testName)
            .sort(),
    );
    setAsking(true);
  };

  const confirm = async () => {
    setErasing(true);
    setFilesRemoved(null);
    try {
      await erase((n) => setFilesRemoved(n));
    } finally {
      setErasing(false);
      setAsking(false);
    }
  };

  return (
    <div className="panel danger-zone">
      <h2>SD card</h2>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <strong>Erase the SD card's test runs</strong>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Deletes every test run stored on the machine's SD card and keeps the machine configuration. The more
            runs the card holds, the slower the machine finds its files.
          </p>
        </div>
        <button
          className="danger"
          onClick={() => void ask()}
          disabled={blocked !== null || erasing}
          data-testid="erase-sd-card"
        >
          Erase SD card
        </button>
      </div>
      {blocked !== null && (
        <p className="muted" data-testid="erase-sd-card-blocked">
          {blocked}
        </p>
      )}

      <Modal
        open={asking}
        title="Erase the SD card?"
        onClose={() => {
          if (!erasing) setAsking(false);
        }}
        width={480}
      >
        <p data-testid="erase-sd-card-warning">
          This deletes every test run stored on the machine's SD card. Runs whose data has not been downloaded are
          lost for good. The machine configuration is kept.
        </p>
        <p data-testid="erase-sd-card-not-downloaded">
          {notDownloadedText(notDownloaded)}
        </p>
        <p className="muted">Runs recorded from another computer, or into another data folder, can't be checked.</p>
        {erasing && (
          <p data-testid="erase-sd-card-progress">
            <span className="spinner" aria-hidden="true" />{' '}
            {filesRemoved === null || filesRemoved === 0
              ? 'Erasing the SD card…'
              : `Erasing the SD card… ${filesRemoved} files removed`}
          </p>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={() => setAsking(false)} disabled={erasing} data-autofocus data-testid="erase-sd-card-cancel">
            Cancel
          </button>
          <button
            className="danger"
            onClick={() => void confirm()}
            disabled={erasing}
            aria-busy={erasing}
            data-testid="confirm-erase-sd-card"
          >
            Erase the SD card
          </button>
        </div>
      </Modal>
    </div>
  );
}
