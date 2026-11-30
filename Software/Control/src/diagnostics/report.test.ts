import { describe, it, expect } from 'vitest';
import { behaviour } from '@vibes/behaviour';
import {
  buildApiIssueBody,
  buildIssueFields,
  buildIssueUrl,
  bundleFileName,
  dataFolderNames,
  environmentBlock,
  ISSUE_PAYLOAD_BYTES,
  ISSUE_URL_MAX,
  recentActions,
  ISSUE_STACK_LINES,
  ISSUE_TEMPLATE,
  shortUserAgent,
} from './report';
import type { DiagnosticsBundle } from './exportBundle';
import { sanitize, type LogEntry } from './log';
import { summariseForTriage } from './triage';

function entry(over: Partial<LogEntry> = {}): LogEntry {
  return {
    seq: 1,
    t: Date.UTC(2026, 0, 1, 12, 0, 0),
    thread: 'main',
    level: 'info',
    cat: 'app',
    tag: 'boot',
    ...over,
  };
}

function bundle(over: Partial<DiagnosticsBundle> = {}): DiagnosticsBundle {
  const log = over.log ?? { entries: [], counters: {}, dropped: 0, startedAt: 0 };
  return {
    triage: summariseForTriage(log),
    sessionId: 's-test',
    generatedAt: '2026-01-01T12:00:00.000Z',
    version: '0.1.0',
    gitSha: 'abc1234',
    userAgent: 'Mozilla/5.0 Chrome/130',
    buildMode: 'production',
    capabilities: { webSerial: true, fileSystemAccess: true },
    device: {
      connection: 'connected',
      responding: true,
      firmwareVersion: '1.2.3',
      portLabel: 'USB 0403:6001',
    },
    worker: {},
    log: { entries: [], counters: {}, dropped: 0, startedAt: 0 },
    ...over,
  };
}

describe('environmentBlock', () => {
  behaviour(
    {
      id: 'diag.report-environment-build-identity',
      covers: 'src/diagnostics/report.ts#environmentBlock',
      given: 'a diagnostics bundle with app version 0.1.0, git sha abc1234, and firmware 1.2.3',
      expect: {
        'app-version-and-sha': 'the environment block carries the app version with the sha in brackets',
        'firmware-version': 'the environment block carries the firmware version',
      },
      why: {
        'app-version-and-sha': 'the build identity is what decides whether a report is actionable',
      },
    },
    () => {
      const text = environmentBlock(bundle());
      expect(text).toContain('App: 0.1.0 (abc1234)');
      expect(text).toContain('Firmware: 1.2.3');
    },
  );

  behaviour(
    {
      id: 'diag.report-environment-unknown-firmware',
      covers: 'src/diagnostics/report.ts#environmentBlock',
      given: 'a diagnostics bundle whose device has no firmware version',
      expect: {
        'firmware-unknown': 'the environment block reports the firmware as unknown',
      },
    },
    () => {
      const text = environmentBlock(
        bundle({ device: { connection: 'disconnected', responding: false, firmwareVersion: null, portLabel: null } }),
      );
      expect(text).toContain('Firmware: unknown');
    },
  );
});

