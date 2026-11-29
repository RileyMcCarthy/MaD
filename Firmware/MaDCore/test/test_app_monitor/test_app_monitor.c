// Unity unit-test suite for src/APP/app_monitor.c
//
// app_monitor aggregates per-tick sensor measurements (force/position/time/setpoint),
// drives a small SD-card logging state machine, and exposes thread-safe getters plus
// force/displacement limit flags derived from a loaded sample profile.
//
// The module reads ALL of its inputs once per app_monitor_run() (input snapshot),
// then acts on that snapshot. So: set double return values BEFORE the run() that
// snapshots them, and drive run() the right number of cycles.
//
// Library/ (lib_timer, lib_utility) are compiled for real and used for real.
// All peer dependencies below are local test doubles controllable via static globals.

#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdarg.h>
#include <stdio.h>

#include "HAL_lock.h"
#include "app_gauge.h"          // app_gauge_coord_E
#include "dev_forceGauge_config.h" // dev_forceGauge_channel_E
#include "IO_SDCard.h"          // IO_SDCard_channel_E, IO_SDCard_mode_E

#include "app_monitor.h"

/**********************************************************************
 * Shared HAL mock (test/mock_propeller2.c)
 **********************************************************************/
extern void HAL_lock_mock_reset(void);
extern uint32_t global_timeus; // microseconds; HAL_time_getUs() returns this
extern int _stdio_debug_lock; /* shared in mock_propeller2.c */          // app_monitor.c's DEBUG_INFO path locks this

/**********************************************************************
 * Test doubles for peer dependencies
 **********************************************************************/

/* --- app_gauge --- */
static int32_t dbl_force_machine;     // app_gauge_getForce(MACHINE)
static int32_t dbl_position_machine;  // app_gauge_getPosition(MACHINE)
static int32_t dbl_gaugeForce_mN;     // app_gauge_getGaugeForce_mN()
static int32_t dbl_gaugeLength_nm;    // app_gauge_getGaugeLength_nm()

int32_t app_gauge_getForce(app_gauge_coord_E coord)
{
    TEST_ASSERT_EQUAL_INT(APP_GAUGE_COORD_MACHINE, coord);
    return dbl_force_machine;
}
int32_t app_gauge_getPosition(app_gauge_coord_E coord)
{
    TEST_ASSERT_EQUAL_INT(APP_GAUGE_COORD_MACHINE, coord);
    return dbl_position_machine;
}
int32_t app_gauge_getGaugeForce_mN(void) { return dbl_gaugeForce_mN; }
int32_t app_gauge_getGaugeLength_nm(void) { return dbl_gaugeLength_nm; }

/* --- dev_forceGauge --- */
static uint32_t dbl_forceIndex; // dev_forceGauge_getIndex(MAIN)
uint32_t dev_forceGauge_getIndex(dev_forceGauge_channel_E channel)
{
    TEST_ASSERT_EQUAL_INT(DEV_FORCEGAUGE_CHANNEL_MAIN, channel);
    return dbl_forceIndex;
}

/* --- app_motion --- */
static int32_t dbl_setpoint;  // app_motion_getSetpoint() -- the move's destination
static int32_t dbl_commanded; // app_motion_getCommandedPosition() -- the trajectory now
int32_t app_motion_getSetpoint(void) { return dbl_setpoint; }
int32_t app_motion_getCommandedPosition(void) { return dbl_commanded; }

/* --- app_testManagement --- */
static bool dbl_testRunning; // app_testManagement_isRunning()
bool app_testManagement_isRunning(void) { return dbl_testRunning; }

/* --- IO_SDCard --- */
static int dbl_open_calls;
static bool dbl_open_returns;             // controllable success/failure of open
static IO_SDCard_channel_E dbl_open_lastChannel;
static char dbl_open_lastName[64];
static IO_SDCard_mode_E dbl_open_lastMode;

static int dbl_push_calls;
static IO_SDCard_channel_E dbl_push_lastChannel;
static uint32_t dbl_push_lastSize;
static app_monitor_sample_t dbl_push_lastSample;

static int dbl_close_calls;
static IO_SDCard_channel_E dbl_close_lastChannel;

/* The LOGGER cog's verdict on the last open: a new open request clears it, and
 * the cog sets it a few ticks later if the file could not be opened. */
static bool dbl_lastOpenFailed;
bool IO_SDCard_lastOpenFailed(IO_SDCard_channel_E channel)
{
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_CHANNEL_SAMPLE_DATA, channel);
    return dbl_lastOpenFailed;
}

bool IO_SDCard_open(IO_SDCard_channel_E channel, const char *fileName, IO_SDCard_mode_E mode)
{
    dbl_open_calls++;
    dbl_lastOpenFailed = false;
    dbl_open_lastChannel = channel;
    dbl_open_lastMode = mode;
    if (fileName != NULL)
    {
        strncpy(dbl_open_lastName, fileName, sizeof(dbl_open_lastName) - 1);
        dbl_open_lastName[sizeof(dbl_open_lastName) - 1] = '\0';
    }
    return dbl_open_returns;
}
/* The queue this stands in for refuses when it is full -- the LOGGER cog not
 * draining, a slow card, a card that errored. Returning an unconditional true
 * made every backpressure path in app_monitor untestable by construction, so
 * the drop accounting it now does could not have been written against it. */
static bool dbl_push_returns = true;
bool IO_SDCard_push(IO_SDCard_channel_E channel, void *data, uint32_t size)
{
    dbl_push_calls++;
    dbl_push_lastChannel = channel;
    dbl_push_lastSize = size;
    if (data != NULL && size <= sizeof(dbl_push_lastSample))
    {
        memcpy(&dbl_push_lastSample, data, size);
    }
    return dbl_push_returns;
}
/* Whether the recording channel has closed. */
static bool dbl_sampleClosed = true;
bool IO_SDCard_isClosed(IO_SDCard_channel_E channel)
{
    (void)channel;
    return dbl_sampleClosed;
}
bool IO_SDCard_close(IO_SDCard_channel_E channel)
{
    dbl_close_calls++;
    dbl_close_lastChannel = channel;
    return true;
}

