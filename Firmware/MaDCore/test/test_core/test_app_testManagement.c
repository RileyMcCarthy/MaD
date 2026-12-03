/*
 * Unit tests for app_testManagement — the test-session state machine
 * (IDLE → STARTING → RUNNING → ENDING → IDLE) and its isBusy contract.
 *
 * Focus: the race fixes from commit c081e6c8 ("fix isBusy race and test_run
 * self-cancel"), which had no direct coverage:
 *   - isBusy is true while a start/end request is *pending*, not only while the
 *     state is non-IDLE — so a second start (or a manual move) racing the first
 *     is rejected (test_doubleStartRejected, test_manualMoveGatedWhileBusy).
 *   - a start request is NOT dropped if motionEnabled lags one cycle — the test
 *     waits and starts once motion is enabled, rather than self-cancelling
 *     (test_startNotDroppedWhenMotionLags).
 *   - manual moves (jogs) pressed while motion is disabled are rejected at the
 *     gate and any already-staged slots are discarded on the next CONTROL cycle
 *     so re-enabling never replays them (test_manualMoveRejectedWhenMotionDisabled,
 *     test_manualMoveDiscardedWhenMotionDisabled).
 *
 * The module's collaborators (app_motion / app_control / app_monitor /
 * app_notification / IO_SDCard) are replaced by controllable test doubles
 * defined below; only app_testManagement.c itself is under test. The SD-card
 * doubles model open/close state so the STARTING handshake advances
 * deterministically. HAL_lock is the native mock from mock_propeller2.c.
 */

#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdarg.h>
#include <stdio.h>
#include <stddef.h>
#include <stdbool.h>

#include "app_testManagement.h"
#include "app_motion.h"
#include "app_control.h"
#include "app_monitor.h"
#include "app_notification.h"
#include "IO_SDCard.h"
#include "HAL_lock.h"

extern void HAL_lock_mock_reset(void);
extern int _stdio_debug_lock;

/* ====================================================================== *
 * Test doubles — controllable stand-ins for app_testManagement's deps.   *
 * ====================================================================== */

static bool d_motionEnabled;
static bool d_sdClosed;          /* models the gcode SD channel open/close state */
static bool d_sdOpen;            /* the channel's file is open */
static bool d_sdOpenSucceeds;    /* an open takes effect at once; false leaves it waiting */
static bool d_sdLastOpenFailed;
static bool d_forceExceeded;
static bool d_recording;         /* app_monitor still writing a recording */
static bool d_dispExceeded;
static bool d_recordingFailed;   /* app_monitor: the running test has no data file */
static int32_t d_velocityLimit;  /* app_monitor: the sample's Max velocity, um/s (0 = none) */
static bool d_motionIdle;
static bool d_addMoveReturn;     /* what app_motion_addMove reports (queue accept) */
static app_motion_failure_E d_motionFailure; /* app_motion's failed-move latch */
static bool d_profileUsable;     /* app_motion's verdict on the machine profile */

static uint32_t d_addMoveCount;
static app_motion_move_t d_addedMoves[16]; /* the moves motion took, in order */
static uint32_t d_takenCount;
static uint32_t d_abortCount;
static uint32_t d_sdOpenCount;
static uint32_t d_sdCloseCount;
static uint32_t d_notifyCount;
static app_notification_type_E d_lastNotifyType;
static char d_lastNotifyText[64];

/* The program file on the card: d_popCount records in d_popBuf. Every open
 * for reading starts at its first record, and the read is done once each
 * record has been taken. */
static app_motion_move_t d_popBuf[8];
static uint32_t d_popCount;
static uint32_t d_readPos;

/* app_motion's program check: the record (counted from the program start)
 * that breaks d_checkFault, and what was asked of it. */
static uint32_t d_checkCount;          /* records judged since the program start */
static uint32_t d_checkFailAt;         /* the record that fails, if d_checkFault is set */
static app_motion_failure_E d_checkFault;
static app_motion_move_t d_lastChecked;
static uint32_t d_beginProgramCount;

static void doubles_reset(void)
{
    memset(d_popBuf, 0, sizeof(d_popBuf));
    d_popCount = 0U;
    d_readPos = 0U;
    d_checkCount = 0U;
    d_checkFailAt = 0U;
    d_checkFault = APP_MOTION_FAILURE_NONE;
    memset(&d_lastChecked, 0, sizeof(d_lastChecked));
    d_beginProgramCount = 0U;

    d_motionEnabled = true;
    d_sdClosed = true;           /* channel idle/closed at rest */
    d_sdOpen = false;
    d_sdOpenSucceeds = true;
    d_sdLastOpenFailed = false;
    d_forceExceeded = false;
    d_recording = false;
    d_dispExceeded = false;
    d_recordingFailed = false;
    d_velocityLimit = 0;
    d_motionIdle = false;
    d_addMoveReturn = true;
    d_motionFailure = APP_MOTION_FAILURE_NONE;
    d_profileUsable = true;

    d_addMoveCount = 0U;
    memset(d_addedMoves, 0, sizeof(d_addedMoves));
    d_takenCount = 0U;
    d_abortCount = 0U;
    d_sdOpenCount = 0U;
    d_sdCloseCount = 0U;
    d_notifyCount = 0U;
    d_lastNotifyType = APP_NOTIFICATION_TYPE_COUNT;
    d_lastNotifyText[0] = '\0';
}

/* --- app_control --- */
bool app_control_motionEnabled(void) { return d_motionEnabled; }

/* --- app_monitor --- */
bool app_monitor_isForceExceeded(void) { return d_forceExceeded; }
bool app_monitor_isDisplacementExceeded(void) { return d_dispExceeded; }
bool app_monitor_isRecording(void) { return d_recording; }
bool app_monitor_isRecordingFailed(void) { return d_recordingFailed; }
int32_t app_monitor_getVelocityLimit(void) { return d_velocityLimit; }

