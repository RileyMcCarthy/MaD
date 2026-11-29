import { useEffect, useState } from 'react';
import { useStore } from '@/store/useStore';
import { MachineConfiguration, NotificationType, blocksMotion } from '@/domain';
import { nackReasonDescription } from '@/device/nackReason';
import NumberField from '@/ui/components/NumberField';
import MotorCalibrationPanel from '@/ui/components/MotorCalibrationPanel';
import ForceZeroPanel from '@/ui/components/ForceZeroPanel';
import LoadCellSensitivityPanel from '@/ui/components/LoadCellSensitivityPanel';
import { useSavedFlash, useUnsavedWork } from '@/ui/useUnsavedWork';

/** Why no configuration is read from firmware this app cannot vouch for. */
const NOT_READ_FROM_FIRMWARE =
  "Not read: MaD Control reads the configuration only from firmware that has confirmed it speaks this app's protocol, " +
  'and this firmware has not (the banner above says what to do).';

/** Why calibration waits when the configuration the machine runs is not known. */
const NEEDS_RESTART =
  'Restart the machine first: a configuration was written to it since it started, and it runs the one it ' +
  'started with until it restarts.';

const NUMERIC_FIELDS: Array<keyof MachineConfiguration> = [
  'Encoder (step/mm)',
  'Servo (step/mm)',
  'Load Cell Capacity (N)',
  'Load Cell Sensitivity (mV/V)',
  'Load Cell Zero Balance (mV/V)',
  'Position Max (mm)',
  'Velocity Max (mm/s)',
  'Acceleration Max (mm/s^2)',
  'Tensile Force Max (N)',
  'Homing Velocity (mm/s)',
  'Homing Offset (mm)',
  'Jaw Offset (mm)',
  'Restricted Velocity (mm/s)',
  'Servo Kp (1/s)',
  'Servo Ki (1/s^2)',
];

/** Machine configuration editor. Rendered as a section inside Settings
 *  (`embedded`), or standalone with its own page heading. */
