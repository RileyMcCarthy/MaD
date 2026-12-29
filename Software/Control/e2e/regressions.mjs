/**
 * What an operator does by accident, or while something else is under way: a
 * jog off the end of the travel, Run pressed again, STOP in the middle of an
 * upload, a cable pulled mid-test.
 *
 * Each scenario holds one rule of the machine or the app, on short moves: the
 * emulator runs many times slower than the machine, so a scenario costs its
 * board time many times over. They run on any board.
 */
import {
  newSilPage,
  connectToSil,
  chooseDataFolder,
  awaitResponding,
  dropLink,
  press,
  pageClock,
  waitPageTime,
  APP_URL,
  DEVICE_WAIT_MS,
} from './fixtures.mjs';

const STORE = '/src/store/useStore.ts';
const SESSION = '/src/device/session.ts';

const linear = (position, velocity) => ({ moveType: 'linear', moveParameters: { position, velocity, time: 0 } });

const SAMPLE = { maxForce: 500, maxVelocity: 25, maxDisplacement: 90, sampleWidth: 4, sampleThickness: 1.5 };

/** The run the app follows (useStore `run`), or null. */
const followedRun = (page) =>
  page.evaluate(async (store) => (await import(store)).useStore.getState().run, STORE);

/** The machine's last reported state (useStore `machineState`), or null. */
const machineState = (page) =>
  page.evaluate(async (store) => (await import(store)).useStore.getState().machineState, STORE);

/** Where the carriage is, in millimetres of machine travel, at full precision. */
const machineMm = (page) =>
  page.evaluate(
    async (store) => (await import(store)).useStore.getState().takeLatestSample()?.['Machine Position (mm)'] ?? NaN,
    STORE,
  );

/** Where the carriage is (mm) and the page's time (ms), read together. */
const timedMm = (page) =>
  page.evaluate(
    async (store) => {
      const { useStore } = await import(store);
      return { mm: useStore.getState().takeLatestSample()?.['Machine Position (mm)'] ?? NaN, ms: performance.now() };
    },
    STORE,
  );

/** Wait on the board's clock until `probe()` returns something truthy, and return it. */
async function until(page, what, probe, timeoutMs = DEVICE_WAIT_MS) {
  const clock = await pageClock(page);
  while ((await clock.elapsed()) < timeoutMs) {
    const seen = await probe();
    if (seen) return seen;
    await waitPageTime(page, 50);
  }
  throw new Error(`${what}: not seen within ${timeoutMs} ms`);
}

/** Wait until the followed run is over, and return it. */
const runEnded = (page, timeoutMs) =>
  until(page, 'the run to end', async () => {
    const run = await followedRun(page);
    return run?.phase === 'ended' || run?.phase === 'failed' ? run : null;
  }, timeoutMs);

/**
 * Wait until a run other than `prevRunName` is followed and over, and return
 * it: until the app follows the new run, it still holds the one before it.
 */
const newRunEnded = async (page, prevRunName, timeoutMs) => {
  await until(page, 'the new run to be followed', async () => {
    const followed = await followedRun(page);
    return followed !== null && followed.testName !== prevRunName;
  });
  return runEnded(page, timeoutMs);
};

const runningOnMachine = (page) =>
  until(page, 'the machine to report the test running', async () => (await machineState(page))?.testRunning);

