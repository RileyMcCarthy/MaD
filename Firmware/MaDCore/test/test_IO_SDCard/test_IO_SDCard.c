// Native Unity unit-test suite for src/IO/IO_SDCard.c
//
// Self-contained suite per the project test harness:
//  - #include the module under test by relative path (its peers — lib_staticQueue,
//    HAL mocks — are compiled/linked globally; we use the REAL static queue).
//  - We provide our OWN IO_SDCard_config (the real Config/IO_SDCard_config.c is NOT
//    compiled into this suite) so the suite does not depend on app_monitor / app_motion.
//  - File I/O uses real temp files under ./test/sd/ with per-test cleanup.
//
// IMPORTANT harness note: this suite defines its own main()/setUp()/tearDown() as a
// folder-isolated suite is expected to. See the coverage report for the harness caveat
// on this branch.

#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <unistd.h> /* rmdir — tearing down the provisioned-directory fixture */

#include "HAL_lock.h"
#include "../../src/DEV/Config/dev_nvram_machineProfile.h"

// ---- The card refusing to remove a file -------------------------------------------
// The module removes files with remove(); in this suite it reaches the card through
// this stand-in, which refuses the one path a test names, as a card can refuse one.
static const char *refusedRemovalPath = NULL;
static int test_sd_remove(const char *path)
{
    if ((refusedRemovalPath != NULL) && (strcmp(path, refusedRemovalPath) == 0))
    {
        return -1;
    }
    return remove(path);
}

// ---- Module under test (pulled in by source include) --------------------------------
#define remove test_sd_remove
#include "../../src/IO/IO_SDCard.c"
#undef remove

// mock_propeller2.c provides these (test root, auto-linked):
extern void HAL_lock_mock_reset(void);

// IO_Debug.h emits DEBUG_* output guarded by _stdio_debug_lock.
// mock_propeller2.c does NOT define it; the suite owns it.
extern int _stdio_debug_lock; /* shared in mock_propeller2.c */

// -------------------------------------------------------------------------------------
// Test-local config (replaces the real Config/IO_SDCard_config.c).
// One entry per IO_SDCARD_CHANNEL_* (SAMPLE_DATA, GCODE, PROFILE).
// We use a small item type and a small queue so we can force full/empty deterministically.
// -------------------------------------------------------------------------------------
typedef struct
{
    uint32_t a;
    uint32_t b;
} test_item_S;

#define TEST_ITEM_SIZE (sizeof(test_item_S))
#define TEST_QUEUE_LEN 4u // circular buffer of 4 slots => holds 3 usable items

static test_item_S sampleBuffer[TEST_QUEUE_LEN];
static test_item_S gcodeBuffer[TEST_QUEUE_LEN];

// nameFormat: single %s for the base name; land files in the existing ./test/sd/ dir.
static const char sampleNameFormat[] = "./test/sd/iosd_sample_%s.bin";
static const char gcodeNameFormat[] = "./test/sd/iosd_gcode_%s.bin";

// A path nested under directories that do NOT exist — the shape the real channel
// configs use (`<mount>/gcode/%s.bin`) on a card that has never held a test.
static const char nestedNameFormat[] = "./test/sd/iosd_fresh/gcode/%s.bin";
static const char nestedFilePath[] = "./test/sd/iosd_fresh/gcode/unit.bin";

// The profile channel carries the REAL machine profile record, so a profile
// that outgrows what the channel can stage fails here, not on the bench.
static MachineProfile profileBuffer[TEST_QUEUE_LEN];
static const char profileNameFormat[] = "./test/sd/iosd_profile_%s.bin";

// The module declares `extern IO_SDCard_config_S IO_SDCard_config;` — define it here.
IO_SDCard_config_S IO_SDCard_config = {
    {
        {sampleBuffer, TEST_QUEUE_LEN, TEST_ITEM_SIZE, sampleNameFormat, IO_SDCARD_CONTENT_RUN},
        {gcodeBuffer, TEST_QUEUE_LEN, TEST_ITEM_SIZE, gcodeNameFormat, IO_SDCARD_CONTENT_RUN},
        {profileBuffer, TEST_QUEUE_LEN, sizeof(MachineProfile), profileNameFormat, IO_SDCARD_CONTENT_MACHINE},
    },
};

// Resolved temp file paths (computed from nameFormat for cleanup / direct fopen checks).
static char sampleFilePath[255];
static char gcodeFilePath[255];
static char profileFilePath[255];

// -------------------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------------------
static const char *const TEST_BASE_NAME = "unit";

static void buildPaths(void)
{
    snprintf(sampleFilePath, sizeof(sampleFilePath), sampleNameFormat, TEST_BASE_NAME);
    snprintf(gcodeFilePath, sizeof(gcodeFilePath), gcodeNameFormat, TEST_BASE_NAME);
    snprintf(profileFilePath, sizeof(profileFilePath), profileNameFormat, TEST_BASE_NAME);
}

static void removeTempFiles(void)
{
    remove(sampleFilePath);
    remove(gcodeFilePath);
    remove(profileFilePath);
}

// Delete the whole provisioned tree so the nested test always starts from "these
// directories do not exist" — the condition that made the bug invisible on a dev
// machine (where a previous run had already created them) and fatal in CI.
static void removeNestedTree(void)
{
    remove(nestedFilePath);
    rmdir("./test/sd/iosd_fresh/gcode");
    rmdir("./test/sd/iosd_fresh");
}

// The erase fixture: a card laid out as the machine lays it out, the recordings in
// test/, the programs in gcode/ and the machine profile beside them, plus a file of
// someone else's and a folder a run id with a '/' made inside test/.
#define ERASE_ROOT "./test/sd/iosd_erase"
static const char eraseSampleFormat[] = ERASE_ROOT "/test/%s.bin";
static const char eraseGcodeFormat[] = ERASE_ROOT "/gcode/%s.bin";
static const char eraseProfileFormat[] = ERASE_ROOT "/%s.bin";
static const char *const eraseRunFiles[] = {
    ERASE_ROOT "/test/001201.bin",
    ERASE_ROOT "/test/001202.bin",
    ERASE_ROOT "/test/q37p/t.bin",
    ERASE_ROOT "/gcode/001201.bin",
    ERASE_ROOT "/gcode/001202.bin",
    ERASE_ROOT "/gcode/q37p/g.bin",
};
#define ERASE_RUN_FILE_COUNT (sizeof(eraseRunFiles) / sizeof(eraseRunFiles[0]))
static const char eraseProfilePath[] = ERASE_ROOT "/profile.bin";
static const char eraseKeptPath[] = ERASE_ROOT "/notes.txt";

static void removeEraseTree(void)
{
    for (uint32_t i = 0U; i < ERASE_RUN_FILE_COUNT; i++)
    {
        remove(eraseRunFiles[i]);
    }
    remove(ERASE_ROOT "/test/late.bin");
    remove(eraseProfilePath);
    remove(eraseKeptPath);
    rmdir(ERASE_ROOT "/test/q37p");
    rmdir(ERASE_ROOT "/gcode/q37p");
    rmdir(ERASE_ROOT "/test");
    rmdir(ERASE_ROOT "/gcode");
    rmdir(ERASE_ROOT);
}