/* --- dev_cogManager introspection + app_notification peer mocks (app_monitor now
 * reports per-cog stack usage and emits notifications). No-op stubs so the suite
 * links; the existing assertions don't cover the new introspection path. */
#include "dev_cogManager.h"
#include "app_notification.h"
uint32_t dev_cogManager_getStackSize(dev_cogManager_channel_E channel) { (void)channel; return 0; }
uint32_t dev_cogManager_getStackPeak(dev_cogManager_channel_E channel) { (void)channel; return 0; }
const char *dev_cogManager_getName(dev_cogManager_channel_E channel) { (void)channel; return ""; }
/* Recorded, not discarded: "how many times did this fire" is the whole claim
 * for a once-per-run notice on a 1 kHz cog. */
static int dbl_notify_calls;
static app_notification_type_E dbl_notify_lastType;
static char dbl_notify_lastMessage[APP_NOTIFICATION_MAX_MESSAGE_SIZE];
void app_notification_send(app_notification_type_E type, const char *format, ...)
{
    dbl_notify_calls++;
    dbl_notify_lastType = type;
    va_list args;
    va_start(args, format);
    (void)vsnprintf(dbl_notify_lastMessage, sizeof(dbl_notify_lastMessage), format, args);
    va_end(args);
}

/**********************************************************************
 * Module under test (compiled in via #include of the .c)
 **********************************************************************/
#include "../../src/APP/app_monitor.c"

/**********************************************************************
 * Helpers
 **********************************************************************/

#define TEST_LOCK 1 /* HAL_lock_create() hands out 0,1,...; setUp creates _stdio_debug_lock=0 then this */

static void reset_doubles(void)
{
    dbl_force_machine = 0;
    dbl_position_machine = 0;
    dbl_gaugeForce_mN = 0;
    dbl_gaugeLength_nm = 0;
    dbl_forceIndex = 0;
    dbl_commanded = 0;
    dbl_testRunning = false;

    dbl_open_calls = 0;
    dbl_open_returns = true;
    dbl_lastOpenFailed = false;
    dbl_open_lastChannel = (IO_SDCard_channel_E)0;
    dbl_open_lastName[0] = '\0';
    dbl_open_lastMode = IO_SDCARD_MODE_WRITE;

    dbl_push_calls = 0;
    dbl_push_returns = true;
    dbl_push_lastChannel = (IO_SDCard_channel_E)0;
    dbl_push_lastSize = 0;
    memset(&dbl_push_lastSample, 0, sizeof(dbl_push_lastSample));

    dbl_notify_calls = 0;
    dbl_notify_lastType = APP_NOTIFICATION_TYPE_MESSAGE;
    dbl_notify_lastMessage[0] = '\0';

    dbl_close_calls = 0;
    dbl_close_lastChannel = (IO_SDCard_channel_E)0;
    dbl_sampleClosed = true;
}

void setUp(void)
{
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create(); /* id 0; DEBUG_INFO path needs a real lock */
    int lock = HAL_lock_create();          /* id 1 -> TEST_LOCK */
    reset_doubles();
    global_timeus = 0;
    app_monitor_init(lock);
}

void tearDown(void) {}

/* Drive the test into the RUNNING logging state. Leaves testRunning = true. */
static void enterRunning(uint32_t startTimeUs)
{
    app_monitor_setTestName("test_file");
    dbl_open_returns = true;
    dbl_testRunning = true;
    global_timeus = startTimeUs;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_RUNNING, app_monitor_data.loggingState);
}

/* Advance the load cell by one reading, which is what makes app_monitor write. */
static void oneMoreSample(void)
{
    dbl_forceIndex = app_monitor_data.input.forceIndex + 1;
    app_monitor_run();
}

/**********************************************************************
 * Tests: input snapshot + sample derivation
 **********************************************************************/

/* sample fields are derived from the snapshot minus gauge offsets / start time. */
void test_sample_derivation_subtracts_offsets_and_starttime(void)
{
    VIBES_TEST("monitor.sample-frame-subtracts-gauge-zeros",
               "src/APP/app_monitor.c#app_monitor_private_processSample",
               "machine force, position and setpoint with a non-zero gauge force and gauge length, and no test running");
    VIBES_EXPECT_WHY("force-zero-removed",
                     "the gauge force is subtracted from sample force",
                     "a tensile test is judged in sample coordinates, so force subtracts the gauge zero");
    VIBES_EXPECT_WHY("length-zero-removed",
                     "the gauge length is subtracted from sample position and target",
                     "a tensile test is judged in sample coordinates, so extension subtracts the gauge zero");
    dbl_force_machine = 5000;
    dbl_position_machine = 12000;
    dbl_commanded = 15000;
    dbl_gaugeForce_mN = 1200;
    dbl_gaugeLength_nm = 2000;
    global_timeus = 0; /* startTime stays 0 (no test running) */
    dbl_testRunning = false;

    app_monitor_run();

    /* sample.force = force - gaugeForce_mN */
    TEST_ASSERT_EQUAL_INT32(5000 - 1200, app_monitor_data.sample.force);
    /* sample.position = position - gaugeLength_nm */
    TEST_ASSERT_EQUAL_INT32(12000 - 2000, app_monitor_data.sample.position);
    /* sample.setpoint = setpoint - gaugeLength_nm */
    TEST_ASSERT_EQUAL_INT32(15000 - 2000, app_monitor_data.sample.setpoint);
    /* startTime is 0 here, so sample.time == input.time */
    TEST_ASSERT_EQUAL_UINT32(0U, app_monitor_data.sample.time);
}

