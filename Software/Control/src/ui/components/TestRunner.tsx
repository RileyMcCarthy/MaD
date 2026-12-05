import { useEffect, useMemo, useState } from 'react';
import {
  SampleProfileEntry,
  MotionProfile,
  MotionProfileEntry,
  TestProfile,
  TestRunEntry,
  generateTestGcode,
  motionProfileEntryToSave,
  motionProfileProblems,
  parseMotionProfile,
  parseMotionProfileJson,
  parseSampleProfileJson,
  sampleProfileNameFromFile,
  RestrictedReason,
  gaugeLengthFromSample,
} from '@/domain';
import { checkTestLimits } from '@/domain/testLimits';
import { followedRunMessage, runInProgress } from '@/domain/runTracking';
import { dataStore } from '@/storage/DataStore';
import { saveAskingBeforeReplace } from '@/ui/saveAskingBeforeReplace';
import { deviceClient } from '@/device/session';
import { useStore } from '@/store/useStore';
import Modal from './Modal';
import GcodePreview from './GcodePreview';
import { startTestOnDevice } from './startTestOnDevice';
import { reserveTestName } from './reserveTestName';

/** Shown while the machine has not yet reported a position to take the gauge length from. */
const WAITING_FOR_POSITION = 'Waiting for the machine position, which gives the gauge length.';

interface TestRunnerProps {
  /** Called after a run is created/started/completed so the history can refresh. */
  onChanged: () => void;
}

/**
 * Profile-driven test runner: pick a saved sample + motion profile, preview the
 * generated G-code, then run. On run it captures the gauge length / initial
 * machine position (for later strain analysis), pushes the sample profile to
 * firmware and uploads the generated G-code. The store follows the run from
 * the press until it ends (src/domain/runTracking.ts), on whichever screen is
 * open; this shows where it is.
 */