/* --- app_motion --- */
/* Counts every move offered; records the ones motion takes. */
bool app_motion_addMove(const app_motion_move_t *move)
{
    d_addMoveCount++;
    if (d_addMoveReturn && (d_takenCount < (sizeof(d_addedMoves) / sizeof(d_addedMoves[0]))))
    {
        d_addedMoves[d_takenCount] = *move;
        d_takenCount++;
    }
    return d_addMoveReturn;
}
void app_motion_abortAndClear(void) { d_abortCount++; }
bool app_motion_isIdle(void) { return d_motionIdle; }
bool app_motion_isProfileUsable(void) { return d_profileUsable; }
void app_motion_beginProgram(app_motion_programPoint_S *point)
{
    d_beginProgramCount++;
    d_checkCount = 0U;
    point->position = 0;
    point->absolute = true;
}
app_motion_failure_E app_motion_checkMove(app_motion_programPoint_S *point, const app_motion_move_t *move)
{
    (void)point;
    d_lastChecked = *move;
    const uint32_t record = d_checkCount;
    d_checkCount++;
    return ((d_checkFault != APP_MOTION_FAILURE_NONE) && (record == d_checkFailAt)) ? d_checkFault
                                                                                    : APP_MOTION_FAILURE_NONE;
}
/* Read-and-clear, as the real latch is. */
app_motion_failure_E app_motion_takeFailure(void)
{
    const app_motion_failure_E failure = d_motionFailure;
    d_motionFailure = APP_MOTION_FAILURE_NONE;
    return failure;
}

/* --- app_notification --- */
void app_notification_send(app_notification_type_E type, const char *format, ...)
{
    va_list args;
    va_start(args, format);
    (void)vsnprintf(d_lastNotifyText, sizeof(d_lastNotifyText), format, args);
    va_end(args);
    d_notifyCount++;
    d_lastNotifyType = type;
}

/* --- IO_SDCard (models channel open/close so STARTING advances) --- */
bool IO_SDCard_isClosed(IO_SDCard_channel_E channel) { (void)channel; return d_sdClosed; }
bool IO_SDCard_isOpen(IO_SDCard_channel_E channel) { (void)channel; return d_sdOpen; }
bool IO_SDCard_lastOpenFailed(IO_SDCard_channel_E channel) { (void)channel; return d_sdLastOpenFailed; }
bool IO_SDCard_isReadDone(IO_SDCard_channel_E channel) { (void)channel; return d_readPos >= d_popCount; }
bool IO_SDCard_close(IO_SDCard_channel_E channel)
{
    (void)channel;
    d_sdCloseCount++;
    d_sdClosed = true;
    d_sdOpen = false;
    return true;
}
bool IO_SDCard_open(IO_SDCard_channel_E channel, const char *fileName, IO_SDCard_mode_E mode)
{
    (void)channel;
    (void)fileName;
    (void)mode;
    d_sdOpenCount++;
    d_sdClosed = false;
    d_sdOpen = d_sdOpenSucceeds;
    d_sdLastOpenFailed = false;
    d_readPos = 0U;
    return true;
}
uint32_t IO_SDCard_popMultiple(IO_SDCard_channel_E channel, void *buffer, uint32_t maxCount)
{
    (void)channel;
    const uint32_t left = (d_readPos < d_popCount) ? (d_popCount - d_readPos) : 0U;
    const uint32_t n = (left < maxCount) ? left : maxCount;
    memcpy(buffer, &d_popBuf[d_readPos], (size_t)n * sizeof(app_motion_move_t));
    d_readPos += n;
    return n;
}

/* ====================================================================== *
 * Helpers                                                                *
 * ====================================================================== */

static void tm_init(void)
{
    /* Matrix tests call tm_init many times per RUN_TEST; reset the mock lock
     * pool so the 8-slot HAL mock never exhausts mid-test. */
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create();
    doubles_reset();
    app_testManagement_init(HAL_lock_create());
}

/* Run cycles until the test runs, or `limit` cycles have passed. */
static void tm_runUntilRunning(int limit)
{
    for (int i = 0; (i < limit) && (app_testManagement_isRunning() == false); i++)
    {
        app_testManagement_run();
    }
}

/* IDLE → STARTING → RUNNING, given motion enabled and idle, and the channel
 * closed: the program is opened and checked, opened again, and run. Motion is
 * left busy, so a test decides when it goes idle. */
static void tm_driveToRunning(void)
{
    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    d_motionIdle = true;
    tm_runUntilRunning(8);
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
    d_motionIdle = false;
}

/* ====================================================================== *
 * Race-fix regressions (the reason this file exists)                     *
 * ====================================================================== */

void test_app_testManagement_doubleStartRejected(void)
{
    VIBES_TEST("test-run.second-start-refused-while-busy",
               "src/APP/app_testManagement.c#app_testManagement_triggerTestStart",
               "a start already accepted, then a second start while the first is still waiting to begin, and another once that test is running");
    VIBES_EXPECT_WHY("busy-once-accepted",
                     "the machine counts itself busy as soon as the first start is accepted",
                     "two tests must never run at once; a start already accepted already counts as a session under way");
    VIBES_EXPECT("later-starts-refused", "both later starts are refused");
    tm_init();

    /* First start is accepted and immediately marks the module busy — even
     * though the state is still IDLE, the pending request counts as busy. */
    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("first1"));
    TEST_ASSERT_TRUE(app_testManagement_isBusy());

    /* A second start racing the first (before any run cycle) is rejected. */
    TEST_ASSERT_FALSE(app_testManagement_triggerTestStart("secnd1"));

    /* Once running, a start is still rejected (state non-IDLE). */
    d_motionIdle = true;
    tm_runUntilRunning(8);
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
    TEST_ASSERT_FALSE(app_testManagement_triggerTestStart("third1"));
}

void test_app_testManagement_startNotDroppedWhenMotionLags(void)
{
    VIBES_TEST("test-run.start-waits-for-motion",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a start accepted while motion is still off for one cycle, then motion coming on");
    VIBES_EXPECT_WHY("start-still-waiting",
                     "the start is still waiting at the end of that cycle",
                     "motion enable is applied one cycle later than the start request, so the start has to wait");
    VIBES_EXPECT("begins-once-motion-on", "the test begins once motion is on");
    tm_init();

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("lag001"));

    /* Lag cycle: motionEnabled reads false the cycle the request is processed.
     * The request must be preserved (NOT consumed/dropped) — no self-cancel. */
    d_motionEnabled = false;
    app_testManagement_run();
    TEST_ASSERT_TRUE(app_testManagement_isBusy());      /* still pending */
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdCloseCount);        /* start not consumed */

    /* Motion now enabled: the preserved request starts the test. */
    d_motionEnabled = true;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_sdCloseCount);        /* start consumed → STARTING */
    TEST_ASSERT_TRUE(app_testManagement_isBusy());
}