static bool fileExists(const char *path)
{
    FILE *f = fopen(path, "rb");
    if (f != NULL)
    {
        fclose(f);
    }
    return f != NULL;
}

static bool folderExists(const char *path)
{
    DIR *dir = opendir(path);
    if (dir != NULL)
    {
        closedir(dir);
    }
    return dir != NULL;
}

static bool folderEmpty(const char *path)
{
    DIR *dir = opendir(path);
    TEST_ASSERT_NOT_NULL(dir);
    uint32_t entries = 0U;
    const struct dirent *entry;
    while ((entry = readdir(dir)) != NULL)
    {
        if ((strcmp(entry->d_name, ".") != 0) && (strcmp(entry->d_name, "..") != 0))
        {
            entries++;
        }
    }
    closedir(dir);
    return entries == 0U;
}

static void writeBytes(const char *path, const char *text)
{
    FILE *f = fopen(path, "wb");
    TEST_ASSERT_NOT_NULL(f);
    TEST_ASSERT_EQUAL_UINT(1u, (unsigned)fwrite(text, strlen(text), 1, f));
    fclose(f);
}

static void readBytes(const char *path, char *text, size_t size)
{
    (void)memset(text, 0, size);
    FILE *f = fopen(path, "rb");
    TEST_ASSERT_NOT_NULL(f);
    (void)fread(text, 1, size - 1U, f);
    fclose(f);
}

// Lay the fixture card out and point the channels at it.
static void makeEraseTree(void)
{
    removeEraseTree();
    TEST_ASSERT_EQUAL_INT(0, mkdir(ERASE_ROOT, 0777));
    TEST_ASSERT_EQUAL_INT(0, mkdir(ERASE_ROOT "/test", 0777));
    TEST_ASSERT_EQUAL_INT(0, mkdir(ERASE_ROOT "/gcode", 0777));
    TEST_ASSERT_EQUAL_INT(0, mkdir(ERASE_ROOT "/test/q37p", 0777));
    TEST_ASSERT_EQUAL_INT(0, mkdir(ERASE_ROOT "/gcode/q37p", 0777));
    for (uint32_t i = 0U; i < ERASE_RUN_FILE_COUNT; i++)
    {
        writeBytes(eraseRunFiles[i], "run");
    }
    writeBytes(eraseProfilePath, "the machine profile");
    writeBytes(eraseKeptPath, "kept");
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_SAMPLE_DATA].nameFormat = eraseSampleFormat;
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = eraseGcodeFormat;
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_PROFILE].nameFormat = eraseProfileFormat;
}

static uint32_t runFilesLeft(void)
{
    uint32_t left = 0U;
    for (uint32_t i = 0U; i < ERASE_RUN_FILE_COUNT; i++)
    {
        left += fileExists(eraseRunFiles[i]) ? 1U : 0U;
    }
    return left;
}

// Run the LOGGER cog until the erase ends (bounded: it takes one step a cycle).
static void runUntilErased(void)
{
    for (uint32_t i = 0U; (i < 200U) && IO_SDCard_isErasing(); i++)
    {
        IO_SDCard_run();
    }
    TEST_ASSERT_FALSE(IO_SDCard_isErasing());
}

// Pump the state machine N times.
static void runN(uint32_t n)
{
    for (uint32_t i = 0; i < n; i++)
    {
        IO_SDCard_run();
    }
}

// Write `count` known items directly to a channel file so READ-mode tests have data.
static void seedFile(const char *path, uint32_t count)
{
    FILE *f = fopen(path, "wb");
    TEST_ASSERT_NOT_NULL(f);
    for (uint32_t i = 0; i < count; i++)
    {
        test_item_S item = {.a = i, .b = i * 10u + 1u};
        TEST_ASSERT_EQUAL_UINT(1u, (unsigned)fwrite(&item, TEST_ITEM_SIZE, 1, f));
    }
    fclose(f);
}

// Read back the whole channel file into caller buffer; returns item count.
static uint32_t readFileItems(const char *path, test_item_S *out, uint32_t maxItems)
{
    FILE *f = fopen(path, "rb");
    if (f == NULL)
    {
        return 0;
    }
    uint32_t n = (uint32_t)fread(out, TEST_ITEM_SIZE, maxItems, f);
    fclose(f);
    return n;
}

// -------------------------------------------------------------------------------------
// setUp / tearDown
// -------------------------------------------------------------------------------------
void setUp(void)
{
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create();
    int lock = HAL_lock_create();
    buildPaths();
    removeTempFiles();
    removeNestedTree();
    IO_SDCard_init(lock); // resets state to INIT, file=NULL, eof=false, queues empty
}

void tearDown(void)
{
    removeTempFiles();
    removeNestedTree();
    // The nested-path test repoints this channel; restore it here rather than at
    // the end of that test, so a failed assertion (Unity longjmps out) cannot
    // leak the override into every test that runs after it.
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = gcodeNameFormat;
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_SAMPLE_DATA].nameFormat = sampleNameFormat;
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_PROFILE].nameFormat = profileNameFormat;
    refusedRemovalPath = NULL;
    removeEraseTree();
}

// =====================================================================================
// Public API guard / boundary tests (no run loop)
// =====================================================================================

static void test_open_rejects_out_of_range_channel(void)
{
    VIBES_TEST("sd.open-unknown-channel-refused",
               "src/IO/IO_SDCard.c#IO_SDCard_open",
               "a request to open an SD channel that does not exist");
    VIBES_EXPECT("refused", "the request is refused");
    TEST_ASSERT_FALSE(IO_SDCard_open(IO_SDCARD_CHANNEL_COUNT, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
}

static void test_close_rejects_out_of_range_channel(void)
{
    VIBES_TEST("sd.close-unknown-channel-refused",
               "src/IO/IO_SDCard.c#IO_SDCard_close",
               "a request to close an SD channel that does not exist");
    VIBES_EXPECT("refused", "the request is refused");
    TEST_ASSERT_FALSE(IO_SDCard_close(IO_SDCARD_CHANNEL_COUNT));
}

static void test_isClosed_true_after_init_and_false_for_bad_channel(void)
{
    VIBES_TEST("sd.closed-after-init",
               "src/IO/IO_SDCard.c#IO_SDCard_isClosed",
               "the SD card layer just started, and a query for an unknown channel");
    VIBES_EXPECT("all-closed", "every SD channel reports closed");
    VIBES_EXPECT("unknown-not-closed", "the unknown channel reports not closed");
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    // Out of range -> returns default false.
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_COUNT));
}

static void test_push_size_mismatch_rejected(void)
{
    VIBES_TEST("sd.push-wrong-size-refused",
               "src/IO/IO_SDCard.c#IO_SDCard_push",
               "a record whose size does not match an SD channel open for writing, then one that does");
    VIBES_EXPECT("mismatch-refused", "the mismatched record is refused");
    VIBES_EXPECT("match-accepted", "the matching record is accepted");
    test_item_S item = {.a = 1, .b = 2};
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    // Wrong size -> rejected, no enqueue.
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_SAMPLE_DATA, &item, TEST_ITEM_SIZE - 1u));
    // Correct size -> accepted.
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_SAMPLE_DATA, &item, TEST_ITEM_SIZE));
    // Out of range channel -> rejected.
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_COUNT, &item, TEST_ITEM_SIZE));
}

