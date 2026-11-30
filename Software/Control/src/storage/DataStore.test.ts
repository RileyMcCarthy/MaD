/**
 * DataStore integrity class tests:
 *  - mutating ops serialize through the async mutex (no dropped index updates)
 *  - nextTestName is monotonic / folder-scoped
 *  - rebuildIndex recovers from missing/empty index when run files exist
 *
 * Uses an in-memory File System Access fake — never touches real disk.
 */
import { describe, expect, vi, beforeEach } from 'vitest';
import { behaviour } from '@vibes/behaviour';

const idb = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
  get: async (key: string) => idb.get(key),
  set: async (key: string, value: unknown) => {
    idb.set(key, value);
  },
}));

// ── In-memory FS Access fake ──────────────────────────────────────────────

type FileEntry = { kind: 'file'; data: string };
type DirEntry = { kind: 'dir'; children: Map<string, FileEntry | DirEntry> };
type Entry = FileEntry | DirEntry;

/** File names the fake refuses to remove, as a file another program holds open. */
const lockedNames = new Set<string>();

function makeMemoryRoot(): FileSystemDirectoryHandle {
  const root: DirEntry = { kind: 'dir', children: new Map() };

  function getDir(path: string[]): Map<string, Entry> {
    let cur: Map<string, Entry> = root.children;
    for (const p of path) {
      let next = cur.get(p);
      if (!next || next.kind !== 'dir') {
        next = { kind: 'dir', children: new Map() };
        cur.set(p, next);
      }
      cur = next.children;
    }
    return cur;
  }

  function dirHandle(path: string[]): FileSystemDirectoryHandle {
    const handle = {
      kind: 'directory' as const,
      name: path[path.length - 1] ?? 'root',
      async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
        const children = getDir(path);
        let e = children.get(name);
        if (!e) {
          if (!opts?.create) throw new DOMException('NotFoundError');
          e = { kind: 'dir', children: new Map() };
          children.set(name, e);
        }
        if (e.kind !== 'dir') throw new DOMException('TypeMismatch');
        return dirHandle([...path, name]);
      },
      async getFileHandle(name: string, opts?: { create?: boolean }) {
        const children = getDir(path);
        let e = children.get(name);
        if (!e) {
          if (!opts?.create) throw new DOMException('NotFoundError');
          e = { kind: 'file', data: '' };
          children.set(name, e);
        }
        if (e.kind !== 'file') throw new DOMException('TypeMismatch');
        const fileEntry = e;
        return {
          kind: 'file' as const,
          name,
          async getFile() {
            return new File([fileEntry.data], name, { type: 'application/json' });
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string | BufferSource | Blob) {
                if (typeof data === 'string') buf += data;
                else if (data instanceof Blob) buf += await data.text();
                else buf += new TextDecoder().decode(data as ArrayBuffer);
              },
              async close() {
                fileEntry.data = buf;
              },
              async abort() {},
              async seek() {},
              async truncate() {},
            } as unknown as FileSystemWritableFileStream;
          },
        } as unknown as FileSystemFileHandle;
      },
      async removeEntry(name: string) {
        if (lockedNames.has(name)) throw new DOMException('the file is in use', 'NoModificationAllowedError');
        if (!getDir(path).delete(name)) throw new DOMException(`${name} not found`, 'NotFoundError');
      },
      async *entries(): AsyncGenerator<[string, FileSystemHandle]> {
        for (const [name, e] of getDir(path)) {
          if (e.kind === 'file') {
            yield [name, { kind: 'file' } as FileSystemHandle];
          } else {
            yield [name, dirHandle([...path, name]) as unknown as FileSystemHandle];
          }
        }
      },
      async *keys() {
        for (const name of getDir(path).keys()) yield name;
      },
      async *values() {
        for await (const [, h] of handle.entries()) yield h;
      },
      async isSameEntry() {
        return false;
      },
      async resolve() {
        return null;
      },
      async queryPermission() {
        return 'granted' as PermissionState;
      },
      async requestPermission() {
        return 'granted' as PermissionState;
      },
    };
    return handle as unknown as FileSystemDirectoryHandle;
  }

  return dirHandle([]);
}

