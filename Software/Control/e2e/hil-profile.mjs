/**
 * The real machine's saved profile, read and written through Settings →
 * Machine configuration, the way a user would.
 *
 * The HIL suite (E2E_ROUTE=hil) snapshots the profile before its first
 * scenario and puts it back after its last: scenarios edit it (E1, the force
 * limit, homing), and on the real machine it outlives the run.
 *
 * The machine reads its profile from the SD card at boot only, so a write
 * takes effect after a reboot. Settings says so with the Reboot needed
 * prompt after every accepted Write; `writeProfile` answers it with 'Reboot
 * now' (the reboot command, hil-reset.mjs), proves the machine restarted
 * (the boot marker) and reads the profile back from the booted machine.
 *
 *   node e2e/hil-profile.mjs --save profile.json      # read it to a file
 *   node e2e/hil-profile.mjs --restore profile.json   # write that file back
 *
 * With the bridges (tools/hw-ws-bridge.mjs) and the dev server up, as for
 * the suite (APP_URL, BRIDGE_URL, E2E_PROG_BRIDGE_URL).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { newSilPage, connectToSil, press, APP_URL, DEVICE_WAIT_MS } from './fixtures.mjs';
import { reboot } from './hil-reset.mjs';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The input for one profile field, by its label. */
const fieldInput = (page, key) =>
  page.locator('label.field', { hasText: new RegExp(`^\\s*${escape(key)}`) }).locator('input, select').first();

/**
 * The profile the machine holds now (display-keyed, as Settings shows it):
 * opens Settings and has the app read it afresh (what 'Read from device'
 * does, without its discard prompt). Null when the machine never answers.
 */
export async function readProfile(page) {
  await page.goto(`${APP_URL}#/settings`);
  await page.getByTestId('save-machine-config').waitFor({ timeout: DEVICE_WAIT_MS });
  return page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.ts');
    // The edits a scenario left are not the machine's: drop the guard first.
    useStore.getState().setUnsavedWork(null);
    // A fresh read replaces the store's config object; the same object back
    // means the read failed and the old copy is all there is.
    for (let i = 0; i < 3; i++) {
      const before = useStore.getState().config;
      await useStore.getState().refreshConfig();
      const config = useStore.getState().config;
      if (config && config !== before) return config;
      await new Promise((r) => setTimeout(r, 500));
    }
    return null;
  });
}

/**
 * Close a Reboot needed prompt an earlier write left (it covers Settings, and
 * the firmware's 'saved to SD card' notice can reopen it a moment later):
 * dismiss it until it has stayed closed for `quietMs`.
 */