// =====================================================================================
// Queue limits: push/popMultiple against the REAL static queue
// =====================================================================================

static void test_push_until_full_boundary(void)
{
    VIBES_TEST("sd.push-refused-when-full",
               "src/IO/IO_SDCard.c#IO_SDCard_push",
               "an SD channel open for writing, filled to its usable capacity before the card has taken any record, then one more record");
    VIBES_EXPECT("further-record-refused", "the further record is refused");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    // Circular buffer of TEST_QUEUE_LEN slots holds TEST_QUEUE_LEN-1 usable items.
    uint32_t usable = TEST_QUEUE_LEN - 1u;
    for (uint32_t i = 0; i < usable; i++)
    {
        test_item_S item = {.a = i, .b = i};
        TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &item, TEST_ITEM_SIZE));
    }
    // One more must fail (full).
    test_item_S overflow = {.a = 0xDEAD, .b = 0xBEEF};
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &overflow, TEST_ITEM_SIZE));
}

static void test_popMultiple_counts_and_guards(void)
{
    VIBES_TEST("sd.pop-multiple-clamps-to-available",
               "src/IO/IO_SDCard.c#IO_SDCard_popMultiple",
               "three records read from an SD file and waiting, and a request for more than three");
    VIBES_EXPECT("clamped-to-waiting", "only the three records are returned");
    VIBES_EXPECT("in-order", "the records come back in file order");
    VIBES_EXPECT("channel-emptied", "the channel is left empty");
    uint32_t usable = TEST_QUEUE_LEN - 1u; // 3
    seedFile(sampleFilePath, usable);
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_READ));
    runN(3); // INIT->OPEN->ACTIVE, then one read fills the queue

    test_item_S out[TEST_QUEUE_LEN] = {0};
    // Ask for more than available -> get exactly `usable`.
    uint32_t got = IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, out, TEST_QUEUE_LEN);
    TEST_ASSERT_EQUAL_UINT32(usable, got);
    TEST_ASSERT_EQUAL_UINT32(0u, out[0].a);
    TEST_ASSERT_EQUAL_UINT32(1u, out[0].b);
    TEST_ASSERT_EQUAL_UINT32(usable - 1u, out[usable - 1u].a);

    // Empty now -> returns 0.
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, out, TEST_QUEUE_LEN));

    // Guard paths: NULL buffer, zero maxCount, bad channel.
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, NULL, 1u));
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, out, 0u));
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_COUNT, out, 1u));
}

// =====================================================================================
// State machine: WRITE session open -> active -> close (file content verified)
// =====================================================================================

static void test_write_session_opens_flushes_and_closes(void)
{
    VIBES_TEST("sd.write-session-lands-and-closes",
               "src/IO/IO_SDCard.c#IO_SDCard_run",
               "an SD write session opened, three records pushed, then a close");
    VIBES_EXPECT("session-open", "the channel reports open with no failed open remembered");
    VIBES_EXPECT("records-land", "the records land on the card in the order pushed");
    VIBES_EXPECT("reports-closed", "the channel then reports closed");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));

    // run #1: stage enable, INIT->OPEN entry fopen("wb"); run #2: OPEN->ACTIVE.
    runN(2);
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_FALSE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_SAMPLE_DATA));

    // Queue a few items, then run so processWrite() drains them to the file.
    for (uint32_t i = 0; i < 3u; i++)
    {
        test_item_S item = {.a = 100u + i, .b = 200u + i};
        TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_SAMPLE_DATA, &item, TEST_ITEM_SIZE));
    }
    runN(1); // ACTIVE: processWrite drains queue to file + fflush

    // File should now contain the 3 items (fflush makes them visible).
    test_item_S readBack[8] = {0};
    uint32_t n = readFileItems(sampleFilePath, readBack, 8);
    TEST_ASSERT_EQUAL_UINT32(3u, n);
    TEST_ASSERT_EQUAL_UINT32(100u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(202u, readBack[2].b);

    // Request close; WRITE close requires queue empty (it is) -> ACTIVE->CLOSE->INIT.
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    runN(3); // stage disable -> ACTIVE->CLOSE (entry fclose) -> CLOSE->INIT
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
}

static void test_write_close_flushes_remaining_queue_on_close(void)
{
    VIBES_TEST("sd.close-flushes-remaining-records",
               "src/IO/IO_SDCard.c#IO_SDCard_run",
               "records waiting for an SD write, and a close requested before those records have been written");
    VIBES_EXPECT_WHY("waiting-records-written",
                     "the waiting records are written to the card before the file is shut",
                     "a test's last samples and G-code would otherwise be lost when the session ends");
    VIBES_EXPECT("reports-closed", "the channel then reports closed");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2); // INIT->OPEN->ACTIVE

    // Push items but DO NOT run an active cycle to drain them; request close in the
    // same turn. close requires queueEmpty to transition; the entry action for CLOSE
    // flushes remaining data via processWrite before fclose. We must reach an ACTIVE
    // cycle that drains the queue first (queueEmpty gate), so:
    for (uint32_t i = 0; i < 2u; i++)
    {
        test_item_S item = {.a = i, .b = i + 7u};
        TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &item, TEST_ITEM_SIZE));
    }
    IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE);

    // run: processWrite drains queue (queueEmpty becomes true next stageInputs);
    // need enough cycles for disable+empty gate to fire then CLOSE->INIT.
    runN(4);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    test_item_S readBack[8] = {0};
    uint32_t n = readFileItems(gcodeFilePath, readBack, 8);
    TEST_ASSERT_EQUAL_UINT32(2u, n);
    TEST_ASSERT_EQUAL_UINT32(8u, readBack[1].b);
}

// Regression: `fopen(path, "wb")` creates the file but not the directories above
// it, so on a card that has never held a test — a freshly formatted SD, or the
// SIL emulator's SD root in a clean checkout — every WRITE open failed with
// ENOENT. The G-code for a test was therefore never stored, the run executed
// zero moves and never completed. It reproduced only on a virgin card, which is
// why it never showed on a dev machine and failed every CI run.
static void test_write_open_provisions_missing_directories(void)
{
    VIBES_TEST("sd.write-creates-missing-directories",
               "src/IO/IO_SDCard.c#IO_SDCard_private_ensureDirectories",
               "a write to an SD path whose directories do not yet exist");
    VIBES_EXPECT_WHY("directories-created",
                     "the directories are created and the write session opens",
                     "the first write on a freshly formatted card must create the card layout or the G-code for a test is never stored");
    VIBES_EXPECT("records-land", "the records land in the file");
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = nestedNameFormat;

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2); // INIT->OPEN (provision path, then fopen "wb") -> ACTIVE
    TEST_ASSERT_FALSE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    const test_item_S item = {.a = 42u, .b = 43u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &item, TEST_ITEM_SIZE));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(4); // drain queue, then ACTIVE->CLOSE (flush + fclose) -> INIT
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    // The data reached the file, not just the open succeeding.
    test_item_S readBack[2] = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(nestedFilePath, readBack, 2));
    TEST_ASSERT_EQUAL_UINT32(42u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(43u, readBack[0].b);
}