/* When a test starts the startTime latches input.time, so subsequent sample.time is relative. */
void test_sample_time_is_relative_to_test_start(void)
{
    VIBES_TEST("monitor.sample-time-from-test-start",
               "src/APP/app_monitor.c#app_monitor_private_processSample",
               "a test that started at a known clock time, then a later reading");
    VIBES_EXPECT_WHY("elapsed-since-start",
                     "a sample timestamp is the elapsed microseconds since the test started",
                     "sample timestamps share a common origin at test start so overlays and CSV align");
    /* Tick 1: start a test at t = 1_000_000 us -> startTime latches there. */
    enterRunning(1000000U);
    TEST_ASSERT_EQUAL_UINT32(1000000U, app_monitor_data.startTime);

    /* Tick 2: time advances; sample.time should be (now - startTime). */
    global_timeus = 1000000U + 750U;
    app_monitor_run();
    TEST_ASSERT_EQUAL_UINT32(750U, app_monitor_data.sample.time);
}

/* Outputs mirror the raw (machine-frame) input force/position, not the sample frame. */
void test_setOutput_publishes_raw_machine_force_and_position(void)
{
    VIBES_TEST("monitor.live-outputs-are-machine-frame",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "a machine force and position with a non-zero gauge-force zero and gauge length");
    VIBES_EXPECT_WHY("machine-frame-published",
                     "the force and position published to the rest of the machine equal the machine readings",
                     "frame-level tension and travel limits are judged in machine coordinates");
    dbl_force_machine = 8888;
    dbl_position_machine = -4321;
    dbl_gaugeForce_mN = 1000;  /* should NOT affect out.force */
    dbl_gaugeLength_nm = 500;  /* should NOT affect out.position */

    app_monitor_run();

    TEST_ASSERT_EQUAL_INT32(8888, app_monitor_data.out.force);
    TEST_ASSERT_EQUAL_INT32(-4321, app_monitor_data.out.position);
}

/**********************************************************************
 * Tests: request processing (sample profile)
 **********************************************************************/

void test_setSampleProfile_loads_on_run_and_is_readable(void)
{
    VIBES_TEST("monitor.sample-profile-loads-on-cycle",
               "src/APP/app_monitor.c#app_monitor_setSampleProfile",
               "a sample profile with force, displacement, width and thickness, submitted before a monitor cycle");
    VIBES_EXPECT_WHY("loaded-after-cycle",
                     "the profile counts as loaded only once that cycle has run",
                     "sample-limit checks run only after the specimen profile has been taken up on a cycle");
    VIBES_EXPECT("values-read-back", "its four values read back unchanged");
    TEST_ASSERT_FALSE(app_monitor_isSampleProfileLoaded());

    app_monitor_sampleProfile_S p = {
        .maxForce = 50000,
        .maxVelocity = 10,
        .maxDisplacement = 200,
        .sampleWidth = 5,
        .sampleThickness = 2,
    };
    TEST_ASSERT_TRUE(app_monitor_setSampleProfile(&p));

    /* Not loaded until a run() processes the request. */
    TEST_ASSERT_FALSE(app_monitor_isSampleProfileLoaded());

    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isSampleProfileLoaded());

    app_monitor_sampleProfile_S got;
    memset(&got, 0, sizeof(got));
    app_monitor_getSampleProfile(&got);
    TEST_ASSERT_EQUAL_UINT32(50000, got.maxForce);
    TEST_ASSERT_EQUAL_UINT32(200, got.maxDisplacement);
    TEST_ASSERT_EQUAL_UINT32(5, got.sampleWidth);
    TEST_ASSERT_EQUAL_UINT32(2, got.sampleThickness);
}

void test_setSampleProfile_null_returns_false(void)
{
    VIBES_TEST("monitor.sample-profile-null-refused",
               "src/APP/app_monitor.c#app_monitor_setSampleProfile",
               "a request to load a sample profile with no profile supplied");
    VIBES_EXPECT("refused", "the request is refused");
    TEST_ASSERT_FALSE(app_monitor_setSampleProfile(NULL));
}

void test_getSampleProfile_null_is_safe_noop(void)
{
    VIBES_TEST("monitor.get-sample-profile-null-is-safe",
               "src/APP/app_monitor.c#app_monitor_getSampleProfile",
               "a request to read the sample profile into no destination");
    VIBES_EXPECT("ignored", "the request is ignored and the monitor keeps running");
    /* Should simply return without dereferencing. */
    app_monitor_getSampleProfile(NULL);
    TEST_PASS();
}

/**********************************************************************
 * Tests: test name set/get + truncation
 **********************************************************************/

void test_setTestName_getTestName_roundtrip(void)
{
    VIBES_TEST("monitor.test-name-roundtrip",
               "src/APP/app_monitor.c#app_monitor_setTestName",
               "a test name of sample42");
    VIBES_EXPECT("reads-back", "the test name reads back as sample42");
    app_monitor_setTestName("sample42");
    char out[32];
    memset(out, 'X', sizeof(out));
    app_monitor_getTestName(out, sizeof(out));
    TEST_ASSERT_EQUAL_STRING("sample42", out);
}

void test_getTestName_truncates_to_buffer_size(void)
{
    VIBES_TEST("monitor.test-name-read-fits-caller",
               "src/APP/app_monitor.c#app_monitor_getTestName",
               "a stored eight-character test name, asked for with room for only three characters");
    VIBES_EXPECT_WHY("first-three-characters",
                     "the name comes back as its first three characters",
                     "the requester sets the room, and the copy has to fit it");
    app_monitor_setTestName("abcdefgh");
    char out[4]; /* only 3 chars + NUL fit */
    app_monitor_getTestName(out, sizeof(out));
    TEST_ASSERT_EQUAL_STRING("abc", out);
    TEST_ASSERT_EQUAL_CHAR('\0', out[3]);
}

