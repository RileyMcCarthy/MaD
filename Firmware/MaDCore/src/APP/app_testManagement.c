//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <string.h>

#include "HAL_lock.h"

#include "app_testManagement.h"
#include "app_motion.h"
#include "app_control.h"
#include "app_monitor.h"
#include "app_notification.h"

#include "IO_SDCard.h"
#include "IO_Debug.h"
#include "lib_utility.h"
/**********************************************************************
 * Constants
 **********************************************************************/
#define APP_TESTMANAGEMENT_STAGED_BUFFER_SIZE 32U
#define APP_TESTMANAGEMENT_GCODE_ID_SIZE 7U
/*********************************************************************
 * Macros
 **********************************************************************/
#define APP_TESTMANAGEMENT_LOCK_REQ() HAL_lock_try(app_testManagement_data.lock)
#define APP_TESTMANAGEMENT_LOCK_REQ_BLOCK()        \
    while (APP_TESTMANAGEMENT_LOCK_REQ() == false) \
    {                                              \
    }
#define APP_TESTMANAGEMENT_LOCK_REL() HAL_lock_release(app_testManagement_data.lock)
/**********************************************************************
 * Typedefs
 **********************************************************************/
typedef enum
{
    APP_TESTMANAGEMENT_END_NONE,
    APP_TESTMANAGEMENT_END_USER,
    APP_TESTMANAGEMENT_END_OPEN_FAILED,
    APP_TESTMANAGEMENT_END_COMPLETE,
    APP_TESTMANAGEMENT_END_MOTION_DISABLED,
    APP_TESTMANAGEMENT_END_LIMIT_EXCEEDED,
    APP_TESTMANAGEMENT_END_MOVE_REFUSED,
    APP_TESTMANAGEMENT_END_WAVEFORM_REFUSED,
    APP_TESTMANAGEMENT_END_TRAVEL_LIMIT,
    APP_TESTMANAGEMENT_END_HOMING_FAILED,
    APP_TESTMANAGEMENT_END_RECORDING_FAILED,
} app_testManagement_endReason_E;

typedef struct
{
    bool motionEnabled;
    bool sdGcodeClosed;
    bool sdGcodeOpen;
    bool sdGcodeLastOpenFailed;
    bool sdGcodeReadDone;
    bool limitExceeded;  /* sample force/displacement limit tripped (app_monitor) */
    bool recording;      /* app_monitor is still writing a recording */
    app_motion_failure_E motionFailure; /* a move motion could not carry out (app_motion) */
    bool recordingFailed; /* the running test has no data file (app_monitor) */
    int32_t velocityLimit; /* the sample's Max velocity, um/s; 0 = none (app_monitor) */
} app_testManagement_inputs_t;

/* Manual moves accepted from the COMMUNICATION cog, waiting, in order, for the
 * CONTROL cog to hand them to motion (single-writer: only the CONTROL cog
 * touches the motion queue). A move leaves its slot only when motion takes it,
 * so while motion's queue is full they wait here, and once every slot is taken
 * the next jog is refused. */
#define APP_TESTMANAGEMENT_MANUAL_MOVE_SLOTS (4U)

typedef struct
{
    bool triggerTestStart;
    bool triggerTestEnd;
    char pendingGcodeId[APP_TESTMANAGEMENT_GCODE_ID_SIZE];
    app_motion_move_t pendingManualMoves[APP_TESTMANAGEMENT_MANUAL_MOVE_SLOTS];
    uint32_t pendingManualMoveCount;
} app_testManagement_request_t;

typedef struct
{
    bool isRunning;
    bool isBusy;
} app_testManagement_output_t;

typedef struct
{
    app_testManagement_inputs_t inputs;
    app_testManagement_request_t request;
    app_testManagement_output_t output;

    app_testManagement_state_E state;
    app_testManagement_endReason_E endReason;

    char gcodeId[APP_TESTMANAGEMENT_GCODE_ID_SIZE];
    bool gcodeReadOpened;  /* STARTING: have we re-opened the gcode file for READ yet? */
    bool allMovesFed;      /* RUNNING: G122 seen / reader done — drain motion, then end. */
    bool velocityLimitNotified; /* the operator has been told this test's moves are slowed */

    app_motion_move_t stagedMoves[APP_TESTMANAGEMENT_STAGED_BUFFER_SIZE];
    uint32_t stagedCount;
    uint32_t stagedIndex;

    int lock;
} app_testManagement_data_t;
/**********************************************************************
 * Variable Definitions
 **********************************************************************/