void test_app_testManagement_manualMoveGatedWhileBusy(void)
{
    VIBES_TEST("test-run.jog-refused-while-start-pending",
               "src/APP/app_testManagement.c#app_testManagement_addManualMove",
               "a jog while idle, then a start, then another jog");
    VIBES_EXPECT("idle-jog-accepted", "the first jog is accepted");
    VIBES_EXPECT_WHY("later-jog-refused",
                     "the second jog is refused",
                     "a jog must not be mixed into a test that is about to run");
    tm_init();

    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 100, .f = 50, .p = 0 };

    /* Idle: manual move accepted. */
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));

    /* A pending start makes the module busy → manual moves are rejected. */
    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("busy01"));
    TEST_ASSERT_FALSE(app_testManagement_addManualMove(&move));
}

void test_app_testManagement_manualMoveSlotsBounded(void)
{
    VIBES_TEST("test-run.at-most-four-jogs-waiting",
               "src/APP/app_testManagement.c#app_testManagement_addManualMove",
               "five jogs issued before any has run");
    VIBES_EXPECT("four-accepted", "the first four are accepted");
    VIBES_EXPECT_WHY("fifth-refused",
                     "the fifth is refused",
                     "jogs wait one cycle to run, so only a handful can be waiting");
    VIBES_EXPECT("all-four-queued", "the next cycle queues all four for motion");
    tm_init();

    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 1, .f = 1, .p = 0 };

    /* APP_TESTMANAGEMENT_MANUAL_MOVE_SLOTS == 4: the 5th staged move (before any
     * run cycle drains them) is rejected. */
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
    TEST_ASSERT_FALSE(app_testManagement_addManualMove(&move));

    /* The run cycle drains the four staged moves into the motion queue. */
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(4U, d_addMoveCount);
}

void test_app_testManagement_jogWaitsForRoomInTheMotionQueue(void)
{
    VIBES_TEST("test-run.jog-waits-for-motion-queue-room",
               "src/APP/app_testManagement.c#app_testManagement_addManualMove",
               "jogs issued while the motion queue is full, then room in the queue");
    VIBES_EXPECT_WHY("accepted-jogs-wait",
                     "the accepted jogs wait, in the order given, until motion has room for them",
                     "a jog the machine acknowledged has to run");
    VIBES_EXPECT_WHY("refused-once-four-wait",
                     "once four jogs are waiting, a further one is refused",
                     "the refusal is what tells the operator a jog will not run");
    VIBES_EXPECT("taken-in-order", "when motion has room, the waiting jogs are queued in the order given");
    tm_init();
    d_addMoveReturn = false; /* the motion queue is full */

    for (int32_t i = 1; i <= 4; i++)
    {
        const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = i, .f = 1, .p = 0 };
        TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
        app_testManagement_run();
    }
    const app_motion_move_t extra = { .g = (uint8_t)G0_RAPID_MOVE, .x = 5, .f = 1, .p = 0 };
    TEST_ASSERT_FALSE(app_testManagement_addManualMove(&extra));

    d_addMoveReturn = true;
    d_addMoveCount = 0U;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(4U, d_addMoveCount);
    TEST_ASSERT_EQUAL_INT32(1, d_addedMoves[0].x);
    TEST_ASSERT_EQUAL_INT32(2, d_addedMoves[1].x);
    TEST_ASSERT_EQUAL_INT32(3, d_addedMoves[2].x);
    TEST_ASSERT_EQUAL_INT32(4, d_addedMoves[3].x);
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&extra));
}

void test_app_testManagement_endingATestDropsWaitingJogs(void)
{
    VIBES_TEST("test-run.test-end-drops-waiting-jogs",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "jogs waiting for room in a full motion queue when a test is started behind them, and that test is then stopped");
    VIBES_EXPECT_WHY("jogs-dropped",
                     "the waiting jogs are dropped with the test's moves, and none reaches motion afterwards",
                     "stopping a test aborts every move not yet made");
    tm_init();
    d_addMoveReturn = false;
    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 7, .f = 1, .p = 0 };
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    app_testManagement_run();
    app_testManagement_run();
    TEST_ASSERT_TRUE(app_testManagement_triggerTestEnd());
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);

    d_addMoveReturn = true;
    d_addMoveCount = 0U;
    app_testManagement_run();
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
}

/* A jog while motion is disabled is rejected immediately (same gate as
 * triggerTestStart). The host sees NACK; nothing is staged for later. */
void test_app_testManagement_manualMoveRejectedWhenMotionDisabled(void)
{
    VIBES_TEST("test-run.jog-refused-while-motion-disabled",
               "src/APP/app_testManagement.c#app_testManagement_addManualMove",
               "a jog while the machine is idle but motion is disabled");
    VIBES_EXPECT_WHY("jog-refused",
                     "the jog is refused",
                     "a jog pressed while motion is off must not sit waiting to fire when the operator re-enables motion");
    tm_init();

    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 100, .f = 50, .p = 0 };

    d_motionEnabled = false;
    TEST_ASSERT_FALSE(app_testManagement_addManualMove(&move));

    /* Re-enable and run: nothing was staged, so the motion queue stays empty. */
    d_motionEnabled = true;
    d_addMoveCount = 0U;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
}

/* A jog staged while motion was enabled, then motion disabled before the next
 * CONTROL cycle, must be discarded — not drained into app_motion — so enabling
 * later never replays it (issue #2). */
void test_app_testManagement_manualMoveDiscardedWhenMotionDisabled(void)
{
    VIBES_TEST("test-run.staged-jog-dropped-when-motion-disabled",
               "src/APP/app_testManagement.c#app_testManagement_private_processRequests",
               "a jog accepted while motion was on, then motion disabled before the next control cycle, then motion re-enabled");
    VIBES_EXPECT_WHY("jog-not-queued",
                     "the staged jog is never queued for motion",
                     "changing motion status must never cause travel from a leftover jog");
    VIBES_EXPECT("still-empty-after-enable",
                 "re-enabling motion still leaves the motion queue empty");
    tm_init();

    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 100, .f = 50, .p = 0 };

    /* Stage while enabled (simulates COMMUNICATION cog accepting the jog). */
    d_motionEnabled = true;
    TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));

    /* Motion drops before processRequests drains the slot. */
    d_motionEnabled = false;
    d_addMoveCount = 0U;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);

    /* Re-enable: the discarded slot must not be replayed. */
    d_motionEnabled = true;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
}

/* ====================================================================== *
 * State-machine lifecycle coverage                                       *
 * ====================================================================== */