void test_setTestName_truncates_to_internal_buffer(void)
{
    VIBES_TEST("monitor.test-name-store-fits-internal",
               "src/APP/app_monitor.c#app_monitor_setTestName",
               "a test name longer than the firmware can store");
    VIBES_EXPECT_WHY("trimmed-to-fit",
                     "the name is stored trimmed to the longest length that fits",
                     "the stored name shares a fixed-size slot with the sample-profile name");
    /* Internal buffer is DEV_NVRAM_MAX_SAMPLE_PROFILE_NAME (45) incl NUL. */
    char longName[80];
    memset(longName, 'A', sizeof(longName));
    longName[sizeof(longName) - 1] = '\0';

    app_monitor_setTestName(longName);

    char out[80];
    app_monitor_getTestName(out, sizeof(out));
    /* stored string is at most DEV_NVRAM_MAX_SAMPLE_PROFILE_NAME-1 chars. */
    TEST_ASSERT_EQUAL_UINT(DEV_NVRAM_MAX_SAMPLE_PROFILE_NAME - 1, (unsigned)strlen(out));
}

/**********************************************************************
 * Tests: logging state machine
 **********************************************************************/

void test_logging_idle_stays_idle_when_no_test(void)
{
    VIBES_TEST("monitor.logging-idle-without-test",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "no test running");
    VIBES_EXPECT("no-file-opened", "no sample file is opened");
    VIBES_EXPECT("stays-idle", "logging stays idle");
    dbl_testRunning = false;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(0, dbl_open_calls);
}

void test_logging_idle_to_running_opens_sample_channel_write(void)
{
    VIBES_TEST("monitor.logging-opens-on-test-start",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a test starting with a test name already set");
    VIBES_EXPECT_WHY("file-opened-for-writing",
                     "the sample-data file is opened for writing under that name",
                     "the card file is named for the test");
    VIBES_EXPECT_WHY("start-time-latched",
                     "the start time is taken from the current clock",
                     "later sample times are measured from this start time");
    app_monitor_setTestName("mytest");
    dbl_open_returns = true;
    dbl_testRunning = true;
    global_timeus = 42;

    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_RUNNING, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(1, dbl_open_calls);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_CHANNEL_SAMPLE_DATA, dbl_open_lastChannel);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_MODE_WRITE, dbl_open_lastMode);
    TEST_ASSERT_EQUAL_STRING("mytest", dbl_open_lastName);
    /* startTime latched to snapshot time. */
    TEST_ASSERT_EQUAL_UINT32(42U, app_monitor_data.startTime);
}