static app_testManagement_data_t app_testManagement_data;
/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/
static void app_testManagement_private_processInputs(void);
static void app_testManagement_private_processRequests(void);
static void app_testManagement_private_runState(void);
static void app_testManagement_private_processOutputs(void);
static void app_testManagement_private_enterEnding(app_testManagement_endReason_E reason);
static void app_testManagement_private_feedMotionQueue(void);
static app_testManagement_endReason_E app_testManagement_private_endReasonFor(app_motion_failure_E failure);
static void app_testManagement_private_limitVelocity(app_motion_move_t *move);
/**********************************************************************
 * Private Functions
 **********************************************************************/

static void app_testManagement_private_processInputs(void)
{
    app_testManagement_data.inputs.motionEnabled = app_control_motionEnabled();
    app_testManagement_data.inputs.sdGcodeClosed = IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE);
    app_testManagement_data.inputs.sdGcodeOpen = IO_SDCard_isOpen(IO_SDCARD_CHANNEL_GCODE);
    app_testManagement_data.inputs.sdGcodeLastOpenFailed = IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_GCODE);
    app_testManagement_data.inputs.sdGcodeReadDone = IO_SDCard_isReadDone(IO_SDCARD_CHANNEL_GCODE);
    /* Sample-profile safety limits (force / displacement) — computed by app_monitor
     * against the loaded sample profile. Tripping one ends the test immediately. */
    app_testManagement_data.inputs.limitExceeded =
        app_monitor_isForceExceeded() || app_monitor_isDisplacementExceeded();
    app_testManagement_data.inputs.recording = app_monitor_isRecording();
    /* Read, and so cleared, on every cycle: a move that failed while no test
     * was running (a jog, or one queued before the test started) is not this
     * test's, and only one that fails while it runs ends it. */
    app_testManagement_data.inputs.motionFailure = app_motion_takeFailure();
    app_testManagement_data.inputs.recordingFailed = app_monitor_isRecordingFailed();
    app_testManagement_data.inputs.velocityLimit = app_monitor_getVelocityLimit();
}

static void app_testManagement_private_processRequests(void)
{
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();

    /* Hand pending manual moves to the motion queue only while motion is
     * enabled, in order, for as long as it takes them; the rest wait for the
     * next cycle. The queue is lock-free (CONTROL-cog-only access), so pushing
     * while holding our lock is safe. Handed over before the test-start
     * request: if both are pending, the manual move was ACKed first, so it
     * executes first (serial-order semantics), and a test's moves are fed only
     * into room the waiting jogs have left.
     *
     * When motion is disabled, drop the staged moves instead of enqueueing
     * them: enabling motion must never replay jogs that were pressed (or
     * raced into the request slots) while the machine was disabled. */
    if (app_testManagement_data.inputs.motionEnabled)
    {
        app_motion_move_t *const pending = app_testManagement_data.request.pendingManualMoves;
        const uint32_t count = app_testManagement_data.request.pendingManualMoveCount;
        uint32_t taken = 0U;
        while ((taken < count) && app_motion_addMove(&pending[taken]))
        {
            taken++;
        }
        for (uint32_t i = taken; i < count; i++)
        {
            pending[i - taken] = pending[i];
        }
        app_testManagement_data.request.pendingManualMoveCount = count - taken;
    }
    else
    {
        app_testManagement_data.request.pendingManualMoveCount = 0U;
    }

    if (app_testManagement_data.request.triggerTestStart &&
        (app_testManagement_data.state == APP_TESTMANAGEMENT_STATE_IDLE) &&
        app_testManagement_data.inputs.motionEnabled)
    {
        memcpy(app_testManagement_data.gcodeId,
               app_testManagement_data.request.pendingGcodeId,
               sizeof(app_testManagement_data.gcodeId));
        app_testManagement_data.gcodeReadOpened = false;
        app_testManagement_data.allMovesFed = false;
        app_testManagement_data.velocityLimitNotified = false;
        app_testManagement_data.stagedCount = 0U;
        app_testManagement_data.stagedIndex = 0U;
        /* The host uploaded the gcode by opening this channel for WRITE; close it
         * now so the write flushes. STARTING then re-opens the same file for READ
         * (sequenced via gcodeReadOpened) before feeding moves. */
        IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE);
        app_testManagement_data.state = APP_TESTMANAGEMENT_STATE_STARTING;
        /* Consume the request ONLY when we actually start. motionEnabled lags
         * one CONTROL-cog cycle (testManagement runs before app_control sets it),
         * so on the cycle a TEST_RUN arrives motionEnabled is still false — if we
         * cleared unconditionally the request would be dropped and the test would
         * silently self-cancel. Keeping it pending lets the test start on the
         * next cycle once motion is enabled. */
        app_testManagement_data.request.triggerTestStart = false;
    }

    /* triggerTestEnd is consumed by the state machine to allow it to drive
     * the ENDING transition; clear there so it's edge-triggered. */
    APP_TESTMANAGEMENT_LOCK_REL();
}