void test_app_testManagement_happyPathLifecycle(void)
{
    VIBES_TEST("test-run.completes-when-program-and-motion-finish",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a test started, the program finished, then the gantry idle");
    VIBES_EXPECT_WHY("runs-while-gantry-finishes",
                     "the test keeps running while the gantry finishes",
                     "the gantry has to finish the last move before the test is called complete");
    VIBES_EXPECT("completion-announced", "the machine announces the test complete");
    VIBES_EXPECT("goes-idle", "the machine goes idle");
    tm_init();

    /* Idle initially. */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
    TEST_ASSERT_FALSE(app_testManagement_isRunning());

    tm_driveToRunning();
    TEST_ASSERT_TRUE(app_testManagement_isBusy());

    /* Reader reports EOF with nothing left to pop → all moves fed. */
    app_testManagement_run();
    TEST_ASSERT_TRUE(app_testManagement_isRunning()); /* still draining motion */

    /* Motion drains → COMPLETE: abort/clear, "Test Complete!" INFO, ENDING. */
    d_motionIdle = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_INFO, d_lastNotifyType);

    /* ENDING → IDLE once the channel is closed. */
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_g122TerminatesFeed(void)
{
    VIBES_TEST("test-run.g122-ends-the-program",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a running test whose program has a linear move followed by G122");
    VIBES_EXPECT("only-linear-move-queued", "only the linear move is queued");
    VIBES_EXPECT_WHY("complete-once-gantry-idle",
                     "the test is reported complete once the gantry is idle",
                     "G122 is the end-of-program mark the firmware waits on before calling the test complete");
    tm_init();
    tm_driveToRunning();

    /* Stream a real move followed by the G122 terminator. */
    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 500, .f = 100, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popCount = 2U;

    app_testManagement_run(); /* refill staged buffer */
    TEST_ASSERT_TRUE(app_testManagement_isRunning());

    app_testManagement_run(); /* feed G1, then hit G122 → all moves fed */
    TEST_ASSERT_EQUAL_UINT32(1U, d_addMoveCount); /* only the G1 was queued */
    TEST_ASSERT_TRUE(app_testManagement_isRunning());

    d_motionIdle = true;
    app_testManagement_run(); /* motion idle → COMPLETE */
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_INFO, d_lastNotifyType);
}

/* Issue #170: a refused G123 drains like a finished one, so before this the
 * test ended as INFO "Test Complete!" and the refusal only reached the debug
 * log -- how WAVE-tri hid for six nights. */
void test_app_testManagement_refusedWaveformWarnsInsteadOfCompleting(void)
{
    VIBES_TEST("test-run.refused-waveform-ends-with-warning",
               "src/APP/app_testManagement.c#app_testManagement_private_runState",
               "a running test whose G123 waveform motion refused, then the program finished and the gantry idle");
    VIBES_EXPECT_WHY("operator-warned",
                     "the operator is warned that the test was aborted because the waveform was refused",
                     "an infeasible waveform otherwise looks like a finished test on real hardware, and the refusal reason only reaches the debug log");
    VIBES_EXPECT("not-announced-complete", "the machine does not announce the test complete");
    VIBES_EXPECT("goes-idle", "the machine still stops the test and goes idle");
    tm_init();
    tm_driveToRunning();

    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G123_WAVEFORM, .x = 0, .f = 0, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popCount = 2U;
    app_testManagement_run(); /* refill staged buffer */
    app_testManagement_run(); /* feed G123, hit G122 -> all moves fed */
    TEST_ASSERT_EQUAL_UINT32(1U, d_addMoveCount);

    /* Motion refuses the waveform, the move ends at once and motion idles. */
    d_motionFailure = APP_MOTION_FAILURE_WAVEFORM;
    d_motionIdle = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test aborted: waveform refused", d_lastNotifyText);

    app_testManagement_run(); /* ENDING -> IDLE */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_acceptedWaveformStillCompletes(void)
{
    VIBES_TEST("test-run.accepted-waveform-completes",
               "src/APP/app_testManagement.c#app_testManagement_private_feedMotionQueue",
               "a running test whose G123 waveform motion accepted and ran, then the gantry idle");
    VIBES_EXPECT("completion-announced", "the machine announces the test complete");
    tm_init();
    tm_driveToRunning();

    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G123_WAVEFORM, .x = 0, .f = 0, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popCount = 2U;
    app_testManagement_run();
    app_testManagement_run();

    d_motionIdle = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_INFO, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test Complete!", d_lastNotifyText);
}

void test_app_testManagement_earlierRefusalDoesNotTaintNextTest(void)
{
    VIBES_TEST("test-run.earlier-waveform-refusal-forgotten-at-start",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a G123 refused before the test started (a manual waveform or the previous test's), then a test that runs cleanly");
    VIBES_EXPECT_WHY("completion-announced",
                     "the new test is announced complete",
                     "a refusal belongs to the test that asked for the waveform, and only that test ends with its warning");
    tm_init();
    d_motionFailure = APP_MOTION_FAILURE_WAVEFORM; /* latched before this test */
    tm_driveToRunning();

    app_testManagement_run(); /* reader done -> all moves fed */
    d_motionIdle = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_INFO, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test Complete!", d_lastNotifyText);
}

void test_app_testManagement_refusedMoveAbortsRun(void)
{
    VIBES_TEST("test-run.refused-move-ends-with-warning",
               "src/APP/app_testManagement.c#app_testManagement_private_runState",
               "a running test still feeding its program, then motion refusing one of its moves");
    VIBES_EXPECT_WHY("ends-at-once",
                     "the test ends on the next cycle and the remaining moves are cleared",
                     "the rest of the program was planned from where the refused move would have left the gantry");
    VIBES_EXPECT_WHY("operator-warned",
                     "the operator is warned that the test was aborted because a move was refused",
                     "a refused move drains like a finished one, so the test would otherwise be announced complete");
    VIBES_EXPECT("not-announced-complete", "the machine does not announce the test complete");
    tm_init();
    tm_driveToRunning();

    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 5000, .f = 0, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G4_DWELL, .x = 0, .f = 0, .p = 3000 };
    d_popCount = 2U;
    app_testManagement_run(); /* refill */
    app_testManagement_run(); /* feed both */
    TEST_ASSERT_TRUE(app_testManagement_isRunning());

    d_motionFailure = APP_MOTION_FAILURE_NO_SPEED;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test aborted: move refused", d_lastNotifyText);

    app_testManagement_run(); /* ENDING -> IDLE */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_failedHomingAbortsRun(void)
{
    VIBES_TEST("test-run.failed-homing-ends-with-warning",
               "src/APP/app_testManagement.c#app_testManagement_private_runState",
               "a running test whose home command covered Position Max without finding the end stop");
    VIBES_EXPECT_WHY("operator-warned",
                     "the test ends at once and the operator is warned that it was aborted because homing failed",
                     "the rest of the program would run in a frame no end stop ever set");
    tm_init();
    tm_driveToRunning();

    d_motionFailure = APP_MOTION_FAILURE_HOMING_FAILED;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test aborted: homing failed", d_lastNotifyText);
}

void test_app_testManagement_unusableProfileRefusesStartAndJog(void)
{
    VIBES_TEST("test-run.unusable-profile-refuses-start-and-jog",
               "src/APP/app_testManagement.c#app_testManagement_triggerTestStart",
               "motion enabled and nothing running, on a machine whose profile cannot describe it (a steps per millimetre of zero)");
    VIBES_EXPECT_WHY("start-refused",
                     "a test start is refused and the machine stays idle",
                     "motion refuses every move on such a profile, so a test that was let start would wait forever for moves it can never queue");
    VIBES_EXPECT_WHY("jog-refused",
                     "a jog is refused",
                     "a jog accepted here is dropped silently once it reaches motion, and the operator is never told");
    tm_init();
    d_profileUsable = false;
    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 1000, .f = 1000, .p = 0 };
    TEST_ASSERT_FALSE(app_testManagement_triggerTestStart("gc0001"));
    TEST_ASSERT_FALSE(app_testManagement_addManualMove(&move));
    app_testManagement_run();
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
}

void test_app_testManagement_userEndStopsRun(void)
{
    VIBES_TEST("test-run.operator-stop-is-silent",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a running test, then the operator stopping it");
    VIBES_EXPECT("moves-cleared", "the remaining moves are cleared");
    VIBES_EXPECT("returns-to-idle", "the machine returns to idle");
    VIBES_EXPECT_WHY("no-operator-notice",
                     "no notice is raised for the operator",
                     "the operator already knows they stopped the test");
    tm_init();
    tm_driveToRunning();

    /* User stop: aborts the queue, no user-facing notification. */
    TEST_ASSERT_TRUE(app_testManagement_triggerTestEnd());
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_notifyCount);

    app_testManagement_run(); /* ENDING → IDLE */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_motionDisabledAbortsRun(void)
{
    VIBES_TEST("test-run.motion-off-aborts-with-warning",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a running test, then motion turned off");
    VIBES_EXPECT("moves-cleared", "the test stops and the remaining moves are cleared");
    VIBES_EXPECT_WHY("operator-warned",
                     "the operator is warned that the test was aborted",
                     "the operator needs to know the test stopped because motion was turned off");
    tm_init();
    tm_driveToRunning();

    /* Disabling motion mid-run aborts with a WARNING. */
    d_motionEnabled = false;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
}

void test_app_testManagement_sampleLimitAbortsRun(void)
{
    VIBES_TEST("test-run.sample-limit-aborts-with-warning",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a running test, then the sample past its force limit");
    VIBES_EXPECT("moves-cleared", "the test stops and the remaining moves are cleared");
    VIBES_EXPECT_WHY("operator-warned",
                     "the operator is warned that the test was stopped",
                     "the specimen's configured limit is what stops the test");
    tm_init();
    tm_driveToRunning();

    /* Sample force/displacement limit trips → stop with a WARNING. */
    d_forceExceeded = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
}

/* Feed a running test this program (G122 appended) and run until it is all
 * handed to motion. */
static void tm_feedProgram(const app_motion_move_t *moves, uint32_t count)
{
    memcpy(d_popBuf, moves, (size_t)count * sizeof(app_motion_move_t));
    d_popBuf[count] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popCount = count + 1U;
    app_testManagement_run(); /* refill the staged buffer */
    app_testManagement_run(); /* feed it, up to the G122 */
    TEST_ASSERT_EQUAL_UINT32(count, d_addMoveCount);
}

void test_app_testManagement_sampleMaxVelocityCapsStraightMoves(void)
{
    VIBES_TEST("test-run.sample-max-velocity-caps-moves",
               "src/APP/app_testManagement.c#app_testManagement_private_feedMotionQueue",
               "a running test whose sample's Max velocity is 1 mm/s, with two straight moves at 5 mm/s and one at 0.5 mm/s in its program");
    VIBES_EXPECT_WHY("fast-moves-capped",
                     "the 5 mm/s moves are sent to motion at 1 mm/s",
                     "the sample's Max velocity is the ceiling for the test's moves, the way the machine's Velocity Max is for every move");
    VIBES_EXPECT("slow-move-kept", "the 0.5 mm/s move keeps its own speed");
    VIBES_EXPECT_WHY("operator-told-once",
                     "the operator is warned once that the test's moves are held to the sample's Max velocity",
                     "the program then runs slower than it was written");
    tm_init();
    d_velocityLimit = 1000; /* um/s */
    tm_driveToRunning();

    const app_motion_move_t program[] = {
        { .g = (uint8_t)G1_LINEAR_MOVE, .x = 10000, .f = 5000, .p = 0 },
        { .g = (uint8_t)G1_LINEAR_MOVE, .x = 0, .f = 500, .p = 0 },
        { .g = (uint8_t)G0_RAPID_MOVE, .x = 20000, .f = 5000, .p = 0 },
    };
    tm_feedProgram(program, 3U);

    TEST_ASSERT_EQUAL_INT32(1000, d_addedMoves[0].f);
    TEST_ASSERT_EQUAL_INT32(10000, d_addedMoves[0].x);
    TEST_ASSERT_EQUAL_INT32(1000, d_addedMoves[2].f);
    TEST_ASSERT_EQUAL_INT32(500, d_addedMoves[1].f);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "of 1.000 mm/s"));
}

void test_app_testManagement_sampleMaxVelocityBoundsWaveforms(void)
{
    VIBES_TEST("test-run.sample-max-velocity-bounds-waveforms",
               "src/APP/app_testManagement.c#app_testManagement_private_feedMotionQueue",
               "a running test whose sample's Max velocity is 1 mm/s, with a waveform in its program");
    VIBES_EXPECT_WHY("limit-handed-on",
                     "the waveform is sent to motion with 1 mm/s as the speed it may not exceed",
                     "a waveform cannot be slowed without changing the loading it applies, so motion refuses one that would go faster");
    tm_init();
    d_velocityLimit = 1000; /* um/s */
    tm_driveToRunning();

    const app_motion_move_t program[] = {
        { .g = (uint8_t)G123_WAVEFORM, .x = 0, .f = 0, .p = 0 },
    };
    tm_feedProgram(program, 1U);

    TEST_ASSERT_EQUAL_INT32(1000, d_addedMoves[0].f);
}

void test_app_testManagement_noSampleMaxVelocityKeepsSpeeds(void)
{
    VIBES_TEST("test-run.no-sample-max-velocity-keeps-speeds",
               "src/APP/app_testManagement.c#app_testManagement_private_feedMotionQueue",
               "a running test whose sample sets no Max velocity, with a straight move at 5 mm/s and a waveform in its program");
    VIBES_EXPECT("move-speed-kept", "the straight move keeps its own speed");
    VIBES_EXPECT("waveform-unbounded", "the waveform carries no speed limit beyond the machine's own");
    VIBES_EXPECT("nothing-said", "the operator is told nothing about speed");
    tm_init();
    tm_driveToRunning();

    const app_motion_move_t program[] = {
        { .g = (uint8_t)G1_LINEAR_MOVE, .x = 10000, .f = 5000, .p = 0 },
        { .g = (uint8_t)G123_WAVEFORM, .x = 0, .f = 0, .p = 0 },
    };
    tm_feedProgram(program, 2U);

    TEST_ASSERT_EQUAL_INT32(5000, d_addedMoves[0].f);
    TEST_ASSERT_EQUAL_INT32(0, d_addedMoves[1].f);
    TEST_ASSERT_EQUAL_UINT32(0U, d_notifyCount);
}

void test_app_testManagement_unrecordedTestIsAborted(void)
{
    VIBES_TEST("test-run.unrecorded-test-aborted",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a running test whose data file the SD card could not open");
    VIBES_EXPECT_WHY("moves-cleared",
                     "the test stops and the remaining moves are cleared",
                     "a test that is not recorded uses up the specimen for no result");
    VIBES_EXPECT("operator-warned", "the operator is warned that the test was aborted because recording failed");
    VIBES_EXPECT("not-announced-complete", "the machine does not announce the test complete");
    tm_init();
    tm_driveToRunning();

    d_recordingFailed = true;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_EQUAL_STRING("Test aborted: recording failed", d_lastNotifyText);

    app_testManagement_run(); /* ENDING -> IDLE */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_travelLimitEndsRun(void)
{
    VIBES_TEST("test-run.travel-limit-ends-the-test",
               "src/APP/app_testManagement.c#app_testManagement_private_runState",
               "a running test, then motion reporting that it dropped a move at a travel limit");
    VIBES_EXPECT_WHY("test-ends",
                     "the test stops and no further moves of its program are sent",
                     "a program missing one of its moves is a different test from the one that was asked for");
    VIBES_EXPECT("operator-warned", "the operator is warned that the test stopped at a travel limit");
    tm_init();
    tm_driveToRunning();
    d_popBuf[0].g = (uint8_t)G1_LINEAR_MOVE;
    d_popCount = 1U;

    d_motionFailure = APP_MOTION_FAILURE_TRAVEL_LIMIT;
    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "travel limit"));
}

void test_app_testManagement_limitStopBeforeATestDoesNotEndIt(void)
{
    VIBES_TEST("test-run.earlier-limit-stop-forgotten",
               "src/APP/app_testManagement.c#app_testManagement_private_processInputs",
               "a jog stopped at a travel limit while no test is running, then a test started");
    VIBES_EXPECT_WHY("test-runs",
                     "the test reaches running and keeps running",
                     "the stop belonged to the jog; a test is ended only by a stop that happens during it");
    tm_init();

    d_motionFailure = APP_MOTION_FAILURE_TRAVEL_LIMIT;
    app_testManagement_run(); /* idle: the report is read and dropped */

    tm_driveToRunning();
    app_testManagement_run();
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(0U, d_abortCount);
}

void test_app_testManagement_openFailureEndsStart(void)
{
    VIBES_TEST("test-run.missing-program-fails-start",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a start whose motion program cannot be opened");
    VIBES_EXPECT("error-raised", "the machine raises an error notice");
    VIBES_EXPECT("moves-cleared", "the queued moves are cleared");
    VIBES_EXPECT_WHY("returns-to-idle",
                     "the machine returns to idle",
                     "a missing program must not leave the machine looking as if a test is running");
    tm_init();
    d_sdOpenSucceeds = false;

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("nofile"));
    app_testManagement_run(); /* IDLE → STARTING, opens READ */
    TEST_ASSERT_FALSE(app_testManagement_isRunning());

    /* The READ open is reported as failed → ERROR notification, end the start. */
    d_sdLastOpenFailed = true;
    d_sdClosed = true;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_lastNotifyType);
    TEST_ASSERT_EQUAL_UINT32(1U, d_abortCount);
    TEST_ASSERT_FALSE(app_testManagement_isRunning());

    app_testManagement_run(); /* ENDING → IDLE */
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_runsOnlyOnceItsProgramIsOpen(void)
{
    VIBES_TEST("test-run.program-opening-holds-the-start",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a start whose program file the card is still opening, then the card reports it cannot open it");
    VIBES_EXPECT_WHY("not-running-while-opening",
                     "the test is not reported running, and takes no moves, while the file is being opened",
                     "a test that ran with no program open would take the moves of the next program uploaded");
    VIBES_EXPECT("error-raised", "the failed open raises an error notice naming the program");
    VIBES_EXPECT("returns-to-idle", "the machine then returns to idle");
    tm_init();
    d_sdOpenSucceeds = false;

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("ZJOG7N"));
    for (int i = 0; i < 5; i++)
    {
        app_testManagement_run();
        TEST_ASSERT_FALSE(app_testManagement_isRunning());
    }
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);

    d_sdLastOpenFailed = true;
    d_sdClosed = true;
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_lastNotifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "ZJOG7N"));

    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_unstoredProgramIsNotRun(void)
{
    VIBES_TEST("test-run.unstored-program-not-run",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a start whose uploaded program the card could not open for writing, with a program file of that name left on the card from before");
    VIBES_EXPECT_WHY("error-raised",
                     "the start ends with an error notice naming the program",
                     "a program the card never took must not run as whatever an older file of that name holds");
    VIBES_EXPECT("not-opened-for-reading", "the program file is never opened to read moves from it");
    VIBES_EXPECT("returns-to-idle", "the machine then returns to idle");
    tm_init();
    d_sdLastOpenFailed = true; /* the upload's open failed; the channel is closed */

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0042"));
    app_testManagement_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_lastNotifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "gc0042"));
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdOpenCount);
    TEST_ASSERT_FALSE(app_testManagement_isRunning());

    app_testManagement_run();
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_startWaitsForThePreviousRecording(void)
{
    VIBES_TEST("test-run.start-waits-for-last-recording",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a start whose program is open while the previous test's recording is still being written");
    VIBES_EXPECT_WHY("held-while-recording",
                     "the test is not reported running, and takes no moves, until that recording is closed",
                     "each recording holds only its own test, from its first move");
    VIBES_EXPECT("runs-once-closed", "it runs as soon as the recording is closed");
    tm_init();
    d_recording = true;
    d_motionIdle = true;
    d_popBuf[0].g = (uint8_t)G1_LINEAR_MOVE;
    d_popCount = 1U;

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    for (int i = 0; i < 8; i++)
    {
        app_testManagement_run();
        TEST_ASSERT_FALSE(app_testManagement_isRunning());
    }
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);

    d_recording = false;
    app_testManagement_run();
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
}

/* ====================================================================== *
 * Program check before the test moves                                    *
 * ====================================================================== */

void test_app_testManagement_invalidProgramRefusedBeforeMoving(void)
{
    VIBES_TEST("test-run.invalid-program-refused-before-moving",
               "src/APP/app_testManagement.c#app_testManagement_private_checkProgram",
               "a start whose stored program's third record breaks a rule of the machine (it would leave the travel), after two that keep to them");
    VIBES_EXPECT_WHY("nothing-moves",
                     "the test never runs and no move of it reaches motion",
                     "a test that was never going to finish must not load the specimen with the moves before the one that breaks the rule");
    VIBES_EXPECT_WHY("operator-told",
                     "the operator is warned that the test was refused, naming record 2 and that it would leave the travel",
                     "records are counted from 0, as the upload numbers them");
    VIBES_EXPECT("readable", "the program check reads back as that record and that rule");
    VIBES_EXPECT("returns-to-idle", "the machine returns to idle");
    tm_init();
    d_motionIdle = true;
    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 1000, .f = 100, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G4_DWELL, .x = 0, .f = 0, .p = 10 };
    d_popBuf[2] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 900000, .f = 100, .p = 0 };
    d_popBuf[3] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popCount = 4U;
    d_checkFault = APP_MOTION_FAILURE_OUTSIDE_TRAVEL;
    d_checkFailAt = 2U;

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    for (int i = 0; i < 8; i++)
    {
        app_testManagement_run();
        TEST_ASSERT_FALSE(app_testManagement_isRunning());
    }
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_sdOpenCount);
    TEST_ASSERT_EQUAL_UINT32(1U, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_lastNotifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "record 2 "));
    TEST_ASSERT_NOT_NULL(strstr(d_lastNotifyText, "travel"));

    app_testManagement_programCheck_S check;
    app_testManagement_getProgramCheck(&check);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, check.fault);
    TEST_ASSERT_EQUAL_UINT32(2U, check.record);
    TEST_ASSERT_FALSE(app_testManagement_isBusy());
}