// Import after mocks so DataStore sees the stubbed idb-keyval.
const { DataStore } = await import('./DataStore');
const { RUN_NUMBERS_USED_UP } = await import('@/domain/runName');

function sampleRun(testName: string, id = `id-${testName}`) {
  return {
    id,
    testName,
    status: 'completed' as const,
    gcode: ['G122'],
    sampleProfileId: 'sp-1',
    motionProfileId: 'mp-1',
    sampleProfile: {
      maxForce: 100,
      maxVelocity: 10,
      maxDisplacement: 50,
      sampleWidth: 1,
      sampleThickness: 1,
      serial: 'S',
    },
    motionProfile: { name: 'M', description: '', sets: [] },
    startedAt: new Date(2020, 0, 1).toISOString(),
    completedAt: new Date(2020, 0, 1, 0, 1).toISOString(),
  };
}

describe('DataStore mutex + index integrity', () => {
  let store: InstanceType<typeof DataStore>;

  beforeEach(async () => {
    idb.clear();
    lockedNames.clear();
    store = new DataStore();
    // Bypass chooseDirectory (needs showDirectoryPicker) by restoring a granted handle.
    const root = makeMemoryRoot();
    idb.set('mad.dataDirHandle', root);
    // restoreDirectory verifies permission via handle methods — our fake grants.
    const ok = await store.restoreDirectory();
    // If restore fails permission probe, force-assign for the unit test.
    if (!ok) {
      // @ts-expect-error test access
      store.root = root;
    }
  });

  behaviour(
    {
      id: 'storage.concurrent-creates-all-land',
      covers: 'src/storage/DataStore.ts#createTestRun',
      given: 'twelve test runs created at the same time',
      expect: {
        'all-twelve-listed': 'all twelve appear in the history',
        'distinct-identities': 'each of the twelve has a distinct identity',
      },
      why: { 'all-twelve-listed': 'overlapping saves must not drop a run from the history' },
    },
    async () => {
      // Fire many creates without awaiting each — mutex must not drop rows.
      const names = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(6, '0'));
      await Promise.all(names.map((n) => store.createTestRun(sampleRun(n))));

      const index = await store.getTestRunIndex();
      expect(index).toHaveLength(12);
      const ids = new Set(index.map((r) => r.id));
      expect(ids.size).toBe(12);
    },
  );

  behaviour(
    {
      id: 'storage.failed-delete-reported',
      covers: 'src/storage/DataStore.ts#deleteTestRun',
      given: "a run whose data file cannot be removed (another program holds it open)",
      expect: {
        'delete-fails': 'deleting the run fails with the reason',
        'run-kept': 'the run stays in the history',
      },
      why: { 'delete-fails': 'a delete that did not happen must not read as done' },
    },
    async () => {
      await store.createTestRun(sampleRun('000007'));
      await store.saveTestCsv('000007', 'a,b\n');
      lockedNames.add('000007.csv');

      await expect(store.deleteTestRun('000007')).rejects.toThrow(/in use/);
      expect((await store.getTestRunIndex()).map((r) => r.testName)).toContain('000007');
    },
  );

  behaviour(
    {
      id: 'storage.next-test-name-is-monotonic',
      covers: 'src/storage/DataStore.ts#nextTestName',
      given: 'eight requests for the next test name at the same time',
      expect: {
        'names-differ': 'each request gets a different name',
        'consecutive-block': 'the eight names form a consecutive block',
      },
      why: { 'names-differ': 'two tests started together must not share a name, or one would overwrite the other' },
    },
    async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => store.nextTestName()));
      const nums = results.map((s) => parseInt(s, 10)).sort((a, b) => a - b);
      expect(new Set(nums).size).toBe(8);
      // Contiguous block of 8 distinct names.
      expect(nums[nums.length - 1]! - nums[0]!).toBe(7);
    },
  );

  behaviour(
    {
      id: 'storage.test-name-skips-to-a-floor',
      covers: 'src/storage/DataStore.ts#nextTestName',
      given: 'a test counter at 4, a request for a name numbered at least 701, and then an ordinary request',
      expect: {
        'floor-taken': 'the first name is 000701',
        'numbering-continues': 'the next name is 000702, so the numbers skipped are never handed out',
      },
    },
    async () => {
      idb.set('mad.testCounter', 4);

      expect(await store.nextTestName(701)).toBe('000701');
      expect(await store.nextTestName()).toBe('000702');
    },
  );

  behaviour(
    {
      id: 'storage.test-names-end-at-six-digits',
      covers: 'src/storage/DataStore.ts#nextTestName',
      given: 'the test counter one short of 999999',
      expect: {
        'last-name-given': 'the next test is named 999999',
        'refused-after': 'the test after it gets no name, and the refusal says every test number up to 999999 has been used',
      },
      why: {
        'refused-after':
          'the machine stores a run under six characters, so a seven-digit name would be recorded over the run named by its first six and could never be downloaded',
      },
    },
    async () => {
      idb.set('mad.testCounter', 999_998);

      expect(await store.nextTestName()).toBe('999999');
      await expect(store.nextTestName()).rejects.toThrow(RUN_NUMBERS_USED_UP);
    },
  );

  behaviour(
    {
      id: 'storage.long-numeric-names-ignored',
      covers: 'src/storage/DataStore.ts#nextTestName',
      given: 'a data folder holding run 000005 and a run file named with seven digits, 1000000',
      expect: {
        'numbering-continues': 'the next test is named 000006, one past the highest six-digit run in the folder',
      },
      why: {
        'numbering-continues':
          'a name longer than six digits can never be given out again, so it cannot collide with a new run and must not use up the remaining numbers',
      },
    },
    async () => {
      await store.createTestRun(sampleRun('000005'));
      await store.createTestRun(sampleRun('1000000'));

      expect(await store.nextTestName()).toBe('000006');
    },
  );

  behaviour(
    {
      id: 'storage.set-save-refuses-overwrite-until-asked',
      covers: 'src/storage/DataStore.ts#saveSet',
      given: 'a named motion set already saved in the data folder',
      expect: {
        'second-save-refused': 'saving that name again without overwrite is refused',
        'original-kept': 'the one stored set keeps the contents it was saved with',
        'overwrite-replaces': 'saving with overwrite replaces the stored set, its moves included',
      },
    },
    async () => {
      const set = {
        name: 'Preload',
        executions: 2,
        moves: [
          {
            moveType: 'linear' as const,
            moveParameters: { position: 10, velocity: 5, time: 0 },
          },
        ],
      };
      expect(await store.saveSet(set, false)).toBe(true);
      expect(await store.saveSet({ ...set, executions: 9 }, false)).toBe(false);
      let loaded = await store.getSets();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.executions).toBe(2);

      expect(await store.saveSet({ ...set, executions: 9 }, true)).toBe(true);
      loaded = await store.getSets();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.executions).toBe(9);
      expect(loaded[0]?.moves).toHaveLength(1);
    },
  );

  behaviour(
    {
      id: 'storage.profile-names-sharing-a-file-name-stay-separate',
      covers: 'src/storage/DataStore.ts#saveSampleProfile',
      given: 'two sample profiles saved one after the other, named "AL 1" and "AL underscore 1", whose names reduce to the same file name',
      expect: {
        'both-kept': 'both profiles are listed, each with the limits it was saved with',
        'second-not-taken-as-replacement': 'saving the second without overwrite is accepted as a new profile',
        'replace-targets-own-name': 'replacing the second profile changes only the profile with its exact name',
      },
    },
    async () => {
      const profile = (maxForce: number, serial: string) => ({
        maxForce,
        maxVelocity: 10,
        maxDisplacement: 50,
        sampleWidth: 1,
        sampleThickness: 1,
        serial,
      });
      const entry = (name: string, maxForce: number) => ({
        id: `id-${name}-${maxForce}`,
        name,
        createdAt: new Date(2020, 0, 1).toISOString(),
        profile: profile(maxForce, name),
      });
      expect(await store.saveSampleProfile(entry('AL 1', 10), false)).toBe(true);
      expect(await store.saveSampleProfile(entry('AL_1', 20), false)).toBe(true);
      let byName = new Map((await store.getSampleProfiles()).map((p) => [p.name, p.profile.maxForce]));
      expect(byName).toEqual(new Map([['AL 1', 10], ['AL_1', 20]]));

      expect(await store.saveSampleProfile(entry('AL_1', 30), false)).toBe(false);
      expect(await store.saveSampleProfile(entry('AL_1', 30), true)).toBe(true);
      byName = new Map((await store.getSampleProfiles()).map((p) => [p.name, p.profile.maxForce]));
      expect(byName).toEqual(new Map([['AL 1', 10], ['AL_1', 30]]));
    },
  );

  behaviour(
    {
      id: 'storage.empty-history-rebuilds-from-files',
      covers: 'src/storage/DataStore.ts#getTestRunIndex',
      given: 'two saved runs whose history list has been wiped to an empty list',
      expect: {
        'rebuilt-from-files': 'listing the history rebuilds it from the run files',
        'both-runs-named': 'both saved runs reappear under their own names',
      },
      why: {
        'rebuilt-from-files': 'the on-disk run files are the source of truth, so a wiped list must not hide saved tests',
      },
    },
    async () => {
      await store.createTestRun(sampleRun('000001'));
      await store.createTestRun(sampleRun('000002'));

      // Corrupt/wipe the index by writing an empty list through a parallel path:
      // delete both by rewriting index only via rebuild after wiping file content.
      const dir = await (store as unknown as { subdir: (n: string) => Promise<FileSystemDirectoryHandle> }).subdir(
        'testRuns',
      );
      const fh = await dir.getFileHandle('index.json', { create: true });
      const w = await fh.createWritable();
      await w.write('[]');
      await w.close();

      // getTestRunIndex should detect files and rebuild.
      const index = await store.getTestRunIndex();
      expect(index.length).toBe(2);
      expect(index.map((r) => r.testName).sort()).toEqual(['000001', '000002']);
    },
  );

  behaviour(
    {
      id: 'storage.sd-card-erase-marks-runs-not-downloaded',
      covers: 'src/storage/DataStore.ts#markRunsErasedFromMachine',
      given:
        "three runs, one downloaded, one marked as no longer on the machine by an earlier erase, one neither, then the machine's SD card erased again",
      expect: {
        'only-not-downloaded-marked': 'only the run that was neither is marked, and its name is the one returned',
        'downloaded-untouched': 'the downloaded run is left as it was',
        'first-time-kept': 'the run marked earlier keeps the time of the first erase',
        'history-shows-it': 'the history reads the newly marked run as no longer on the machine, and its ending unchanged',
      },
    },
    async () => {
      await store.createTestRun(sampleRun('000041'));
      await store.createTestRun(sampleRun('000042'));
      await store.createTestRun(sampleRun('000043'));
      await store.updateTestRun('000041', { dataFilePath: 'testRuns/000041.csv' });
      await store.updateTestRun('000042', { erasedFromMachineAt: '2020-01-01T00:00:00.000Z' });

      expect(await store.markRunsErasedFromMachine('2020-02-02T00:00:00.000Z')).toEqual(['000043']);

      expect((await store.getTestRun('000041'))?.erasedFromMachineAt).toBeUndefined();
      expect((await store.getTestRun('000042'))?.erasedFromMachineAt).toBe('2020-01-01T00:00:00.000Z');
      expect((await store.getTestRun('000043'))?.erasedFromMachineAt).toBe('2020-02-02T00:00:00.000Z');
      const index = await store.getTestRunIndex();
      expect(index.find((r) => r.testName === '000043')).toMatchObject({
        status: 'completed',
        downloaded: false,
        erasedFromMachine: true,
      });
      expect(index.find((r) => r.testName === '000041')).toMatchObject({ downloaded: true, erasedFromMachine: false });
    },
  );

  behaviour(
    {
      id: 'storage.update-one-run-keeps-siblings',
      covers: 'src/storage/DataStore.ts#updateTestRun',
      given: 'two completed runs, then the data of one of them downloaded',
      expect: {
        'marked-run-downloaded': 'that run reads downloaded, both on its own and in the history',
        'ending-kept': 'it still reads completed, how it ended',
        'sibling-not-downloaded': 'the other run reads completed and not downloaded',
        'both-remain-listed': 'both runs remain listed',
      },
    },
    async () => {
      await store.createTestRun(sampleRun('000010'));
      await store.createTestRun(sampleRun('000011'));
      await store.updateTestRun('000010', { dataFilePath: 'testRuns/000010.csv', downloadedAt: '2020-01-01T00:05:00.000Z' });

      const a = await store.getTestRun('000010');
      const b = await store.getTestRun('000011');
      expect(a?.dataFilePath).toBe('testRuns/000010.csv');
      expect(a?.status).toBe('completed');
      expect(b?.status).toBe('completed');
      expect(b?.dataFilePath).toBeUndefined();

      const index = await store.getTestRunIndex();
      expect(index.find((r) => r.testName === '000010')).toMatchObject({ status: 'completed', downloaded: true });
      expect(index.find((r) => r.testName === '000011')).toMatchObject({ status: 'completed', downloaded: false });
      expect(index).toHaveLength(2);
    },
  );

  behaviour(
    {
      id: 'storage.run-stored-as-downloaded-reads-completed',
      covers: 'src/storage/DataStore.ts#getTestRun',
      given:
        'a run record and its history row stored by an earlier version of the app with the single status "downloaded" in place of how the run ended',
      expect: {
        'record-reads-completed-downloaded': 'the run reads completed, with its data file still named',
        'row-reads-completed-downloaded': 'its history row reads completed and downloaded',
        'rewritten-on-update': 'the next change to the run saves it in the current layout',
      },
    },
    async () => {
      const dir = await (store as unknown as { subdir: (n: string) => Promise<FileSystemDirectoryHandle> }).subdir(
        'testRuns',
      );
      const write = async (name: string, value: unknown) => {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(JSON.stringify(value));
        await w.close();
      };
      const legacy = { ...sampleRun('000030'), status: 'downloaded', dataFilePath: 'testRuns/000030.csv' };
      await write('000030.json', legacy);
      await write('index.json', [{ id: legacy.id, testName: legacy.testName, startedAt: legacy.startedAt, status: 'downloaded' }]);

      const run = await store.getTestRun('000030');
      expect(run).toMatchObject({ status: 'completed', dataFilePath: 'testRuns/000030.csv' });
      expect((await store.getTestRunIndex())[0]).toMatchObject({ status: 'completed', downloaded: true });

      await store.updateTestRun('000030', { errorMessage: 'noted' });
      const saved = JSON.parse(await (await (await dir.getFileHandle('000030.json')).getFile()).text()) as { status: string };
      const savedIndex = JSON.parse(await (await (await dir.getFileHandle('index.json')).getFile()).text()) as unknown[];
      expect(saved.status).toBe('completed');
      expect(savedIndex).toEqual([expect.objectContaining({ status: 'completed', downloaded: true })]);
    },
  );
  // Issue #171: this used to return silently, which is why a nightly whose run
  // record had gone missing looked like a 120 s badge timeout.
  behaviour(
    {
      id: 'storage.update-missing-run-reported',
      covers: 'src/storage/DataStore.ts#updateTestRun',
      given: 'one saved run, then an update for a run that has no record',
      expect: {
        'reports-not-saved': 'the update reports that nothing was saved',
        'no-record-invented': 'no record is created for the missing run',
        'history-unchanged': 'the history still lists only the saved run, unchanged',
        'existing-run-reports-saved': 'an update to the saved run reports that it was saved',
      },
    },
    async () => {
      await store.createTestRun(sampleRun('000020'));

      await expect(store.updateTestRun('000099', { status: 'completed' })).resolves.toBe(false);
      expect(await store.getTestRun('000099')).toBeNull();
      const index = await store.getTestRunIndex();
      expect(index.map((r) => r.testName)).toEqual(['000020']);
      expect(index[0]?.status).toBe('completed');

      await expect(store.updateTestRun('000020', { status: 'error' })).resolves.toBe(true);
    },
  );
});