static void app_testManagement_private_enterEnding(app_testManagement_endReason_E reason)
{
    app_testManagement_data.endReason = reason;
    switch (reason)
    {
    case APP_TESTMANAGEMENT_END_COMPLETE:
        app_notification_send(APP_NOTIFICATION_TYPE_INFO, "%s", "Test Complete!");
        break;
    case APP_TESTMANAGEMENT_END_MOTION_DISABLED:
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test aborted: motion disabled");
        break;
    case APP_TESTMANAGEMENT_END_LIMIT_EXCEEDED:
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test stopped: sample limit exceeded");
        break;
    case APP_TESTMANAGEMENT_END_MOVE_REFUSED:
        /* app_motion has already said what was wrong with the move; the
         * operator also needs to know the test went no further. */
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test aborted: move refused");
        break;
    case APP_TESTMANAGEMENT_END_WAVEFORM_REFUSED:
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test aborted: waveform refused");
        break;
    case APP_TESTMANAGEMENT_END_TRAVEL_LIMIT:
        /* Which limit is in app_motion's own notification. */
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test stopped: travel limit reached");
        break;
    case APP_TESTMANAGEMENT_END_HOMING_FAILED:
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test aborted: homing failed");
        break;
    case APP_TESTMANAGEMENT_END_RECORDING_FAILED:
        /* app_monitor has already said which test and why, as an error. */
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Test aborted: recording failed");
        break;
    case APP_TESTMANAGEMENT_END_OPEN_FAILED:
    case APP_TESTMANAGEMENT_END_USER:
    case APP_TESTMANAGEMENT_END_NONE:
    default:
        break;
    }
    /* Every move not yet made is aborted, jogs still waiting for motion
     * included. */
    app_motion_abortAndClear();
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    app_testManagement_data.request.pendingManualMoveCount = 0U;
    APP_TESTMANAGEMENT_LOCK_REL();
    IO_SDCard_close(IO_SDCARD_CHANNEL_GCODE);
    app_testManagement_data.stagedCount = 0U;
    app_testManagement_data.stagedIndex = 0U;
    app_testManagement_data.state = APP_TESTMANAGEMENT_STATE_ENDING;
}

static app_testManagement_endReason_E app_testManagement_private_endReasonFor(app_motion_failure_E failure)
{
    app_testManagement_endReason_E reason = APP_TESTMANAGEMENT_END_MOVE_REFUSED;
    switch (failure)
    {
    case APP_MOTION_FAILURE_WAVEFORM:
        reason = APP_TESTMANAGEMENT_END_WAVEFORM_REFUSED;
        break;
    case APP_MOTION_FAILURE_TRAVEL_LIMIT:
        reason = APP_TESTMANAGEMENT_END_TRAVEL_LIMIT;
        break;
    case APP_MOTION_FAILURE_HOMING_FAILED:
        reason = APP_TESTMANAGEMENT_END_HOMING_FAILED;
        break;
    case APP_MOTION_FAILURE_NO_SPEED:
    case APP_MOTION_FAILURE_OUTSIDE_TRAVEL:
    case APP_MOTION_FAILURE_NONE:
    case APP_MOTION_FAILURE_COUNT:
    default:
        break;
    }
    return reason;
}