/** @param {object} H the runner's helpers */
export function regressionScenarios(H) {
  const { assert, seedProfiles, startRun, zeroLength, clickReconnect, openHistory, RUN_WAIT_MS } = H;

  /** A connected page with a data folder; `body` gets the page, and any page error fails the scenario. */
  const onMachine = (body) => async () => {
    const { browser, page, errors } = await newSilPage();
    try {
      await connectToSil(page);
      await chooseDataFolder(page);
      await awaitResponding(page);
      await body(page);
      assert(errors.length === 0, `page errors: ${errors.join('; ')}`);
    } finally {
      await browser.close();
    }
  };

  /**
   * Seed one sample and one motion profile, both called `name`, and select
   * them. The runner reads the saved profiles when Control opens, so leave it
   * and come back.
   */
  const select = async (page, name, moves, sample = {}) => {
    await seedProfiles(page, { sample: { ...SAMPLE, serial: name, ...sample }, motion: { name, moves } });
    const runner = page.locator('.panel', { hasText: 'New Test' });
    await page.goto(`${APP_URL}#/profiles`);
    await runner.waitFor({ state: 'detached', timeout: DEVICE_WAIT_MS });
    await page.goto(`${APP_URL}#/control`);
    for (const [nth, id] of [`s-${name}`, `m-${name}`].entries()) {
      const list = runner.locator('select').nth(nth);
      await list.locator(`option[value="${id}"]`).waitFor({ state: 'attached', timeout: DEVICE_WAIT_MS });
      await list.selectOption(id);
    }
  };

  /** Run a 2 mm program and hold it to its end: the machine still runs tests. */
  const aFreshTestRuns = async (page, name) => {
    await select(page, name, [linear(2, 10)]);
    const { prevRunName } = await startRun(page);
    const run = await newRunEnded(page, prevRunName, RUN_WAIT_MS);
    assert(run.phase === 'ended' && run.ending.status === 'completed', `the next test completes: ${JSON.stringify(run)}`);
    const at = await machineMm(page);
    assert(Math.abs(at - 2) < 0.05, `the next test ran its own 2 mm program: the carriage is at ${at.toFixed(3)} mm`);
  };

  const jog = async (page, { mm, speed, up }) => {
    await page.locator('label.field', { hasText: 'Speed (mm/s)' }).locator('input').fill(String(speed));
    await page.locator('label.field', { hasText: 'Jog (mm)' }).locator('input').fill(String(mm));
    await press(page.getByRole('button', { name: up ? '+ Jog up' : '− Jog down' }));
  };

  /** Enough moves that the upload is still going when the operator acts. */
  const LONG_PROGRAM = Array.from({ length: 400 }, (_, i) => linear(i % 2 === 0 ? 1 : 0, 10));
  /** Press Run test, `act` while the program uploads, and hold the start to a failure. */
  const duringUpload = async (page, act) => {
    await press(page.getByTestId('run-test'));
    const anyway = page.getByTestId('run-anyway');
    await until(page, 'the upload to start', async () => {
      // A machine rated below the sample's force asks first.
      if (await anyway.isVisible()) await press(anyway);
      return (await followedRun(page))?.phase === 'starting';
    });
    await waitPageTime(page, 100);
    assert((await followedRun(page))?.phase === 'starting', 'the program is still uploading when the operator acts');
    await act();
    const run = await runEnded(page);
    assert(run.phase === 'failed', `the start fails, so the test never ran: ${JSON.stringify(run)}`);
    assert(!(await machineState(page))?.testRunning, 'the interrupted test is not running on the machine');
  };

  return [
    {
      id: 'REG-travel',
      name: 'A jog or a test that would leave the travel is refused, nothing moves, and the next test runs',
      run: onMachine(async (page) => {
        await zeroLength(page);
        const before = await machineMm(page);
        await jog(page, { mm: 5, speed: 10, up: false });
        await page.locator('.toast').getByText(/refused: .* is outside the travel/).first().waitFor({ timeout: DEVICE_WAIT_MS });
        await waitPageTime(page, 500);
        const after = await machineMm(page);
        assert(Math.abs(after - before) < 0.005, `the refused jog moved nothing: ${before} → ${after} mm`);

        // The last move leaves the travel: the machine refuses the whole program before the first one moves.
        await select(page, 'Travel-out', [linear(3, 10), linear(150, 10)], { maxDisplacement: 1000 });
        await startRun(page);
        const run = await runEnded(page);
        assert(
          run.phase === 'ended' && run.ending.status === 'error' && /would leave the travel/.test(run.ending.reason),
          `the run ends in error and says why: ${JSON.stringify(run)}`,
        );
        const still = await machineMm(page);
        assert(Math.abs(still - after) < 0.005, `the refused program moved nothing: ${after} → ${still} mm`);
        await aFreshTestRuns(page, 'After-refusal');
      }),
    },
    {
      id: 'REG-zero-speed',
      name: 'A jog too slow to have a speed moves nothing, and the next jog runs',
      run: onMachine(async (page) => {
        await zeroLength(page);
        const before = await machineMm(page);
        await jog(page, { mm: 5, speed: 0.0004, up: true });
        await waitPageTime(page, 1000);
        const after = await machineMm(page);
        assert(Math.abs(after - before) < 0.01, `a 0.0004 mm/s jog moved ${(after - before).toFixed(3)} mm in a second`);
        await jog(page, { mm: 1, speed: 10, up: true });
        await until(page, 'the next jog to land', async () => Math.abs((await machineMm(page)) - before - 1) < 0.02);
      }),
    },
    {
      id: 'REG-sample-velocity',
      name: 'A test faster than the sample allows runs at the sample’s Max velocity',
      run: onMachine(async (page) => {
        await zeroLength(page);
        await select(page, 'Sample-speed', [linear(6, 8)], { maxVelocity: 3 });
        const { dialog } = await startRun(page);
        assert(dialog?.some((line) => /exceeds sample limit of 3 mm\/s/.test(line)), `the operator was asked first: ${JSON.stringify(dialog)}`);
        const from = await until(page, 'the carriage to be under way', async () => {
          const at = await timedMm(page);
          return at.mm > 1 ? at : null;
        });
        await waitPageTime(page, 500);
        const to = await timedMm(page);
        const speed = (to.mm - from.mm) / ((to.ms - from.ms) / 1000);
        assert(speed > 2.7 && speed < 3.3, `the carriage runs at the sample's 3 mm/s, not the program's 8: ${speed.toFixed(2)} mm/s`);
        const run = await runEnded(page, RUN_WAIT_MS);
        assert(run.phase === 'ended' && run.ending.status === 'completed', `the test completes: ${JSON.stringify(run)}`);
      }),
    },
    {
      id: 'REG-sample-displacement',
      name: 'A fractional Max displacement stops the test at that fraction of a millimetre',
      run: onMachine(async (page) => {
        await zeroLength(page);
        const zero = await machineMm(page);
        await select(page, 'Sample-reach', [linear(6, 2)], { maxDisplacement: 2.6 });
        await startRun(page);
        const run = await runEnded(page, RUN_WAIT_MS);
        assert(run.phase === 'ended' && run.ending.status === 'completed', `the limit ends the test as completed: ${JSON.stringify(run)}`);
        await waitPageTime(page, 300);
        const reached = (await machineMm(page)) - zero;
        assert(reached > 2.55 && reached < 2.85, `the test stops at the sample's 2.6 mm: ${reached.toFixed(3)} mm`);
      }),
    },
    {
      id: 'REG-second-start',
      name: 'Run test stays locked while a test runs, a second start is refused, and the first test completes',
      run: onMachine(async (page) => {
        await zeroLength(page);
        await select(page, 'First', [linear(4, 2)]);
        await startRun(page);
        const { testName } = await until(page, 'the machine to accept the start', async () => {
          const run = await followedRun(page);
          return run?.phase === 'running' ? run : null;
        });
        const button = page.getByTestId('run-test');
        const clock = await pageClock(page);
        while ((await clock.elapsed()) < 1200) {
          assert(await button.isDisabled(), 'Run test is locked from the machine accepting the start');
          await waitPageTime(page, 50);
        }
        // The app's lock is not the machine's: another client can still ask.
        const second = await page.evaluate(async (session) => {
          const { deviceClient } = await import(session);
          return deviceClient.runTest({ gcode: ['G90', 'G1 X1 F600', 'G122'], gcodeId: 'second', testDataId: 'second', gaugeLengthMm: 0 })
            .catch((err) => ({ success: false, error: String(err?.message ?? err) }));
        }, SESSION);
        assert(second.success === false, `the machine refuses a second test: ${JSON.stringify(second)}`);
        const run = await runEnded(page, RUN_WAIT_MS);
        assert(
          run.testName === testName && run.phase === 'ended' && run.ending.status === 'completed',
          `the first test completes: ${JSON.stringify(run)}`,
        );
        const at = await machineMm(page);
        assert(Math.abs(at - 4) < 0.05, `the first test ran its own program to 4 mm: ${at.toFixed(3)} mm`);
      }),
    },
    {
      id: 'REG-stop-upload',
      name: 'STOP while a program uploads ends the start, and the next test runs its own program',
      run: onMachine(async (page) => {
        await zeroLength(page);
        await select(page, 'Upload-stopped', LONG_PROGRAM);
        await duringUpload(page, () => press(page.getByTestId('estop')));
        await until(page, 'motion to be off', async () => (await machineState(page))?.motionEnabled === false);
        await aFreshTestRuns(page, 'After-stop');
      }),
    },
    {
      id: 'REG-disable-upload',
      name: 'Disable motion while a program uploads takes effect at once, and the test never starts',
      run: onMachine(async (page) => {
        await zeroLength(page);
        await select(page, 'Upload-disabled', LONG_PROGRAM);
        await duringUpload(page, async () => {
          const clock = await pageClock(page);
          await press(page.getByRole('button', { name: 'Disable motion' }));
          await until(page, 'motion to be off', async () => (await machineState(page))?.motionEnabled === false);
          const tookMs = await clock.elapsed();
          // The app reads the machine's state once a second.
          assert(tookMs < 2000, `motion went off ${tookMs.toFixed(0)} ms after Disable motion`);
        });
      }),
    },
    {
      id: 'REG-refused-start',
      name: 'A start the app refuses leaves motion as it was: off when it was off, on when it was on',
      run: onMachine(async (page) => {
        // No move record can carry 5000 mm/s, so the program is refused before any of it is sent.
        await select(page, 'Unsendable', [linear(1, 5000)]);
        for (const on of [false, true]) {
          if ((await machineState(page))?.motionEnabled !== on) {
            await press(page.getByRole('button', { name: on ? 'Enable motion' : 'Disable motion' }));
          }
          await until(page, `motion to be ${on ? 'on' : 'off'}`, async () => (await machineState(page))?.motionEnabled === on);
          const before = await machineMm(page);
          const { prevRunName } = await startRun(page);
          const run = await newRunEnded(page, prevRunName);
          assert(run.phase === 'failed', `the start is refused: ${JSON.stringify(run)}`);
          // The app reads the machine's state once a second: let it read twice.
          await waitPageTime(page, 2200);
          const state = await machineState(page);
          assert(state?.motionEnabled === on, `motion is ${on ? 'still on' : 'off again'} after the refusal: ${JSON.stringify(state)}`);
          assert(!state.testRunning, 'no test is running on the machine');
          const after = await machineMm(page);
          assert(Math.abs(after - before) < 0.005, `nothing moved: ${before} → ${after} mm`);
        }
      }),
    },
    {
      id: 'REG-run-endings',
      name: 'A run is filed by how it ended: still running across a dropped link, and an error once stopped',
      run: onMachine(async (page) => {
        await zeroLength(page);
        await select(page, 'Long', [linear(40, 2)]);
        await startRun(page);
        await runningOnMachine(page);
        await dropLink(page);
        await page.locator('.dot.disconnected').waitFor({ timeout: DEVICE_WAIT_MS });
        await clickReconnect(page);
        await awaitResponding(page);
        await runningOnMachine(page);
        await openHistory(page);
        const row = page.locator('tbody tr').first();
        await waitPageTime(page, 1500);
        assert((await machineState(page))?.testRunning, 'the machine is still running the test');
        assert(/running/i.test(await row.innerText()), `the run is filed as running: ${await row.innerText()}`);
        await press(page.getByTestId('estop'));
        await row.locator('.badge.error').waitFor({ timeout: DEVICE_WAIT_MS });
      }),
    },
  ];
}