// A READ open must NOT conjure directories: a missing file has to keep failing,
// or `lastOpenFailed` stops meaning anything for the download path.
static void test_read_open_does_not_provision_directories(void)
{
    VIBES_TEST("sd.read-leaves-missing-path-failed",
               "src/IO/IO_SDCard.c#IO_SDCard_private_entryAction",
               "a read of an SD path whose directories do not exist");
    VIBES_EXPECT_WHY("open-fails",
                     "the open fails",
                     "a missing file on the download path must stay missing so a failed open is visible");
    VIBES_EXPECT("reports-closed", "the channel reports closed");
    VIBES_EXPECT("path-left-uncreated", "the directories are left uncreated");
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = nestedNameFormat;

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_READ));
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    FILE *const probe = fopen(nestedFilePath, "rb");
    TEST_ASSERT_NULL(probe);
}

// =====================================================================================
// State machine: open failure (nonexistent directory) latches lastOpenFailed
// =====================================================================================

static void test_open_failure_latches(void)
{
    VIBES_TEST("sd.open-failure-latches",
               "src/IO/IO_SDCard.c#IO_SDCard_lastOpenFailed",
               "a read of a file that is not on the SD card");
    VIBES_EXPECT("reports-closed", "the channel reports closed");
    VIBES_EXPECT("failure-remembered", "the failed open is remembered");
    VIBES_EXPECT("not-open", "the channel does not report its file open");
    // Base name that resolves to a path in a directory that does not exist (READ mode
    // "rb" of a missing file fails). Use READ so fopen returns NULL deterministically.
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "does_not_exist_xyz", IO_SDCARD_MODE_READ));
    // run: INIT->OPEN (fopen "rb" of missing file -> NULL), exit OPEN latches failure,
    // getDesiredState OPEN with file==NULL -> back to INIT.
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_TRUE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_FALSE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_SAMPLE_DATA));

    // lastOpenFailed bad channel -> false.
    TEST_ASSERT_FALSE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_COUNT));
}

static void test_open_reported_once_the_file_is_open(void)
{
    VIBES_TEST("sd.open-once-the-card-has-the-file",
               "src/IO/IO_SDCard.c#IO_SDCard_isOpen",
               "a read of a file that is on the SD card, before and after the card's own loop has opened it, then closed");
    VIBES_EXPECT_WHY("not-open-while-waiting",
                     "the channel reports neither open nor closed while the open is waiting",
                     "a test starts taking moves only once its program file is open on the card");
    VIBES_EXPECT("open-once-opened", "the channel reports open once the card has opened the file");
    VIBES_EXPECT("not-open-after-close", "after the close it reports closed and not open");
    seedFile(gcodeFilePath, 1u);
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_READ));
    TEST_ASSERT_FALSE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(3);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_COUNT));
}

static void test_open_clears_previous_failure_flag(void)
{
    VIBES_TEST("sd.open-clears-previous-failure",
               "src/IO/IO_SDCard.c#IO_SDCard_open",
               "a remembered failed SD open, then a new open requested");
    VIBES_EXPECT("failure-forgotten",
                 "the remembered failure is cleared immediately, before the channel is next serviced");
    // First a failing open to latch the flag.
    IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "does_not_exist_xyz", IO_SDCARD_MODE_READ);
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_SAMPLE_DATA));

    // A fresh open() must clear lastOpenFailed immediately (before any run).
    IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE);
    TEST_ASSERT_FALSE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
}

// =====================================================================================
// State machine: READ session fills queue from file, reports EOF/readDone
// =====================================================================================

static void test_read_session_fills_queue_and_reports_done(void)
{
    VIBES_TEST("sd.read-done-when-file-exhausted",
               "src/IO/IO_SDCard.c#IO_SDCard_isReadDone",
               "an SD file of two records, opened for read and read to its end");
    VIBES_EXPECT("not-done-while-waiting", "the read reports not done while the records still wait");
    VIBES_EXPECT("records-as-stored", "both records come back unchanged, in file order");
    VIBES_EXPECT("done-once-taken", "the read reports done after both records are taken");
    // Seed file with 2 items (< usable capacity 3) so EOF is hit in one processRead.
    seedFile(sampleFilePath, 2u);

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_READ));
    runN(2); // INIT->OPEN (fopen "rb") -> ACTIVE
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_FALSE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_SAMPLE_DATA));

    // One ACTIVE cycle: processRead fills queue until full or EOF. With 2 items it hits
    // EOF (fread returns 0 on the 3rd attempt), so eof becomes true but queue has 2 items.
    runN(1);

    // Not done yet: queue still has items.
    TEST_ASSERT_FALSE(IO_SDCard_isReadDone(IO_SDCARD_CHANNEL_SAMPLE_DATA));

    test_item_S out = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, &out, 1u));
    TEST_ASSERT_EQUAL_UINT32(0u, out.a);
    TEST_ASSERT_EQUAL_UINT32(1u, out.b); // seeded b = i*10+1 => for i=0 -> 1
    TEST_ASSERT_EQUAL_UINT32(1u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_SAMPLE_DATA, &out, 1u));
    TEST_ASSERT_EQUAL_UINT32(1u, out.a);
    TEST_ASSERT_EQUAL_UINT32(11u, out.b); // i=1 -> 1*10+1

    // Now EOF + empty queue -> read done.
    TEST_ASSERT_TRUE(IO_SDCard_isReadDone(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    // Bad channel -> false.
    TEST_ASSERT_FALSE(IO_SDCard_isReadDone(IO_SDCARD_CHANNEL_COUNT));
}

// =====================================================================================
// readDirectEx: direct synchronous read with seek + status codes
// =====================================================================================

static void test_readDirect_ok_with_seek_offset(void)
{
    VIBES_TEST("sd.direct-read-from-offset",
               "src/IO/IO_SDCard.c#IO_SDCard_readDirectEx",
               "an SD file of five records, reading two of them starting at the third");
    VIBES_EXPECT("records-from-offset", "the third and fourth records come back, in file order");
    VIBES_EXPECT("reports-success", "the read reports success");
    seedFile(sampleFilePath, 5u); // items 0..4

    test_item_S out[3] = {0};
    IO_SDCard_readDirectStatus_E status = (IO_SDCard_readDirectStatus_E)0xFF;
    // Read 2 items starting at index 2.
    uint32_t n = IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, out, 2u, 2u, &status);
    TEST_ASSERT_EQUAL_UINT32(2u, n);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_READDIRECT_STATUS_OK, status);
    TEST_ASSERT_EQUAL_UINT32(2u, out[0].a);
    TEST_ASSERT_EQUAL_UINT32(21u, out[0].b); // i=2 -> 2*10+1
    TEST_ASSERT_EQUAL_UINT32(3u, out[1].a);

    // Non-Ex convenience wrapper returns same count.
    test_item_S out2[2] = {0};
    TEST_ASSERT_EQUAL_UINT32(2u, IO_SDCard_readDirect(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, out2, 0u, 2u));
    TEST_ASSERT_EQUAL_UINT32(0u, out2[0].a);
}