/* The sample's Max velocity is the ceiling for every move of the test, as the
 * machine's Velocity Max is for every move at all: a straight move faster than
 * it runs at it, and a waveform, which cannot be slowed without changing the
 * loading it applies, carries it as the speed it may not exceed, so motion
 * refuses one that would go faster. The operator is warned once per test that
 * the program runs slower than written. Applying it twice changes nothing, so
 * a move retried on a full motion queue is safe to pass through again. */
static void app_testManagement_private_limitVelocity(app_motion_move_t *move)
{
    const int32_t limit = app_testManagement_data.inputs.velocityLimit;
    if (limit <= 0)
    {
        return;
    }
    switch (move->g)
    {
    case G0_RAPID_MOVE:
    case G1_LINEAR_MOVE:
    case G124_OPEN_LOOP_MOVE:
        if (move->f > limit)
        {
            move->f = limit;
            if (app_testManagement_data.velocityLimitNotified == false)
            {
                app_testManagement_data.velocityLimitNotified = true;
                app_notification_send(APP_NOTIFICATION_TYPE_WARNING,
                                      "Moves slowed to the sample Max velocity of %u.%03u mm/s",
                                      (unsigned)((uint32_t)limit / LIB_UTILITY_UM_PER_MM),
                                      (unsigned)((uint32_t)limit % LIB_UTILITY_UM_PER_MM));
            }
        }
        break;
    case G123_WAVEFORM:
        if ((move->f <= 0) || (move->f > limit))
        {
            move->f = limit;
        }
        break;
    default:
        break;
    }
}

static void app_testManagement_private_feedMotionQueue(void)
{
    /* End-of-program reached (G122 or reader EOF): don't abort the queued moves —
     * let the gantry finish executing them, then complete once motion is idle. */
    if (app_testManagement_data.allMovesFed)
    {
        if (app_motion_isIdle())
        {
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_COMPLETE);
        }
        return;
    }

    /* Drain anything still in the staged buffer before reading more from SD. */
    while (app_testManagement_data.stagedIndex < app_testManagement_data.stagedCount)
    {
        app_motion_move_t *move =
            &app_testManagement_data.stagedMoves[app_testManagement_data.stagedIndex];

        if (move->g == G122_STOP)
        {
            app_testManagement_data.stagedIndex++;
            app_testManagement_data.allMovesFed = true;  /* drain, then end */
            return;
        }

        app_testManagement_private_limitVelocity(move);
        if (app_motion_addMove(move) == false)
        {
            /* motion queue full — retry next tick */
            return;
        }
        app_testManagement_data.stagedIndex++;
    }

    /* Staged buffer empty: refill in bulk from IO_SDCard queue. */
    app_testManagement_data.stagedIndex = 0U;
    app_testManagement_data.stagedCount = IO_SDCard_popMultiple(
        IO_SDCARD_CHANNEL_GCODE,
        app_testManagement_data.stagedMoves,
        APP_TESTMANAGEMENT_STAGED_BUFFER_SIZE);

    if (app_testManagement_data.stagedCount == 0U)
    {
        if (app_testManagement_data.inputs.sdGcodeReadDone)
        {
            DEBUG_INFO("%s", "GCODE: reader done, draining motion\n");
            app_testManagement_data.allMovesFed = true;  /* drain, then end */
        }
    }
}

