import { useState } from 'react';
import { useStore } from '@/store/useStore';
import {
  DEFAULT_JOG_MM,
  FaultedReason,
  JOG_INCREMENTS_MM,
  RestrictedReason,
  NotificationType,
  formatJogIncrementLabel,
  isSelectedJogIncrement,
} from '@/domain';
import {
  FAULT_HINTS,
  RESTRICTION_HINTS,
  faultBadgeLabel,
  restrictionBadgeLabel,
} from '@/domain/stateLabels';
import { motionButton } from '@/domain/motionControl';
import { machineStatus } from '@/domain/machineStatus';
import { commandFailureMessage } from '@/device/commandResult';
import type { CommandResult } from '@/device/events';
import LiveCombinedChart from '@/ui/components/LiveCombinedChart';
import LiveStressStrainChart from '@/ui/components/LiveStressStrainChart';
import NumberField from '@/ui/components/NumberField';
import TestRunner from '@/ui/components/TestRunner';
import SampleLimitsPanel from '@/ui/components/SampleLimitsPanel';

const READOUT_HINTS: Record<string, string> = {
  'Machine Force': 'Absolute force reading.',
  'Machine Position': 'Jaw separation from encoder feedback (sample position + gauge length).',
  'Machine Setpoint': 'Where the motion trajectory says the gantry should be right now, acceleration included. Machine Position follows it.',
  'Machine Target': 'Where the current move ends.',
  'Sample Force': 'Force applied to the sample.',
  'Sample Position': 'Extension from gauge-zero: machine position minus length at "zero length".',
};

/** Why the readouts are greyed: the machine has stopped sending readings. */
const STALE_NOTE = 'Not responding: these are the last readings the machine sent, not live values.';
const STALE_NOTE_ID = 'readouts-stale-note';

function Readout({ label, value, unit, stale }: { label: string; value?: number; unit: string; stale: boolean }) {
  return (
    <div
      className={stale ? 'readout stale' : 'readout'}
      title={READOUT_HINTS[label]}
      data-stale={stale || undefined}
      aria-describedby={stale ? STALE_NOTE_ID : undefined}
    >
      <div className="label">{label}</div>
      <div className="value">
        {value !== undefined && Number.isFinite(value) ? value.toFixed(3) : '—'}
        <span className="muted" style={{ fontSize: 13 }}>
          {' '}
          {unit}
        </span>
      </div>
    </div>
  );
}

/** The run history lives on Test runs; nothing here needs refreshing. */
const noHistory = () => {};

