import { useEffect, useState } from 'react';
import { useStore } from '@/store/useStore';
import {
  NotificationType,
  noSampleProfile,
  sameOnMachine,
  type SampleProfile,
  type SampleProfileEntry,
} from '@/domain';
import { commandFailureMessage } from '@/device/commandResult';
import { dataStore } from '@/storage/DataStore';

/** The saved profile's name for the limits the machine holds, if it holds one of them. */
function activeName(active: SampleProfile, saved: readonly SampleProfileEntry[]): string | null {
  if (active.serial) return active.serial;
  return saved.find((entry) => sameOnMachine(entry.profile, active))?.name ?? null;
}

/** The limits as one line: force, speed, displacement, then the sample's size. */
function limitsText(p: SampleProfile): string {
  return (
    `Max force ${p.maxForce} N · Max velocity ${p.maxVelocity} mm/s · Max displacement ${p.maxDisplacement} mm · ` +
    `Sample ${p.sampleWidth} × ${p.sampleThickness} mm`
  );
}

/**
 * The sample profile the machine restricts motion by, and choosing another.
 *
 * Applied, a sample profile's limits hold in manual moves and in tests until
 * another is applied: a test applies its own sample profile when it starts.
 * The machine refuses a new one while a test is under way.
 */
export default function SampleLimitsPanel() {
  const active = useStore((s) => s.sampleProfile);
  const state = useStore((s) => s.machineState);
  const folderReady = useStore((s) => s.dataFolderReady);
  const applySampleProfile = useStore((s) => s.applySampleProfile);
  const notify = useStore((s) => s.notify);

  const [saved, setSaved] = useState<SampleProfileEntry[]>([]);
  const [chosenId, setChosenId] = useState('');
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (dataStore.connected) void dataStore.getSampleProfiles().then(setSaved);
  }, [folderReady]);

  const chosen = saved.find((entry) => entry.id === chosenId) ?? null;
  // A test applies its own profile, and the machine refuses one mid-test.
  const blocked = state === null || state.testRunning;

  const apply = async () => {
    if (chosen === null || blocked) return;
    setApplying(true);
    try {
      const result = await applySampleProfile({ ...chosen.profile, serial: chosen.name });
      const failure = commandFailureMessage('Apply sample profile', result);
      if (failure !== null) notify(NotificationType.WARN, failure);
      else if (result.outcome === 'accepted') notify(NotificationType.SUCCESS, `Sample profile "${chosen.name}" applied.`);
    } catch (err) {
      notify(NotificationType.ERROR, `Sample profile not applied: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setApplying(false);
    }
  };

  const name = active !== null && !noSampleProfile(active) ? activeName(active, saved) : null;

  return (
    <div className="panel" data-testid="sample-limits">
      <h2>Sample limits</h2>
      <p data-testid="sample-limits-active">
        {active === null
          ? 'Not read from the machine yet.'
          : noSampleProfile(active)
            ? 'None: no sample profile has been applied since the machine started, so no sample limits hold.'
            : `${name ?? 'A sample profile not saved in this data folder'}: ${limitsText(active)}`}
      </p>
      <p className="muted" style={{ marginTop: 0 }}>
        The machine restricts motion past these limits, in manual moves and in tests. A test applies its own sample
        profile when it starts.
      </p>
      <div className="row" style={{ alignItems: 'flex-end', gap: 12 }}>
        <label className="field">
          Sample profile
          <select value={chosenId} onChange={(e) => setChosenId(e.target.value)} data-testid="sample-limits-choice">
            <option value="">Choose a sample profile…</option>
            {saved.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => void apply()}
          disabled={chosen === null || blocked || applying}
          title={blocked ? 'A test applies its own sample profile; wait until it ends.' : undefined}
          data-testid="apply-sample-profile"
        >
          {applying ? 'Applying…' : 'Apply to machine'}
        </button>
      </div>
    </div>
  );
}