void test_app_testManagement_validProgramIsCheckedThenRun(void)
{
    VIBES_TEST("test-run.valid-program-checked-then-run",
               "src/APP/app_testManagement.c#app_testManagement_private_checkProgram",
               "a start whose stored program keeps to every rule, with records after its G122, on a sample with a Max velocity of 1 mm/s");
    VIBES_EXPECT_WHY("checked-to-g122",
                     "every record up to the G122 is checked, and none after it",
                     "the program ends at its G122, so nothing after it would run");
    VIBES_EXPECT_WHY("checked-as-run",
                     "a waveform is checked with the sample's Max velocity as its speed limit",
                     "the check judges each record as it will run, and a test's waveform runs under the sample's limit");
    VIBES_EXPECT("readable-as-passed", "the program check reads back as passed");
    VIBES_EXPECT_WHY("then-runs",
                     "the test then runs its program from the first record",
                     "the program is opened a second time to run it, so the check reads none of the records the test is fed");
    tm_init();
    d_motionIdle = true;
    d_velocityLimit = 1000; /* um/s */
    d_popBuf[0] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 1000, .f = 100, .p = 0 };
    d_popBuf[1] = (app_motion_move_t){ .g = (uint8_t)G123_WAVEFORM, .x = 0, .f = 0, .p = 0 };
    d_popBuf[2] = (app_motion_move_t){ .g = (uint8_t)G122_STOP, .x = 0, .f = 0, .p = 0 };
    d_popBuf[3] = (app_motion_move_t){ .g = (uint8_t)G1_LINEAR_MOVE, .x = 5000, .f = 0, .p = 0 };
    d_popCount = 4U;

    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    tm_runUntilRunning(8);
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(2U, d_checkCount);
    TEST_ASSERT_EQUAL_INT(G123_WAVEFORM, d_lastChecked.g);
    TEST_ASSERT_EQUAL_INT32(1000, d_lastChecked.f);
    app_testManagement_programCheck_S check;
    app_testManagement_getProgramCheck(&check);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, check.fault);
    TEST_ASSERT_EQUAL_UINT32(0U, d_addMoveCount);

    app_testManagement_run(); /* refill */
    app_testManagement_run(); /* feed up to the G122 */
    TEST_ASSERT_EQUAL_UINT32(2U, d_addMoveCount);
    TEST_ASSERT_EQUAL_INT(G1_LINEAR_MOVE, d_addedMoves[0].g);
    TEST_ASSERT_EQUAL_INT32(1000, d_addedMoves[0].x);
}