async function closeRebootPrompt(page, { quietMs = 1000, timeoutMs = 10_000 } = {}) {
  await page.evaluate(
    async ({ quietMs, timeoutMs }) => {
      const { useStore } = await import('/src/store/useStore.ts');
      const t0 = performance.now();
      let quietSince = performance.now();
      while (performance.now() - t0 < timeoutMs) {
        if (useStore.getState().rebootNeeded) {
          useStore.getState().dismissReboot();
          quietSince = performance.now();
        } else if (performance.now() - quietSince >= quietMs) {
          return;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    { quietMs, timeoutMs },
  );
}

/**
 * Write `profile` to the machine through the form, reboot it so it loads
 * the profile from the card, and read it back. Only fields that differ are
 * typed. Returns the profile read back after the reboot, with the reboot's
 * account as `.__reboot` (non-enumerable).
 *
 * `{ reboot: false }` stops after the Write's 'Written to the machine at …'
 * and leaves the Reboot needed prompt open (for scenarios that look before
 * rebooting); it returns `{ changed, saved }`, the keys typed and the
 * save-ok text (`changed` empty: nothing differed, nothing written).
 */
export async function writeProfile(page, profile, { reboot: doReboot = true } = {}) {
  const now = await readProfile(page);
  if (!now) throw new Error('the machine never sent its profile');
  // A prompt an earlier write left would cover the form and Write.
  await closeRebootPrompt(page);
  // Let the form take the read before typing over it.
  await fieldInput(page, 'Name').waitFor({ timeout: DEVICE_WAIT_MS });
  await page.waitForTimeout(500);
  const changed = [];
  for (const [key, value] of Object.entries(profile)) {
    if (now[key] === value) continue;
    changed.push(key);
    if (key === 'Drive Enable Active Low') {
      await fieldInput(page, 'Drive enable').selectOption(value ? 'low' : 'high');
    } else if (key === 'Drive Ready Input') {
      await page.getByTestId('drive-ready-input').selectOption(String(value));
    } else {
      await fieldInput(page, key).fill(String(value));
    }
  }
  if (changed.length === 0) return doReboot ? now : { changed, saved: null };
  await closeRebootPrompt(page, { quietMs: 300 });
  // A value outside the machine's range holds Write and says which.
  const held = page.getByTestId('config-range-problem');
  if (await held.count()) throw new Error(`the editor held the profile: ${(await held.textContent())?.trim()}`);
  await press(page.getByTestId('save-machine-config'));
  const ok = page.locator('p.save-ok', { hasText: /^Written to the machine at / });
  const refused = page.locator('p.run-error', { hasText: /^Not saved:/ });
  await ok.or(refused).first().waitFor({ timeout: DEVICE_WAIT_MS });
  if (await refused.count()) throw new Error(`the machine rejected the profile: ${await refused.first().textContent()}`);
  if (!doReboot) return { changed, saved: (await ok.first().textContent())?.trim() ?? null };
  // The save ACK comes when the write is queued, not when it is on the card
  // (BUG-12: a reset ~50 ms after it booted the firmware Default). Give the
  // card its moment before the reboot the prompt asks for.
  await page.waitForTimeout(2000);
  await page.getByTestId('reboot-now').waitFor({ timeout: DEVICE_WAIT_MS });
  const rebooted = await reboot(page, { via: 'prompt' });
  const back = await readProfile(page);
  const off = Object.entries(profile).filter(([k, v]) => {
    const got = back?.[k];
    return typeof v === 'number' ? Math.abs(Number(got) - v) > Math.max(1e-6, Math.abs(v) * 1e-6) : got !== v;
  });
  if (off.length) {
    throw new Error(
      `profile did not round-trip through a reboot (${rebooted.used}): ` +
        `${off.map(([k, v]) => `${k} ${back?.[k]} (wanted ${v})`).join(', ')}`,
    );
  }
  Object.defineProperty(back, '__reboot', { value: rebooted, enumerable: false });
  return back;
}

/**
 * The servo's in-position settings from a display-keyed profile, worked out
 * as the firmware does (dev_servo; the app's own copy is
 * inPositionWindowCounts in src/domain/motionBenchmark.ts): the In-Position
 * Window in the most whole encoder counts that fit in it, never fewer than
 * two, and the Settling Time. A profile without them gets the firmware's
 * defaults, 1 um and 1000 ms. `setUm` is the window as the profile states it,
 * `windowUm` those whole counts as a length.
 */
export function inPosition(profile) {
  const enc = Number(profile?.['Encoder (step/mm)']);
  if (!(enc > 0)) throw new Error(`the profile has no encoder steps/mm (${JSON.stringify(profile)})`);
  const windowSet = Number(profile?.['In-Position Window (um)']);
  const settlingSet = Number(profile?.['Settling Time (ms)']);
  const windowUm = windowSet > 0 ? windowSet : 1;
  const settlingMs = settlingSet > 0 ? settlingSet : 1000;
  const counts = Math.max(2, Math.floor((windowUm * enc) / 1000));
  return { enc, counts, countUm: 1000 / enc, setUm: windowUm, windowUm: (counts * 1000) / enc, settlingMs };
}

/**
 * A Tensile Force Max the load cell's reading at rest is already past, so the
 * machine boots restricted (MACHINE_TENSION). The machine restricts on the
 * force's size in either direction and takes a limit of 0.001 N or more, so
 * the limit is half the smallest size the reading took at rest, in whole mN.
 * `rest` is one reading or the { min, max } of several, in N.
 */
export function tensionPastRest(rest) {
  const [lo, hi] = typeof rest === 'number' ? [rest, rest] : [rest.min, rest.max];
  const least = lo > 0 ? lo : hi < 0 ? -hi : 0;
  const limit = Math.floor(least * 500) / 1000;
  if (!(limit >= 0.001)) {
    throw new Error(`HARNESS: the force at rest (${lo} to ${hi} N) is too near 0 N for a Tensile Force Max it is past`);
  }
  return limit;
}

/** Fields of `a` that `b` does not match. */
export function profileDiff(a, b) {
  return Object.keys(a ?? {}).filter((k) => {
    const x = a[k];
    const y = b?.[k];
    return typeof x === 'number' ? Math.abs(Number(y) - x) > Math.max(1e-6, Math.abs(x) * 1e-6) : x !== y;
  });
}

/** Connect a fresh page and run `fn(page)` on it. */
export async function withMachine(fn) {
  const { browser, page } = await newSilPage();
  try {
    await connectToSil(page);
    return await fn(page);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [flag, file] = process.argv.slice(2);
  if (flag === '--save' && file) {
    const profile = await withMachine(readProfile);
    writeFileSync(file, JSON.stringify(profile, null, 1));
    console.log(`saved the machine's profile to ${file}`);
  } else if (flag === '--restore' && file) {
    const profile = JSON.parse(readFileSync(file, 'utf8'));
    await withMachine((page) => writeProfile(page, profile));
    console.log(`the machine's profile is ${file} again`);
  } else {
    console.error('usage: node e2e/hil-profile.mjs --save|--restore <file.json>');
    process.exit(2);
  }
}