void test_logging_open_request_refused_fails_the_recording(void)
{
    VIBES_TEST("monitor.recording-refused-open-fails-the-recording",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a test starting when the SD card refuses the request to open its data file");
    VIBES_EXPECT_WHY("operator-told-by-name",
                     "one error tells the operator that test is not recorded, naming it",
                     "a test that runs without a record looks like a finished run until its data is asked for");
    VIBES_EXPECT("reported-failed", "the recording is reported failed while the test runs");
    VIBES_EXPECT("asked-once", "the data file is asked for once for the test");
    app_monitor_setTestName("mytest");
    dbl_open_returns = false;
    dbl_testRunning = true;

    app_monitor_run();
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(1, dbl_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, dbl_notify_lastType);
    TEST_ASSERT_NOT_NULL(strstr(dbl_notify_lastMessage, "mytest"));
    TEST_ASSERT_TRUE(app_monitor_isRecordingFailed());
    TEST_ASSERT_EQUAL_INT(1, dbl_open_calls);
}

/* The open is carried out on the LOGGER cog: the request is accepted at once
 * and the card's verdict arrives a few ticks later, with the test moving. */
void test_logging_file_that_fails_to_open_fails_the_recording(void)
{
    VIBES_TEST("monitor.recording-open-failure-reported",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a running test whose data file the SD card then fails to open");
    VIBES_EXPECT_WHY("operator-told-by-name",
                     "one error tells the operator that test is not recorded, naming it",
                     "a test that runs without a record looks like a finished run until its data is asked for");
    VIBES_EXPECT("reported-failed", "the recording is reported failed while the test runs");
    VIBES_EXPECT_WHY("nothing-queued",
                     "no sample is queued for the card after the failure",
                     "samples with no file to land in would be counted as dropped, reporting a slow card for what is a missing file");
    enterRunning(0U);
    TEST_ASSERT_FALSE(app_monitor_isRecordingFailed());

    dbl_lastOpenFailed = true;
    app_monitor_run();
    const int pushesAtFailure = dbl_push_calls;
    oneMoreSample();
    oneMoreSample();

    TEST_ASSERT_EQUAL_INT(1, dbl_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, dbl_notify_lastType);
    TEST_ASSERT_NOT_NULL(strstr(dbl_notify_lastMessage, "test_file"));
    TEST_ASSERT_TRUE(app_monitor_isRecordingFailed());
    TEST_ASSERT_EQUAL_INT(pushesAtFailure, dbl_push_calls);
}

void test_logging_failed_recording_ends_with_its_test(void)
{
    VIBES_TEST("monitor.recording-failure-ends-with-its-test",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a test whose data file failed to open, then that test ending, then another test starting");
    VIBES_EXPECT("no-drop-report", "no report of dropped samples follows the end of the test");
    VIBES_EXPECT("failure-cleared", "once the test has ended, the recording is reported as not failed");
    VIBES_EXPECT_WHY("next-test-recorded",
                     "the next test opens a data file of its own",
                     "a card that failed once may be fine for the next test, so each test asks for its own file");
    enterRunning(0U);
    dbl_lastOpenFailed = true;
    app_monitor_run();
    dbl_notify_calls = 0;

    dbl_testRunning = false;
    global_timeus = 0U;
    app_monitor_run();
    global_timeus = 200U * 1000U;
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(0, dbl_notify_calls);
    TEST_ASSERT_FALSE(app_monitor_isRecordingFailed());

    const int opensBefore = dbl_open_calls;
    dbl_testRunning = true;
    global_timeus = 300U * 1000U;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(opensBefore + 1, dbl_open_calls);
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_RUNNING, app_monitor_data.loggingState);
}

void test_logging_file_that_fails_after_the_test_ended_is_reported(void)
{
    VIBES_TEST("monitor.recording-failure-after-a-short-test",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a test that ends before the SD card reports that its data file could not be opened");
    VIBES_EXPECT("operator-told-by-name", "one error tells the operator that test is not recorded, naming it");
    VIBES_EXPECT("no-drop-report", "no report of dropped samples is made for it");
    VIBES_EXPECT("logging-idle", "logging returns to idle with no file to close");
    enterRunning(0U);
    dbl_testRunning = false;
    global_timeus = 0U;
    app_monitor_run(); /* the keep-logging period after the test */

    dbl_lastOpenFailed = true;
    global_timeus = 10U * 1000U;
    app_monitor_run();
    global_timeus = 200U * 1000U;
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(1, dbl_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, dbl_notify_lastType);
    TEST_ASSERT_NOT_NULL(strstr(dbl_notify_lastMessage, "test_file"));
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(0, dbl_close_calls);
}

void test_logging_running_pushes_only_on_index_update(void)
{
    VIBES_TEST("monitor.logging-writes-on-new-force-index",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "logging already running, first with the same load-cell reading, then with a new reading");
    VIBES_EXPECT_WHY("repeat-writes-nothing",
                     "the repeated reading writes nothing",
                     "the load cell is the sampling clock");
    VIBES_EXPECT_WHY("new-reading-writes-row",
                     "the new reading writes exactly one row to the card",
                     "a row is one new load-cell reading");
    enterRunning(0U);
    int pushesAfterEntry = dbl_push_calls;

    /* No index change -> no push. */
    dbl_forceIndex = app_monitor_data.input.forceIndex; /* unchanged */
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(pushesAfterEntry, dbl_push_calls);

    /* Index changes -> exactly one push of one sample struct. */
    dbl_forceIndex = app_monitor_data.input.forceIndex + 1;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(pushesAfterEntry + 1, dbl_push_calls);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_CHANNEL_SAMPLE_DATA, dbl_push_lastChannel);
    TEST_ASSERT_EQUAL_UINT32(sizeof(app_monitor_sample_t), dbl_push_lastSize);
}

void test_logging_running_pushes_current_sample_contents(void)
{
    VIBES_TEST("monitor.logging-writes-sample-frame-row",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "logging running, with a new load-cell reading and known force, position, target and time");
    VIBES_EXPECT("row-in-sample-frame",
                 "the row written to the card is force, position, target and elapsed time in sample coordinates");
    enterRunning(0U);

    /* Set up a fresh sample, advance the index so it's logged. */
    dbl_force_machine = 9000;
    dbl_gaugeForce_mN = 1000;       /* sample.force = 8000 */
    dbl_position_machine = 6000;
    dbl_gaugeLength_nm = 1000;      /* sample.position = 5000 */
    dbl_commanded = 7000;            /* sample.setpoint = 6000 */
    global_timeus = 250;           /* sample.time = 250 (startTime 0) */
    dbl_forceIndex = app_monitor_data.input.forceIndex + 1;

    int before = dbl_push_calls;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(before + 1, dbl_push_calls);

    TEST_ASSERT_EQUAL_INT32(8000, dbl_push_lastSample.force);
    TEST_ASSERT_EQUAL_INT32(5000, dbl_push_lastSample.position);
    TEST_ASSERT_EQUAL_INT32(6000, dbl_push_lastSample.setpoint);
    TEST_ASSERT_EQUAL_UINT32(250U, dbl_push_lastSample.time);
}

void test_logging_running_to_stopping_starts_tail_timer(void)
{
    VIBES_TEST("monitor.logging-tail-starts-on-test-end",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "logging running when the test ends");
    VIBES_EXPECT_WHY("file-stays-open",
                     "the sample file stays open",
                     "in-flight samples after the test ends still need a file to land in");
    VIBES_EXPECT("tail-starts", "a 100 millisecond keep-logging period starts");
    enterRunning(0U);

    dbl_testRunning = false; /* test ended */
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_STOPPING, app_monitor_data.loggingState);
    /* close has NOT happened yet (tail timer still running). */
    TEST_ASSERT_EQUAL_INT(0, dbl_close_calls);
    TEST_ASSERT_EQUAL_INT(lib_timer_STATE_RUNNING, app_monitor_data.stopLoggingTail.state);
}

void test_logging_stopping_flushes_then_closes_after_tail(void)
{
    VIBES_TEST("monitor.logging-tail-flushes-then-closes",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "logging after the test has ended, with a late sample before 100 milliseconds, then time past 100 milliseconds");
    VIBES_EXPECT_WHY("late-sample-written",
                     "the late sample is still written to the card",
                     "the keep-logging period is long enough for in-flight readings");
    VIBES_EXPECT_WHY("file-closed",
                     "the sample file is closed",
                     "the next test opens a new file");
    VIBES_EXPECT("back-to-idle", "logging returns to idle");
    enterRunning(0U);

    /* End the test at t=0 -> enter STOPPING, tail timer started (100ms). */
    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_STOPPING, app_monitor_data.loggingState);

    /* While stopping and before tail expiry, late samples still flush on index update. */
    int before = dbl_push_calls;
    dbl_forceIndex = app_monitor_data.input.forceIndex + 1;
    global_timeus = 50U * 1000U; /* 50ms < 100ms tail */
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(before + 1, dbl_push_calls);
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_STOPPING, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(0, dbl_close_calls);

    /* Once the tail elapses, the channel is closed and we return to IDLE. */
    global_timeus = 150U * 1000U; /* 150ms > 100ms tail */
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(1, dbl_close_calls);
    TEST_ASSERT_EQUAL_INT(IO_SDCARD_CHANNEL_SAMPLE_DATA, dbl_close_lastChannel);
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(lib_timer_STATE_OFF, app_monitor_data.stopLoggingTail.state);
}