void test_app_testManagement_startWaitsForEarlierMoves(void)
{
    VIBES_TEST("test-run.start-waits-for-earlier-moves",
               "src/APP/app_testManagement.c#app_testManagement_private_runStart",
               "a start accepted while a jog is still moving, then the jog finishing");
    VIBES_EXPECT_WHY("waits",
                     "the program is not opened, checked or run while the jog moves",
                     "the program is checked from where the gantry will be when it runs, and a test's recording holds only its own moves");
    VIBES_EXPECT_WHY("starts-absolute",
                     "once the jog has finished, the program is started afresh in absolute positioning, then checked and run",
                     "a jog's relative positioning must not carry into the test's program");
    tm_init();
    d_motionIdle = false;
    TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("gc0001"));
    for (int i = 0; i < 5; i++)
    {
        app_testManagement_run();
    }
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdOpenCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_beginProgramCount);
    TEST_ASSERT_FALSE(app_testManagement_isRunning());

    d_motionIdle = true;
    tm_runUntilRunning(8);
    TEST_ASSERT_TRUE(app_testManagement_isRunning());
    TEST_ASSERT_EQUAL_UINT32(1U, d_beginProgramCount);
}

/* ====================================================================== *
 * M5 — lifecycle matrix: start / end / manual across session phases      *
 * ====================================================================== */