static void app_testManagement_private_runState(void)
{
    /* triggerTestEnd applies in STARTING and RUNNING; sample then clear under lock. */
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    const bool endRequested = app_testManagement_data.request.triggerTestEnd;
    app_testManagement_data.request.triggerTestEnd = false;
    APP_TESTMANAGEMENT_LOCK_REL();

    switch (app_testManagement_data.state)
    {
    case APP_TESTMANAGEMENT_STATE_IDLE:
        break;

    case APP_TESTMANAGEMENT_STATE_STARTING:
        if (endRequested)
        {
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_USER);
        }
        else if (app_testManagement_data.inputs.motionEnabled == false)
        {
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_MOTION_DISABLED);
        }
        else if (app_testManagement_data.inputs.sdGcodeLastOpenFailed)
        {
            /* The program file could not be opened: for READ, or before that
             * for the upload that was to write it. A program the card never
             * took is not run, whatever a file of that name still holds. */
            app_notification_send(APP_NOTIFICATION_TYPE_ERROR,
                                  "Failed to open test gcode '%s'",
                                  app_testManagement_data.gcodeId);
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_OPEN_FAILED);
        }
        else if (app_testManagement_data.gcodeReadOpened == false)
        {
            /* Phase 1: wait for the WRITE channel (closed in processRequests) to
             * finish flushing+closing, then re-open the same file for READ. Only
             * proceed once it's actually closed — otherwise we'd start running
             * against a half-written / write-mode channel. */
            if (app_testManagement_data.inputs.sdGcodeClosed)
            {
                IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE,
                               app_testManagement_data.gcodeId,
                               IO_SDCARD_MODE_READ);
                app_testManagement_data.gcodeReadOpened = true;
            }
        }
        else if (app_testManagement_data.inputs.sdGcodeOpen &&
                 (app_testManagement_data.inputs.recording == false))
        {
            /* Phase 2: the card has opened the program file for READ. Start
             * feeding moves. While the open is still waiting there is nothing to
             * run, and a failed open ends the start above. A recording still
             * being written (the previous test's tail) is closed first: the
             * monitor records whatever runs, and this test's first moves
             * belong in this test's file. */
            app_testManagement_data.state = APP_TESTMANAGEMENT_STATE_RUNNING;
        }
        break;

    case APP_TESTMANAGEMENT_STATE_RUNNING:
        if (endRequested)
        {
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_USER);
        }
        else if (app_testManagement_data.inputs.motionEnabled == false)
        {
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_MOTION_DISABLED);
        }
        else if (app_testManagement_data.inputs.recordingFailed)
        {
            /* Nothing of this test reaches the card, so running on would use
             * up the specimen for no result. */
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_RECORDING_FAILED);
        }
        else if (app_testManagement_data.inputs.limitExceeded)
        {
            /* Sample exceeded its force/displacement limit — stop the test now
             * (abort the queued moves) rather than drive past the safe envelope. */
            app_testManagement_private_enterEnding(APP_TESTMANAGEMENT_END_LIMIT_EXCEEDED);
        }
        else if (app_testManagement_data.inputs.motionFailure != APP_MOTION_FAILURE_NONE)
        {
            /* A move the program asked for could not run. Motion has dropped
             * the moves behind it, and a refused move drains exactly like a
             * finished one, so without this the test would end "complete". */
            app_testManagement_private_enterEnding(
                app_testManagement_private_endReasonFor(app_testManagement_data.inputs.motionFailure));
        }
        else
        {
            app_testManagement_private_feedMotionQueue();
        }
        break;

    case APP_TESTMANAGEMENT_STATE_ENDING:
        if (app_testManagement_data.inputs.sdGcodeClosed)
        {
            app_testManagement_data.state = APP_TESTMANAGEMENT_STATE_IDLE;
            app_testManagement_data.endReason = APP_TESTMANAGEMENT_END_NONE;
        }
        break;

    case APP_TESTMANAGEMENT_STATE_COUNT:
    default:
        break;
    }
}

static void app_testManagement_private_processOutputs(void)
{
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    app_testManagement_data.output.isRunning =
        (app_testManagement_data.state == APP_TESTMANAGEMENT_STATE_RUNNING);
    app_testManagement_data.output.isBusy =
        (app_testManagement_data.state != APP_TESTMANAGEMENT_STATE_IDLE) ||
        app_testManagement_data.request.triggerTestStart ||
        app_testManagement_data.request.triggerTestEnd;
    APP_TESTMANAGEMENT_LOCK_REL();
}

/**********************************************************************
 * Function Definitions
 **********************************************************************/