void test_a_refused_sample_is_counted_rather_than_forgotten(void)
{
    VIBES_TEST("monitor.dropped-sample-is-counted",
               "src/APP/app_monitor.c#app_monitor_private_pushSample",
               "logging running, with the SD queue refusing one sample and accepting the next");
    VIBES_EXPECT_WHY("drop-counted",
                     "the refused sample is counted and the accepted one is not",
                     "a refused push is a hole in the middle of a recorded test that nothing downstream can find: the samples carry no index and the timestamps stay monotonic across the gap, so the count kept here is the only evidence the file is incomplete");
    VIBES_EXPECT_WHY("logging-continues",
                     "logging stays in the running state",
                     "backpressure is not a reason to abandon the rest of the test, so the drop is recorded and recording goes on");

    enterRunning(0U);
    TEST_ASSERT_EQUAL_UINT32(0U, app_monitor_getDroppedSamples());

    dbl_push_returns = false;
    oneMoreSample();
    TEST_ASSERT_EQUAL_UINT32(1U, app_monitor_getDroppedSamples());
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_RUNNING, app_monitor_data.loggingState);

    dbl_push_returns = true;
    oneMoreSample();
    TEST_ASSERT_EQUAL_UINT32(1U, app_monitor_getDroppedSamples());
}

void test_a_run_of_drops_notifies_once_not_once_per_sample(void)
{
    VIBES_TEST("monitor.dropped-samples-notify-once",
               "src/APP/app_monitor.c#app_monitor_private_pushSample",
               "logging running with the SD queue refusing fifty consecutive samples");
    VIBES_EXPECT_WHY("one-notice",
                     "exactly one notification is raised while the run continues",
                     "this runs on the MONITOR cog at 1 kHz and the notification path formats into a queue of its own, so one message per dropped sample would answer a full queue by filling a second one");
    VIBES_EXPECT("all-counted", "all fifty drops are counted");

    enterRunning(0U);
    dbl_push_returns = false;
    for (int i = 0; i < 50; i++)
    {
        oneMoreSample();
    }
    TEST_ASSERT_EQUAL_UINT32(50U, app_monitor_getDroppedSamples());
    TEST_ASSERT_EQUAL_INT(1, dbl_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, dbl_notify_lastType);
}

void test_closing_a_recording_reports_how_many_samples_were_lost(void)
{
    VIBES_TEST("monitor.dropped-samples-reported-on-close",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a recording that dropped three samples, then ended");
    VIBES_EXPECT_WHY("total-reported",
                     "closing the file raises a second notification carrying the number lost",
                     "the operator needs the total before they analyse the file, and the first notice went out when the count was still one");

    enterRunning(0U);
    dbl_push_returns = false;
    oneMoreSample();
    oneMoreSample();
    oneMoreSample();
    TEST_ASSERT_EQUAL_INT(1, dbl_notify_calls); /* still just the opening notice */

    dbl_push_returns = true;
    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run(); /* -> STOPPING */
    global_timeus = 150U * 1000U;
    app_monitor_run(); /* tail expires -> close */

    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(2, dbl_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, dbl_notify_lastType);
    TEST_ASSERT_NOT_NULL(strstr(dbl_notify_lastMessage, "3"));
}

void test_a_recording_that_lost_nothing_says_nothing(void)
{
    VIBES_TEST("monitor.clean-recording-is-silent",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a recording in which the SD queue accepted every sample, then ended");
    VIBES_EXPECT_WHY("no-notice",
                     "no notification is raised and the drop count stays at zero",
                     "a warning that appears on every run is one an operator learns to ignore, which is what would make the real one invisible");

    enterRunning(0U);
    oneMoreSample();
    oneMoreSample();
    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run();
    global_timeus = 150U * 1000U;
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_UINT32(0U, app_monitor_getDroppedSamples());
    TEST_ASSERT_EQUAL_INT(0, dbl_notify_calls);
}

void test_recording_reported_until_the_card_closes_the_file(void)
{
    VIBES_TEST("monitor.recording-until-file-closed",
               "src/APP/app_monitor.c#app_monitor_isRecording",
               "a test that runs and ends, through the tail recorded after it, until the card has closed the file");
    VIBES_EXPECT_WHY("recording-through-tail",
                     "the monitor reports a recording under way from the start of the test until the card reports the file closed",
                     "the next test waits for this, so its first samples never land in the previous test's file");
    VIBES_EXPECT("idle-after-close", "once the file is closed it reports no recording");
    TEST_ASSERT_FALSE(app_monitor_isRecording());
    enterRunning(0U);
    dbl_sampleClosed = false;
    oneMoreSample();
    TEST_ASSERT_TRUE(app_monitor_isRecording());

    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run(); /* to STOPPING */
    TEST_ASSERT_TRUE(app_monitor_isRecording());
    global_timeus = 150U * 1000U;
    app_monitor_run(); /* the tail expires and the close is asked for */
    TEST_ASSERT_TRUE(app_monitor_isRecording());

    dbl_sampleClosed = true;
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isRecording());
}

void test_a_new_recording_does_not_inherit_the_last_ones_drops(void)
{
    VIBES_TEST("monitor.drop-count-resets-per-recording",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a recording that dropped a sample, then a second recording that did not");
    VIBES_EXPECT_WHY("count-resets",
                     "the second recording starts its count at zero and raises no notification of its own",
                     "the count describes one file; carried over, it would condemn a complete recording for the previous one's loss");

    enterRunning(0U);
    dbl_push_returns = false;
    oneMoreSample();
    TEST_ASSERT_EQUAL_UINT32(1U, app_monitor_getDroppedSamples());

    dbl_push_returns = true;
    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run();
    global_timeus = 150U * 1000U;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);

    dbl_notify_calls = 0;
    enterRunning(200U * 1000U);
    TEST_ASSERT_EQUAL_UINT32(0U, app_monitor_getDroppedSamples());
    oneMoreSample();
    TEST_ASSERT_EQUAL_UINT32(0U, app_monitor_getDroppedSamples());
    TEST_ASSERT_EQUAL_INT(0, dbl_notify_calls);
}

void test_logging_full_cycle_can_restart(void)
{
    VIBES_TEST("monitor.logging-restarts-after-close",
               "src/APP/app_monitor.c#app_monitor_private_processLogging",
               "a finished logging cycle back at idle, then a second test starting");
    VIBES_EXPECT("new-file-opened", "a new sample file is opened");
    VIBES_EXPECT("new-start-time", "a new start time is recorded");
    /* Run a complete IDLE->RUNNING->STOPPING->IDLE, then start a second test. */
    enterRunning(0U);
    dbl_testRunning = false;
    global_timeus = 0;
    app_monitor_run(); /* -> STOPPING */
    global_timeus = 200U * 1000U;
    app_monitor_run(); /* -> IDLE (closed) */
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);

    int opensBefore = dbl_open_calls;
    dbl_testRunning = true;
    global_timeus = 300U * 1000U;
    app_monitor_run();
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_RUNNING, app_monitor_data.loggingState);
    TEST_ASSERT_EQUAL_INT(opensBefore + 1, dbl_open_calls);
    /* startTime re-latched to the new start. */
    TEST_ASSERT_EQUAL_UINT32(300U * 1000U, app_monitor_data.startTime);
}