export default function Config({ embedded = false }: { embedded?: boolean }) {
  const connected = useStore((s) => s.connection === 'connected');
  const config = useStore((s) => s.config);
  // What the machine runs: calibration computes from it, not from a configuration written since it started.
  const running = useStore((s) => s.bootConfig);
  const configError = useStore((s) => s.configError);
  // The verdict is still on its way, or says the layouts differ: nothing to read.
  const firmwareBlocks = useStore((s) => blocksMotion(s.firmwareCompat));
  const checking = useStore((s) => s.firmwareCompat?.kind === 'checking');
  const refreshConfig = useStore((s) => s.refreshConfig);
  const saveConfig = useStore((s) => s.saveConfig);

  const [draft, setDraft] = useState<MachineConfiguration | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const notify = useStore((s) => s.notify);
  const [justSaved, flashSaved] = useSavedFlash();
  // Unsaved: the draft differs from what the machine last reported. Only while
  // connected, since the editor is not shown otherwise.
  const unsaved = connected && draft !== null && config !== null && JSON.stringify(draft) !== JSON.stringify(config);
  const { confirmDiscard } = useUnsavedWork('machine configuration', unsaved);

  // The draft follows what the machine reports: a re-read replaces it, and a
  // new connection, which may be another board, clears it.
  useEffect(() => {
    setDraft(config);
  }, [config]);

  // Fetch on mount when connected but not yet loaded (e.g. navigating here directly).
  useEffect(() => {
    if (connected && !config) void refreshConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  const onSave = async () => {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    const result = await saveConfig(draft);
    setSaving(false);
    switch (result.outcome) {
      case 'accepted':
        flashSaved();
        setMessage({ text: `Written to the machine at ${new Date().toLocaleTimeString()}.`, tone: 'ok' });
        notify(NotificationType.SUCCESS, 'Machine configuration written to the machine.');
        break;
      case 'refused':
        setMessage({
          text: `Not saved: the machine rejected the configuration. ${nackReasonDescription(result.reason)}`,
          tone: 'error',
        });
        notify(NotificationType.ERROR, 'Machine configuration was not saved: the machine rejected it.');
        break;
      case 'unanswered':
        // Whether it was saved is unknown: the write may have landed and only
        // its answer been lost.
        setMessage({
          text: 'The machine did not answer, so the configuration may not have been saved. Read from device to check.',
          tone: 'error',
        });
        notify(NotificationType.ERROR, 'Machine configuration write got no answer from the machine.');
        break;
      case 'withheld':
        // The store has already shown why in a toast.
        setMessage({ text: `Not saved: ${result.why}`, tone: 'error' });
        break;
    }
  };

  // Motor calibration judges the steps/mm being edited above, against the profile the machine runs.
  const motor = draft && (
    <div className="panel">
      <h2>Motor calibration</h2>
      {running === null ? (
        <p className="muted" data-testid="calibration-needs-restart">
          {NEEDS_RESTART}
        </p>
      ) : (
        <MotorCalibrationPanel
          profile={{
            encoderStepsPerMM: draft['Encoder (step/mm)'],
            servoStepsPerMM: draft['Servo (step/mm)'],
          }}
          saved={{
            encoderStepsPerMM: running['Encoder (step/mm)'],
            servoStepsPerMM: running['Servo (step/mm)'],
            maxPositionMm: running['Position Max (mm)'],
            maxVelocityMmPerS: running['Velocity Max (mm/s)'],
            maxAccelMmPerS2: running['Acceleration Max (mm/s^2)'],
            inPositionWindowUm: running['In-Position Window (um)'],
            servoKp: running['Servo Kp (1/s)'],
            servoKi: running['Servo Ki (1/s^2)'],
          }}
        />
      )}
    </div>
  );

  const savedLoadCell = running && {
    capacityN: running['Load Cell Capacity (N)'],
    sensitivityMvV: running['Load Cell Sensitivity (mV/V)'],
    zeroBalanceMvV: running['Load Cell Zero Balance (mV/V)'],
  };

  // Load cell calibration is its own panel, but edits the same draft: the zero
  // it reads goes into the profile here and is written with it.
  const loadCell = draft && (
    <div className="panel">
      <h2>Load cell calibration</h2>
      {savedLoadCell === null ? (
        <p className="muted" data-testid="load-cell-needs-restart">
          {NEEDS_RESTART}
        </p>
      ) : (
        <>
          <ForceZeroPanel
        saved={savedLoadCell}
            onUseZero={(zero) => setDraft((d) => (d ? { ...d, 'Load Cell Zero Balance (mV/V)': zero } : d))}
          />
          <LoadCellSensitivityPanel
            saved={savedLoadCell}
            onUseSensitivity={(sensitivity) =>
              setDraft((d) => (d ? { ...d, 'Load Cell Sensitivity (mV/V)': sensitivity } : d))
            }
          />
        </>
      )}
    </div>
  );

  // `embedded` → <h2> sections within a page; standalone → its own <h1> page.
  const wrap = (panel: React.ReactNode) =>
    embedded ? (
      <>
        <div className="panel">
          <h2>Machine configuration</h2>
          {panel}
        </div>
        {connected && motor}
        {connected && loadCell}
      </>
    ) : (
      <div>
        <h1>Machine configuration</h1>
        <div className="panel">{panel}</div>
        {connected && motor}
        {connected && loadCell}
      </div>
    );

  if (!connected) {
    return wrap(<p className="muted">Connect a device to read its configuration.</p>);
  }

  return wrap(
    <>
      <div className="row" style={{ marginBottom: 14 }}>
        <button
          onClick={() => {
            if (confirmDiscard()) void refreshConfig();
          }}
          disabled={firmwareBlocks}
          data-testid="read-machine-config"
        >
          Read from device
        </button>
        <button
          className={justSaved ? 'ok' : 'primary'}
          onClick={onSave}
          disabled={!draft || saving}
          data-testid="save-machine-config"
        >
          {saving ? 'Writing…' : justSaved ? 'Saved ✓' : 'Write to device'}
        </button>
        {unsaved && (
          <span className="badge tone-warn" data-testid="unsaved-badge" title="Write to the device to keep these changes">
            Unsaved changes
          </span>
        )}
      </div>
      {message && (
        <p className={message.tone === 'ok' ? 'save-ok' : 'run-error'} style={{ marginTop: 0 }}>
          {message.text}
        </p>
      )}
      {configError && (
        <p className="run-error" style={{ marginTop: 0 }} data-testid="config-read-error">
          {configError}
          {draft && ' The values below are from the last read.'}
        </p>
      )}

      {draft ? (
        <>
          <div className="grid cols-2">
            <label className="field">
              Name
              <input
                value={draft.Name}
                onChange={(e) => setDraft({ ...draft, Name: e.target.value })}
              />
            </label>
            {NUMERIC_FIELDS.map((field) => (
              <NumberField
                key={field}
                label={field}
                value={draft[field] as number}
                onChange={(n) => setDraft((d) => (d ? { ...d, [field]: n } : d))}
              />
            ))}
            <NumberField
              label="In-Position Window (um)"
              value={draft['In-Position Window (um)']}
              min={1}
              max={1000}
              integer
              hint="How close the axis must be to its target to count as arrived (1 to 1000 um)."
              testId="in-position-window"
              onChange={(n) => setDraft((d) => (d ? { ...d, 'In-Position Window (um)': n } : d))}
            />
            <NumberField
              label="Settling Time (ms)"
              value={draft['Settling Time (ms)']}
              min={10}
              max={5000}
              integer
              hint="How long the axis may take to settle inside the window after a move (10 to 5000 ms)."
              testId="settling-time"
              onChange={(n) => setDraft((d) => (d ? { ...d, 'Settling Time (ms)': n } : d))}
            />
            <label className="field">
              Drive enable
              <select
                value={draft['Drive Enable Active Low'] ? 'low' : 'high'}
                onChange={(e) => setDraft({ ...draft, 'Drive Enable Active Low': e.target.value === 'low' })}
              >
                <option value="high">High enables (servo drives, DMM DYN4 default)</option>
                <option value="low">Low enables (most stepper drivers)</option>
              </select>
            </label>
          </div>
        </>
      ) : firmwareBlocks && !checking ? (
        <p className="muted" data-testid="config-not-read">
          {NOT_READ_FROM_FIRMWARE}
        </p>
      ) : (
        !configError && <p className="muted">Reading configuration…</p>
      )}
    </>,
  );
}