typedef enum
{
    M5_PHASE_IDLE = 0,
    M5_PHASE_PENDING_START,
    M5_PHASE_RUNNING,
    M5_PHASE_AFTER_USER_END,
    M5_PHASE_AFTER_MOTION_ABORT,
    M5_PHASE_AFTER_SAMPLE_LIMIT,
    M5_PHASE_AFTER_OPEN_FAIL,
} m5_phase_E;

static void m5_enter_phase(m5_phase_E phase)
{
    tm_init();
    switch (phase)
    {
    case M5_PHASE_IDLE:
        break;
    case M5_PHASE_PENDING_START:
        TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("pend01"));
        break;
    case M5_PHASE_RUNNING:
        tm_driveToRunning();
        break;
    case M5_PHASE_AFTER_USER_END:
        tm_driveToRunning();
        TEST_ASSERT_TRUE(app_testManagement_triggerTestEnd());
        app_testManagement_run(); /* RUNNING → ENDING */
        app_testManagement_run(); /* ENDING → IDLE */
        break;
    case M5_PHASE_AFTER_MOTION_ABORT:
        tm_driveToRunning();
        d_motionEnabled = false;
        app_testManagement_run();
        app_testManagement_run(); /* ENDING → IDLE */
        d_motionEnabled = true;
        break;
    case M5_PHASE_AFTER_SAMPLE_LIMIT:
        tm_driveToRunning();
        d_forceExceeded = true;
        app_testManagement_run();
        app_testManagement_run();
        d_forceExceeded = false;
        break;
    case M5_PHASE_AFTER_OPEN_FAIL:
        d_sdOpenSucceeds = false;
        TEST_ASSERT_TRUE(app_testManagement_triggerTestStart("nofile"));
        app_testManagement_run();
        d_sdLastOpenFailed = true;
        d_sdClosed = true;
        app_testManagement_run();
        app_testManagement_run();
        /* The next program is uploaded: its open starts a new session. */
        d_sdOpenSucceeds = true;
        d_sdLastOpenFailed = false;
        break;
    default:
        break;
    }
}