/**********************************************************************
 * Tests: sample limits (force / displacement / velocity)
 **********************************************************************/

void test_no_profile_means_no_limits_exceeded(void)
{
    VIBES_TEST("monitor.no-profile-no-sample-limits",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "a large machine force and displacement with no sample profile loaded");
    VIBES_EXPECT_WHY("all-within-limits",
                     "force and displacement are both reported as within limits, and no test speed limit is set",
                     "sample limits come from the specimen the operator configured; with none loaded there is no specimen limit to enforce");
    /* Big force/displacement but no profile loaded -> all flags false. */
    dbl_force_machine = 1000000;
    dbl_position_machine = 1000000;
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isForceExceeded());
    TEST_ASSERT_FALSE(app_monitor_isDisplacementExceeded());
    TEST_ASSERT_EQUAL_INT32(0, app_monitor_getVelocityLimit());
}

void test_force_limit_boundary_and_exceed(void)
{
    VIBES_TEST("monitor.force-limit-strict-greater",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "a loaded sample profile whose maximum force is 10000 millinewtons, read at the limit, then one millinewton past it in tension and in compression");
    VIBES_EXPECT("at-limit-within", "the reading at the limit is reported as within limits");
    VIBES_EXPECT_WHY("past-limit-exceeds",
                     "both readings past the limit are reported as exceeding force",
                     "the operator-configured force limit protects the specimen for the whole of a test");
    app_monitor_sampleProfile_S p = {0};
    p.maxForce = 10000;        /* mN */
    p.maxDisplacement = 0xFFFFFFFFU; /* never trips displacement */
    app_monitor_setSampleProfile(&p);
    app_monitor_run(); /* loads profile */

    /* sample.force = force - gaugeForce_mN. Make it exactly == maxForce: NOT exceeded (strict >). */
    dbl_gaugeForce_mN = 0;
    dbl_force_machine = 10000;
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isForceExceeded());

    /* One above the limit -> exceeded. */
    dbl_force_machine = 10001;
    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isForceExceeded());

    /* Negative force of larger magnitude also exceeds (abs is used). */
    dbl_force_machine = -10001;
    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isForceExceeded());
}

void test_displacement_limit_holds_a_fraction_of_a_millimetre(void)
{
    VIBES_TEST("monitor.displacement-limit-fractional-mm",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "a loaded sample profile whose maximum displacement is 2.6 millimetres, with sample travel at 2.6 millimetres, then one nanometre further in each direction");
    VIBES_EXPECT("at-limit-within", "the reading at 2.6 millimetres is reported as within limits");
    VIBES_EXPECT_WHY("past-limit-exceeds",
                     "both readings past 2.6 millimetres are reported as exceeding displacement",
                     "the limit is held in nanometres, the unit the sample position is measured in, so a fraction of a millimetre is kept");
    app_monitor_sampleProfile_S p = {0};
    p.maxForce = 0xFFFFFFFFU; /* never trips force */
    p.maxDisplacement = 2600000U; /* 2.6 mm in nm */
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    dbl_gaugeLength_nm = 0;

    /* Exactly at the limit -> NOT exceeded (strict >). */
    dbl_position_machine = 2600000;
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isDisplacementExceeded());

    /* One nanometre over -> exceeded. */
    dbl_position_machine = 2600001;
    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isDisplacementExceeded());

    /* Negative displacement of larger magnitude also exceeds (abs is used). */
    dbl_position_machine = -2600001;
    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isDisplacementExceeded());
}

void test_displacement_limit_at_its_largest_does_not_trip_early(void)
{
    VIBES_TEST("monitor.displacement-limit-largest-holds",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "a loaded sample profile with the largest maximum displacement a profile can carry, 4294.967295 millimetres, and the sample stretched 5 millimetres");
    VIBES_EXPECT("within-limits", "the sample is reported as within its displacement limit");
    app_monitor_sampleProfile_S p = {0};
    p.maxForce = 0xFFFFFFFFU;
    p.maxDisplacement = 0xFFFFFFFFU;
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    dbl_gaugeLength_nm = 0;
    dbl_position_machine = 5000000;
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isDisplacementExceeded());
}

void test_velocity_limit_is_the_sample_max_velocity(void)
{
    VIBES_TEST("monitor.velocity-limit-is-sample-max-velocity",
               "src/APP/app_monitor.c#app_monitor_getVelocityLimit",
               "a loaded sample profile whose Max velocity is 3 mm/s");
    VIBES_EXPECT_WHY("limit-in-move-units",
                     "the test speed limit is 3000 micrometres per second",
                     "moves carry their feed rate in micrometres per second, so the limit is handed over in the same unit");
    app_monitor_sampleProfile_S p = {0};
    p.maxVelocity = 3000; /* um/s */
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT32(3000, app_monitor_getVelocityLimit());
}