export default function TestRunner({ onChanged }: TestRunnerProps) {
  const connected = useStore((s) => s.connection === 'connected');
  const testRunning = useStore((s) => Boolean(s.machineState?.testRunning));
  const folderReady = useStore((s) => s.dataFolderReady);
  const applySampleProfile = useStore((s) => s.applySampleProfile);
  const followed = useStore((s) => s.run);
  const followRun = useStore((s) => s.followRun);
  const failRunStart = useStore((s) => s.failRunStart);
  const machineConfig = useStore((s) => s.config);
  const latestSample = useStore((s) => s.latestSample);
  const restricted = useStore((s) => (s.machineState?.restrictedReason ?? RestrictedReason.NONE) !== RestrictedReason.NONE);

  const [samples, setSamples] = useState<SampleProfileEntry[]>([]);
  const [motions, setMotions] = useState<MotionProfileEntry[]>([]);
  const [sampleId, setSampleId] = useState('');
  const [motionId, setMotionId] = useState('');
  /** Preparing a run (naming it, creating its record) before the store follows it. */
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const loadProfiles = async () => {
    if (!dataStore.connected) return;
    setSamples(await dataStore.getSampleProfiles());
    setMotions(await dataStore.getMotionProfiles());
  };
  useEffect(() => {
    void loadProfiles();
  }, [folderReady]);

  // Where the sample is now. The limit checks, the preview and the profile
  // check follow it; a run captures it when it starts.
  const extensionMm = latestSample?.['Sample Position (mm)'];
  const gaugeLengthMm = gaugeLengthFromSample(latestSample);
  const roundedGauge = gaugeLengthMm === null ? null : Math.round(gaugeLengthMm * 10) / 10;
  const roundedExtension = Math.round((extensionMm ?? 0) * 10) / 10;

  const selectedSample = samples.find((s) => s.id === sampleId)?.profile;
  // A saved profile that cannot be read as the current format (an old-format
  // one would run as something else), or that cannot run as written, is
  // refused, with why.
  const parsedMotion = useMemo((): { profile: MotionProfile | null; error: string | null } => {
    const entry = motions.find((m) => m.id === motionId);
    if (!entry) return { profile: null, error: null };
    try {
      return { profile: parseMotionProfile(entry.profile), error: null };
    } catch (err) {
      return { profile: null, error: err instanceof Error ? err.message : String(err) };
    }
  }, [motions, motionId]);
  const selectedMotion = parsedMotion.profile;
  const motionProblems = useMemo(
    () =>
      parsedMotion.error !== null
        ? [parsedMotion.error]
        : parsedMotion.profile
          ? motionProfileProblems(parsedMotion.profile).map((p) => p.message)
          : [],
    [parsedMotion],
  );
  const motionRefused = motionProblems.length > 0;

  // The store records the run's ending; the history refreshes with it.
  const endedRun = followed?.phase === 'ended' ? followed.testName : null;
  useEffect(() => {
    if (endedRun !== null) onChanged();
  }, [endedRun, onChanged]);

  const importSample = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !dataStore.connected) return;
    try {
      const profile = parseSampleProfileJson(await file.text());
      const entry: SampleProfileEntry = {
        id: crypto.randomUUID(),
        name: sampleProfileNameFromFile(file.name),
        createdAt: new Date().toISOString(),
        profile,
      };
      const saved = await saveAskingBeforeReplace(`sample profile "${entry.name}"`, (overwrite) =>
        dataStore.saveSampleProfile(entry, overwrite),
      );
      if (!saved) {
        setMessage(`Sample profile not imported: "${entry.name}" is already saved and was kept.`);
        return;
      }
      await loadProfiles();
      setSampleId(entry.id);
    } catch {
      setMessage('Failed to import sample profile.');
    }
  };

  const importMotion = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !dataStore.connected) return;
    let profile: MotionProfile;
    try {
      profile = parseMotionProfileJson(await file.text());
    } catch (err) {
      setMessage(`Motion profile not imported: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    try {
      const name = profile.name || file.name.replace(/\.mp$/i, '') || 'imported';
      const entry = motionProfileEntryToSave(
        { ...profile, name },
        motions,
        crypto.randomUUID(),
        new Date().toISOString(),
      );
      const saved = await saveAskingBeforeReplace(`motion profile "${entry.name}"`, (overwrite) =>
        dataStore.saveMotionProfile(entry, overwrite),
      );
      if (!saved) {
        setMessage(`Motion profile not imported: "${entry.name}" is already saved and was kept.`);
        return;
      }
      await loadProfiles();
      setMotionId(entry.id);
    } catch {
      setMessage('Failed to import motion profile.');
    }
  };

  const run = async () => {
    if (!selectedSample || !selectedMotion || motionRefused) return;
    // One test at a time: never start while a run is under way or the machine
    // reports one running.
    const store = useStore.getState();
    if (busy || runInProgress(store.run) || store.machineState?.testRunning) return;
    // Firmware the app cannot vouch for is sent nothing of a run, not even
    // the check for a free test name.
    const refusal = store.refusalForFirmware('run-test');
    if (refusal !== null) {
      setMessage(refusal);
      return;
    }
    if (!dataStore.connected) {
      setMessage('Choose a data folder in Settings first.');
      return;
    }
    // The gauge length and starting machine position the run is recorded
    // with (for its strain analysis), from the machine's latest position.
    const snap = store.takeLatestSample();
    const gaugeLengthMm = gaugeLengthFromSample(snap);
    if (snap === null || gaugeLengthMm === null) {
      setMessage(WAITING_FOR_POSITION);
      return;
    }
    const initialMachinePositionMm = snap['Machine Position (mm)'];
    setBusy(true);
    setMessage(null);
    /** The run the store follows, once it does. */
    let followedName: string | null = null;
    try {
      // Planned from where the sample actually starts: an S-curve is planned
      // over the distance it has to cover.
      const startExtensionMm = snap['Sample Position (mm)'];
      const { gcode, durationS: expectedSec } = generateTestGcode(selectedMotion, startExtensionMm);

      const testName = await reserveTestName(dataStore, deviceClient);
      const entry: TestRunEntry = {
        id: crypto.randomUUID(),
        testName,
        sampleProfileId: sampleId,
        motionProfileId: motionId,
        sampleProfile: selectedSample,
        motionProfile: selectedMotion,
        gcode,
        gaugeLengthMm,
        initialMachinePositionMm,
        ...(store.bootConfig !== null ? { machineConfiguration: store.bootConfig } : {}),
        startedAt: new Date().toISOString(),
        status: 'running',
      };
      await dataStore.createTestRun(entry);
      onChanged();

      // Followed from here: a short test can be accepted and end before the
      // start below resolves.
      followRun(testName, gcode, expectedSec);
      followedName = testName;
      setBusy(false);

      // Enable motion, push the sample profile, then upload + start the test.
      // A refused sample profile write fails the start before runTest(), so a
      // test never runs on the previous profile's limits; a failed start puts
      // motion back as the operator had it.
      const motionWasEnabled = useStore.getState().machineState?.motionEnabled === true;
      // The sample profile goes through the store, which then shows it as the
      // machine's active profile.
      const started = await startTestOnDevice(
        {
          setMotionEnabled: (enabled) => deviceClient.setMotionEnabled(enabled),
          writeSampleProfile: applySampleProfile,
          runTest: (params) => deviceClient.runTest(params),
        },
        dataStore,
        selectedSample,
        {
          gcode,
          gcodeId: testName,
          testDataId: testName,
          gaugeLengthMm,
        },
        motionWasEnabled,
      );

      // startTestOnDevice has already recorded a failed start on the run.
      if (!started.ok) failRunStart(testName, started.error);
      onChanged();
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // A followed run whose start could not finish is not left under way.
      if (followedName !== null) failRunStart(followedName, why);
      else setMessage(why);
    } finally {
      setBusy(false);
    }
  };

  const previewProfile: TestProfile | null =
    selectedSample && selectedMotion && !motionRefused
      ? { ...selectedMotion, sampleProfile: selectedSample }
      : null;

  const inProgress = runInProgress(followed);
  // A run records its gauge length, so it waits for the machine's position.
  const positionKnown = gaugeLengthMm !== null;
  const runDisabled =
    !connected ||
    !positionKnown ||
    busy ||
    inProgress ||
    testRunning ||
    !selectedSample ||
    !selectedMotion ||
    motionRefused;
  const runLabel =
    busy || followed?.phase === 'starting' ? 'Starting…' : inProgress || testRunning ? 'Test running…' : 'Run test';
  const runStatus = followedRunMessage(followed, connected);

  // Where the test asks for more than the machine or the sample allows. Checked
  // against the machine's live configuration and state, so it updates as they do.
  const restrictedVelocity = restricted ? (machineConfig?.['Restricted Velocity (mm/s)'] ?? null) : null;
  const limitIssues = useMemo(
    () =>
      previewProfile
        ? checkTestLimits(previewProfile, {
            machine: machineConfig,
            startExtensionMm: roundedExtension,
            gaugeLengthMm: roundedGauge,
            restrictedVelocityMmS: restrictedVelocity,
          })
        : [],
    // previewProfile is rebuilt every render; its parts are the real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedSample, selectedMotion, machineConfig, roundedExtension, roundedGauge, restrictedVelocity],
  );

  const onRunClick = () => {
    if (limitIssues.length > 0) setConfirmOpen(true);
    else void run();
  };

  return (
    <div className="panel">
      <h2>New test</h2>
      {!folderReady && (
        <p className="muted">Choose a data folder in Settings to load profiles.</p>
      )}
      <div className="grid cols-2">
        <div className="row">
          <select
            value={sampleId}
            onChange={(e) => setSampleId(e.target.value)}
            style={{ flex: 1 }}
          >
            <option value="">Select sample profile…</option>
            {samples.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} — {s.profile.maxForce}N, {s.profile.maxDisplacement}mm
              </option>
            ))}
          </select>
          <label className="filebtn">
            Import .sp
            <input type="file" accept=".sp,application/json" hidden onChange={importSample} />
          </label>
        </div>
        <div className="row">
          <select
            value={motionId}
            onChange={(e) => setMotionId(e.target.value)}
            style={{ flex: 1 }}
          >
            <option value="">Select motion profile…</option>
            {motions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.description ? ` — ${m.description}` : ''}
              </option>
            ))}
          </select>
          <label className="filebtn">
            Import .mp
            <input type="file" accept=".mp,application/json" hidden onChange={importMotion} />
          </label>
        </div>
      </div>

      {motionRefused && (
        <div className="limit-warnings" data-testid="legacy-profile">
          <div className="limit-warnings-title">This motion profile can't be run</div>
          <ul>
            {motionProblems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      {!motionRefused && limitIssues.length > 0 && (
        <div className="limit-warnings" data-testid="limit-warnings">
          <div className="limit-warnings-title">This test goes beyond the machine or sample limits</div>
          <ul>
            {limitIssues.map((issue) => (
              <li key={issue.id} data-issue={issue.id}>
                <span className="limit-source">{issue.source === 'machine' ? 'Machine' : 'Sample'}</span>
                {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="row" style={{ marginTop: 12 }}>
        <button
          className="primary"
          onClick={onRunClick}
          disabled={runDisabled}
          data-testid="run-test"
        >
          {runLabel}
        </button>
        <button onClick={() => setPreviewOpen(true)} disabled={!previewProfile}>
          Preview G-code
        </button>
        {!connected && <span className="muted">Connect a device to run.</span>}
        {runStatus && (
          <span className="muted" data-testid="run-status">
            {runStatus}
          </span>
        )}
        {connected && !positionKnown && <span className="muted">{WAITING_FOR_POSITION}</span>}
        {message && <span className="muted">{message}</span>}
      </div>

      <Modal open={confirmOpen} title="Run past the limits?" onClose={() => setConfirmOpen(false)} width={520}>
        <ul className="limit-confirm-list">
          {limitIssues.map((issue) => (
            <li key={issue.id}>{issue.message}</li>
          ))}
        </ul>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={() => setConfirmOpen(false)}>Cancel</button>
          <button
            className="primary"
            data-testid="run-anyway"
            onClick={() => {
              setConfirmOpen(false);
              void run();
            }}
          >
            Run anyway
          </button>
        </div>
      </Modal>

      <Modal open={previewOpen} title="Generated G-code & Motion" onClose={() => setPreviewOpen(false)}>
        {previewProfile && <GcodePreview profile={previewProfile} startExtensionMm={roundedExtension} />}
      </Modal>
    </div>
  );
}