describe('buildIssueFields', () => {
  behaviour(
    {
      id: 'diag.report-fields-template-and-attachment',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'an issue report whose summary is "jog does nothing"',
      expect: {
        'app-bug-template': 'the issue form targets the app-bug template',
        'attachment-named': 'the issue form names the diagnostics attachment',
        'summary-in-title': 'the reporter\'s summary appears in the title',
      },
    },
    () => {
      const fields = buildIssueFields({ summary: 'jog does nothing' }, bundle(), 'mad-diagnostics-x.json');
      expect(fields.template).toBe(ISSUE_TEMPLATE);
      expect(fields.attachment).toBe('mad-diagnostics-x.json');
      expect(fields.title).toContain('jog does nothing');
    },
  );

  behaviour(
    {
      id: 'diag.report-fields-absent-repro-steps',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'an issue report whose reproduction steps are only whitespace',
      expect: {
        'steps-not-provided': 'the issue form records the steps as not provided',
      },
    },
    () => {
      expect(buildIssueFields({ summary: 'x', steps: '   ' }, bundle(), 'f.json').steps).toBe('(not provided)');
    },
  );

  behaviour(
    {
      id: 'diag.report-fields-failure-counters',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'a session whose counters include timeouts, nacks, ordinary transmits, and a boot event',
      expect: {
        'failures-only': 'the issue report lists only the failure counts',
        'highest-first': 'the failure counts are listed highest first',
      },
    },
    () => {
      const fields = buildIssueFields({ summary: 'x' }, bundle({
        log: {
          entries: [],
          counters: { 'proto:nack': 3, 'proto:tx': 900, 'proto:timeout': 7, 'app:boot': 1 },
          dropped: 0,
          startedAt: 0,
        },
      }), 'f.json');
      expect(fields.counters).toBe('proto:timeout: 7\nproto:nack: 3');
      expect(fields.counters).not.toContain('proto:tx');
    },
  );

  behaviour(
    {
      id: 'diag.report-fields-healthy-session',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'a session with no errors, nacks, or timeouts',
      expect: {
        'counters-block-clean': 'the counter block states that no errors were recorded',
        'errors-block-clean': 'the error block states that none were recorded',
      },
    },
    () => {
      const fields = buildIssueFields({ summary: 'x' }, bundle(), 'f.json');
      expect(fields.counters).toMatch(/No errors/);
      expect(fields.errors).toBe('None recorded.');
    },
  );

  behaviour(
    {
      id: 'diag.report-fields-recent-errors',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'a session log with an info boot event and an error "bad crc"',
      expect: {
        'error-listed': 'the report\'s error block lists the error with its timestamp',
        'non-errors-left-out': 'the error block carries no non-error entries',
      },
    },
    () => {
      const fields = buildIssueFields({ summary: 'x' }, bundle({
        log: {
          entries: [
            entry({ level: 'info', tag: 'boot' }),
            entry({ level: 'error', cat: 'proto', tag: 'error', msg: 'bad crc' }),
          ],
          counters: {},
          dropped: 0,
          startedAt: 0,
        },
      }), 'f.json');
      expect(fields.errors).toContain('proto/error bad crc');
      expect(fields.errors).not.toContain('boot');
    },
  );
});