describe('DataStore settings', () => {
  let store: InstanceType<typeof DataStore>;

  beforeEach(async () => {
    idb.clear();
    store = new DataStore();
    idb.set('mad.dataDirHandle', makeMemoryRoot());
    await store.restoreDirectory();
  });

  behaviour(
    {
      id: 'storage.settings-merge',
      covers: 'src/storage/DataStore.ts#updateSettings',
      given: 'a data folder with a GitHub token saved, then a change that saves one setting and removes another',
      expect: {
        'saved-kept': 'a setting the change does not mention is kept',
        'removed-gone': 'a setting the change removes is gone when the settings are read back',
      },
    },
    async () => {
      await store.updateSettings({ githubToken: 'ghp_one' });
      await store.updateSettings({ githubToken: undefined });
      expect(await store.readSettings()).toEqual({});
      await store.updateSettings({ githubToken: 'ghp_two' });
      await store.updateSettings({});
      expect((await store.readSettings()).githubToken).toBe('ghp_two');
    },
  );

  behaviour(
    {
      id: 'storage.settings-need-folder',
      covers: 'src/storage/DataStore.ts#updateSettings',
      given: 'no data folder is open',
      expect: {
        'read-empty': 'reading the settings finds none',
        'save-refused': 'saving a setting is refused with a message asking for a data folder',
      },
    },
    async () => {
      const empty = new DataStore();
      expect(await empty.readSettings()).toEqual({});
      await expect(empty.updateSettings({ githubToken: 'ghp_x' })).rejects.toThrow(/Choose a data folder/);
    },
  );
});

