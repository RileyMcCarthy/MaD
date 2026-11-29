import { useMemo } from 'react';
import { MotionProfile, generateTestGcode, motionProfileProblems } from '@/domain';
import StaticLineChart from './StaticLineChart';

interface GcodePreviewProps {
  profile: MotionProfile;
  /** Sample extension the test starts from, mm from zero length. */
  startExtensionMm: number;
}

const seconds = (s: number): string => `${Math.round(s * 1000) / 1000} s`;

/**
 * Shows the generated G-code text plus a distance-vs-time motion preview. A
 * profile that cannot run as written has no program to show: its problems are
 * listed instead.
 *
 * The program is shown as written: a set's repeated executions are one block
 * with its count, so a test of a million executions previews as fast as one.
 * The chart draws the program from its start, as far as its points reach.
 */
export default function GcodePreview({ profile, startExtensionMm }: GcodePreviewProps) {
  const problems = useMemo(() => motionProfileProblems(profile), [profile]);
  const generated = useMemo(
    () => (problems.length === 0 ? generateTestGcode(profile, startExtensionMm) : null),
    [profile, startExtensionMm, problems],
  );

  if (generated === null) {
    return (
      <div className="limit-warnings" data-testid="profile-problems">
        <div className="limit-warnings-title">This motion profile can't run as written</div>
        <ul>
          {problems.map((p) => (
            <li key={p.message}>{p.message}</li>
          ))}
        </ul>
      </div>
    );
  }

  const drawnS = generated.time[generated.time.length - 1] ?? 0;
  const partial = drawnS < generated.durationS - 1e-6;

  return (
    <div>
      <h2>Generated G-code</h2>
      <p className="muted" data-testid="program-duration">
        Runs for {seconds(generated.durationS)}. Lines between <code>O… REPEAT [N]</code> and{' '}
        <code>O… ENDREPEAT</code> run N times in a row.
      </p>
      <pre className="code-block">{generated.gcode.join('\n')}</pre>
      <h2 style={{ marginTop: 16 }}>Distance vs Time</h2>
      {partial && (
        <p className="muted" data-testid="preview-partial">
          Showing the first {seconds(drawnS)} of {seconds(generated.durationS)}.
        </p>
      )}
      <StaticLineChart
        xLabel="Time (s)"
        yLabel="Distance (mm)"
        x={generated.time}
        series={[{ label: 'Distance', color: '#4ea1ff', data: generated.distance }]}
        height={300}
      />
    </div>
  );
}