static void test_readDirect_file_error_when_missing(void)
{
    VIBES_TEST("sd.direct-read-missing-file",
               "src/IO/IO_SDCard.c#IO_SDCard_readDirectEx",
               "a direct read of an SD file that is not on the card");
    VIBES_EXPECT("no-records", "the read returns no records");
    VIBES_EXPECT("reports-file-error", "the read reports a file error");
    test_item_S out[1] = {0};
    IO_SDCard_readDirectStatus_E status = IO_SDCARD_READDIRECT_STATUS_OK;
    uint32_t n = IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, "missing_file_zzz", out, 0u, 1u, &status);
    TEST_ASSERT_EQUAL_UINT32(0u, n);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_READDIRECT_STATUS_FILE_ERROR, status);
}

static void test_readDirect_guard_paths(void)
{
    VIBES_TEST("sd.direct-read-guards",
               "src/IO/IO_SDCard.c#IO_SDCard_readDirectEx",
               "a direct SD read with an unknown channel, no place for the records, or a count of zero");
    VIBES_EXPECT("no-records", "the read returns no records");
    test_item_S out[1] = {0};
    IO_SDCard_readDirectStatus_E status = IO_SDCARD_READDIRECT_STATUS_OK;

    // Bad channel.
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_COUNT, TEST_BASE_NAME, out, 0u, 1u, &status));
    // NULL buffer.
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, NULL, 0u, 1u, &status));
    // Zero itemCount.
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, out, 0u, 0u, &status));
}

static void test_readDirect_returns_zero_past_eof_but_status_ok(void)
{
    VIBES_TEST("sd.direct-read-past-end-is-ok",
               "src/IO/IO_SDCard.c#IO_SDCard_readDirectEx",
               "a direct read starting past the last record of an SD file");
    VIBES_EXPECT("no-records", "the read returns no records");
    VIBES_EXPECT_WHY("reports-success",
                     "the read reports success",
                     "seeking past the last sample is a valid empty range, so paging through a file can end without treating the last page as an error");
    seedFile(sampleFilePath, 2u);
    test_item_S out[2] = {0};
    IO_SDCard_readDirectStatus_E status = (IO_SDCard_readDirectStatus_E)0xFF;
    // Seek to index 5 (past EOF): fseek succeeds, fread returns 0 -> OK + 0 items.
    uint32_t n = IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, out, 5u, 2u, &status);
    TEST_ASSERT_EQUAL_UINT32(0u, n);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_READDIRECT_STATUS_OK, status);
}

static void test_readDirect_busy_while_write_active(void)
{
    VIBES_TEST("sd.direct-read-busy-during-write",
               "src/IO/IO_SDCard.c#IO_SDCard_readDirectEx",
               "an SD channel already open for write, then a direct read of the same channel");
    VIBES_EXPECT("no-records", "the read returns no records");
    VIBES_EXPECT_WHY("reports-busy",
                     "the read reports the channel busy",
                     "the SD card cannot serve a download of a file that is still being written");
    // Open SAMPLE_DATA in WRITE mode and drive to ACTIVE.
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2); // INIT->OPEN->ACTIVE, mode=WRITE, state != INIT

    // readDirect on the same channel must report BUSY (state != INIT && mode WRITE).
    test_item_S out[1] = {0};
    IO_SDCard_readDirectStatus_E status = (IO_SDCard_readDirectStatus_E)0xFF;
    uint32_t n = IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, TEST_BASE_NAME, out, 0u, 1u, &status);
    TEST_ASSERT_EQUAL_UINT32(0u, n);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_READDIRECT_STATUS_BUSY, status);

    // Cleanup: close it so tearDown removes the file.
    IO_SDCard_close(IO_SDCARD_CHANNEL_SAMPLE_DATA);
    runN(3);
}

// =====================================================================================
// open + push + close issued together, before the LOGGER cog has run (the profile save).
// =====================================================================================

static void test_open_push_close_before_the_logger_runs(void)
{
    VIBES_TEST("sd.save-issued-in-one-go",
               "src/IO/IO_SDCard.c#IO_SDCard_close",
               "an open, a record and a close requested together, before the card's own loop has run once, as a profile save does");
    VIBES_EXPECT_WHY("record-stored",
                     "the record is written to the card and the file is closed",
                     "the close must not be mistaken for one of an idle channel just because the open has not been taken yet");
    VIBES_EXPECT("not-closed-early", "the channel does not report closed until the record is on the card");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    test_item_S item = {.a = 0x12, .b = 0x34};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &item, TEST_ITEM_SIZE));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    runN(8);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    test_item_S readBack[2] = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(gcodeFilePath, readBack, 2));
    TEST_ASSERT_EQUAL_UINT32(0x12u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(0x34u, readBack[0].b);
}

// =====================================================================================
// close()-while-INIT must not latch disable (documented bug-guard in close()).
// =====================================================================================

static void test_close_while_init_is_noop(void)
{
    VIBES_TEST("sd.close-while-idle-is-harmless",
               "src/IO/IO_SDCard.c#IO_SDCard_close",
               "a close of an SD channel that is already idle, then a later write session");
    VIBES_EXPECT("idle-close-accepted", "the close of the idle channel is accepted and leaves it idle");
    VIBES_EXPECT_WHY("later-write-stored",
                     "the later write still stores its records on the card",
                     "a close requested while idle must not shut the next write before any records have been stored");
    // Channel starts INIT. close() succeeds and leaves it idle.
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    // Now a real WRITE session: open, push a move, close, run — file must contain the
    // item (not be truncated by a stuck disable from the prior redundant close).
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2); // -> ACTIVE
    test_item_S item = {.a = 0x55, .b = 0xAA};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, &item, TEST_ITEM_SIZE));
    runN(1); // drain to file
    IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE);
    runN(4);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));

    test_item_S readBack[2] = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(gcodeFilePath, readBack, 2));
    TEST_ASSERT_EQUAL_UINT32(0x55u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(0xAAu, readBack[0].b);
}

// =====================================================================================
// The machine profile through its own channel, as dev_nvram saves it.
// =====================================================================================

// Returns the size of the file at `path` in bytes, or -1 when it cannot be opened.
static long fileSize(const char *path)
{
    FILE *f = fopen(path, "rb");
    if (f == NULL)
    {
        return -1;
    }
    (void)fseek(f, 0, SEEK_END);
    const long size = ftell(f);
    fclose(f);
    return size;
}