export default function Control() {
  const connected = useStore((s) => s.connection === 'connected');
  const sample = useStore((s) => s.latestSample);
  // A reading that stopped arriving is still on screen; it must not pass for live.
  const stale = useStore((s) => !s.responding) && sample !== null;
  const state = useStore((s) => s.machineState);
  const setMotionEnabled = useStore((s) => s.setMotionEnabled);
  const manualMove = useStore((s) => s.manualMove);
  const homeAxis = useStore((s) => s.homeAxis);
  const zeroForce = useStore((s) => s.zeroForce);
  const zeroLength = useStore((s) => s.zeroLength);
  // No state frame yet (fresh connect, or a reconnect reset it to null) means
  // the machine's condition is UNKNOWN — which must never be collapsed into a
  // safe-sounding default. `Boolean(state?.testRunning)` reads unknown as "no
  // test running" and enabled every manual control while the gantry could be
  // mid-move; the badges likewise rendered unknown as "idle"/"disabled". The
  // Fault and Restriction badges below already render '—' for exactly this
  // case — Motion and Test now follow the same rule, and the controls stay
  // locked until the machine has actually said what it is doing.
  const stateKnown = state !== null;
  const status = machineStatus(state);
  // Jog and home need motion on (the firmware drops moves while it is off);
  // zeroing does not move the gantry, so it only needs a known, idle machine.
  const moveBlocked = !status.canMove;
  const zeroBlocked = !status.canZero;
  const motion = state ? motionButton(state) : null;
  const faulted = state !== null && state.faultedReason !== FaultedReason.NONE;
  const restricted = state !== null && state.restrictedReason !== RestrictedReason.NONE;
  const motionButtonClass = motion
    ? motion.enable
      ? 'ok'
      : faulted
        ? 'danger'
        : ''
    : '';
  const notify = useStore((s) => s.notify);

  const [jogMm, setJogMm] = useState<number>(DEFAULT_JOG_MM);
  const [jogSpeed, setJogSpeed] = useState(5);

  // A command the machine refused or never answered is reported here; one the
  // app withheld (a stop, the firmware check) has already been explained.
  const report = (action: string, result: CommandResult) => {
    const failure = commandFailureMessage(action, result);
    if (failure !== null) notify(NotificationType.WARN, failure);
  };

  const jog = async (mm: number) => {
    if (!Number.isFinite(mm) || mm === 0 || !Number.isFinite(jogSpeed) || jogSpeed <= 0) {
      notify(NotificationType.WARN, 'Enter a valid jog distance and a speed greater than 0.');
      return;
    }
    report('Jog', await manualMove(mm, jogSpeed));
  };

  const toggleMotion = async (enable: boolean) => {
    report(enable ? 'Enable motion' : 'Disable motion', await setMotionEnabled(enable));
  };

  const home = async () => {
    report('Home', await homeAxis());
  };

  if (!connected) {
    return (
      <div>
        <h1>Control</h1>
        <div className="panel muted">Connect a device to see live data.</div>
        <TestRunner onChanged={noHistory} />
      </div>
    );
  }

  return (
    <div>
      <h1>Control</h1>

      <div className="panel">
        <h2>Readouts</h2>
        {/* Always present, so assistive technology announces the note when it appears. */}
        <p id={STALE_NOTE_ID} className="fault readouts-stale-note" role="status" data-testid="readouts-stale">
          {stale ? STALE_NOTE : ''}
        </p>
        <div className="grid cols-3">
          <Readout label="Machine Force" value={sample?.['Machine Force (N)']} unit="N" stale={stale} />
          <Readout label="Machine Position" value={sample?.['Machine Position (mm)']} unit="mm" stale={stale} />
          <Readout label="Machine Setpoint" value={sample?.['Machine Commanded (mm)']} unit="mm" stale={stale} />
          <Readout label="Machine Target" value={sample?.['Machine Setpoint (mm)']} unit="mm" stale={stale} />
          <Readout label="Sample Force" value={sample?.['Sample Force (N)']} unit="N" stale={stale} />
          <Readout label="Sample Position" value={sample?.['Sample Position (mm)']} unit="mm" stale={stale} />
        </div>
      </div>

      <div className="panel">
        <h2>State</h2>
        <div
          className={`machine-status tone-${status.tone}`}
          role="status"
          data-testid="machine-status"
          data-tone={status.tone}
        >
          <div className="machine-status-title">{status.title}</div>
          <div className="machine-status-detail" data-testid={faulted ? 'live-fault-hint' : undefined}>
            {status.detail}
          </div>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <span className={`badge ${stateKnown ? (state.motionEnabled ? 'tone-ok' : 'tone-warn') : ''}`}>
            Motion: {stateKnown ? (state.motionEnabled ? 'enabled' : 'disabled') : '—'}
          </span>
          <span className={`badge ${stateKnown && state.testRunning ? 'tone-info' : ''}`}>
            Test: {stateKnown ? (state.testRunning ? 'running' : 'idle') : '—'}
          </span>
          <span
            className={`badge ${stateKnown ? (faulted ? 'tone-danger' : 'tone-ok') : ''}`}
            title={state ? FAULT_HINTS[state.faultedReason] : undefined}
          >
            Fault: {state ? faultBadgeLabel(state.faultedReason) : '—'}
          </span>
          <span
            className={`badge ${stateKnown ? (restricted ? 'tone-warn' : 'tone-ok') : ''}`}
            title={state ? RESTRICTION_HINTS[state.restrictedReason] : undefined}
          >
            Restriction: {state ? restrictionBadgeLabel(state.restrictedReason) : '—'}
          </span>
        </div>
      </div>

      <SampleLimitsPanel />

      <div className="panel">
        <h2>Controls</h2>
        <div className="row">
          {/* Motion enable/disable stays available during a test — disabling is a
              stop. It is NOT available while the state is unknown: enabling
              motion on a machine we have not heard from is a guess, and
              `!state?.motionEnabled` would have sent enable=true on null. */}
          {/* While faulted the machine reports motion off but refuses every
              enable, so the button offers a disable — the only thing that
              clears a latched stall (see domain/motionControl.ts). */}
          <button
            className={motionButtonClass}
            onClick={() => { if (motion) void toggleMotion(motion.enable); }}
            disabled={!motion}
            title={state && faulted ? FAULT_HINTS[state.faultedReason] : undefined}
          >
            {motion ? motion.label : 'Motion …'}
          </button>
          <button
            onClick={() => void home()}
            disabled={moveBlocked}
            title={moveBlocked ? status.moveBlockedReason : 'Homes the axis (G28)'}
          >
            Home
          </button>
          <button onClick={() => zeroForce()} disabled={zeroBlocked}>Zero force</button>
          <button onClick={() => zeroLength()} disabled={zeroBlocked}>Zero length</button>
        </div>
        <div className="row" style={{ marginTop: 12, alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
          <NumberField label="Jog (mm)" value={jogMm} disabled={moveBlocked} onChange={setJogMm} />
          <div
            className="toggle"
            role="group"
            aria-label="Jog increment"
            title="Preset jog distances. 0.1 mm is for gauge length / preload on short samples."
          >
            {JOG_INCREMENTS_MM.map((mm) => (
              <button
                key={mm}
                type="button"
                className={isSelectedJogIncrement(jogMm, mm) ? 'active' : ''}
                aria-pressed={isSelectedJogIncrement(jogMm, mm)}
                disabled={moveBlocked}
                onClick={() => setJogMm(mm)}
              >
                {formatJogIncrementLabel(mm)} mm
              </button>
            ))}
          </div>
          <NumberField
            label="Speed (mm/s)"
            value={jogSpeed}
            disabled={moveBlocked}
            onChange={setJogSpeed}
          />
          <button
            onClick={() => void jog(-Math.abs(jogMm))}
            disabled={moveBlocked}
            title={moveBlocked ? status.moveBlockedReason : undefined}
          >
            − Jog down
          </button>
          <button
            onClick={() => void jog(Math.abs(jogMm))}
            disabled={moveBlocked}
            title={moveBlocked ? status.moveBlockedReason : undefined}
          >
            + Jog up
          </button>
        </div>
      </div>

      <TestRunner onChanged={noHistory} />

      <div className="panel" data-testid="live-combined-chart">
        <h2>Force &amp; Position</h2>
        <LiveCombinedChart active={connected} />
      </div>

      <div className="panel" data-testid="live-stress-strain">
        <h2>Stress–Strain (during test)</h2>
        <LiveStressStrainChart active={connected} />
      </div>
    </div>
  );
}