void test_m5_lifecycle_start_manual_matrix(void)
{
    VIBES_TEST("test-run.start-and-jog-only-while-idle",
               "src/APP/app_testManagement.c#app_testManagement_isBusy",
               "a start and a jog attempted while idle, while a start is waiting to begin, while a test is running, and after every way a test can finish");
    VIBES_EXPECT("refused-while-busy", "both are refused in the two busy states: a pending start and a running test");
    VIBES_EXPECT("accepted-otherwise", "both are accepted in every other phase");
    VIBES_EXPECT("busy-matches-phase", "the machine reports itself busy in exactly those two phases");
    /* Columns: phase → expectStartAccepted, expectManualAccepted, expectBusy */
    typedef struct
    {
        m5_phase_E phase;
        bool startOk;
        bool manualOk;
        bool busy;
    } cell_t;

    static const cell_t cells[] = {
        {M5_PHASE_IDLE, true, true, false},
        {M5_PHASE_PENDING_START, false, false, true},
        {M5_PHASE_RUNNING, false, false, true},
        {M5_PHASE_AFTER_USER_END, true, true, false},
        {M5_PHASE_AFTER_MOTION_ABORT, true, true, false},
        {M5_PHASE_AFTER_SAMPLE_LIMIT, true, true, false},
        {M5_PHASE_AFTER_OPEN_FAIL, true, true, false},
    };

    const app_motion_move_t move = { .g = (uint8_t)G0_RAPID_MOVE, .x = 1, .f = 1, .p = 0 };

    for (size_t i = 0; i < sizeof(cells) / sizeof(cells[0]); i++)
    {
        const cell_t *c = &cells[i];
        m5_enter_phase(c->phase);

        TEST_ASSERT_EQUAL_INT(c->busy ? 1 : 0, app_testManagement_isBusy() ? 1 : 0);

        if (c->manualOk)
        {
            TEST_ASSERT_TRUE(app_testManagement_addManualMove(&move));
        }
        else
        {
            TEST_ASSERT_FALSE(app_testManagement_addManualMove(&move));
        }

        /* Fresh start attempt after the phase is established. */
        const bool started = app_testManagement_triggerTestStart("mtx001");
        if (c->startOk)
        {
            TEST_ASSERT_TRUE(started);
            TEST_ASSERT_TRUE(app_testManagement_isBusy());
        }
        else
        {
            TEST_ASSERT_FALSE(started);
        }
    }
}

/* After any terminal path, a full restart must reach RUNNING. */
void test_m5_restart_reaches_running_after_each_terminal(void)
{
    VIBES_TEST("test-run.restart-reaches-running-after-every-finish",
               "src/APP/app_testManagement.c#app_testManagement_run",
               "a test finished in turn by an operator stop, a motion-off abort, a sample-limit stop, and a failed open");
    VIBES_EXPECT_WHY("left-idle",
                     "the machine is left idle after each",
                     "a finished session has to fully return to idle, or the next test would never start");
    VIBES_EXPECT("restart-reaches-running", "a fresh start drives it back to a running test");
    static const m5_phase_E terminals[] = {
        M5_PHASE_AFTER_USER_END,
        M5_PHASE_AFTER_MOTION_ABORT,
        M5_PHASE_AFTER_SAMPLE_LIMIT,
        M5_PHASE_AFTER_OPEN_FAIL,
    };
    for (size_t i = 0; i < sizeof(terminals) / sizeof(terminals[0]); i++)
    {
        m5_enter_phase(terminals[i]);
        TEST_ASSERT_FALSE(app_testManagement_isBusy());
        tm_driveToRunning();
        TEST_ASSERT_TRUE(app_testManagement_isRunning());
        TEST_ASSERT_TRUE(app_testManagement_isBusy());
    }
}
