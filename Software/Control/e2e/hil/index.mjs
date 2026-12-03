/**
 * The HIL scenarios (E2E_ROUTE=hil): one module per scenario group, each a
 * function of the runner's helpers returning its scenarios. They run only on
 * the real machine.
 *
 * Each module is imported on its own: one that does not load (mid-edit, a
 * syntax error) costs only its own scenarios. It is listed in
 * `hilImportFailures` and stands in the suite as one failing scenario,
 * `HIL-IMPORT:<file>`, whose error is the import's.
 */

const MODULES = [
  'preflight',
  'stop',
  'test-abort',
  'fault-inject',
  'soak',
  'jog-edges',
  'travel',
  'restrict',
  'sample-limits',
  'force',
  'config',
  'sd',
  'sd-erase',
  'link',
  'programs',
  'recording',
  'protocol',
  'cal',
  'flash',
  'ui-workflows',
  'gaps-compat',
  'gaps-connect',
  'gaps-data',
  'gaps-fw',
  'gaps-motion',
  'gaps-runs',
  'extras-safety',
  'extras-runs',
  'extras-ui',
  'main-twoport',
  'main-nack',
  'main-motion',
  'main-restrict',
  'main-cal',
  'main-loadcell',
  'main-compat',
  'main-diag',
  'main-control',
];

const loaded = await Promise.all(
  MODULES.map(async (name) => {
    try {
      return { name, scenarios: (await import(`./${name}.mjs`)).default };
    } catch (err) {
      return { name, error: err instanceof Error ? err : new Error(String(err)) };
    }
  }),
);

/** The modules that did not load: `[{ file, message }]`. */
export const hilImportFailures = loaded
  .filter((m) => m.error)
  .map((m) => ({ file: `e2e/hil/${m.name}.mjs`, message: m.error.message }));

for (const f of hilImportFailures) console.error(`✗ HIL module ${f.file} did not load: ${f.message}`);

/** @param {object} H the runner's helpers */
export function hilScenarios(H) {
  return loaded.flatMap((m) =>
    m.error
      ? [
          {
            id: `HIL-IMPORT:${m.name}`,
            async run() {
              throw new Error(`e2e/hil/${m.name}.mjs did not load, so none of its scenarios ran: ${m.error.message}`);
            },
          },
        ]
      : m.scenarios(H),
  );
}