static void test_profile_save_lands_whole_and_closes(void)
{
    VIBES_TEST("sd.profile-save-lands-whole",
               "src/IO/IO_SDCard.c#IO_SDCard_run",
               "a full machine profile saved through the card's profile channel, then a close");
    VIBES_EXPECT_WHY("record-stored",
                     "the whole profile is on the card, byte for byte",
                     "the machine boots on the profile it reads back, and a record of any other length is read as unusable");
    VIBES_EXPECT("reports-closed", "the channel then reports closed");
    /* A distinct value in every byte, so a short or shifted record cannot pass. */
    MachineProfile profile;
    uint8_t *const bytes = (uint8_t *)&profile;
    for (size_t i = 0U; i < sizeof(profile); i++)
    {
        bytes[i] = (uint8_t)(i + 1U);
    }

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_PROFILE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2); // -> ACTIVE
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_PROFILE, &profile, sizeof(profile)));
    runN(1); // drain to file
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_PROFILE));
    runN(4);

    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_PROFILE));
    TEST_ASSERT_EQUAL_INT32((long)sizeof(MachineProfile), fileSize(profileFilePath));
    MachineProfile readBack;
    (void)memset(&readBack, 0, sizeof(readBack));
    FILE *f = fopen(profileFilePath, "rb");
    TEST_ASSERT_NOT_NULL(f);
    TEST_ASSERT_EQUAL_UINT(1u, (unsigned)fread(&readBack, sizeof(readBack), 1, f));
    fclose(f);
    TEST_ASSERT_EQUAL_MEMORY(&profile, &readBack, sizeof(profile));
}

// =====================================================================================
// Sessions: every open starts a new file, and a record belongs to the session it was
// given to.
// =====================================================================================

static void test_an_open_over_an_open_upload_starts_a_new_file(void)
{
    VIBES_TEST("sd.open-replaces-an-open-session",
               "src/IO/IO_SDCard.c#IO_SDCard_open",
               "a program file still open for writing from an upload that was given up, then a new program file opened, given a record and closed");
    VIBES_EXPECT_WHY("old-file-keeps-its-own",
                     "the earlier file holds only the records given before the new open",
                     "a program that was given up must never collect the moves of the next one");
    VIBES_EXPECT("new-file-holds-its-own", "the new file holds the record given after its open");
    VIBES_EXPECT_WHY("reports-closed",
                     "the channel reports closed once the new file is written",
                     "a test start waits for this before it reads the program back");
    char abandonedPath[255];
    snprintf(abandonedPath, sizeof(abandonedPath), gcodeNameFormat, "gone");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, "gone", IO_SDCARD_MODE_WRITE));
    runN(2); // -> ACTIVE
    const test_item_S abandoned = {.a = 1u, .b = 2u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&abandoned, TEST_ITEM_SIZE));
    runN(1); // written to the abandoned file

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    const test_item_S fresh = {.a = 7u, .b = 8u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&fresh, TEST_ITEM_SIZE));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(10);

    test_item_S readBack[4] = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(abandonedPath, readBack, 4));
    TEST_ASSERT_EQUAL_UINT32(1u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(gcodeFilePath, readBack, 4));
    TEST_ASSERT_EQUAL_UINT32(7u, readBack[0].a);
    TEST_ASSERT_EQUAL_UINT32(8u, readBack[0].b);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    remove(abandonedPath);
}

/* A path the card cannot create: one of its directories is a plain file. */
static const char blockerFilePath[] = "./test/sd/iosd_blocker";
static const char blockedNameFormat[] = "./test/sd/iosd_blocker/%s.bin";

static void test_records_of_a_failed_open_never_reach_the_next_file(void)
{
    VIBES_TEST("sd.failed-open-discards-its-records",
               "src/IO/IO_SDCard.c#IO_SDCard_push",
               "records given to a write session whose file cannot be opened, then a new session on the same channel");
    VIBES_EXPECT_WHY("later-records-refused",
                     "once the open has failed, further records for that session are refused",
                     "the sender learns the program cannot be stored before it asks to run it");
    VIBES_EXPECT_WHY("next-file-holds-only-its-own",
                     "the next session's file holds only its own records",
                     "moves of a program that was never stored must never run as part of the next test");
    FILE *const blocker = fopen(blockerFilePath, "wb");
    TEST_ASSERT_NOT_NULL(blocker);
    fclose(blocker);
    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = blockedNameFormat;

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    const test_item_S stale = {.a = 66u, .b = 66u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&stale, TEST_ITEM_SIZE));
    runN(2); // the open fails
    TEST_ASSERT_TRUE(IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&stale, TEST_ITEM_SIZE));

    IO_SDCard_config.channelConfig[IO_SDCARD_CHANNEL_GCODE].nameFormat = gcodeNameFormat;
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    const test_item_S own = {.a = 5u, .b = 6u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&own, TEST_ITEM_SIZE));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(8);

    test_item_S readBack[4] = {0};
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(gcodeFilePath, readBack, 4));
    TEST_ASSERT_EQUAL_UINT32(5u, readBack[0].a);
    remove(blockerFilePath);
}

static void test_records_are_refused_without_an_open_write_session(void)
{
    VIBES_TEST("sd.records-need-an-open-write",
               "src/IO/IO_SDCard.c#IO_SDCard_push",
               "a record given to an SD channel that was never opened, and one given after its write session was closed");
    VIBES_EXPECT_WHY("refused-before-open",
                     "the record given before any open is refused",
                     "a record with no file to go to would be written into whichever file is opened next");
    VIBES_EXPECT("refused-after-close", "the record given after the close is refused");
    const test_item_S item = {.a = 3u, .b = 4u};
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&item, TEST_ITEM_SIZE));

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&item, TEST_ITEM_SIZE));
    runN(4);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE));
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&item, TEST_ITEM_SIZE));
}

static void test_records_of_an_upload_cannot_be_taken_as_reads(void)
{
    VIBES_TEST("sd.write-records-not-readable",
               "src/IO/IO_SDCard.c#IO_SDCard_popMultiple",
               "records given to a channel open for writing, waiting to be written, and a request to take records from it");
    VIBES_EXPECT_WHY("nothing-taken",
                     "no record is handed out",
                     "a test only runs moves read back from its own program file, never moves still on their way to the card");
    VIBES_EXPECT("records-still-written", "the records are still written to the card once the channel runs");
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, TEST_BASE_NAME, IO_SDCARD_MODE_WRITE));
    const test_item_S item = {.a = 9u, .b = 10u};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, (void *)&item, TEST_ITEM_SIZE));

    test_item_S out[TEST_QUEUE_LEN] = {0};
    TEST_ASSERT_EQUAL_UINT32(0u, IO_SDCard_popMultiple(IO_SDCARD_CHANNEL_GCODE, out, TEST_QUEUE_LEN));

    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE));
    runN(8);
    TEST_ASSERT_EQUAL_UINT32(1u, readFileItems(gcodeFilePath, out, TEST_QUEUE_LEN));
    TEST_ASSERT_EQUAL_UINT32(9u, out[0].a);
}

// =====================================================================================
// REWRITE: a file written over in place is never seen empty.
// =====================================================================================

static void fillProfile(MachineProfile *profile, uint8_t seed)
{
    uint8_t *const bytes = (uint8_t *)profile;
    for (size_t i = 0U; i < sizeof(*profile); i++)
    {
        bytes[i] = (uint8_t)(seed + i);
    }
}

static void readProfile(MachineProfile *profile)
{
    (void)memset(profile, 0, sizeof(*profile));
    FILE *f = fopen(profileFilePath, "rb");
    TEST_ASSERT_NOT_NULL(f);
    TEST_ASSERT_EQUAL_UINT(1u, (unsigned)fread(profile, sizeof(*profile), 1, f));
    fclose(f);
}