void test_velocity_limit_zero_sets_no_limit(void)
{
    VIBES_TEST("monitor.velocity-limit-zero-is-none",
               "src/APP/app_monitor.c#app_monitor_getVelocityLimit",
               "a loaded sample profile whose Max velocity is 0");
    VIBES_EXPECT_WHY("no-limit",
                     "no test speed limit is set",
                     "a new sample profile starts with Max velocity at 0, and the app's pre-run check reads 0 as no speed limit");
    app_monitor_sampleProfile_S p = {0};
    p.maxForce = 1000;
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT32(0, app_monitor_getVelocityLimit());
}

void test_velocity_limit_beyond_any_feed_rate_saturates(void)
{
    VIBES_TEST("monitor.velocity-limit-saturates",
               "src/APP/app_monitor.c#app_monitor_getVelocityLimit",
               "a loaded sample profile whose Max velocity is larger than any feed rate a move can carry");
    VIBES_EXPECT_WHY("limit-at-the-largest-feed-rate",
                     "the test speed limit is the largest feed rate a move can carry",
                     "a limit above every possible feed rate slows nothing, and converting it must not wrap into a small one");
    app_monitor_sampleProfile_S p = {0};
    p.maxVelocity = 0xFFFFFFFFU;
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    TEST_ASSERT_EQUAL_INT32(INT32_MAX, app_monitor_getVelocityLimit());
}

void test_force_flag_clears_when_back_under_limit(void)
{
    VIBES_TEST("monitor.force-exceeded-clears-under-limit",
               "src/APP/app_monitor.c#app_monitor_private_setOutput",
               "sample force above the configured maximum, then force back under the limit");
    VIBES_EXPECT("exceeded-raised", "the machine reports force exceeded on the first reading");
    VIBES_EXPECT_WHY("exceeded-cleared",
                     "the machine clears force exceeded on the second reading",
                     "the exceeded flag is live with the reading, so motion can resume once the specimen is under the limit");
    app_monitor_sampleProfile_S p = {0};
    p.maxForce = 1000;
    p.maxDisplacement = 0xFFFFFFFFU;
    app_monitor_setSampleProfile(&p);
    app_monitor_run();

    dbl_force_machine = 5000; /* over */
    app_monitor_run();
    TEST_ASSERT_TRUE(app_monitor_isForceExceeded());

    dbl_force_machine = 500;  /* under */
    app_monitor_run();
    TEST_ASSERT_FALSE(app_monitor_isForceExceeded());
}

/**********************************************************************
 * Tests: init defaults
 **********************************************************************/

void test_init_sets_idle_and_no_profile(void)
{
    VIBES_TEST("monitor.init-idle-unloaded",
               "src/APP/app_monitor.c#app_monitor_init",
               "the monitor starting up");
    VIBES_EXPECT("logging-idle", "logging starts idle");
    VIBES_EXPECT("no-profile", "no sample profile is loaded");
    VIBES_EXPECT("no-tail", "no keep-logging period is running");
    /* setUp already called app_monitor_init. */
    TEST_ASSERT_EQUAL_INT(APP_MONITOR_LOGGING_STATE_IDLE, app_monitor_data.loggingState);
    TEST_ASSERT_FALSE(app_monitor_isSampleProfileLoaded());
    TEST_ASSERT_EQUAL_INT(lib_timer_STATE_OFF, app_monitor_data.stopLoggingTail.state);
}

/**********************************************************************
 * main
 **********************************************************************/

int main(void)
{
    UNITY_BEGIN();

    RUN_TEST(test_init_sets_idle_and_no_profile);

    RUN_TEST(test_sample_derivation_subtracts_offsets_and_starttime);
    RUN_TEST(test_sample_time_is_relative_to_test_start);
    RUN_TEST(test_setOutput_publishes_raw_machine_force_and_position);

    RUN_TEST(test_setSampleProfile_loads_on_run_and_is_readable);
    RUN_TEST(test_setSampleProfile_null_returns_false);
    RUN_TEST(test_getSampleProfile_null_is_safe_noop);

    RUN_TEST(test_setTestName_getTestName_roundtrip);
    RUN_TEST(test_getTestName_truncates_to_buffer_size);
    RUN_TEST(test_setTestName_truncates_to_internal_buffer);

    RUN_TEST(test_logging_idle_stays_idle_when_no_test);
    RUN_TEST(test_logging_idle_to_running_opens_sample_channel_write);
    RUN_TEST(test_logging_open_request_refused_fails_the_recording);
    RUN_TEST(test_logging_file_that_fails_to_open_fails_the_recording);
    RUN_TEST(test_logging_failed_recording_ends_with_its_test);
    RUN_TEST(test_logging_file_that_fails_after_the_test_ended_is_reported);
    RUN_TEST(test_logging_running_pushes_only_on_index_update);
    RUN_TEST(test_logging_running_pushes_current_sample_contents);
    RUN_TEST(test_logging_running_to_stopping_starts_tail_timer);
    RUN_TEST(test_logging_stopping_flushes_then_closes_after_tail);
    RUN_TEST(test_a_refused_sample_is_counted_rather_than_forgotten);
    RUN_TEST(test_a_run_of_drops_notifies_once_not_once_per_sample);
    RUN_TEST(test_closing_a_recording_reports_how_many_samples_were_lost);
    RUN_TEST(test_a_recording_that_lost_nothing_says_nothing);
    RUN_TEST(test_a_new_recording_does_not_inherit_the_last_ones_drops);
    RUN_TEST(test_recording_reported_until_the_card_closes_the_file);
    RUN_TEST(test_logging_full_cycle_can_restart);

    RUN_TEST(test_no_profile_means_no_limits_exceeded);
    RUN_TEST(test_force_limit_boundary_and_exceed);
    RUN_TEST(test_displacement_limit_holds_a_fraction_of_a_millimetre);
    RUN_TEST(test_displacement_limit_at_its_largest_does_not_trip_early);
    RUN_TEST(test_velocity_limit_is_the_sample_max_velocity);
    RUN_TEST(test_velocity_limit_zero_sets_no_limit);
    RUN_TEST(test_velocity_limit_beyond_any_feed_rate_saturates);
    RUN_TEST(test_force_flag_clears_when_back_under_limit);

    return UNITY_END();
}