describe('buildIssueUrl', () => {
  behaviour(
    {
      id: 'diag.report-url-targets-template',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'issue fields for a "broken" report',
      expect: {
        'new-issue-on-mad': 'the prefilled link opens a new GitHub issue against the MaD repo',
        'app-bug-template': 'the link carries the app-bug template',
      },
    },
    () => {
      const url = buildIssueUrl(buildIssueFields({ summary: 'broken' }, bundle(), 'f.json'));
      expect(url.startsWith('https://github.com/RileyMcCarthy/MaD/issues/new?')).toBe(true);
      expect(url).toContain(`template=${ISSUE_TEMPLATE}`);
    },
  );

  behaviour(
    {
      id: 'diag.report-url-stays-under-budget',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'a long summary, long reproduction steps, 50 errors, and 40 failure counters',
      expect: {
        'within-url-budget': 'the issue link stays within the maximum length GitHub will open',
      },
      why: {
        'within-url-budget':
          'GitHub rejects very long URLs, and a long session must not silently produce a dead link',
      },
    },
    () => {
      // A long session must not produce a link GitHub refuses to open.
      const url = buildIssueUrl(
        buildIssueFields(
          { summary: 'x'.repeat(200), steps: 'y'.repeat(4000) },
          bundle({
            log: {
              entries: Array.from({ length: 50 }, (_, i) =>
                entry({ level: 'error', tag: `t${i}`, msg: 'z'.repeat(300) }),
              ),
              counters: Object.fromEntries(
                Array.from({ length: 40 }, (_, i) => [`proto:error-${i}`, i]),
              ),
              dropped: 0,
              startedAt: 0,
            },
          }),
          'f.json',
        ),
      );
      expect(url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    },
  );

  behaviour(
    {
      id: 'diag.report-url-keeps-user-words',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'a report whose error block alone would overflow the URL budget',
      expect: {
        'within-url-budget': 'the issue link stays within the maximum length GitHub will open',
        'errors-point-at-attachment':
          'the error block is replaced by a note that points to the attached diagnostics file',
        'cheaper-blocks-kept': 'the summary, steps, and counters survive intact',
      },
      why: {
        'cheaper-blocks-kept':
          'the reporter\'s own words are irreplaceable; computed log excerpts can be rebuilt from the attached diagnostics file',
      },
    },
    () => {
      // Only `errors` is oversized here, so exactly one drop is needed — which is
      // what pins the ordering: derived blocks go before anything the user typed.
      const url = buildIssueUrl(
        buildIssueFields(
          { summary: 'the gantry stalls at 40mm', steps: 'jog to 40' },
          bundle({
            log: {
              entries: Array.from({ length: 5 }, (_, i) =>
                entry({ level: 'error', tag: `t${i}`, msg: 'q'.repeat(2000) }),
              ),
              counters: { 'proto:nack': 2 },
              dropped: 0,
              startedAt: 0,
            },
          }),
          'f.json',
        ),
      );
      const params = new URL(url).searchParams;
      expect(url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
      expect(params.get('errors')).toContain('omitted');
      // Everything cheaper than `errors` survives untouched.
      expect(params.get('summary')).toBe('the gantry stalls at 40mm');
      expect(params.get('steps')).toBe('jog to 40');
      expect(params.get('counters')).toBe('proto:nack: 2');
    },
  );

  behaviour(
    {
      id: 'diag.report-url-omits-empty-values',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'issue fields whose steps value is empty',
      expect: {
        'empty-field-omitted': 'the empty field is left out of the prefilled link entirely',
      },
    },
    () => {
      expect(buildIssueUrl({ title: 'a', steps: '' })).not.toContain('steps=');
    },
  );
});

describe('bundleFileName', () => {
  behaviour(
    {
      id: 'diag.report-bundle-filename',
      covers: 'src/diagnostics/report.ts#bundleFileName',
      given: 'a diagnostics bundle saved at 2026-08-20 13:45:12.345 UTC',
      expect: {
        'time-to-the-millisecond': 'the file name carries that time to the millisecond',
        'no-colons': 'the file name contains no colons',
      },
    },
    () => {
      const name = bundleFileName(new Date(Date.UTC(2026, 7, 20, 13, 45, 12, 345)));
      expect(name).toBe('mad-diagnostics-2026-08-20T13-45-12-345Z.json');
      expect(name).not.toMatch(/[:]/);
    },
  );
});

describe('buildIssueUrl under pathological input', () => {
  behaviour(
    {
      id: 'diag.report-url-fits-huge-summary',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'a 200000-character summary pasted into the issue report',
      expect: {
        'within-url-budget':
          'the summary is trimmed until the issue link fits the maximum length GitHub will open',
      },
    },
    () => {
      // A user can paste anything into the summary box; percent-encoding then
      // expands it further. The link must still be one GitHub will open.
      const url = buildIssueUrl(
        buildIssueFields({ summary: 'x'.repeat(200_000) }, bundle(), 'f.json'),
      );
      expect(url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    },
  );

  behaviour(
    {
      id: 'diag.report-url-fits-percent-encoding',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'a summary of newlines and ellipses that triple in size once URL-encoded',
      expect: {
        'within-url-budget': 'the encoded issue link stays within the maximum length GitHub will open',
      },
      why: {
        'within-url-budget': 'trimming by raw character count would undershoot on newlines and non-ASCII',
      },
    },
    () => {
      // Newlines and non-ASCII cost 3 bytes each once encoded — the case a
      // single raw-length subtraction would undershoot.
      const url = buildIssueUrl(
        buildIssueFields({ summary: '\n…'.repeat(20_000) }, bundle(), 'f.json'),
      );
      expect(url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    },
  );

  behaviour(
    {
      id: 'diag.report-url-usable-after-truncation',
      covers: 'src/diagnostics/report.ts#buildIssueUrl',
      given: 'a 50000-character summary that forces truncation',
      expect: {
        'new-issue-on-mad': 'the link still opens a new GitHub issue against the MaD repo',
        'app-bug-template': 'the link still carries the app-bug template',
        'summary-survives': 'the summary in the link is not empty',
      },
    },
    () => {
      const url = buildIssueUrl(buildIssueFields({ summary: 'q'.repeat(50_000) }, bundle(), 'f.json'));
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/RileyMcCarthy/MaD/issues/new');
      expect(parsed.searchParams.get('template')).toBe(ISSUE_TEMPLATE);
      expect((parsed.searchParams.get('summary') ?? '').length).toBeGreaterThan(0);
    },
  );
});

describe('shortUserAgent', () => {
  behaviour(
    {
      id: 'diag.report-short-ua-chrome-on-mac',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'a full Chrome-on-Mac user-agent string',
      expect: {
        'browser-and-platform': 'the browser line reads "Chrome 130 on Intel Mac OS X 10_15_7"',
      },
    },
    () => {
      expect(
        shortUserAgent(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
        ),
      ).toBe('Chrome 130 on Intel Mac OS X 10_15_7');
    },
  );

  behaviour(
    {
      id: 'diag.report-short-ua-names-edge',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'a Windows user-agent containing both Chrome and Edg tokens',
      expect: {
        'edge-named': 'the browser is reported as Edge 130',
      },
      why: {
        'edge-named':
          'every Chromium user-agent contains Chrome, so a misnamed browser sends a bug hunt the wrong way',
      },
    },
    () => {
      expect(shortUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Edg/130.0')).toContain('Edge 130');
    },
  );

  behaviour(
    {
      id: 'diag.report-short-ua-unknown-browser',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'a user-agent string that matches no known browser',
      expect: {
        'unknown-browser': 'the browser line reads "unknown browser"',
      },
    },
    () => {
      expect(shortUserAgent('something else entirely')).toBe('unknown browser');
    },
  );
});

describe('issue fields include the computed summary', () => {
  behaviour(
    {
      id: 'diag.report-fields-include-triage',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'an issue report built from a diagnostics bundle',
      expect: {
        'triage-present': 'the issue form carries a non-empty triage summary',
      },
    },
    () => {
      const fields = buildIssueFields({ summary: 'x' }, bundle(), 'f.json');
      expect(typeof fields.triage).toBe('string');
      expect(fields.triage.length).toBeGreaterThan(0);
    },
  );

  /* claimed by diag.report-url-keeps-user-words */
  it('drops the triage block before the user’s own words', () => {
    const url = buildIssueUrl(
      buildIssueFields(
        { summary: 'the gantry stalls', steps: 'jog to 40' },
        bundle({
          log: {
            entries: Array.from({ length: 5 }, (_, i) =>
              entry({ level: 'error', tag: `t${i}`, msg: 'q'.repeat(2000) }),
            ),
            counters: {},
            dropped: 0,
            startedAt: 0,
          },
        }),
        'f.json',
      ),
    );
    const params = new URL(url).searchParams;
    expect(params.get('summary')).toBe('the gantry stalls');
    expect(params.get('steps')).toBe('jog to 40');
  });
});

describe('shortUserAgent browser precedence', () => {
  behaviour(
    {
      id: 'diag.report-short-ua-names-opera',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'an Opera user-agent that also contains Chrome and Safari tokens',
      expect: {
        'opera-named': 'the browser is reported as Opera 115',
      },
      why: {
        'opera-named':
          'every Chromium user-agent contains Chrome, so a misnamed browser sends a bug hunt the wrong way',
      },
    },
    () => {
      // Every Chromium UA contains "Chrome", so precedence is what makes this
      // correct — a misattributed browser sends a bug hunt the wrong way.
      expect(shortUserAgent('Mozilla/5.0 (X11) Chrome/130.0 Safari/537.36 OPR/115.0')).toContain('Opera 115');
    },
  );

  behaviour(
    {
      id: 'diag.report-short-ua-chrome-despite-safari',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'a Chrome user-agent that also contains a Safari token',
      expect: {
        'chrome-named': 'the browser is reported as Chrome 130',
      },
    },
    () => {
      expect(
        shortUserAgent('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0 Safari/537.36'),
      ).toContain('Chrome 130');
    },
  );

  behaviour(
    {
      id: 'diag.report-short-ua-names-safari',
      covers: 'src/diagnostics/report.ts#shortUserAgent',
      given: 'a Safari user-agent with Version/17.4 and no Chrome token',
      expect: {
        'safari-named': 'the browser is reported as Safari 17',
      },
    },
    () => {
      expect(
        shortUserAgent('Mozilla/5.0 (Macintosh) AppleWebKit/605.1 Version/17.4 Safari/605.1.15'),
      ).toContain('Safari 17');
    },
  );
});

describe('recentActions', () => {
  behaviour(
    {
      id: 'diag.report-actions-recipe',
      covers: 'src/diagnostics/report.ts#recentActions',
      given:
        'a session that opened Motion Profiles, set a speed, typed a name, clicked Save and then hit a screen crash',
      expect: {
        'steps-in-order': 'the steps read oldest first, each with its time',
        'settings-shown': 'the number set is shown with its value',
        'text-hidden': 'the typed name is shown by length only',
        'error-in-place': 'the crash appears at the point it happened, on one line',
        'repeat-page-once': 'a page change logged twice in a row is listed once',
      },
    },
    () => {
      const t = Date.UTC(2026, 0, 1, 12, 0, 0);
      const text = recentActions(
        bundle({
          log: {
            entries: [
              entry({ t, cat: 'ui', tag: 'route', msg: '/create' }),
              entry({ t, cat: 'ui', tag: 'route', msg: '/create' }),
              entry({ t: t + 1000, cat: 'ui', tag: 'edit', msg: 'Speed (mm/s)', data: { value: '12.5' } }),
              entry({ t: t + 2000, cat: 'ui', tag: 'edit', msg: 'Name', data: { length: 7 } }),
              entry({ t: t + 3000, cat: 'ui', tag: 'click', msg: 'Save' }),
              entry({ t: t + 4000, level: 'error', cat: 'ui', tag: 'render-crash', msg: 'boom\n    at Create' }),
            ],
            counters: {},
            dropped: 0,
            startedAt: 0,
          },
        }),
      );
      expect(text.split('\n')).toEqual([
        '12:00:00 open /create',
        '12:00:01 set "Speed (mm/s)" to 12.5',
        '12:00:02 type in "Name" (7 characters, not recorded)',
        '12:00:03 click "Save"',
        '12:00:04 ✗ ui/render-crash boom',
      ]);
    },
  );

  behaviour(
    {
      id: 'diag.report-actions-capped',
      covers: 'src/diagnostics/report.ts#recentActions',
      given: 'a session with 35 clicks',
      expect: {
        'newest-thirty': 'only the newest 30 steps are listed, oldest first',
        'earlier-counted': 'a first line says how many earlier steps are in the attached log',
      },
      why: { 'earlier-counted': 'a reader must know the recipe starts part-way through the session' },
    },
    () => {
      const t = Date.UTC(2026, 0, 1, 12, 0, 0);
      const entries = Array.from({ length: 35 }, (_, i) =>
        entry({ seq: i + 1, t: t + i * 1000, cat: 'ui', tag: 'click', msg: `step-${i}` }),
      );
      const lines = recentActions(bundle({ log: { entries, counters: {}, dropped: 0, startedAt: 0 } })).split('\n');
      expect(lines).toHaveLength(31);
      expect(lines[0]).toBe('(5 earlier steps in the attached log)');
      expect(lines[1]).toBe('12:00:05 click "step-5"');
      expect(lines[30]).toBe('12:00:34 click "step-34"');
    },
  );
});

describe('recent errors in the issue', () => {
  behaviour(
    {
      id: 'diag.report-errors-first-line',
      covers: 'src/diagnostics/report.ts#buildIssueFields',
      given: 'an error whose message is followed by a stack trace on later lines',
      expect: { 'first-line-only': 'the error block shows only the first line of the message, trimmed' },
      why: { 'first-line-only': 'a stack per error would push the other errors out of the issue' },
    },
    () => {
      const fields = buildIssueFields({ summary: 'x' }, bundle({
        log: {
          entries: [entry({ level: 'error', cat: 'ui', tag: 'render-crash', msg: '  boom  \n    at Create\n    at App' })],
          counters: {},
          dropped: 0,
          startedAt: 0,
        },
      }), 'f.json');
      expect(fields.errors).toBe('12:00:00.000 ui/render-crash boom');
    },
  );
});

describe('buildApiIssueBody', () => {
  const stack = [
    'ReferenceError: NumberField is not defined',
    ...Array.from({ length: 12 }, (_, i) => `    at frame${i} (http://localhost/src/Create.tsx:${i}:1)`),
  ].join('\n');
  const crashLog = {
    entries: [
      entry({ seq: 1, level: 'error', cat: 'app', tag: 'console', msg: 'ReferenceError: NumberField is not defined', data: { detail: { stack } } }),
      entry({ seq: 2, level: 'error', cat: 'ui', tag: 'render-crash', msg: 'NumberField is not defined', data: { stack } }),
    ],
    counters: { 'ui/render-crash': 1 },
    dropped: 0,
    startedAt: 0,
  };

  behaviour(
    {
      id: 'diag.report-api-body-error-stacks',
      covers: 'src/diagnostics/report.ts#buildApiIssueBody',
      given: 'a session where one screen crash was logged twice with the same twelve-frame stack',
      expect: {
        'errors-listed': 'the issue body lists both error entries',
        'stack-frames-shown': 'the first entry is followed by the opening frames of its stack, up to the per-error frame limit',
        'remainder-counted': 'the frames left out are counted',
        'stack-shown-once': 'each distinct stack is printed once, under the first entry that carries it',
      },
    },
    () => {
      const body = buildApiIssueBody({ summary: 'crash' }, bundle({ log: crashLog }), 'https://gist/x');
      const section = body.slice(body.indexOf('### Recent errors'), body.indexOf('### Failure counters'));
      expect(section).toContain('app/console ReferenceError: NumberField is not defined');
      expect(section).toContain('ui/render-crash NumberField is not defined');
      expect(section).toContain('at frame0 ');
      expect(section).toContain(`at frame${ISSUE_STACK_LINES - 1} `);
      expect(section).not.toContain(`at frame${ISSUE_STACK_LINES} `);
      expect(section).toContain(`… ${12 - ISSUE_STACK_LINES} more frames`);
      expect(section.match(/at frame0 /g)).toHaveLength(1);
    },
  );

  behaviour(
    {
      id: 'diag.report-api-body-previous-session',
      covers: 'src/diagnostics/report.ts#buildApiIssueBody',
      given: 'a report whose previous page load logged three entries, one an error, and never shut down',
      expect: {
        'previous-summarised':
          'the issue body has a previous-session section giving its entry count, error count and that it ended unexpectedly',
        'gist-contents-named': 'the diagnostics link says the gist holds the previous session as well as this one',
      },
    },
    () => {
      const previousSession = {
        id: 's-old',
        startedAt: 1000,
        updatedAt: 4000,
        closed: false,
        entries: [entry(), entry({ level: 'error' }), entry()],
      };
      const body = buildApiIssueBody({ summary: 'x' }, bundle({ previousSession }), 'https://gist/x');
      expect(body).toContain('### Previous session\n3 entries over 3.0s · 1 error · ended unexpectedly');
      expect(body).toMatch(/\[Full session log\]\(https:\/\/gist\/x\).*previous session \(3 entries\)/);
    },
  );

  behaviour(
    {
      id: 'diag.report-api-body-no-previous',
      covers: 'src/diagnostics/report.ts#buildApiIssueBody',
      given: 'a report with no earlier page load on record',
      expect: {
        'section-omitted': 'the issue body has no previous-session section',
      },
    },
    () => {
      expect(buildApiIssueBody({ summary: 'x' }, bundle(), 'https://gist/x')).not.toContain('### Previous session');
    },
  );

  behaviour(
    {
      id: 'diag.report-api-body-error-credentials-redacted',
      covers: 'src/diagnostics/report.ts#buildApiIssueBody',
      given: 'a session whose recent error was logged with an error object that quotes a GitHub token in its message and stack',
      expect: {
        'no-token-in-body': 'the issue body carries no GitHub token',
        'stack-still-shown': 'the error and its stack frames are still listed, with the token replaced by a redaction marker',
      },
      why: {
        'no-token-in-body': 'the issue body is public, and the token would let anyone act as the reporter on GitHub',
      },
    },
    () => {
      const token = `ghp_${'a1B2c3D4e5'.repeat(3)}xyz789`;
      const err = new Error(`GitHub API 401\nresponse: {"message":"Bad credentials","token":"${token}"}`);
      err.stack = [
        'Error: GitHub API 401',
        `response: {"message":"Bad credentials","token":"${token}"}`,
        '    at createIssue (http://localhost/src/diagnostics/github.ts:10:1)',
        '    at fileReport (http://localhost/src/diagnostics/report.ts:20:1)',
      ].join('\n');
      const log = {
        entries: [
          entry({ seq: 1, level: 'error', cat: 'app', tag: 'report-file', msg: 'GitHub API 401', data: sanitize({ error: err }) }),
        ],
        counters: {},
        dropped: 0,
        startedAt: 0,
      };

      const body = buildApiIssueBody({ summary: 'filing failed' }, bundle({ log }), 'https://gist/x');
      const section = body.slice(body.indexOf('### Recent errors'), body.indexOf('### Failure counters'));

      expect(body).not.toContain('ghp_');
      expect(section).toContain('app/report-file GitHub API 401');
      expect(section).toContain('<redacted-credential>');
      expect(section).toContain('at createIssue ');
    },
  );
});

describe('failed command bytes in the issue', () => {
  behaviour(
    {
      id: 'report.failed-command-bytes-shown',
      covers: 'src/diagnostics/report.ts#recentErrors',
      given: 'a session whose test upload failed on a refused 21-byte command and on a refused 100-byte batch',
      expect: {
        'short-shown-whole': 'the issue lists every byte of the short command under its error',
        'long-shown-capped': 'the issue lists the first 64 bytes of the long batch and says how many more the attached log holds',
      },
    },
    () => {
      const short = Array.from({ length: 21 }, (_, i) => i.toString(16).padStart(2, '0')).join(' ');
      const long = Array.from({ length: 100 }, () => 'ee').join(' ');
      const log = {
        entries: [
          entry({ seq: 1, level: 'error', cat: 'proto', tag: 'upload-failed', msg: 'WRITE_TEST_WAVEFORM(8)', data: { bytes: 21, payloadHex: short } }),
          entry({ seq: 2, level: 'error', cat: 'proto', tag: 'upload-failed', msg: 'WRITE_TEST_MOVE(4)', data: { bytes: 100, payloadHex: long } }),
        ],
        counters: {},
        dropped: 0,
        startedAt: 0,
      };

      const body = buildApiIssueBody({ summary: 'upload failed' }, bundle({ log }), 'https://gist/x');
      const section = body.slice(body.indexOf('### Recent errors'), body.indexOf('### Failure counters'));

      expect(section).toContain(`proto/upload-failed WRITE_TEST_WAVEFORM(8)\n    payload (21 B): ${short}\n`);
      const shownLong = Array.from({ length: ISSUE_PAYLOAD_BYTES }, () => 'ee').join(' ');
      expect(section).toContain(`payload (100 B): ${shownLong} … +${100 - ISSUE_PAYLOAD_BYTES} B`);
    },
  );
});

describe('dataFolderNames', () => {
  behaviour(
    {
      id: 'diag.report-folder-names-from-both-sessions',
      covers: 'src/diagnostics/report.ts#dataFolderNames',
      given: 'a report whose previous session opened the data folder old-runs and whose current session opened mad-e2e',
      expect: {
        'both-listed': 'the report lists both folder names, the previous session\'s first',
      },
      why: {
        'both-listed': 'the previous session\'s log is published with the report, so the folder names in it are disclosed too',
      },
    },
    () => {
      const opened = (folder: string) => entry({ cat: 'fs', tag: 'folder-restore', data: { folder } });
      const previousSession = { id: 's-old', startedAt: 0, updatedAt: 0, closed: true, entries: [opened('old-runs')] };
      const log = { entries: [opened('mad-e2e'), opened('old-runs')], counters: {}, dropped: 0, startedAt: 0 };
      expect(dataFolderNames(bundle({ log, previousSession }))).toEqual(['old-runs', 'mad-e2e']);
    },
  );
});