static void test_rewrite_keeps_the_old_profile_until_the_new_one_is_written(void)
{
    VIBES_TEST("sd.rewrite-never-empties-the-file",
               "src/IO/IO_SDCard.c#IO_SDCard_run",
               "a machine profile on the card, opened to be written over, while open with the new profile not yet written, and after it is written and closed");
    VIBES_EXPECT_WHY("old-whole-while-open",
                     "while the new profile is on its way, the card still holds the old profile in full",
                     "a reset at any moment of a save must boot on the old profile or the new one, never on the defaults");
    VIBES_EXPECT("new-whole-after", "once it is written and closed, the card holds the new profile in full");
    MachineProfile oldProfile;
    MachineProfile newProfile;
    MachineProfile onCard;
    fillProfile(&oldProfile, 1U);
    fillProfile(&newProfile, 101U);
    FILE *f = fopen(profileFilePath, "wb");
    TEST_ASSERT_NOT_NULL(f);
    TEST_ASSERT_EQUAL_UINT(1u, (unsigned)fwrite(&oldProfile, sizeof(oldProfile), 1, f));
    fclose(f);

    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_PROFILE, TEST_BASE_NAME, IO_SDCARD_MODE_REWRITE));
    runN(2); // the file is open
    TEST_ASSERT_TRUE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_PROFILE));
    TEST_ASSERT_EQUAL_INT32((long)sizeof(MachineProfile), fileSize(profileFilePath));
    readProfile(&onCard);
    TEST_ASSERT_EQUAL_MEMORY(&oldProfile, &onCard, sizeof(onCard));

    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_PROFILE, &newProfile, sizeof(newProfile)));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_PROFILE));
    runN(6);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_PROFILE));
    TEST_ASSERT_EQUAL_INT32((long)sizeof(MachineProfile), fileSize(profileFilePath));
    readProfile(&onCard);
    TEST_ASSERT_EQUAL_MEMORY(&newProfile, &onCard, sizeof(onCard));
}

static void test_rewrite_creates_a_missing_file(void)
{
    VIBES_TEST("sd.rewrite-creates-missing-file",
               "src/IO/IO_SDCard.c#IO_SDCard_run",
               "a machine profile written over a card that has no profile file yet");
    VIBES_EXPECT("profile-stored", "the file is created and holds the profile in full");
    MachineProfile profile;
    MachineProfile onCard;
    fillProfile(&profile, 7U);
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_PROFILE, TEST_BASE_NAME, IO_SDCARD_MODE_REWRITE));
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_PROFILE, &profile, sizeof(profile)));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_PROFILE));
    runN(8);
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_PROFILE));
    readProfile(&onCard);
    TEST_ASSERT_EQUAL_MEMORY(&profile, &onCard, sizeof(onCard));
}

// =====================================================================================
// Erasing the card's runs
// =====================================================================================

static void test_erase_removes_every_run_and_keeps_the_rest(void)
{
    VIBES_TEST("sd.erase-removes-runs",
               "src/IO/IO_SDCard.c#IO_SDCard_erase",
               "a card holding recordings and programs, one run in a folder of its own, the machine profile and a file of someone else's, erased");
    VIBES_EXPECT("runs-removed", "every recording and program is removed, the folder inside the run folders with them");
    VIBES_EXPECT_WHY("run-folders-empty",
                     "the recordings and programs folders are there afterwards, empty",
                     "the next run's files go straight into them");
    VIBES_EXPECT("profile-kept", "the machine profile is kept, byte for byte");
    VIBES_EXPECT("others-kept", "a file outside the run folders is kept");
    VIBES_EXPECT("count-reported", "the erase reports done, with the number of files it removed");
    makeEraseTree();

    TEST_ASSERT_TRUE(IO_SDCard_erase());
    runUntilErased();

    TEST_ASSERT_EQUAL_UINT32(0U, runFilesLeft());
    TEST_ASSERT_FALSE(folderExists(ERASE_ROOT "/test/q37p"));
    TEST_ASSERT_FALSE(folderExists(ERASE_ROOT "/gcode/q37p"));
    TEST_ASSERT_TRUE(folderEmpty(ERASE_ROOT "/test"));
    TEST_ASSERT_TRUE(folderEmpty(ERASE_ROOT "/gcode"));
    char text[64];
    readBytes(eraseProfilePath, text, sizeof(text));
    TEST_ASSERT_EQUAL_STRING("the machine profile", text);
    readBytes(eraseKeptPath, text, sizeof(text));
    TEST_ASSERT_EQUAL_STRING("kept", text);
    IO_SDCard_eraseStatus_S status;
    IO_SDCard_getEraseStatus(&status);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_ERASE_DONE, status.state);
    TEST_ASSERT_EQUAL_UINT32(ERASE_RUN_FILE_COUNT, status.filesRemoved);
}

static void test_erase_refuses_the_card_while_it_runs(void)
{
    VIBES_TEST("sd.erase-holds-the-card",
               "src/IO/IO_SDCard.c#IO_SDCard_erase",
               "an erase of the card's runs under way");
    VIBES_EXPECT("opens-refused", "every request to open a file on the card is refused");
    VIBES_EXPECT("reads-busy", "a read of a recording reports the card busy");
    VIBES_EXPECT("second-erase-refused", "a second erase is refused");
    VIBES_EXPECT("status-erasing", "the erase reports itself under way");
    VIBES_EXPECT("card-free-after", "once it has ended, a file opens again");
    makeEraseTree();

    TEST_ASSERT_TRUE(IO_SDCard_erase());
    TEST_ASSERT_TRUE(IO_SDCard_isErasing());
    TEST_ASSERT_FALSE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "001203", IO_SDCARD_MODE_WRITE));
    TEST_ASSERT_FALSE(IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, "001203", IO_SDCARD_MODE_WRITE));
    TEST_ASSERT_FALSE(IO_SDCard_open(IO_SDCARD_CHANNEL_PROFILE, "profile", IO_SDCARD_MODE_REWRITE));
    test_item_S out[1];
    IO_SDCard_readDirectStatus_E readStatus = IO_SDCARD_READDIRECT_STATUS_OK;
    TEST_ASSERT_EQUAL_UINT32(0U, IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA, "001201", out, 0U, 1U, &readStatus));
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_READDIRECT_STATUS_BUSY, readStatus);
    TEST_ASSERT_FALSE(IO_SDCard_erase());
    IO_SDCard_eraseStatus_S status;
    IO_SDCard_getEraseStatus(&status);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_ERASE_ERASING, status.state);

    runUntilErased();
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "001203", IO_SDCARD_MODE_WRITE));
}