void app_testManagement_init(int lock)
{
    memset(&app_testManagement_data, 0, sizeof(app_testManagement_data));
    app_testManagement_data.lock = lock;
    app_testManagement_data.state = APP_TESTMANAGEMENT_STATE_IDLE;
}

void app_testManagement_run(void)
{
    app_testManagement_private_processInputs();
    app_testManagement_private_processRequests();
    app_testManagement_private_runState();
    app_testManagement_private_processOutputs();
}

bool app_testManagement_isRunning(void)
{
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    const bool isRunning = app_testManagement_data.output.isRunning;
    APP_TESTMANAGEMENT_LOCK_REL();
    return isRunning;
}

bool app_testManagement_isBusy(void)
{
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    const bool isBusy =
        (app_testManagement_data.state != APP_TESTMANAGEMENT_STATE_IDLE) ||
        app_testManagement_data.request.triggerTestStart ||
        app_testManagement_data.request.triggerTestEnd;
    APP_TESTMANAGEMENT_LOCK_REL();
    return isBusy;
}

bool app_testManagement_triggerTestStart(const char *gcodeId)
{
    if (gcodeId == NULL)
    {
        return false;
    }
    /* Motion refuses every move on an unusable profile, so a test started on
     * one would wait forever for moves it can never queue. */
    if ((app_control_motionEnabled() == false) || (app_motion_isProfileUsable() == false))
    {
        return false;
    }
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    const bool isBusy =
        (app_testManagement_data.state != APP_TESTMANAGEMENT_STATE_IDLE) ||
        app_testManagement_data.request.triggerTestStart ||
        app_testManagement_data.request.triggerTestEnd;
    if (isBusy == false)
    {
        strncpy(app_testManagement_data.request.pendingGcodeId, gcodeId,
                sizeof(app_testManagement_data.request.pendingGcodeId) - 1U);
        app_testManagement_data.request.pendingGcodeId[
            sizeof(app_testManagement_data.request.pendingGcodeId) - 1U] = '\0';
        app_testManagement_data.request.triggerTestStart = true;
    }
    APP_TESTMANAGEMENT_LOCK_REL();
    return (isBusy == false);
}

bool app_testManagement_triggerTestEnd(void)
{
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    app_testManagement_data.request.triggerTestEnd = true;
    APP_TESTMANAGEMENT_LOCK_REL();
    return true;
}

bool app_testManagement_addManualMove(const app_motion_move_t *move)
{
    if (move == NULL)
    {
        return false;
    }
    /* Same gate as triggerTestStart: a jog pressed while motion is disabled
     * must not sit in a request slot and fire the moment motion is re-enabled,
     * and one on an unusable profile would be dropped by motion unseen. */
    if ((app_control_motionEnabled() == false) || (app_motion_isProfileUsable() == false))
    {
        return false;
    }

    /* Single-writer design: this runs on the COMMUNICATION cog, which must not
     * touch the (lock-free, CONTROL-cog-only) motion queue. Stage the move in a
     * request slot under our lock; processRequests() enqueues it on the next
     * CONTROL cycle. The busy check and the staging are atomic here, so a move
     * can never slip into a test that is starting concurrently. ACK therefore
     * means "accepted for enqueue", and NACK when busy, motion is disabled, or
     * slots are full. */
    APP_TESTMANAGEMENT_LOCK_REQ_BLOCK();
    const bool isBusy =
        (app_testManagement_data.state != APP_TESTMANAGEMENT_STATE_IDLE) ||
        app_testManagement_data.request.triggerTestStart ||
        app_testManagement_data.request.triggerTestEnd;
    bool accepted = false;
    if ((isBusy == false) &&
        (app_testManagement_data.request.pendingManualMoveCount < APP_TESTMANAGEMENT_MANUAL_MOVE_SLOTS))
    {
        app_testManagement_data.request.pendingManualMoves[
            app_testManagement_data.request.pendingManualMoveCount] = *move;
        app_testManagement_data.request.pendingManualMoveCount++;
        accepted = true;
    }
    APP_TESTMANAGEMENT_LOCK_REL();

    return accepted;
}

/**********************************************************************
 * End of File
 **********************************************************************/