describe('data folder names in a bug report', () => {
  behaviour(
    {
      id: 'storage.report-lists-only-folder-names',
      covers: 'src/diagnostics/report.ts#dataFolderNames',
      given: 'a data folder named mad-e2e opened, then a save into it failing because the disk is full',
      expect: {
        'only-folder': 'the bug report lists mad-e2e as the only data folder name',
      },
      why: {
        'only-folder': 'the report shows the folder names it will publish, so anything else listed there misleads the reviewer',
      },
    },
    async () => {
      const { clearLog, logSnapshot } = await import('@/diagnostics/log');
      const { dataFolderNames } = await import('@/diagnostics/report');
      clearLog();
      const memory = makeMemoryRoot();
      const full = Object.assign(Object.create(memory) as FileSystemDirectoryHandle, {
        name: 'mad-e2e',
        getDirectoryHandle: async () => {
          throw new DOMException('The disk is full.', 'QuotaExceededError');
        },
      });
      idb.clear();
      idb.set('mad.dataDirHandle', full);
      const store = new DataStore();
      expect(await store.restoreDirectory()).toBe(true);
      const entry = {
        id: 'sp',
        name: 'AL',
        createdAt: '',
        profile: { maxForce: 1, maxVelocity: 1, maxDisplacement: 1, sampleWidth: 1, sampleThickness: 1, serial: 'AL' },
      };
      await expect(store.saveSampleProfile(entry)).rejects.toThrow(/disk is full/);
      await new Promise((r) => setTimeout(r, 0));

      const entries = logSnapshot().entries;
      expect(entries.some((e) => e.cat === 'fs' && e.level === 'error')).toBe(true);
      expect(dataFolderNames({ log: { entries } })).toEqual(['mad-e2e']);
    },
  );
});