static void test_erase_waits_for_an_open_file_to_close(void)
{
    VIBES_TEST("sd.erase-closes-open-files-first",
               "src/IO/IO_SDCard.c#IO_SDCard_erase",
               "a recording open on the card with samples still waiting to be written, when an erase is asked for");
    VIBES_EXPECT_WHY("file-closed-then-removed",
                     "the recording is written out and closed, then removed with the other runs",
                     "a file is never removed while it is open");
    VIBES_EXPECT("count-includes-it", "the count of files removed includes it");
    VIBES_EXPECT("no-more-samples", "the recording takes no more samples once the erase is asked for");
    makeEraseTree();
    static const char latePath[] = ERASE_ROOT "/test/late.bin";
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "late", IO_SDCARD_MODE_WRITE));
    runN(2);
    test_item_S item = {.a = 1U, .b = 2U};
    TEST_ASSERT_TRUE(IO_SDCard_push(IO_SDCARD_CHANNEL_SAMPLE_DATA, &item, TEST_ITEM_SIZE));

    TEST_ASSERT_TRUE(IO_SDCard_erase());
    TEST_ASSERT_FALSE(IO_SDCard_push(IO_SDCARD_CHANNEL_SAMPLE_DATA, &item, TEST_ITEM_SIZE));
    runUntilErased();

    TEST_ASSERT_FALSE(fileExists(latePath));
    TEST_ASSERT_TRUE(IO_SDCard_isClosed(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    IO_SDCard_eraseStatus_S status;
    IO_SDCard_getEraseStatus(&status);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_ERASE_DONE, status.state);
    TEST_ASSERT_EQUAL_UINT32(ERASE_RUN_FILE_COUNT + 1U, status.filesRemoved);
}

static void test_erase_stops_at_a_file_the_card_will_not_remove(void)
{
    VIBES_TEST("sd.erase-failure-reported",
               "src/IO/IO_SDCard.c#IO_SDCard_erase",
               "an erase of a card that refuses to remove one of the programs");
    VIBES_EXPECT("reported-failed", "the erase reports that it failed and names the program it stopped at");
    VIBES_EXPECT("file-left", "that program is left on the card");
    VIBES_EXPECT("count-matches", "the count of files removed is the number actually gone");
    VIBES_EXPECT("profile-kept", "the machine profile is kept");
    VIBES_EXPECT_WHY("card-usable",
                     "the card is usable afterwards: the run folders are there and a new recording opens",
                     "the operator can carry on testing and erase again later");
    makeEraseTree();
    refusedRemovalPath = ERASE_ROOT "/gcode/001202.bin";

    TEST_ASSERT_TRUE(IO_SDCard_erase());
    runUntilErased();

    IO_SDCard_eraseStatus_S status;
    IO_SDCard_getEraseStatus(&status);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_ERASE_FAILED, status.state);
    TEST_ASSERT_EQUAL_STRING(refusedRemovalPath, status.failedPath);
    TEST_ASSERT_TRUE(fileExists(refusedRemovalPath));
    TEST_ASSERT_EQUAL_UINT32(ERASE_RUN_FILE_COUNT - runFilesLeft(), status.filesRemoved);
    TEST_ASSERT_TRUE(fileExists(eraseProfilePath));
    TEST_ASSERT_TRUE(folderExists(ERASE_ROOT "/test"));
    TEST_ASSERT_TRUE(folderExists(ERASE_ROOT "/gcode"));
    TEST_ASSERT_TRUE(IO_SDCard_open(IO_SDCARD_CHANNEL_SAMPLE_DATA, "001203", IO_SDCARD_MODE_WRITE));
    runN(2);
    TEST_ASSERT_TRUE(IO_SDCard_isOpen(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    TEST_ASSERT_TRUE(IO_SDCard_close(IO_SDCARD_CHANNEL_SAMPLE_DATA));
    runN(3);
    remove(ERASE_ROOT "/test/001203.bin");
}

static void test_erase_makes_a_missing_run_folder(void)
{
    VIBES_TEST("sd.erase-makes-missing-folder",
               "src/IO/IO_SDCard.c#IO_SDCard_erase",
               "an erase of a card that has never held a program, so has no programs folder");
    VIBES_EXPECT("done", "the erase reports done");
    VIBES_EXPECT("folder-made", "the programs folder is there afterwards, empty");
    makeEraseTree();
    remove(ERASE_ROOT "/gcode/001201.bin");
    remove(ERASE_ROOT "/gcode/001202.bin");
    remove(ERASE_ROOT "/gcode/q37p/g.bin");
    rmdir(ERASE_ROOT "/gcode/q37p");
    TEST_ASSERT_EQUAL_INT(0, rmdir(ERASE_ROOT "/gcode"));

    TEST_ASSERT_TRUE(IO_SDCard_erase());
    runUntilErased();

    IO_SDCard_eraseStatus_S status;
    IO_SDCard_getEraseStatus(&status);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_ERASE_DONE, status.state);
    TEST_ASSERT_TRUE(folderEmpty(ERASE_ROOT "/gcode"));
}

// =====================================================================================
// Runner
// =====================================================================================
int main(void)
{
    UNITY_BEGIN();

    RUN_TEST(test_open_rejects_out_of_range_channel);
    RUN_TEST(test_close_rejects_out_of_range_channel);
    RUN_TEST(test_isClosed_true_after_init_and_false_for_bad_channel);
    RUN_TEST(test_push_size_mismatch_rejected);

    RUN_TEST(test_push_until_full_boundary);
    RUN_TEST(test_popMultiple_counts_and_guards);

    RUN_TEST(test_write_session_opens_flushes_and_closes);
    RUN_TEST(test_write_close_flushes_remaining_queue_on_close);
    RUN_TEST(test_write_open_provisions_missing_directories);
    RUN_TEST(test_read_open_does_not_provision_directories);

    RUN_TEST(test_open_failure_latches);
    RUN_TEST(test_open_reported_once_the_file_is_open);
    RUN_TEST(test_open_clears_previous_failure_flag);

    RUN_TEST(test_read_session_fills_queue_and_reports_done);

    RUN_TEST(test_readDirect_ok_with_seek_offset);
    RUN_TEST(test_readDirect_file_error_when_missing);
    RUN_TEST(test_readDirect_guard_paths);
    RUN_TEST(test_readDirect_returns_zero_past_eof_but_status_ok);
    RUN_TEST(test_readDirect_busy_while_write_active);

    RUN_TEST(test_profile_save_lands_whole_and_closes);

    RUN_TEST(test_close_while_init_is_noop);
    RUN_TEST(test_open_push_close_before_the_logger_runs);

    RUN_TEST(test_an_open_over_an_open_upload_starts_a_new_file);
    RUN_TEST(test_records_of_a_failed_open_never_reach_the_next_file);
    RUN_TEST(test_records_are_refused_without_an_open_write_session);
    RUN_TEST(test_records_of_an_upload_cannot_be_taken_as_reads);
    RUN_TEST(test_rewrite_keeps_the_old_profile_until_the_new_one_is_written);
    RUN_TEST(test_rewrite_creates_a_missing_file);

    RUN_TEST(test_erase_removes_every_run_and_keeps_the_rest);
    RUN_TEST(test_erase_refuses_the_card_while_it_runs);
    RUN_TEST(test_erase_waits_for_an_open_file_to_close);
    RUN_TEST(test_erase_stops_at_a_file_the_card_will_not_remove);
    RUN_TEST(test_erase_makes_a_missing_run_folder);

    return UNITY_END();
}
