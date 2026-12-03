// Unity unit-test suite for src/APP/app_motion.c
//
// app_motion is a pure motion executor: it snapshots all external inputs once
// per app_motion_run() (via processInputs), runs a small state machine
// (DISABLED -> WAITING -> MOVING), pops moves from an internal lib_staticQueue,
// and drives the servo via the dev_servo API. It also owns the G28 homing
// sub-state-machine and converts steps<->um for the setpoint/position getters.
//
// INPUT-SNAPSHOT cadence: the module reads ALL inputs once at the top of
// app_motion_run() and the rest of the tick operates on that snapshot. So set
// double values BEFORE the run() that should observe them, and drive run() the
// right number of cycles. In particular, WAITING pops a move + calls
// moveManager_start in the SAME run that transitions to MOVING; the next run
// (state MOVING) calls moveManager_run.
//
// Library/ (lib_staticQueue, lib_timer, lib_utility) is compiled for real and
// used for real. All peer dependencies are local controllable test doubles.
//
// The module under test is pulled in via #include of its .c so we can reach its
// public API; its private state machine is exercised purely through that API.

#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdint.h>
#include <stdbool.h>

#include "HAL_lock.h"
#include "dev_servo.h"                // dev_servo_channel_E, DEV_SERVO_CHANNEL_MAIN
#include "dev_nvram.h"                // dev_nvram_channel_t, DEV_NVRAM_CHANNEL_MACHINE_PROFILE
#include "dev_nvram_machineProfile.h" // MachineProfile
#include "HAL_GPIO.h"                 // HAL_GPIO_channel_E, HAL_GPIO_ENDSTOP_UPPER
#include "IO_positionFeedback.h"      // IO_positionFeedback_channel_E
#include "app_control.h"              // app_control_fault_E

// The motion state machine against the dev_servo doubles below; the
// closed-loop driver itself is validated by its own suite, not here.
#include "app_motion.h"

/**********************************************************************
 * Shared HAL mock (test/mock_propeller2.c)
 **********************************************************************/
extern void HAL_lock_mock_reset(void);
extern uint32_t global_timeus;  // microseconds; HAL_time_getMs() == us/1000
extern int _stdio_debug_lock;   // app_motion.c's DEBUG_* path locks this

/**********************************************************************
 * Test doubles for peer dependencies
 **********************************************************************/

/* --- app_control --- */
static bool d_motionEnabled;
static bool d_speedLimited;

bool app_control_motionEnabled(void) { return d_motionEnabled; }
bool app_control_speedLimited(void) { return d_speedLimited; }
static app_control_fault_E d_fault;
app_control_fault_E app_control_getFault(void) { return d_fault; }

/* --- dev_servo inputs --- */
static int32_t d_steps;       // dev_servo_getPosition(MAIN)
static bool d_atTarget;       // dev_servo_atTarget(MAIN)
static uint32_t d_handovers;  // dev_servo_getHandovers(MAIN)
static uint32_t d_stageCount; // dev_servo_stageNext calls
static int32_t d_lastStageTarget;
static int32_t d_lastStageStepsPerSecond;
static bool d_stagePending;      // a staged move the servo has not switched to
static uint32_t d_speedLimitCount; // dev_servo_setSpeedLimit calls
static int32_t d_speedLimit;       // the last limit set (DEV_SERVO_SPEED_UNLIMITED = none, 0 = hold)
static int32_t d_target;      // dev_servo_getTarget(MAIN)
static int32_t d_setpoint;    // dev_servo_getSetpoint(MAIN)

int32_t dev_servo_getPosition(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_steps;
}
bool dev_servo_atTarget(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_atTarget;
}
uint32_t dev_servo_getHandovers(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_handovers;
}
/* The driver refuses a feedrate that is not above zero (pinned against the real
 * implementation in test_dev_servo, servo.zero-speed-move-refused); these
 * doubles mirror that one rule and record only what it accepts. */
bool dev_servo_stageNext(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    if (feedrateCountsPerSec <= 0)
    {
        return false;
    }
    d_stageCount++;
    d_lastStageTarget = targetCounts;
    d_lastStageStepsPerSecond = feedrateCountsPerSec;
    d_stagePending = true;
    return true;
}
void dev_servo_setSpeedLimit(dev_servo_channel_E ch, int32_t limitCountsPerSec)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_speedLimitCount++;
    d_speedLimit = limitCountsPerSec;
}
int32_t dev_servo_getTarget(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_target;
}
int32_t dev_servo_getSetpoint(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_setpoint;
}
/* The in-position window the real driver gives a 100 counts/mm encoder: its
 * two-count floor (servo.in-position-window-from-profile). */
int32_t dev_servo_getInPositionWindow(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return 2;
}

/* --- HAL_GPIO inputs: the two travel-limit switches, and nothing else --- */
static bool d_endstopUpperActive; // HAL_GPIO_getActive(ENDSTOP_UPPER)
static bool d_endstopLowerActive; // HAL_GPIO_getActive(ENDSTOP_LOWER)

bool HAL_GPIO_getActive(HAL_GPIO_channel_E channel)
{
    if (channel == HAL_GPIO_ENDSTOP_UPPER)
    {
        return d_endstopUpperActive;
    }
    TEST_ASSERT_EQUAL_INT(HAL_GPIO_ENDSTOP_LOWER, channel);
    return d_endstopLowerActive;
}

/* --- dev_servo outputs (record the last call + counts) --- */
static uint32_t d_moveCount;
static int32_t d_lastMoveTarget;
static int32_t d_lastMoveStepsPerSecond;
static uint32_t d_stopCount;
static uint32_t d_enableCount;
static bool d_lastEnable;
static uint32_t d_setPositionCount;
static int32_t d_lastSetPosition;

bool dev_servo_moveTo(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    if (feedrateCountsPerSec <= 0)
    {
        return false;
    }
    d_moveCount++;
    d_lastMoveTarget = targetCounts;
    d_lastMoveStepsPerSecond = feedrateCountsPerSec;
    return true;
}

static uint32_t d_openLoopMoveCount;
static int32_t d_lastOpenLoopTarget;
static int32_t d_lastOpenLoopStepsPerSecond;

bool dev_servo_moveToOpenLoop(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    if (feedrateCountsPerSec <= 0)
    {
        return false;
    }
    d_openLoopMoveCount++;
    d_lastOpenLoopTarget = targetCounts;
    d_lastOpenLoopStepsPerSecond = feedrateCountsPerSec;
    return true;
}

/* --- dev_servo velocity mode (record the last call + count) --- */
static uint32_t d_setVelocityCount;
static int32_t d_lastSetVelocity;

void dev_servo_setVelocity(dev_servo_channel_E ch, int32_t velCountsPerSec)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_setVelocityCount++;
    d_lastSetVelocity = velCountsPerSec;
}
void dev_servo_stop(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_stopCount++;
}
void dev_servo_enable(dev_servo_channel_E ch, bool enable)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_enableCount++;
    d_lastEnable = enable;
}
static uint32_t d_disableAfterStopCount;
void dev_servo_disableAfterStop(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_disableAfterStopCount++;
}
void dev_servo_setPosition(dev_servo_channel_E ch, int32_t counts)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    d_setPositionCount++;
    d_lastSetPosition = counts;
}

/* --- dev_servo waveform: record exactly what the adapter asked the driver for,
 * and let a test decide whether the driver accepts it. --- */
static uint32_t d_waveformCount;
static int32_t d_lastWaveCentre;
static int32_t d_lastWaveAmplitude;
static uint32_t d_lastWaveFreqMicroHz;
static uint32_t d_lastWaveCycles;
static dev_servo_wave_E d_lastWaveShape;
static uint16_t d_lastWaveSkew;
static uint32_t d_lastWaveDwellHighUs;
static uint32_t d_lastWaveDwellLowUs;
static bool d_waveformAccepted = true;
/* dev_servo_waveformFeasible: whether the machine's envelope can run it. */
static bool d_waveformFeasible = true;
static uint32_t d_waveformFeasibleCount;

/* The driver owns which traverse profiles exist; this suite stubs the driver,
 * so it mirrors that one rule. The rule itself is pinned against the real
 * implementation in test_dev_servo (servo.wave-shape-from-wire) -- here it
 * exists only so app_motion's refusal path has something to refuse against. */
/* --- app_notification (app_motion reports an unusable machine profile) --- */
#include "app_notification.h"
#include <stdarg.h>
#include <stdio.h>
static int d_notify_calls;
static app_notification_type_E d_notify_lastType;
static char d_notify_lastText[128];
void app_notification_send(app_notification_type_E type, const char *format, ...)
{
    d_notify_calls++;
    d_notify_lastType = type;
    va_list args;
    va_start(args, format);
    (void)vsnprintf(d_notify_lastText, sizeof(d_notify_lastText), format, args);
    va_end(args);
}

bool dev_servo_waveShapeFromWire(uint8_t wire, dev_servo_wave_E *shape)
{
    if ((shape == NULL) || (wire > (uint8_t)DEV_SERVO_WAVE_TRIANGLE))
    {
        return false;
    }
    *shape = (wire == (uint8_t)DEV_SERVO_WAVE_TRIANGLE) ? DEV_SERVO_WAVE_TRIANGLE : DEV_SERVO_WAVE_SINE;
    return true;
}

bool dev_servo_waveformShapeKnown(const dev_servo_waveform_S *waveform)
{
    TEST_ASSERT_NOT_NULL(waveform);
    return (waveform->endFreqMicroHz == 0U) ||
           ((waveform->shape == DEV_SERVO_WAVE_SINE) && (waveform->dwellHighUs == 0U) &&
            (waveform->dwellLowUs == 0U) && (waveform->skewPerMille == DEV_SERVO_SKEW_SYMMETRIC));
}

bool dev_servo_waveformFeasible(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    TEST_ASSERT_NOT_NULL(waveform);
    d_waveformFeasibleCount++;
    return d_waveformFeasible && (waveform->amplitudeCounts > 0) && (waveform->freqMicroHz != 0U);
}

static bool d_lastWaveStartHigh;
static uint32_t d_lastWaveEndFreq;
static int32_t d_lastWaveMaxVelocity;

bool dev_servo_startWaveform(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    TEST_ASSERT_NOT_NULL(waveform);
    const int32_t amplitudeCounts = waveform->amplitudeCounts;
    const uint32_t freqMicroHz = waveform->freqMicroHz;
    d_waveformCount++;
    d_lastWaveCentre = waveform->centreCounts;
    d_lastWaveAmplitude = amplitudeCounts;
    d_lastWaveStartHigh = waveform->startHigh;
    d_lastWaveEndFreq = waveform->endFreqMicroHz;
    d_lastWaveFreqMicroHz = freqMicroHz;
    d_lastWaveCycles = waveform->cycles;
    d_lastWaveShape = waveform->shape;
    d_lastWaveSkew = waveform->skewPerMille;
    d_lastWaveDwellHighUs = waveform->dwellHighUs;
    d_lastWaveDwellLowUs = waveform->dwellLowUs;
    d_lastWaveMaxVelocity = waveform->maxVelocityCounts;
    /* The real driver refuses these outright (see dev_servo_startWaveform).
     * Modelling just that rule keeps the adapter's degenerate-input behaviour
     * honest without reimplementing the whole feasibility envelope here --
     * `d_waveformAccepted` stands in for an envelope rejection. */
    if ((amplitudeCounts <= 0) || (freqMicroHz == 0U))
    {
        return false;
    }
    return d_waveformAccepted;
}

/* --- IO_positionFeedback output (record last call) --- */
static uint32_t d_setValueCount;
static int32_t d_lastSetValueNM;

bool IO_positionFeedback_setValue(IO_positionFeedback_channel_E ch, int32_t positionUM)
{
    TEST_ASSERT_EQUAL_INT(IO_POSITION_FEEDBACK_CHANNEL_SERVO_FEEDBACK, ch);
    d_setValueCount++;
    d_lastSetValueNM = positionUM;
    return true;
}

/* --- dev_nvram (feeds the MachineProfile consumed by app_motion_init) --- */
static MachineProfile d_machineProfile;

static bool d_nvramReadSucceeds = true;
bool dev_nvram_getChannelData(dev_nvram_channel_t channel, void *data, size_t size)
{
    if (!d_nvramReadSucceeds)
    {
        return false;
    }
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, channel);
    TEST_ASSERT_EQUAL_UINT(sizeof(MachineProfile), size);
    memcpy(data, &d_machineProfile, sizeof(MachineProfile));
    return true;
}


/**********************************************************************
 * Module under test
 **********************************************************************/
#include "../../src/APP/app_motion.c"

/**********************************************************************
 * Fixture helpers
 **********************************************************************/

/* Reset all doubles to a benign baseline. */
static void doubles_reset(void)
{
    d_openLoopMoveCount = 0U;
    d_lastOpenLoopTarget = 0;
    d_lastOpenLoopStepsPerSecond = 0;
    d_motionEnabled = true;
    d_speedLimited = false;
    d_steps = 0;
    d_atTarget = false;
    d_handovers = 0U;
    d_stageCount = 0U;
    d_lastStageTarget = 0;
    d_lastStageStepsPerSecond = 0;
    d_stagePending = false;
    d_speedLimitCount = 0U;
    d_speedLimit = DEV_SERVO_SPEED_UNLIMITED;
    d_target = 0;
    d_setpoint = 0;
    d_endstopUpperActive = false;
    d_endstopLowerActive = false;

    d_moveCount = 0U;
    d_lastMoveTarget = 0;
    d_lastMoveStepsPerSecond = 0U;
    d_setVelocityCount = 0U;
    d_lastSetVelocity = 0;
    d_stopCount = 0U;
    d_enableCount = 0U;
    d_lastEnable = false;
    d_disableAfterStopCount = 0U;
    d_fault = APP_CONTROL_FAULT_NONE;
    d_setPositionCount = 0U;
    d_lastSetPosition = 0;

    d_setValueCount = 0U;
    d_lastSetValueNM = 0;

    /* A representative, easy-to-reason-about machine profile.
     * 100 steps/mm keeps step<->um math exact for round numbers. */
    d_nvramReadSucceeds = true;
    d_notify_calls = 0;
    d_notify_lastType = APP_NOTIFICATION_TYPE_MESSAGE;
    memset(&d_machineProfile, 0, sizeof(d_machineProfile));
    /* The servo closes on the encoder, so the encoder's scale is the one that
     * converts; the servo's matches it unless a test says otherwise. */
    d_machineProfile.encoderStepsPerMM = 100;
    d_machineProfile.servoStepsPerMM = 100;
    d_machineProfile.maxPosition = 200;     // mm
    d_machineProfile.homingVelocity = 5;    // mm/s
    d_machineProfile.homingOffset = 10;     // mm
    d_machineProfile.jawOffset = 3;         // mm
    d_machineProfile.restrictedVelocity = 10; // mm/s, as the failsafe profile
}

/* Full init with the current doubles + a fresh lock id.
 *
 * app_motion_data is a file-static that app_motion_init() only partially
 * initialises (it never resets .state / .currentMove / timers). On real
 * hardware that is fine because it starts zeroed at boot; in a single test
 * binary the struct persists across tests, so we zero it here to reproduce the
 * fresh-boot state (state == APP_MOTION_DISABLED == 0, empty queue). */
static void motion_init(void)
{
    memset(&app_motion_data, 0, sizeof(app_motion_data));
    app_motion_init(HAL_lock_create());
}

/* Drive the module from a freshly-initialised state (DISABLED) into WAITING:
 *   run 1: motionEnabled -> DISABLED handler enables the stepper -> WAITING. */
static void motion_driveToWaiting(void)
{
    d_motionEnabled = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle()); /* WAITING + empty queue */
}

/* A waveform record. Symmetric and hold-free unless a test says otherwise --
 * the same cycle G123 has always meant. */
static app_motion_move_t make_waveform(int32_t amplitudeTenthUm, uint32_t freqMicroHz,
                                       uint32_t cycles, uint8_t shape)
{
    app_motion_move_t m;
    memset(&m, 0, sizeof(m));
    m.g = (uint8_t)G123_WAVEFORM;
    m.wave.amplitudeTenthUm = amplitudeTenthUm;
    m.wave.freqMicroHz = freqMicroHz;
    m.wave.cycles = cycles;
    m.wave.skewPerMille = 500U;
    m.wave.shape = shape;
    return m;
}

static app_motion_move_t make_move(uint8_t g, int32_t x, int32_t f, uint32_t p)
{
    app_motion_move_t m;
    m.g = g;
    m.x = x;
    m.f = f;
    m.p = p;
    return m;
}

/**********************************************************************
 * setUp / tearDown
 **********************************************************************/
void setUp(void)
{
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create(); /* module emits DEBUG_* */
    global_timeus = 0U;
    doubles_reset();
    motion_init();
}

void tearDown(void) {}

/**********************************************************************
 * Tests: state-machine transitions
 **********************************************************************/

/* After init the module is DISABLED: the first enabled run enables the stepper
 * exactly once and lands in WAITING (idle). */
void test_init_then_enabled_run_enables_stepper_and_waits(void)
{
    VIBES_TEST("motion.enable-turns-drive-on-and-waits",
               "src/APP/app_motion.c#app_motion_private_getDesiredState",
               "motion just initialised, then motion enabled for the first cycle");
    VIBES_EXPECT("drive-on-once", "the drive is turned on once");
    VIBES_EXPECT("planner-idle", "the motion planner is left idle, waiting for a move");
    /* Not idle before the first run: state is DISABLED, not WAITING. */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    d_motionEnabled = true;
    app_motion_run();

    TEST_ASSERT_EQUAL_UINT32(1U, d_enableCount);
    TEST_ASSERT_TRUE(d_lastEnable);
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

/* Disabling motion from any state forces DISABLED: the drive brakes to rest
 * and then turns off, and the queue is emptied (so a queued move is dropped). */
void test_disable_stops_disables_and_clears_queue(void)
{
    VIBES_TEST("motion.disable-stops-and-drops-queue",
               "src/APP/app_motion.c#app_motion_private_getDesiredState",
               "motion waiting with a queued move, then motion disabled by the operator, with no fault showing");
    VIBES_EXPECT_WHY("drive-brakes-then-off",
                     "the drive is asked to brake to rest and only then turn off",
                     "a drive whose power is cut at speed lets the carriage coast on past where the operator stopped it");
    VIBES_EXPECT_WHY("queue-emptied",
                     "the queue is emptied, so re-enabling leaves the motion planner idle",
                     "a disabled machine must not finish a leftover move when the operator re-enables motion");
    motion_driveToWaiting();

    /* Queue a move that will be discarded by the disable path. */
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    TEST_ASSERT_FALSE(app_motion_isIdle()); /* queue non-empty */

    const uint32_t enablesBefore = d_enableCount;
    d_motionEnabled = false;
    app_motion_run();

    TEST_ASSERT_TRUE(d_disableAfterStopCount >= 1U);
    TEST_ASSERT_EQUAL_UINT32(enablesBefore, d_enableCount);

    /* Re-enable: queue was emptied, so we go straight back to idle WAITING. */
    d_motionEnabled = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

void test_a_fault_turns_the_drive_off_at_once(void)
{
    VIBES_TEST("motion.fault-disables-at-once",
               "src/APP/app_motion.c#app_motion_private_getDesiredState",
               "motion enabled, then disabled because a fault is showing");
    VIBES_EXPECT_WHY("off-at-once",
                     "the drive is stopped and turned off in the same pass, with no braking first",
                     "an emergency stop, a lost drive or a stalled carriage must take the drive's power at once");
    motion_driveToWaiting();
    d_fault = APP_CONTROL_FAULT_ESD_SWITCH;
    d_motionEnabled = false;
    app_motion_run();
    TEST_ASSERT_TRUE(d_stopCount >= 1U);
    TEST_ASSERT_FALSE(d_lastEnable);
    TEST_ASSERT_EQUAL_UINT32(0U, d_disableAfterStopCount);
}

/* WAITING with a queued G0 pops it and issues the move in the SAME run that
 * transitions to MOVING; isIdle becomes false. */
void test_waiting_pops_and_starts_move_then_moving(void)
{
    VIBES_TEST("motion.waiting-starts-queued-move",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "the motion planner idle in absolute mode, with a rapid move of 2 millimetres at 50 millimetres per second queued");
    VIBES_EXPECT("commanded-same-cycle", "the drive is commanded to that target and feedrate on the same cycle");
    VIBES_EXPECT("planner-busy", "the planner is then busy");
    motion_driveToWaiting();
    d_moveCount = 0U; /* ignore any earlier moves */

    /* Absolute mode (init default): target 2.000mm @ 50.000mm/s, 100 steps/mm
     *   steps = 2000um * 100 / 1000 = 200
     *   feed  = 50000(um/s) * 100 / 1000 = 5000 steps/s */
    app_motion_move_t mv = make_move((uint8_t)G0_RAPID_MOVE, 2000, 50000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));

    app_motion_run(); /* WAITING -> pop+start -> MOVING */

    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(200, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_UINT32(5000U, d_lastMoveStepsPerSecond);
    TEST_ASSERT_FALSE(app_motion_isIdle()); /* now MOVING */
}

/* A linear move completes (back to WAITING/idle) only once dev_servo reports
 * atTarget; before that it stays MOVING. */
void test_moving_completes_only_when_at_target(void)
{
    VIBES_TEST("motion.move-completes-on-arrival",
               "src/APP/app_motion.c#app_motion_private_moveManager_run",
               "a linear move in flight, first with the drive still travelling, then with the drive at the target");
    VIBES_EXPECT("busy-before-arrival", "the motion planner is busy on the first check");
    VIBES_EXPECT("idle-after-arrival", "the motion planner is idle on the second check");
    motion_driveToWaiting();

    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));

    d_atTarget = false;
    app_motion_run(); /* WAITING -> MOVING (start) */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    app_motion_run(); /* MOVING, not at target -> stays MOVING */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    d_atTarget = true;
    app_motion_run(); /* MOVING, at target -> WAITING */
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

/**********************************************************************
 * Tests: look-ahead between straight moves
 **********************************************************************/

/* Queue `n` moves and start the first (WAITING -> MOVING). */
static void motion_queueAndStart(const app_motion_move_t *moves, int n)
{
    for (int i = 0; i < n; i++)
    {
        TEST_ASSERT_TRUE(app_motion_addMove(&moves[i]));
    }
    app_motion_run();
}

void test_the_next_straight_move_is_staged_while_one_runs(void)
{
    VIBES_TEST("motion.next-move-staged",
               "src/APP/app_motion.c#app_motion_private_stageNext",
               "a straight move to 1 mm running, with a straight move to 2 mm queued after it");
    VIBES_EXPECT_WHY("staged", "the move to 2 mm is handed to the drive while the first is still running",
                     "the drive can only carry its speed into the next move if it knows that move before it arrives");
    VIBES_EXPECT("not-started-early", "the first move is not cut short: the drive is given no new target");
    motion_driveToWaiting();
    const app_motion_move_t moves[2] = {make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0),
                                        make_move((uint8_t)G1_LINEAR_MOVE, 2000, 100, 0)};
    motion_queueAndStart(moves, 2);
    d_target = 100;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stageCount);
    TEST_ASSERT_EQUAL_INT32(200, d_lastStageTarget);
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
}

void test_the_staged_move_becomes_the_running_one_when_the_drive_switches(void)
{
    VIBES_TEST("motion.hand-over-taken",
               "src/APP/app_motion.c#app_motion_private_takeHandover",
               "two straight moves, the second staged, and the drive reporting that it has switched to it");
    VIBES_EXPECT("running-second", "the motion planner is running the second move and stays busy until it arrives");
    VIBES_EXPECT("queue-drained", "the second move has left the queue");
    motion_driveToWaiting();
    const app_motion_move_t moves[2] = {make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0),
                                        make_move((uint8_t)G1_LINEAR_MOVE, 2000, 100, 0)};
    motion_queueAndStart(moves, 2);
    app_motion_run(); /* stages the second */
    d_handovers = 1U;
    app_motion_run(); /* the drive switched */
    TEST_ASSERT_EQUAL_INT32(2000, app_motion_data.currentMove.x);
    TEST_ASSERT_FALSE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT32(0, lib_staticQueue_count(&app_motion_data.queue));
    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

void test_the_last_move_still_waits_for_the_gantry_to_settle(void)
{
    VIBES_TEST("motion.last-move-settles",
               "src/APP/app_motion.c#app_motion_private_moveManager_run",
               "a straight move with nothing queued after it");
    VIBES_EXPECT("nothing-staged", "nothing is handed to the drive ahead of time");
    VIBES_EXPECT("busy-until-settled", "the motion planner stays busy until the gantry has settled on the target");
    motion_driveToWaiting();
    const app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0);
    motion_queueAndStart(&mv, 1);
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stageCount);
    TEST_ASSERT_FALSE(app_motion_isIdle());
    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

void test_a_move_before_a_dwell_is_not_staged(void)
{
    VIBES_TEST("motion.settles-before-dwell",
               "src/APP/app_motion.c#app_motion_private_stageNext",
               "a straight move followed by a dwell");
    VIBES_EXPECT_WHY("nothing-staged",
                     "nothing is handed to the drive ahead of time, so the move stops and settles before the dwell",
                     "a dwell holds the sample where the move put it, so its time counts from arrival");
    motion_driveToWaiting();
    const app_motion_move_t moves[2] = {make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0),
                                        make_move((uint8_t)G4_DWELL, 0, 0, 500U)};
    motion_queueAndStart(moves, 2);
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stageCount);
}

void test_a_relative_move_is_staged_from_where_the_running_one_was_sent(void)
{
    VIBES_TEST("motion.staged-relative-from-target",
               "src/APP/app_motion.c#app_motion_private_stageNext",
               "a move to 1 mm running in absolute positioning, then a switch to relative and a 0.5 mm move, with the gantry still short of 1 mm");
    VIBES_EXPECT_WHY("from-target", "the 0.5 mm move is staged to end at 1.5 mm",
                     "the running move's trajectory ends exactly where it was sent, so a relative program adds up exactly");
    VIBES_EXPECT("mode-kept", "once the drive switches, the planner is in relative positioning");
    motion_driveToWaiting();
    const app_motion_move_t moves[3] = {make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0),
                                        make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0),
                                        make_move((uint8_t)G1_LINEAR_MOVE, 500, 100, 0)};
    motion_queueAndStart(moves, 3);
    d_steps = 98;   /* still short */
    d_target = 100; /* where the running move was sent */
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stageCount);
    TEST_ASSERT_EQUAL_INT32(150, d_lastStageTarget);
    d_handovers = 1U;
    app_motion_run();
    TEST_ASSERT_FALSE(app_motion_data.absoluteMode);
    TEST_ASSERT_EQUAL_INT32(0, lib_staticQueue_count(&app_motion_data.queue));
}

/**********************************************************************
 * Tests: move arithmetic (steps/feed scaling, absolute vs incremental)
 **********************************************************************/

/* The first move after motion is enabled finds the drive holding at rest, a
 * state in which it never reports an arrival. */
void test_zero_feedrate_move_issues_no_stepper_move(void)
{
    VIBES_TEST("motion.zero-feedrate-skips-drive-command",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "motion just enabled, the drive holding at rest and reporting no arrival, and a linear move with a feedrate of zero queued ahead of a second move");
    VIBES_EXPECT_WHY("drive-uncommanded",
                     "the drive is never commanded to move",
                     "a speed of zero has no trajectory to run");
    VIBES_EXPECT_WHY("refused-at-once",
                     "the motion planner is idle on the cycle that refuses it, without waiting for the drive to report an arrival",
                     "the drive was never given the move, so the arrival a test or the next jog would wait for never comes");
    VIBES_EXPECT_WHY("queue-dropped",
                     "the move queued behind it is dropped",
                     "it was planned from where the refused move would have left the gantry");
    VIBES_EXPECT("operator-warned", "the operator is warned that the move was refused");
    VIBES_EXPECT("reported-once", "the refusal is reported once, as a move with no speed");
    VIBES_EXPECT("next-move-runs", "a move queued after the refusal is sent to the drive");
    motion_driveToWaiting();
    d_moveCount = 0U;
    d_atTarget = false;
    d_notify_calls = 0;

    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 0, 0);
    app_motion_move_t behind = make_move((uint8_t)G1_LINEAR_MOVE, 2000, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    TEST_ASSERT_TRUE(app_motion_addMove(&behind));

    app_motion_run(); /* pop + refuse */
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_notify_lastType);
    for (int i = 0; i < 5; i++) { app_motion_run(); }
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());

    app_motion_move_t next = make_move((uint8_t)G1_LINEAR_MOVE, 3000, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&next));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(300, d_lastMoveTarget);
    TEST_ASSERT_FALSE(app_motion_isIdle());
}

void test_a_crawl_slower_than_one_count_a_second_runs_at_one(void)
{
    VIBES_TEST("motion.crawl-runs-at-one-count-a-second",
               "src/APP/app_motion.c#app_motion_private_linearMove",
               "an encoder of 100 counts per millimetre and two 1 millimetre moves queued at 1 micrometre per second, a tenth of a count a second");
    VIBES_EXPECT_WHY("one-count-a-second",
                     "the first is sent to the drive at one count a second",
                     "one count a second is the slowest the drive is asked for, so a crawl on a coarse encoder stays a crawl");
    VIBES_EXPECT("staged-at-one-count", "the second is handed to the drive behind it at one count a second too");
    motion_driveToWaiting();
    const app_motion_move_t moves[2] = {make_move((uint8_t)G1_LINEAR_MOVE, 1000, 1, 0),
                                        make_move((uint8_t)G1_LINEAR_MOVE, 2000, 1, 0)};
    motion_queueAndStart(moves, 2);
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(1, d_lastMoveStepsPerSecond);
    app_motion_run(); /* stages the second */
    TEST_ASSERT_EQUAL_UINT32(1U, d_stageCount);
    TEST_ASSERT_EQUAL_INT32(1, d_lastStageStepsPerSecond);
}

/* In incremental mode (G91) the target is offset by the snapshotted current
 * position. The snapshot is taken at the top of the run that starts the move. */
void test_incremental_mode_adds_current_position(void)
{
    VIBES_TEST("motion.incremental-adds-current-position",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "incremental mode, the gantry at 15 millimetres, and a 1 millimetre linear move");
    VIBES_EXPECT_WHY("target-offset-by-position",
                     "the drive is commanded to 16 millimetres",
                     "incremental G-code is relative to where the machine is now");
    motion_driveToWaiting();

    /* Switch to incremental mode: G91 starts+completes in two runs. */
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run(); /* WAITING -> MOVING (G91 start, no-op move) */
    app_motion_run(); /* MOVING -> WAITING (G91 completes immediately) */
    TEST_ASSERT_TRUE(app_motion_isIdle());

    /* Current position snapshot = 1500 steps. Relative target 1.000mm:
     *   relSteps = 1000um*100/1000 = 100; absolute = 100 + 1500 = 1600. */
    d_steps = 1500;
    d_moveCount = 0U;
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));

    app_motion_run(); /* snapshots d_steps=1500, then starts move */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(1600, d_lastMoveTarget);
}

void test_open_loop_move_chains_from_the_commanded_position(void)
{
    VIBES_TEST("motion.open-loop-move",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "incremental mode, a commanded position of 30 millimetres while the encoder reads 15, and a 1 millimetre open-loop move");
    VIBES_EXPECT("feedback-off", "the drive is given the move with its feedback off, and no closed-loop move is issued");
    VIBES_EXPECT_WHY("from-commanded",
                     "the drive is commanded to 31 millimetres",
                     "open-loop moves chain from where the last one was commanded, so a move out and a move back send equal pulse counts whatever the encoder read");
    VIBES_EXPECT("completes-on-arrival", "the move completes when the drive reports arrival");
    motion_driveToWaiting();
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());

    d_steps = 1500;    /* encoder: 15 mm at 100 steps/mm */
    d_setpoint = 3000; /* commanded: 30 mm */
    d_moveCount = 0U;
    d_atTarget = false;
    app_motion_move_t mv = make_move((uint8_t)G124_OPEN_LOOP_MOVE, 1000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_openLoopMoveCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(3100, d_lastOpenLoopTarget);
    TEST_ASSERT_EQUAL_INT32(10, d_lastOpenLoopStepsPerSecond); /* 0.1 mm/s at 100 steps/mm */
    TEST_ASSERT_FALSE(app_motion_isIdle());
    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

/* Re-asserting absolute mode (G90) makes the target independent of the current
 * position (defends the absolute branch and G90 toggling incremental back). */
void test_absolute_mode_ignores_current_position(void)
{
    VIBES_TEST("motion.absolute-uses-programmed-target",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "absolute mode restored after incremental, the gantry at an unrelated position, and a rapid move to 1 millimetre");
    VIBES_EXPECT_WHY("target-as-programmed",
                     "the drive is commanded to 1 millimetre",
                     "absolute G-code is machine coordinates");
    motion_driveToWaiting();

    /* Go incremental, then back to absolute, draining each in two runs. */
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();
    app_motion_move_t g90 = make_move((uint8_t)G90_ABSOLUTE, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g90));
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());

    d_steps = 9999; /* would shift target if (wrongly) added */
    d_moveCount = 0U;
    app_motion_move_t mv = make_move((uint8_t)G0_RAPID_MOVE, 1000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));

    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(100, d_lastMoveTarget); /* 1000um*100/1000, no offset */
}

/**********************************************************************
 * Tests: dwell (G4) timing
 **********************************************************************/

/* A G4 dwell holds in MOVING until the dwell period elapses (driven by the
 * lib_timer real implementation backed by global_timeus). */
void test_dwell_holds_until_period_elapses(void)
{
    VIBES_TEST("motion.dwell-holds-for-period",
               "src/APP/app_motion.c#app_motion_private_moveManager_run",
               "a 50 millisecond dwell, checked at 40 milliseconds and again at 60 milliseconds");
    VIBES_EXPECT("busy-before-expiry", "the motion planner is busy at the first check");
    VIBES_EXPECT("idle-after-expiry", "the motion planner is idle at the second check");
    motion_driveToWaiting();

    global_timeus = 0U;
    app_motion_move_t dwell = make_move((uint8_t)G4_DWELL, 0, 0, 50 /*ms*/);
    TEST_ASSERT_TRUE(app_motion_addMove(&dwell));

    app_motion_run(); /* WAITING -> MOVING (starts 50ms dwell timer @ t=0) */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    global_timeus = 40U * 1000U; /* 40ms < 50ms */
    app_motion_run();
    TEST_ASSERT_FALSE(app_motion_isIdle()); /* still dwelling */

    global_timeus = 60U * 1000U; /* 60ms > 50ms -> expired */
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle()); /* dwell complete */
}

/**********************************************************************
 * Tests: homing (G28) sub-state-machine
 **********************************************************************/

/* The full successful homing sequence. Cadence note: WAITING pops the G28 and
 * sets homeState=START but enters MOVING in that same run WITHOUT running the
 * homing FSM (moveManager_run only runs once state is already MOVING). So the
 * homing FSM advances one step per subsequent run:
 *   run 1  : WAITING pops G28 -> homeState=START, state=MOVING (FSM idle)
 *   run 2  : START   -> issue approach move, homeState=MOVING(home)
 *   run 3  : MOVING  -> endstop active -> stop + start 1000ms timer -> ENDSTOP
 *   run 4  : ENDSTOP -> timer not expired -> stays
 *   run 5  : ENDSTOP -> timer expired -> set coord, start backoff -> BACKOFF
 *   run 6  : BACKOFF -> atTarget false -> stays
 *   run 7  : BACKOFF -> atTarget true  -> COMPLETE
 *   run 8  : COMPLETE-> moveManager_run reports done -> WAITING/idle. */
void test_homing_full_sequence(void)
{
    VIBES_TEST("motion.homing-endstop-then-backoff",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "a home command, the gantry at 50 millimetres, then the upper endstop, a 1 second pause, and backoff arrival");
    VIBES_EXPECT("approach-at-homing-speed",
                 "the gantry is commanded a full travel limit toward the endstop at the homing speed");
    VIBES_EXPECT("drive-stops", "the drive stops");
    VIBES_EXPECT_WHY("origin-at-jaw-offset",
                     "the jaw offset becomes the coordinate origin",
                     "the upper endstop is the only absolute reference; the jaw offset and homing offset together put the grip lips at a known machine coordinate");
    VIBES_EXPECT("backs-off-by-homing-offset", "the gantry backs off by the homing offset");
    VIBES_EXPECT("planner-idle", "the planner goes idle");
    motion_driveToWaiting();

    /* Snapshot position 5000 steps at the run that issues the approach move.
     * START move target = pos - stepsPerMM*maxPosition
     *                    = 5000 - 100*200 = -15000 steps
     * velocity = homingVelocity*stepsPerMM = 5*100 = 500 steps/s. */
    d_steps = 5000;
    d_moveCount = 0U;
    global_timeus = 0U;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));

    /* Run 1: WAITING pops G28 -> MOVING, homeState=START (FSM not yet run). */
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount); /* approach move not issued yet */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 2: START -> issue approach move, homeState=MOVING(home). */
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(-15000, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_UINT32(500U, d_lastMoveStepsPerSecond);

    /* Run 3: endstop active -> stop, start endstop timer, -> ENDSTOP. */
    d_endstopUpperActive = true;
    d_stopCount = 0U;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 4: endstop timer (1000ms) not yet expired -> stays ENDSTOP. */
    global_timeus = 500U * 1000U;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_setValueCount); /* backoff not started yet */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 5: timer expired -> set jaw-offset coordinate + start backoff move.
     *   IO_positionFeedback_setValue: jawOffset(mm) -> um = 3*1000 = 3000
     *   dev_servo_setPosition: jawOffsetSteps = 100*3 = 300
     *   backoff move target = jawOffsetSteps + homingOffsetSteps
     *                       = 300 + 100*10 = 1300 steps @ 500 steps/s */
    global_timeus = 1500U * 1000U;
    d_moveCount = 0U;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_setValueCount);
    TEST_ASSERT_EQUAL_INT32(3000000, d_lastSetValueNM); /* nm */
    TEST_ASSERT_EQUAL_UINT32(1U, d_setPositionCount);
    TEST_ASSERT_EQUAL_INT32(300, d_lastSetPosition);
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(1300, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_UINT32(500U, d_lastMoveStepsPerSecond);
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 6: backoff not at target -> stays BACKOFF. */
    d_atTarget = false;
    app_motion_run();
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 7: backoff at target -> COMPLETE. */
    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_FALSE(app_motion_isIdle());

    /* Run 8: COMPLETE -> homing done -> WAITING/idle. */
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

void test_homing_without_a_speed_is_refused(void)
{
    VIBES_TEST("motion.homing-without-a-speed-refused",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "a machine profile with a homing velocity of zero, then a home command");
    VIBES_EXPECT_WHY("drive-uncommanded",
                     "the drive is never commanded to move",
                     "homing at a speed of zero has no trajectory, and nothing else in the profile says how fast to seek the end stop");
    VIBES_EXPECT("no-origin", "no coordinate origin is written");
    VIBES_EXPECT("operator-warned", "the operator is warned that homing was refused");
    VIBES_EXPECT("planner-idle", "the motion planner is left idle");
    VIBES_EXPECT("reported", "the refusal is reported as a move with no speed");
    d_machineProfile.homingVelocity = 0;
    motion_init();
    motion_driveToWaiting();
    d_moveCount = 0U;
    d_notify_calls = 0;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));
    for (int i = 0; i < 4; i++) { app_motion_run(); }
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_notify_lastType);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, app_motion_takeFailure());
}

/* Homing failure: atTarget reached while seeking with no endstop. Nothing
 * defines the position, so none is written, and homing ends as a failure: the
 * operator is told, the queue behind it is dropped, and the reason is latched
 * for app_testManagement. */
void test_homing_fails_when_target_reached_without_endstop(void)
{
    VIBES_TEST("motion.homing-completes-if-endstop-missed",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "a home command whose approach covers the whole travel with the upper endstop still open, and a move queued behind it");
    VIBES_EXPECT_WHY("no-origin-no-backoff",
                     "no coordinate origin is written and no backoff move is commanded",
                     "with no endstop there is no origin to write");
    VIBES_EXPECT_WHY("operator-told",
                     "the operator is sent an error saying the upper limit switch was not found and the origin is not set",
                     "a homing that stops after the whole of Position Max otherwise looks exactly like one that found the end stop, and the next move would run in a frame nobody set");
    VIBES_EXPECT_WHY("queue-dropped",
                     "the move queued behind it is dropped and the motion planner is left idle",
                     "a move measured from a position that was never established goes somewhere nobody chose");
    VIBES_EXPECT("failure-latched", "the failure is reported once to whoever asks why motion stopped");
    motion_driveToWaiting();

    d_steps = 0;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    app_motion_move_t after = make_move((uint8_t)G1_LINEAR_MOVE, 10000, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));
    TEST_ASSERT_TRUE(app_motion_addMove(&after));

    app_motion_run(); /* WAITING pops G28 -> MOVING, homeState=START */
    app_motion_run(); /* START -> issue approach move, homeState=MOVING(home) */

    /* No endstop, but target reached -> failure. */
    d_endstopUpperActive = false;
    d_atTarget = true;
    d_setValueCount = 0U;
    d_moveCount = 0U;
    d_stopCount = 0U;
    d_notify_calls = 0;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_setValueCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_notify_lastType);
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());

    app_motion_run(); /* nothing left to start */
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_HOMING_FAILED, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

/* Homing asked for with the upper endstop ALREADY active. The carriage is
 * moved off the switch first (twice the homing offset at most), and only once
 * the switch has released does the seek start:
 *   run 1 : WAITING pops G28 -> MOVING, homeState=START
 *   run 2 : START, endstop active -> release move (+2*homingOffset) -> RELEASE
 *   run 3 : RELEASE, endstop still active -> keeps moving off
 *   run 4 : RELEASE, endstop released -> seek move -> MOVING(home)
 *   run 5 : MOVING(home), endstop active -> stop, 1 s pause -> ENDSTOP
 *   run 6 : ENDSTOP, pause over -> origin written, backoff -> BACKOFF */
void test_homing_moves_off_an_endstop_that_is_already_active(void)
{
    VIBES_TEST("motion.homing-releases-active-endstop-first",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "a home command with the gantry at 50 millimetres and the upper endstop already active, the endstop then releasing, and going active again on the approach");
    VIBES_EXPECT_WHY("moves-off-first",
                     "the gantry is first commanded away from the endstop, by twice the homing offset at the homing speed",
                     "an endstop that is already active marks no position: the gantry may be anywhere inside the switch's travel, or the switch's wiring may be open");
    VIBES_EXPECT("no-origin-while-active", "no coordinate origin is written while the endstop has yet to release");
    VIBES_EXPECT("seeks-after-release",
                 "once the endstop releases, the gantry is commanded a full travel limit back toward it at the homing speed");
    VIBES_EXPECT_WHY("origin-on-the-approach",
                     "the jaw offset becomes the coordinate origin after the endstop goes active on that approach and the pause has passed",
                     "the reference is the point where the switch goes active as the gantry arrives");
    motion_driveToWaiting();

    /* stepsPerMM 100, homingOffset 10 mm, homingVelocity 5 mm/s, maxPosition 200 mm. */
    d_steps = 5000;
    d_endstopUpperActive = true;
    d_moveCount = 0U;
    global_timeus = 0U;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));

    app_motion_run(); /* run 1 */
    app_motion_run(); /* run 2: release move = 5000 + 100*(2*10) = 7000 */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(7000, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_UINT32(500U, d_lastMoveStepsPerSecond);

    d_steps = 5300;
    app_motion_run(); /* run 3: still on the switch */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setValueCount);

    d_steps = 5600;
    d_endstopUpperActive = false;
    app_motion_run(); /* run 4: released -> seek = 5600 - 100*200 = -14400 */
    TEST_ASSERT_EQUAL_UINT32(2U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(-14400, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_UINT32(500U, d_lastMoveStepsPerSecond);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);

    d_steps = 5450;
    d_endstopUpperActive = true;
    app_motion_run(); /* run 5: found on the approach */
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);

    global_timeus = 1500U * 1000U;
    app_motion_run(); /* run 6: origin = jawOffset 3 mm = 300 steps */
    TEST_ASSERT_EQUAL_UINT32(1U, d_setPositionCount);
    TEST_ASSERT_EQUAL_INT32(300, d_lastSetPosition);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

void test_homing_fails_when_an_active_endstop_never_releases(void)
{
    VIBES_TEST("motion.homing-fails-if-endstop-stays-active",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "a home command with the upper endstop already active, which stays active for the whole of the move away from it");
    VIBES_EXPECT_WHY("no-origin",
                     "no coordinate origin is written and the gantry is not sent toward the endstop",
                     "a switch that reads active wherever the gantry stands gives no position to home to, and would put the origin up to a full travel away from the truth");
    VIBES_EXPECT("operator-told", "the operator is sent an error saying the upper limit switch stayed active");
    VIBES_EXPECT("planner-idle", "the motion planner is left idle with the drive stopped");
    VIBES_EXPECT("failure-latched", "the failure is reported once to whoever asks why motion stopped");
    motion_driveToWaiting();

    d_steps = 5000;
    d_endstopUpperActive = true;
    d_moveCount = 0U;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));

    app_motion_run(); /* pops G28 */
    app_motion_run(); /* release move issued */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);

    d_steps = 7000;
    d_atTarget = true; /* the move away has run its length; the switch has not let go */
    d_stopCount = 0U;
    d_notify_calls = 0;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setPositionCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_setValueCount);
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_notify_lastType);
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_HOMING_FAILED, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

/**********************************************************************
 * Tests: travel limits
 *
 * Position is the distance between the jaws: it DECREASES toward the upper
 * limit switch and INCREASES toward the lower one. stepsPerMM is 100, so a
 * move's x in micrometres is a tenth of that many steps.
 **********************************************************************/

/* Queue a relative move of `um` from a gantry standing at 5000 steps, with a
 * second move behind it, and run the cycle that takes the first one up. */
static void limits_startRelativeMove(int32_t um)
{
    motion_driveToWaiting();
    d_steps = 5000;
    d_target = 5000;
    d_setpoint = 5000;
    app_motion_move_t rel = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, um, 1000, 0);
    app_motion_move_t behind = make_move((uint8_t)G1_LINEAR_MOVE, um, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&rel));
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    TEST_ASSERT_TRUE(app_motion_addMove(&behind));
    d_moveCount = 0U;
    d_stopCount = 0U;
    d_notify_calls = 0;
    app_motion_run(); /* G91 */
    app_motion_run(); /* G91 done -> WAITING */
    app_motion_run(); /* the move is taken up */
}

void test_a_move_toward_the_active_upper_limit_is_refused(void)
{
    VIBES_TEST("motion.upper-limit-refuses-move-toward-it",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "the upper travel limit active, and a queued move that would bring the jaws closer together, with another move behind it");
    VIBES_EXPECT_WHY("not-sent-to-drive",
                     "the move is never sent to the drive",
                     "the limit switch sits ahead of the emergency switch that cuts motor power, and stopping here is what keeps the gantry from reaching it");
    VIBES_EXPECT("queue-dropped", "the move behind it is dropped and the motion planner is left idle");
    VIBES_EXPECT("operator-warned", "the operator is sent a warning naming the upper travel limit");
    VIBES_EXPECT("reason-latched", "a travel-limit stop is reported once to whoever asks why motion stopped");
    d_endstopUpperActive = true;
    limits_startRelativeMove(-2000);

    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_notify_lastType);
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

void test_a_move_away_from_the_active_upper_limit_runs(void)
{
    VIBES_TEST("motion.upper-limit-allows-move-away",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "the upper travel limit active, and a queued move that would take the jaws further apart");
    VIBES_EXPECT_WHY("sent-to-drive",
                     "the move is sent to the drive at the speed it asked for",
                     "moving away is the only way off a limit, so a machine that refused it would be stranded there");
    VIBES_EXPECT("no-stop-reported", "no travel-limit stop is reported");
    d_endstopUpperActive = true;
    limits_startRelativeMove(2000);

    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(5200, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_INT32(100, d_lastMoveStepsPerSecond);
    TEST_ASSERT_EQUAL_INT(0, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

void test_a_move_toward_the_active_lower_limit_is_refused(void)
{
    VIBES_TEST("motion.lower-limit-refuses-move-toward-it",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "the lower travel limit active, and a queued move that would take the jaws further apart");
    VIBES_EXPECT("not-sent-to-drive", "the move is never sent to the drive");
    VIBES_EXPECT("operator-warned", "the operator is sent a warning naming the lower travel limit");
    VIBES_EXPECT("reason-latched", "a travel-limit stop is reported to whoever asks why motion stopped");
    d_endstopLowerActive = true;
    limits_startRelativeMove(2000);

    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_notify_lastType);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
}

void test_a_move_away_from_the_active_lower_limit_runs(void)
{
    VIBES_TEST("motion.lower-limit-allows-move-away",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "the lower travel limit active, and a queued move that would bring the jaws closer together");
    VIBES_EXPECT("sent-to-drive", "the move is sent to the drive");
    d_endstopLowerActive = true;
    limits_startRelativeMove(-2000);

    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(4800, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

void test_a_running_move_stops_when_the_limit_ahead_of_it_goes_active(void)
{
    VIBES_TEST("motion.limit-stops-running-move",
               "src/APP/app_motion.c#app_motion_private_stopAtLimit",
               "a move bringing the jaws closer together, under way with more of it still to travel, when the upper travel limit goes active, and another move queued behind it");
    VIBES_EXPECT_WHY("drive-stopped",
                     "the drive is told to stop",
                     "a jog or a test that reaches the end of travel has to stop there by itself, with the operator's hand nowhere near the emergency stop");
    VIBES_EXPECT("queue-dropped", "the move behind it is dropped and the motion planner is left idle");
    VIBES_EXPECT("reason-latched", "a travel-limit stop is reported to whoever asks why motion stopped");
    limits_startRelativeMove(-2000);
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(4800, d_lastMoveTarget);

    /* Half way: the trajectory and the gantry both still have to travel down
     * in position. */
    d_target = 4800;
    d_setpoint = 4900;
    d_steps = 4905;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stopCount);

    d_endstopUpperActive = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());

    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount); /* the move behind it never started */
}

void test_a_move_off_a_limit_is_not_stopped_for_settling_a_count_past_its_target(void)
{
    VIBES_TEST("motion.limit-ignores-settling-past-target",
               "src/APP/app_motion.c#app_motion_private_stopAtLimit",
               "a move away from the upper travel limit whose trajectory has arrived, the gantry resting one encoder count beyond its target, and the limit still active");
    VIBES_EXPECT_WHY("not-stopped",
                     "the move is left to finish and no travel-limit stop is reported",
                     "only travel the move still has to make can carry the gantry further onto the limit, and a short move off a limit ends with the switch still pressed");
    VIBES_EXPECT("completes-on-arrival", "the move completes when the drive reports arrival");
    d_endstopUpperActive = true;
    motion_driveToWaiting();
    d_steps = 5000;
    d_target = 5000;
    d_setpoint = 5000;
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 50100, 1000, 0); /* absolute 50.1 mm = 5010 steps */
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    d_stopCount = 0U;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(5010, d_lastMoveTarget);

    d_target = 5010;
    d_setpoint = 5010;
    d_steps = 5011;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stopCount);
    TEST_ASSERT_FALSE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());

    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_UINT32(0U, d_stopCount);
}

void test_a_move_into_an_active_limit_is_not_handed_to_the_drive_ahead_of_time(void)
{
    VIBES_TEST("motion.limit-blocks-look-ahead",
               "src/APP/app_motion.c#app_motion_private_stageNext",
               "a move away from the active upper travel limit under way, with the next queued move heading back toward that limit");
    VIBES_EXPECT_WHY("not-staged",
                     "the next move is not handed to the drive while the first one runs",
                     "a move handed over ahead of time starts the instant the one before it arrives, with nothing left to refuse it");
    d_endstopUpperActive = true;
    motion_driveToWaiting();
    d_steps = 5000;
    d_target = 5000;
    d_setpoint = 5000;
    app_motion_move_t away = make_move((uint8_t)G1_LINEAR_MOVE, 60000, 1000, 0); /* absolute 60 mm = 6000 steps */
    app_motion_move_t back = make_move((uint8_t)G1_LINEAR_MOVE, 40000, 1000, 0); /* absolute 40 mm = 4000 steps */
    TEST_ASSERT_TRUE(app_motion_addMove(&away));
    TEST_ASSERT_TRUE(app_motion_addMove(&back));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(6000, d_lastMoveTarget);

    d_target = 6000;
    d_setpoint = 5400;
    d_steps = 5390;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stageCount);
}

void test_a_waveform_does_not_start_on_an_active_travel_limit(void)
{
    VIBES_TEST("motion.waveform-refused-on-travel-limit",
               "src/APP/app_motion.c#app_motion_private_waveform_start",
               "a queued waveform with the lower travel limit active");
    VIBES_EXPECT_WHY("not-started",
                     "the waveform is never sent to the drive",
                     "a wave returns to where it started on every cycle, so one started on a limit comes back onto it for as long as it runs");
    VIBES_EXPECT("reason-latched", "a travel-limit stop is reported to whoever asks why motion stopped");
    d_endstopLowerActive = true;
    motion_driveToWaiting();
    d_waveformCount = 0U;
    app_motion_move_t wave = make_waveform(10000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wave));
    app_motion_run();

    TEST_ASSERT_EQUAL_UINT32(0U, d_waveformCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
}

void test_a_running_waveform_stops_when_a_travel_limit_goes_active(void)
{
    VIBES_TEST("motion.limit-stops-running-waveform",
               "src/APP/app_motion.c#app_motion_private_waveform_run",
               "a waveform under way when the upper travel limit goes active");
    VIBES_EXPECT_WHY("drive-stopped",
                     "the drive is told to stop and the motion planner is left idle",
                     "the wave's next cycle would carry the gantry onto the limit again");
    VIBES_EXPECT("reason-latched", "a travel-limit stop is reported to whoever asks why motion stopped");
    motion_driveToWaiting();
    d_waveformAccepted = true;
    app_motion_move_t wave = make_waveform(10000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wave));
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_FALSE(app_motion_isIdle());

    d_stopCount = 0U;
    d_endstopUpperActive = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
}

void test_an_open_loop_move_stops_at_the_limit_its_pulses_head_for(void)
{
    VIBES_TEST("motion.limit-stops-open-loop-move",
               "src/APP/app_motion.c#app_motion_private_stopAtLimit",
               "an open-loop move commanding the jaws further apart, under way when the lower travel limit goes active, on a machine whose encoder reads the opposite way");
    VIBES_EXPECT_WHY("drive-stopped",
                     "the drive is told to stop",
                     "an open-loop move is how a reversed or dead encoder is found, so the direction it is judged by is the one its pulses are sent in");
    motion_driveToWaiting();
    d_steps = 5000;
    d_target = 5000;
    d_setpoint = 5000;
    app_motion_move_t rel = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    app_motion_move_t mv = make_move((uint8_t)G124_OPEN_LOOP_MOVE, 2000, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&rel));
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_openLoopMoveCount);

    d_target = 5200;
    d_setpoint = 5100;
    d_steps = 4900; /* the encoder ran the other way */
    d_stopCount = 0U;
    d_endstopLowerActive = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
}

void test_a_limit_is_announced_once_for_as_long_as_it_stays_active(void)
{
    VIBES_TEST("motion.limit-warned-once-per-activation",
               "src/APP/app_motion.c#app_motion_private_limitFail",
               "three jogs toward the upper travel limit, refused in turn: two while it stays active, and one after it has released and gone active again");
    VIBES_EXPECT_WHY("one-warning-while-active",
                     "the two refusals while the limit stays active send one warning between them",
                     "a jog button held against a limit is refused many times a second");
    VIBES_EXPECT("warned-again-after-release", "the refusal after the limit released and went active again sends a second warning");
    d_endstopUpperActive = true;
    limits_startRelativeMove(-2000);
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);

    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, -2000, 1000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);

    d_endstopUpperActive = false;
    app_motion_run();
    d_endstopUpperActive = true;
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(2, d_notify_calls);
}

void test_homing_backoff_stops_at_the_lower_limit(void)
{
    VIBES_TEST("motion.homing-backoff-obeys-lower-limit",
               "src/APP/app_motion.c#app_motion_private_homing_run",
               "homing that has found the upper endstop and is backing off it when the lower travel limit goes active");
    VIBES_EXPECT_WHY("drive-stopped",
                     "the drive is told to stop and a travel-limit stop is reported",
                     "only the approach to the upper endstop is allowed to run onto a limit; the moves away from it obey the lower one like any other move");
    motion_driveToWaiting();
    d_steps = 5000;
    global_timeus = 0U;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));
    app_motion_run();
    app_motion_run();              /* seek */
    d_endstopUpperActive = true;
    app_motion_run();              /* found */
    global_timeus = 1500U * 1000U;
    app_motion_run();              /* origin written, backing off */
    TEST_ASSERT_EQUAL_UINT32(1U, d_setPositionCount);

    d_stopCount = 0U;
    d_endstopLowerActive = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_TRAVEL_LIMIT, app_motion_takeFailure());
}

/**********************************************************************
 * Tests: getters (step<->um conversion) and processOutputs
 **********************************************************************/

/* getSetpoint mirrors processOutputs: setpoint(um) = target(steps)*1000/stepsPerMM.
 * The snapshot of dev_servo_getTarget is taken at run() time. */
void test_getSetpoint_scales_target_steps_to_nm(void)
{
    VIBES_TEST("motion.setpoint-steps-to-micrometres",
               "src/APP/app_motion.c#app_motion_private_processOutputs",
               "the drive target at 250 steps, then at minus 100 steps, with 100 steps per millimetre");
    VIBES_EXPECT("positive-target", "the published setpoint is 2500 micrometres");
    VIBES_EXPECT("negative-target", "the published setpoint is then minus 1000 micrometres");
    d_target = 250; /* steps; 250*1000/100 = 2500 um */
    d_motionEnabled = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(2500000, app_motion_getSetpoint()); /* nm */

    d_target = -100; /* -100*1000/100 = -1000 um */
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(-1000000, app_motion_getSetpoint()); /* nm */
}

/* getPosition converts the snapshotted current step count to um. */
void test_getPosition_scales_steps_to_nm(void)
{
    VIBES_TEST("motion.position-steps-to-micrometres",
               "src/APP/app_motion.c#app_motion_getPosition",
               "the drive at 175 steps with 100 steps per millimetre");
    VIBES_EXPECT("position-in-micrometres", "the published position is 1750 micrometres");
    d_steps = 175; /* 175*1000/100 = 1750 um */
    d_motionEnabled = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(1750, app_motion_getPosition());
}

/* With stepsPerMM == 0 the conversions guard against divide-by-zero and yield 0. */
void test_zero_stepsPerMM_yields_zero_setpoint_and_position(void)
{
    VIBES_TEST("motion.zero-steps-per-mm-publishes-zero",
               "src/APP/app_motion.c#app_motion_getPosition",
               "a machine profile with zero steps per millimetre, and a non-zero drive target and position");
    VIBES_EXPECT_WHY("setpoint-zero",
                     "the published setpoint is zero",
                     "converting steps to micrometres divides by steps per millimetre, so a missing value would divide by zero");
    VIBES_EXPECT("position-zero", "the published position is zero");
    /* Re-init with a profile that has 0 steps/mm. */
    d_machineProfile.encoderStepsPerMM = 0;
    d_machineProfile.servoStepsPerMM = 0;
    motion_init();

    d_target = 1234;
    d_steps = 5678;
    d_motionEnabled = true;
    app_motion_run();

    TEST_ASSERT_EQUAL_INT32(0, app_motion_getSetpoint());
    TEST_ASSERT_EQUAL_INT32(0, app_motion_getPosition());
}

/* Queue one G1 and run it to the point where the drive is commanded.
 *
 * The record's feedrate is MICROMETRES per second, not millimetres: the module
 * computes `f * stepsPerMM / 1000`, which only yields steps/s if f is um/s.
 * Spelled out here because the field is named `f` and every G-code reader
 * expects mm/min or mm/s. */
static void runOneLinearMove(int32_t xUm, int32_t fUmS)
{
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, xUm, fUmS, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
}

void test_servo_moves_are_scaled_by_the_encoder(void)
{
    VIBES_TEST("motion.servo-scaled-by-encoder",
               "src/APP/app_motion.c#app_motion_init",
               "a machine profile with 200 encoder steps and 100 servo steps per millimetre, then a 1 millimetre move at 10 millimetres per second");
    VIBES_EXPECT_WHY("target-in-encoder-counts",
                     "the drive is sent to 200 counts",
                     "the servo closes its loop on the encoder, so every position it is given is in encoder counts");
    VIBES_EXPECT("feedrate-in-encoder-counts", "the feedrate is 2000 counts per second");
    VIBES_EXPECT("position-in-micrometres",
                 "an encoder reading of 200 counts is published as 1000 micrometres");
    d_machineProfile.encoderStepsPerMM = 200;
    d_machineProfile.servoStepsPerMM = 100;
    motion_init();
    motion_driveToWaiting();
    runOneLinearMove(1000, 10000);
    TEST_ASSERT_EQUAL_INT32(200, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_INT32(2000, d_lastMoveStepsPerSecond);
    d_steps = 200;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(1000, app_motion_getPosition());
}

void test_a_profile_without_a_servo_scale_refuses_moves(void)
{
    VIBES_TEST("motion.missing-servo-scale-refuses-moves",
               "src/APP/app_motion.c#app_motion_init",
               "a machine profile with an encoder scale but zero servo steps per millimetre, then a linear move");
    VIBES_EXPECT_WHY("move-refused",
                     "the move is refused",
                     "the drive is pulsed by the ratio of the two scales, so without the servo's the distance each step travels would be a guess");
    VIBES_EXPECT("operator-told", "an error notification is raised when the profile is loaded");
    d_machineProfile.encoderStepsPerMM = 100;
    d_machineProfile.servoStepsPerMM = 0;
    d_notify_calls = 0;
    motion_init();
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    motion_driveToWaiting();
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 5, 0);
    TEST_ASSERT_FALSE(app_motion_addMove(&mv));
}

void test_a_restricted_machine_moves_at_the_capped_speed(void)
{
    VIBES_TEST("motion.restricted-speed-is-capped",
               "src/APP/app_motion.c#app_motion_private_applySpeedLimit",
               "a machine profile with a restricted velocity of 2 millimetres per second, a move at 40 under way, then the machine reporting restricted, then the restriction clearing");
    VIBES_EXPECT_WHY("held-at-once",
                     "on the cycle the restriction is seen, the drive is held to 2 millimetres per second, the move under way included, with no new move sent",
                     "restricted is entered on an endstop, an open door, or a sample over its tension limit, and the move already running is the one heading into it");
    VIBES_EXPECT("set-once", "the limit is handed to the drive once, when the restriction starts");
    VIBES_EXPECT("lifted", "when the restriction clears, the limit is lifted");

    d_machineProfile.restrictedVelocity = 2; /* mm/s */
    motion_init();
    motion_driveToWaiting();
    runOneLinearMove(1000, 40000); /* 40 mm/s */
    TEST_ASSERT_EQUAL_INT32(40 * 100, d_lastMoveStepsPerSecond);
    TEST_ASSERT_EQUAL_UINT32(0U, d_speedLimitCount);

    d_speedLimited = true;
    const uint32_t moves = d_moveCount;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(2 * 100, d_speedLimit); /* 2 mm/s * 100 steps/mm */
    TEST_ASSERT_EQUAL_UINT32(moves, d_moveCount);
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_speedLimitCount);

    d_speedLimited = false;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(DEV_SERVO_SPEED_UNLIMITED, d_speedLimit);
}

void test_a_restricted_machine_homes_at_the_capped_speed(void)
{
    VIBES_TEST("motion.restricted-caps-homing",
               "src/APP/app_motion.c#app_motion_private_applySpeedLimit",
               "a machine profile with a restricted velocity of 2 millimetres per second and a homing velocity of 5, the machine reporting restricted, then a home command");
    VIBES_EXPECT_WHY("held",
                     "the drive is held to 2 millimetres per second while it seeks the end stop",
                     "homing runs at its own speed from the profile, and a restricted machine is held under the cap whatever it is running");
    d_machineProfile.restrictedVelocity = 2;
    motion_init();
    motion_driveToWaiting();
    d_speedLimited = true;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));
    app_motion_run();
    app_motion_run(); /* the approach is commanded */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT32(2 * 100, d_speedLimit);
}

void test_a_restricted_machine_is_not_sped_up_to_the_cap(void)
{
    VIBES_TEST("motion.restricted-cap-is-a-ceiling",
               "src/APP/app_motion.c#app_motion_private_applySpeedLimit",
               "a restricted machine with a cap of 20 millimetres per second, and a move asking for 1");
    VIBES_EXPECT_WHY("slower-move-untouched",
                     "the drive is commanded at 1 millimetre per second, under a limit of 20",
                     "the cap is a ceiling and not a setting, so a deliberately slow retreat from a limit must stay slow");

    d_machineProfile.restrictedVelocity = 20;
    motion_init();
    motion_driveToWaiting();

    d_speedLimited = true;
    runOneLinearMove(1000, 1000); /* 1 mm/s */
    TEST_ASSERT_EQUAL_INT32(1 * 100, d_lastMoveStepsPerSecond);
    TEST_ASSERT_EQUAL_INT32(20 * 100, d_speedLimit);
}

void test_an_unrestricted_machine_moves_at_the_speed_it_was_asked_for(void)
{
    VIBES_TEST("motion.unrestricted-speed-is-untouched",
               "src/APP/app_motion.c#app_motion_private_applySpeedLimit",
               "a machine with a restricted velocity configured but not currently restricted, and a move asking for 40 millimetres per second");
    VIBES_EXPECT_WHY("full-speed",
                     "the drive is commanded at 40 millimetres per second, with no limit set",
                     "a cap that applied outside the restricted state would quietly slow every ordinary test, and the resulting strain rate would not be the one the operator set");

    d_machineProfile.restrictedVelocity = 2;
    motion_init();
    motion_driveToWaiting();

    d_speedLimited = false;
    runOneLinearMove(1000, 40000); /* 40 mm/s */
    TEST_ASSERT_EQUAL_INT32(40 * 100, d_lastMoveStepsPerSecond);
    TEST_ASSERT_EQUAL_UINT32(0U, d_speedLimitCount);
}

void test_a_zero_cap_holds_a_restricted_machine(void)
{
    VIBES_TEST("motion.zero-cap-holds-the-machine",
               "src/APP/app_motion.c#app_motion_private_applySpeedLimit",
               "a machine profile whose restricted velocity is zero, a move under way and a second one queued, then the machine reporting restricted, then the restriction clearing");
    VIBES_EXPECT_WHY("held",
                     "on the cycle the restriction is seen, the drive is told to hold the move under way at rest",
                     "a Restricted Velocity of 0 means no motion while the machine is restricted");
    VIBES_EXPECT_WHY("queued-move-waits",
                     "the queued move is not started while the machine is restricted, even once the move before it has finished",
                     "a move that cannot move must not be sent to the drive and judged as if it were running");
    VIBES_EXPECT("lifted", "when the restriction clears, the hold is lifted");
    VIBES_EXPECT("queued-move-runs", "the queued move starts on the cycle the restriction clears");

    d_machineProfile.restrictedVelocity = 0;
    motion_init();
    motion_driveToWaiting();
    runOneLinearMove(1000, 40000); /* 40 mm/s, under way */
    app_motion_move_t next = make_move((uint8_t)G4_DWELL, 0, 0, 10);
    TEST_ASSERT_TRUE(app_motion_addMove(&next));
    const uint32_t moves = d_moveCount;

    d_speedLimited = true;
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(0, d_speedLimit);

    d_atTarget = true; /* the drive reports the held move parked */
    for (int i = 0; i < 5; i++)
    {
        app_motion_run();
    }
    TEST_ASSERT_EQUAL_INT(APP_MOTION_WAITING, app_motion_data.state);
    TEST_ASSERT_FALSE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_UINT32(moves, d_moveCount);
    TEST_ASSERT_EQUAL_INT(G1_LINEAR_MOVE, app_motion_data.currentMove.g);

    d_speedLimited = false;
    app_motion_run(); /* lifted, and the dwell starts */
    TEST_ASSERT_EQUAL_INT32(DEV_SERVO_SPEED_UNLIMITED, d_speedLimit);
    TEST_ASSERT_EQUAL_INT(G4_DWELL, app_motion_data.currentMove.g);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_MOVING, app_motion_data.state);
}

void test_an_unusable_machine_profile_refuses_every_move(void)
{
    VIBES_TEST("motion.unusable-profile-refuses-moves",
               "src/APP/app_motion.c#app_motion_addMove",
               "a machine profile whose steps per millimetre is zero, then a linear move");
    VIBES_EXPECT_WHY("move-refused",
                     "the move is refused and never enters the queue",
                     "every distance this module emits is scaled by steps per millimetre, so a zero would send every move, absolute or relative, to encoder count 0 from wherever the gantry is");
    VIBES_EXPECT_WHY("operator-told",
                     "an error notification is raised when the profile is loaded",
                     "the refusal is otherwise indistinguishable from a machine that simply will not move, and the operator cannot fix a profile nobody told them was missing");

    d_machineProfile.encoderStepsPerMM = 0;
    d_machineProfile.servoStepsPerMM = 0;
    d_notify_calls = 0;
    motion_init();
    TEST_ASSERT_EQUAL_INT(1, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_notify_lastType);

    motion_driveToWaiting();
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 5, 0);
    TEST_ASSERT_FALSE(app_motion_addMove(&mv));
    /* Refused at the door: the queue is still empty, so running finds nothing
     * to start and the module stays idle rather than converting the move. */
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());

    /* A waveform is refused by the same gate. */
    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_FALSE(app_motion_addMove(&wf));
}

void test_a_profile_that_could_not_be_read_refuses_every_move(void)
{
    VIBES_TEST("motion.unreadable-profile-refuses-moves",
               "src/APP/app_motion.c#app_motion_init",
               "a machine profile whose NVRAM read fails");
    VIBES_EXPECT_WHY("move-refused",
                     "the move is refused",
                     "a move planned against a profile that was never read would run on whatever values happened to be in memory");

    d_nvramReadSucceeds = false;
    motion_init();
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 5, 0);
    TEST_ASSERT_FALSE(app_motion_addMove(&mv));
}

void test_a_usable_profile_still_accepts_moves(void)
{
    VIBES_TEST("motion.usable-profile-accepts-moves",
               "src/APP/app_motion.c#app_motion_addMove",
               "the ordinary machine profile from setUp, and a linear move");
    VIBES_EXPECT_WHY("move-accepted",
                     "the move is accepted and no profile notification is raised",
                     "the gate must refuse only an unusable profile; a gate that refused everything would pass the two tests above while stopping the machine entirely");

    TEST_ASSERT_EQUAL_INT(0, d_notify_calls);
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 5, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
}

/**********************************************************************
 * Tests: the travel, 0 to Position Max
 **********************************************************************/

/* A machine whose Position Max is 10 mm (1000 counts at 100 counts/mm). */
static void motion_initWithTenMillimetresOfTravel(void)
{
    d_machineProfile.maxPosition = 10;
    motion_init();
    motion_driveToWaiting();
    d_moveCount = 0U;
    d_notify_calls = 0;
}

/* Queue one move and start it; true when the drive was commanded. */
static bool motion_tryMove(uint8_t g, int32_t xUm)
{
    const uint32_t before = d_moveCount;
    app_motion_move_t mv = make_move(g, xUm, 2000, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    const bool commanded = (d_moveCount != before);
    if (commanded)
    {
        d_atTarget = true; /* let it finish, so the next one starts fresh */
        app_motion_run();
        d_atTarget = false;
    }
    return commanded;
}

void test_a_move_that_would_leave_the_travel_is_refused(void)
{
    VIBES_TEST("motion.travel-limit-refuses-moves-outside",
               "src/APP/app_motion.c#app_motion_private_linear_start",
               "a machine with a Position Max of 10 mm and the gantry at 0 mm, then an absolute move to 15 mm, a jog of 15 mm up and a jog of 5 mm down");
    VIBES_EXPECT_WHY("beyond-max-refused",
                     "the move to 15 mm and the jog up are both refused, and the drive is never commanded",
                     "Position Max is how far the carriage is allowed to travel, and a move cut short at the limit would leave a program somewhere it was not written to go");
    VIBES_EXPECT("below-zero-refused", "the jog down, which would end below 0 mm, is refused too");
    VIBES_EXPECT("operator-warned", "the operator is warned of each refusal");
    VIBES_EXPECT("reported", "each is reported as a move outside the travel");
    motion_initWithTenMillimetresOfTravel();

    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G1_LINEAR_MOVE, 15000));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G0_RAPID_MOVE, 15000));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G0_RAPID_MOVE, -5000));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_UINT32(0U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(3, d_notify_calls);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_WARNING, d_notify_lastType);
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

void test_a_move_to_either_end_of_the_travel_runs(void)
{
    VIBES_TEST("motion.travel-limit-includes-its-ends",
               "src/APP/app_motion.c#app_motion_private_keepToTravel",
               "a machine with a Position Max of 10 mm, then absolute moves to exactly 10 mm and back to exactly 0 mm");
    VIBES_EXPECT("ends-allowed", "both moves are sent to the drive");
    motion_initWithTenMillimetresOfTravel();
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G1_LINEAR_MOVE, 10000));
    TEST_ASSERT_EQUAL_INT32(1000, d_lastMoveTarget);
    d_steps = 1000;
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G1_LINEAR_MOVE, 0));
    TEST_ASSERT_EQUAL_INT32(0, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_INT(0, d_notify_calls);
}

void test_a_carriage_outside_the_travel_can_be_brought_back(void)
{
    VIBES_TEST("motion.travel-limit-lets-the-carriage-back",
               "src/APP/app_motion.c#app_motion_private_keepToTravel",
               "a machine with a Position Max of 10 mm and the gantry already outside the travel, first at 12 mm, then at minus 3 mm, each given a 1 mm jog each way");
    VIBES_EXPECT_WHY("toward-allowed",
                     "the jog back toward the travel runs, though it still ends outside it",
                     "a carriage left outside the travel, by homing or by a smaller Position Max, must always be movable back in");
    VIBES_EXPECT("away-refused", "the jog further out is refused");
    motion_initWithTenMillimetresOfTravel();
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();

    d_steps = 1200;
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G0_RAPID_MOVE, -1000));
    TEST_ASSERT_EQUAL_INT32(1100, d_lastMoveTarget);
    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G0_RAPID_MOVE, 1000));

    d_steps = -300;
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G0_RAPID_MOVE, 1000));
    TEST_ASSERT_EQUAL_INT32(-200, d_lastMoveTarget);
    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G0_RAPID_MOVE, -1000));
}

void test_a_move_that_lands_just_past_an_edge_runs_to_the_edge(void)
{
    VIBES_TEST("motion.travel-edge-allows-the-resting-band",
               "src/APP/app_motion.c#app_motion_private_keepToTravel",
               "a machine with a Position Max of 10 mm, 100 encoder counts per mm and an in-position window of 2 counts, given jogs measured from where the encoder reads that end 3 counts below 0 mm, 3 counts above 10 mm, and 4 counts below 0 mm");
    VIBES_EXPECT_WHY("edge-band-runs",
                     "a jog that ends within one in-position window and one micrometre outside an end runs",
                     "a carriage parked on a target reads anywhere inside the in-position window, and a target is sent in whole micrometres, so a jog back to where the carriage started can land that far past the end");
    VIBES_EXPECT("ends-on-the-edge", "such a jog is sent to end exactly on the end of the travel");
    VIBES_EXPECT("further-refused", "a jog that ends one count further out is refused");
    motion_initWithTenMillimetresOfTravel();
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();

    d_steps = 497;
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G0_RAPID_MOVE, -5000));
    TEST_ASSERT_EQUAL_INT32(0, d_lastMoveTarget);
    d_steps = 503;
    TEST_ASSERT_TRUE(motion_tryMove((uint8_t)G0_RAPID_MOVE, 5000));
    TEST_ASSERT_EQUAL_INT32(1000, d_lastMoveTarget);
    TEST_ASSERT_EQUAL_INT(0, d_notify_calls);

    d_steps = 496;
    TEST_ASSERT_FALSE(motion_tryMove((uint8_t)G0_RAPID_MOVE, -5000));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
}

void test_a_refusal_below_zero_names_a_negative_position(void)
{
    VIBES_TEST("motion.travel-refusal-keeps-its-sign",
               "src/APP/app_motion.c#app_motion_private_refuseOutsideTravel",
               "a machine with 2400 encoder counts per mm and a Position Max of 10 mm, the gantry at 0 mm, given an absolute move to 0.0025 mm below 0");
    VIBES_EXPECT("negative-named",
                 "the warning names the position as minus 0.002 mm, outside the travel of 0 to 10 mm");
    d_machineProfile.encoderStepsPerMM = 2400;
    d_machineProfile.servoStepsPerMM = 2400;
    motion_initWithTenMillimetresOfTravel();
    d_steps = 0;
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, -3, 2000, 0); /* -3 um: -7 counts */
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_STRING("Move refused: -0.002 mm is outside the travel, 0 to 10 mm", d_notify_lastText);
}

void test_a_waveform_that_would_leave_the_travel_is_refused(void)
{
    VIBES_TEST("motion.waveform-outside-travel-refused",
               "src/APP/app_motion.c#app_motion_private_waveform_start",
               "a machine with a Position Max of 10 mm and the gantry at 5 mm, then waveforms whose far peak is at 11 mm, minus 1 mm and 9 mm");
    VIBES_EXPECT_WHY("beyond-refused",
                     "the two whose far peak is outside 0 to 10 mm are refused before the driver is asked to start them",
                     "a waveform runs from where the gantry is to its far peak, two amplitudes away, and every point between must be inside the travel");
    VIBES_EXPECT("operator-warned", "the operator is warned of each refusal");
    VIBES_EXPECT("reported", "each is reported as outside the travel");
    VIBES_EXPECT("inside-runs", "the one whose far peak is inside the travel is started");
    motion_initWithTenMillimetresOfTravel();
    d_steps = 500;
    d_waveformCount = 0U;

    app_motion_move_t up = make_waveform(30000, 250000U, 2U, 0U);   /* +3 mm: far peak 11 mm */
    TEST_ASSERT_TRUE(app_motion_addMove(&up));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    app_motion_move_t down = make_waveform(-30000, 250000U, 2U, 0U); /* -3 mm: far peak -1 mm */
    TEST_ASSERT_TRUE(app_motion_addMove(&down));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_UINT32(0U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT(2, d_notify_calls);

    app_motion_move_t inside = make_waveform(20000, 250000U, 2U, 0U); /* +2 mm: far peak 9 mm */
    TEST_ASSERT_TRUE(app_motion_addMove(&inside));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
}

void test_a_move_outside_the_travel_is_not_staged(void)
{
    VIBES_TEST("motion.staged-move-outside-travel-refused",
               "src/APP/app_motion.c#app_motion_private_stageNext",
               "a machine with a Position Max of 10 mm, a move to 5 mm running, and a move to 15 mm queued behind it");
    VIBES_EXPECT_WHY("not-staged",
                     "the second move is not handed to the drive while the first runs",
                     "a move handed over early runs on without the motion planner seeing it start");
    VIBES_EXPECT("refused-after", "once the first has settled, the second is refused as outside the travel");
    motion_initWithTenMillimetresOfTravel();
    const app_motion_move_t moves[2] = {make_move((uint8_t)G1_LINEAR_MOVE, 5000, 2000, 0),
                                        make_move((uint8_t)G1_LINEAR_MOVE, 15000, 2000, 0)};
    motion_queueAndStart(moves, 2);
    d_target = 500;
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(0U, d_stageCount);
    d_steps = 500;
    d_atTarget = true;
    app_motion_run(); /* first settles */
    app_motion_run(); /* second starts and is refused */
    TEST_ASSERT_EQUAL_UINT32(1U, d_moveCount);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, app_motion_takeFailure());
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

/**********************************************************************
 * Tests: queue API (addMove / abortAndClear / isIdle)
 **********************************************************************/

/* The move queue is a circular buffer of MOTION_QUEUE_SIZE slots, so its usable
 * capacity is MOTION_QUEUE_SIZE-1 (one slot is reserved to distinguish full from
 * empty). The push past that capacity is rejected. */
void test_addMove_queue_is_bounded(void)
{
    VIBES_TEST("motion.move-queue-has-fixed-capacity",
               "src/APP/app_motion.c#app_motion_addMove",
               "moves pushed until the motion queue is full, then one more");
    VIBES_EXPECT_WHY("capacity-one-less-than-slots",
                     "the motion queue fills to one less than its slot count",
                     "one slot stays empty so the motion planner can tell a full queue from an empty one");
    VIBES_EXPECT("extra-push-refused", "the next push is refused");
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1, 1, 0);
    for (int i = 0; i < MOTION_QUEUE_SIZE - 1; i++)
    {
        TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    }
    TEST_ASSERT_FALSE(app_motion_addMove(&mv)); /* full */
}

/* abortAndClear stops the stepper, empties the queue, and demotes MOVING to
 * WAITING so the module becomes idle again. */
void test_abortAndClear_stops_clears_and_returns_to_waiting(void)
{
    VIBES_TEST("motion.abort-stops-and-idles",
               "src/APP/app_motion.c#app_motion_abortAndClear",
               "motion aborted with a move in flight and another still queued");
    VIBES_EXPECT_WHY("drive-stopped",
                     "the drive is stopped",
                     "ending a test must stop travel");
    VIBES_EXPECT_WHY("moves-dropped-and-idle",
                     "every queued move is dropped and the motion planner goes idle",
                     "ending a test must drop leftover moves");
    motion_driveToWaiting();

    app_motion_move_t a = make_move((uint8_t)G1_LINEAR_MOVE, 1000, 100, 0);
    app_motion_move_t b = make_move((uint8_t)G1_LINEAR_MOVE, 2000, 100, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&a));
    TEST_ASSERT_TRUE(app_motion_addMove(&b));

    app_motion_run(); /* pops one -> MOVING, one still queued */
    TEST_ASSERT_FALSE(app_motion_isIdle());

    d_stopCount = 0U;
    app_motion_abortAndClear();
    TEST_ASSERT_EQUAL_UINT32(1U, d_stopCount);
    TEST_ASSERT_TRUE(app_motion_isIdle()); /* WAITING + empty queue */
}

/* isIdle is false while a move is queued (even before it is popped). */
void test_isIdle_false_when_move_queued(void)
{
    VIBES_TEST("motion.queued-move-is-busy",
               "src/APP/app_motion.c#app_motion_isIdle",
               "the motion planner waiting, then one move queued");
    VIBES_EXPECT("idle-while-empty", "the motion planner reports idle");
    VIBES_EXPECT_WHY("busy-once-queued",
                     "the motion planner reports busy immediately, before any cycle pops the move",
                     "a test waits for the motion planner to go idle before completing, so a queued move counts as busy");
    motion_driveToWaiting();
    TEST_ASSERT_TRUE(app_motion_isIdle());

    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 1, 1, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    TEST_ASSERT_FALSE(app_motion_isIdle());
}

/**********************************************************************
 * Tests: G123 waveform (firmware-native segmentation)
 **********************************************************************/


/* The adapter's whole job: translate the move record into a driver request.
 * Every one of these numbers is a unit conversion that silently produces a
 * wrong-sized test if it is off. */
void test_a_negative_amplitude_falls_first(void)
{
    VIBES_TEST("motion.waveform-negative-amplitude",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a G123 record with an amplitude of minus 5 mm, started with the gantry at 4321 steps");
    VIBES_EXPECT_WHY("falls-first",
                     "the driver is asked for a 5 mm wave that starts at its upper peak, where the gantry is, centred 5 mm below it",
                     "the sign of the amplitude is the direction the wave sets off in");
    motion_driveToWaiting();
    d_steps = 4321;
    app_motion_move_t wf = make_waveform(-50000, 250000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(500, d_lastWaveAmplitude);
    TEST_ASSERT_EQUAL_INT32(4321 - 500, d_lastWaveCentre);
    TEST_ASSERT_TRUE(d_lastWaveStartHigh);
}

void test_waveform_is_handed_to_the_driver_in_the_drivers_units(void)
{
    VIBES_TEST("motion.waveform-handed-to-driver",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a G123 record carrying amplitude in um, frequency in mHz and a shape bit");
    VIBES_EXPECT_WHY("converted-to-driver-units",
                     "the driver is asked for the same waveform in counts, microhertz and its own shape code",
                     "the driver generates the waveform, so a unit slip here is the only way the machine can run a waveform that is not the one asked for, and it would look entirely healthy while doing it");

    motion_driveToWaiting();
    d_steps = 4321;          /* the wave starts at rest where we are now, its lower peak */
    d_waveformCount = 0U;

    /* 50000 tenth-um = 5 mm; at 100 steps/mm that is 500 steps. */
    app_motion_move_t wf = make_waveform(50000, 250000U, 7U, 1U);
    wf.wave.dwellHighMs = 250U;
    wf.wave.dwellLowMs = 40U;
    wf.wave.skewPerMille = 700U;
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run(); /* pop + start */

    TEST_ASSERT_EQUAL_UINT32(1U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT32(4321 + 500, d_lastWaveCentre);
    TEST_ASSERT_EQUAL_INT32(500, d_lastWaveAmplitude);
    TEST_ASSERT_FALSE(d_lastWaveStartHigh);
    TEST_ASSERT_EQUAL_UINT32(250000U, d_lastWaveFreqMicroHz);
    TEST_ASSERT_EQUAL_UINT32(7U, d_lastWaveCycles);
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_WAVE_TRIANGLE, d_lastWaveShape);
    /* Dwell and skew are not on the wire yet: the driver must be asked for the
     * symmetric, hold-free cycle this command has always meant, not for zero
     * skew (which would be a traverse of no duration). */
    /* Milliseconds on the record, microseconds in the driver. */
    TEST_ASSERT_EQUAL_UINT32(250000U, d_lastWaveDwellHighUs);
    TEST_ASSERT_EQUAL_UINT32(40000U, d_lastWaveDwellLowUs);
    TEST_ASSERT_EQUAL_UINT16(700U, d_lastWaveSkew);
}

void test_a_chirp_is_handed_to_the_driver_with_its_end_frequency(void)
{
    VIBES_TEST("motion.chirp-handed-to-driver",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a plain sine G123 record that sweeps from 0.25 Hz to 0.75 Hz");
    VIBES_EXPECT("end-frequency-in-microhertz", "the driver is asked for a wave that sweeps to 750000 microhertz");
    motion_driveToWaiting();
    d_waveformCount = 0U;
    app_motion_move_t wf = make_waveform(50000, 250000U, 3U, 0U);
    wf.wave.endFreqMicroHz = 750000U;
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_waveformCount);
    TEST_ASSERT_EQUAL_UINT32(750000U, d_lastWaveEndFreq);
}

void test_a_sine_shape_bit_selects_a_sine(void)
{
    VIBES_TEST("motion.sine-shape-bit-selects-sine",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a waveform whose shape bit asks for a sine");
    VIBES_EXPECT("sine-asked-of-driver", "the driver is asked for a sine");
    VIBES_EXPECT_WHY("symmetric-skew",
                     "a hold-free cycle asks for the symmetric split",
                     "zero skew is a traverse of no duration, which the driver refuses");
    motion_driveToWaiting();
    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_WAVE_SINE, d_lastWaveShape);
    TEST_ASSERT_EQUAL_UINT32(1000000U, d_lastWaveFreqMicroHz);
    /* A hold-free cycle must ask for the SYMMETRIC split, not zero skew --
     * zero skew is a traverse of no duration, which the driver refuses. */
    TEST_ASSERT_EQUAL_UINT16(DEV_SERVO_SKEW_SYMMETRIC, d_lastWaveSkew);
}

void test_a_waveform_carries_its_speed_limit_to_the_driver(void)
{
    VIBES_TEST("motion.waveform-speed-limit-handed-to-driver",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a G123 record carrying a speed limit of 1 mm/s, then one carrying none, on a machine of 100 steps per mm");
    VIBES_EXPECT_WHY("limit-in-counts",
                     "the driver is asked for the first wave with 100 counts per second as the speed it may not exceed",
                     "the driver judges whether a wave can be run, so the limit reaches it in the driver's own units");
    VIBES_EXPECT("no-limit-passed", "the driver is asked for the second wave with no speed limit of its own");
    motion_driveToWaiting();
    const uint32_t wavesBefore = d_waveformCount;
    app_motion_move_t limited = make_waveform(50000, 1000000U, 2U, 0U);
    limited.f = 1000; /* um/s */
    TEST_ASSERT_TRUE(app_motion_addMove(&limited));
    app_motion_run();
    TEST_ASSERT_EQUAL_INT32(100, d_lastWaveMaxVelocity);

    d_atTarget = true;
    global_timeus += 1000U;
    app_motion_run(); /* the first wave arrives */
    app_motion_move_t open = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&open));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(wavesBefore + 2U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT32(0, d_lastWaveMaxVelocity);
}

void test_a_waveform_speed_limit_past_any_count_rate_limits_nothing(void)
{
    VIBES_TEST("motion.waveform-huge-speed-limit-is-no-limit",
               "src/APP/app_motion.c#app_motion_private_moveManager_start",
               "a G123 record carrying a speed limit of 2,000,000 mm/s on a machine of 8192 counts per mm, more counts per second than a 32-bit rate holds");
    VIBES_EXPECT_WHY("no-limit-passed",
                     "the driver is asked for the wave with no speed limit of its own",
                     "a limit converted past the 32-bit range would wrap into a small or negative one and refuse a wave the sample allows");
    d_machineProfile.encoderStepsPerMM = 8192;
    d_machineProfile.servoStepsPerMM = 8192;
    motion_init();
    motion_driveToWaiting();
    const uint32_t wavesBefore = d_waveformCount;
    app_motion_move_t wave = make_waveform(50000, 1000000U, 2U, 0U);
    wave.f = 2000000000; /* um/s */
    TEST_ASSERT_TRUE(app_motion_addMove(&wave));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(wavesBefore + 1U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT32(0, d_lastWaveMaxVelocity);
}

/* A waveform the driver will not run must END the move, not wait forever for a
 * run that never started. */
void test_a_refused_waveform_completes_the_move_instead_of_hanging(void)
{
    VIBES_TEST("motion.refused-waveform-ends-the-move",
               "src/APP/app_motion.c#app_motion_private_waveform_start",
               "a waveform the driver refuses because the machine cannot deliver it");
    VIBES_EXPECT_WHY("move-ends",
                     "the move completes at once",
                     "completion is the driver's arrival verdict, and a refused waveform never arrives -- so without this the move, the test and the machine all wait forever");

    motion_driveToWaiting();
    d_waveformAccepted = false;
    d_atTarget = false;
    d_setVelocityCount = 0U;

    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run(); /* pop + start -> refused, never runs */
    global_timeus = 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_UINT32(0U, d_setVelocityCount);
    d_waveformAccepted = true;
}

/* Completion is the driver's verdict, and only the driver's. */
/* Issue #170: app_testManagement asks this latch whether the program's
 * waveform actually ran, so a refusal must be remembered after the move ends. */
void test_a_refused_waveform_is_reported_once_to_test_management(void)
{
    VIBES_TEST("motion.refused-waveform-reported",
               "src/APP/app_motion.c#app_motion_takeFailure",
               "G123 waveforms refused for being infeasible or for an unknown shape, and one the driver accepted");
    VIBES_EXPECT_WHY("refusal-reported",
                     "each refusal is reported after the move has ended, naming whether the waveform was too fast or of a shape the firmware does not know",
                     "test management uses it to end the test with a warning, so a refused waveform is never announced as Test Complete!");
    VIBES_EXPECT("reported-once", "a refusal is reported only once");
    VIBES_EXPECT("accepted-not-reported", "an accepted waveform reports no refusal");
    VIBES_EXPECT("operator-warned", "the operator is warned of each refusal");

    motion_driveToWaiting();
    d_notify_calls = 0;
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());

    /* Infeasible: the driver refuses it. */
    d_waveformAccepted = false;
    app_motion_move_t bad = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&bad));
    app_motion_run();
    global_timeus += 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_WAVEFORM, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
    d_waveformAccepted = true;

    /* Unknown shape: refused before the driver is asked. */
    app_motion_move_t odd = make_waveform(50000, 1000000U, 2U, 7U);
    TEST_ASSERT_TRUE(app_motion_addMove(&odd));
    app_motion_run();
    global_timeus += 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_WAVEFORM_SHAPE, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(2, d_notify_calls);

    /* Accepted and run to arrival: nothing to report. */
    d_atTarget = false;
    app_motion_move_t ok = make_waveform(50000, 1000000U, 2U, 1U);
    TEST_ASSERT_TRUE(app_motion_addMove(&ok));
    app_motion_run();
    d_atTarget = true;
    global_timeus += 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, app_motion_takeFailure());
    TEST_ASSERT_EQUAL_INT(2, d_notify_calls);
}

void test_a_waveform_runs_until_the_driver_reports_arrival(void)
{
    VIBES_TEST("motion.waveform-completes-on-driver-arrival",
               "src/APP/app_motion.c#app_motion_private_waveform_run",
               "a waveform the driver accepted and has not finished");
    VIBES_EXPECT_WHY("waits-for-the-driver",
                     "the move stays in progress until the driver reports arrival",
                     "the driver alone knows how many cycles have elapsed and whether the closing move to the centre has landed; a duration estimated in this layer would end a waveform early or late");

    motion_driveToWaiting();
    d_atTarget = false;
    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run();
    for (unsigned i = 0U; i < 50U; i++)
    {
        global_timeus += 1000U;
        app_motion_run();
        TEST_ASSERT_FALSE_MESSAGE(app_motion_isIdle(),
                                  "the move ended while the driver was still running the waveform");
    }
    d_atTarget = true;
    global_timeus += 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
}

/* What a recorded sample says the machine was asked for. */
void test_the_recorded_setpoint_during_a_waveform_is_the_trajectory(void)
{
    VIBES_TEST("motion.waveform-setpoint-is-the-trajectory",
               "src/APP/app_motion.c#app_motion_private_processInputs",
               "a waveform in progress, where the driver's target and its live setpoint differ");
    VIBES_EXPECT_WHY("reports-the-profile-not-the-destination",
                     "the published setpoint follows the driver's live profile position through the cycle",
                     "a waveform's target is the centre it will finish at, so reporting the target would record a flat line through the middle of an oscillation and make a tracking error impossible to see in the data");

    motion_driveToWaiting();
    d_atTarget = false;
    d_target = 1000;    /* where the waveform will END   */
    d_setpoint = 1750;  /* where the trajectory is NOW   */
    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run();
    global_timeus += 1000U;
    app_motion_run();
    /* stepsPerMM is 100, so 1750 steps is 17.5 mm. */
    TEST_ASSERT_EQUAL_INT32(17500000, app_motion_getCommandedPosition()); /* nm */
    /* ...while the TARGET still reports where the move ENDS, which is what a
     * host uses to see a command register and to tell that the axis arrived. */
    TEST_ASSERT_EQUAL_INT32(10000000, app_motion_getSetpoint());
}

void test_a_linear_move_records_its_trajectory_not_its_destination(void)
{
    VIBES_TEST("motion.linear-records-its-trajectory",
               "src/APP/app_motion.c#app_motion_private_processInputs",
               "a linear move in progress, where the driver's target and its live profile position differ");
    VIBES_EXPECT_WHY("commanded-is-the-profile",
                     "the commanded position follows the profile while the target stays at the destination",
                     "a recorded sample must say what the specimen was being asked for at that instant; recording the destination instead draws a flat line through the middle of the ramp, which is why a 24 um tracking offset sat unnoticed in G0/G1 data");

    motion_driveToWaiting();
    d_atTarget = false;
    d_target = 5000;    /* where the move ENDS  */
    d_setpoint = 1250;  /* where the ramp is NOW */
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 50000, 1000, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    global_timeus += 1000U;
    app_motion_run();
    /* stepsPerMM is 100: 1250 steps = 12.5 mm, 5000 steps = 50 mm. */
    TEST_ASSERT_EQUAL_INT32(12500000, app_motion_getCommandedPosition());
    TEST_ASSERT_EQUAL_INT32(50000000, app_motion_getSetpoint());
}

/* A degenerate waveform (zero frequency) completes without commanding motion. */
void test_a_waveform_with_an_unknown_shape_never_reaches_the_driver(void)
{
    VIBES_TEST("motion.waveform-unknown-shape-refused",
               "src/APP/app_motion.c#app_motion_private_waveform_start",
               "a feasible waveform whose shape byte is one of the reserved values 2..255");
    VIBES_EXPECT_WHY("driver-never-asked",
                     "the driver is never asked to start the waveform",
                     "the adapter must not pick a profile on the host's behalf: laundering a reserved byte into a sine is how a machine runs a loading nobody requested and files it under the shape that was asked for");
    VIBES_EXPECT_WHY("move-completes",
                     "the move completes and the queue moves on",
                     "a refused waveform must not strand the test in MOVING forever -- the operator needs the program to end so the refusal is visible");

    motion_driveToWaiting();
    d_waveformCount = 0U;
    d_setVelocityCount = 0U;

    /* Amplitude, frequency and cycles are all perfectly runnable; the shape
     * byte is the only thing wrong, so a failure here cannot be blamed on the
     * feasibility envelope. */
    app_motion_move_t wf = make_waveform(50000, 1000000U, 2U, 2U);
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run(); /* pop + start -> refused before the driver is called */
    TEST_ASSERT_EQUAL_UINT32(0U, d_waveformCount);

    global_timeus = 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_UINT32(0U, d_setVelocityCount);

    /* The same waveform with a shape the driver DOES implement is accepted,
     * so the refusal is about the byte and not about the rest of the record. */
    d_waveformCount = 0U;
    app_motion_move_t ok = make_waveform(50000, 1000000U, 2U, 1U);
    TEST_ASSERT_TRUE(app_motion_addMove(&ok));
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(1U, d_waveformCount);
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_WAVE_TRIANGLE, (int)d_lastWaveShape);
}

void test_waveform_zero_frequency_completes_without_motion(void)
{
    VIBES_TEST("motion.waveform-zero-frequency-completes",
               "src/APP/app_motion.c#app_motion_private_waveform_start",
               "a waveform with amplitude and cycles but a frequency of zero");
    VIBES_EXPECT("move-completes", "the move completes");
    VIBES_EXPECT_WHY("no-velocity-commanded",
                     "no velocity is commanded to the drive",
                     "a frequency of zero has no trajectory to play");
    motion_driveToWaiting();
    d_setVelocityCount = 0U;

    app_motion_move_t wf = make_waveform(50000, 0U, 1U, 0U); /* zero frequency */
    TEST_ASSERT_TRUE(app_motion_addMove(&wf));
    app_motion_run(); /* pop + start -> refused by the driver */
    global_timeus = 1000U;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_EQUAL_UINT32(0U, d_setVelocityCount); /* no velocity commanded */
}





/**********************************************************************
 * main
 **********************************************************************/
void test_the_commanded_position_is_the_drive_trajectory_at_the_moment_it_is_read(void)
{
    VIBES_TEST("motion.commanded-read-live-from-the-drive",
               "src/APP/app_motion.c#app_motion_getCommandedPosition",
               "a linear move in progress whose trajectory moves on while the motion planner has not run");
    VIBES_EXPECT_WHY("live",
                     "the commanded position read then is where the drive's trajectory is at that moment",
                     "the recorder samples on its own core every millisecond, and a planner busy with a move handover can go several milliseconds between runs; a copy refreshed only when it runs records the trajectory frozen and then jumping");
    motion_driveToWaiting();
    d_target = 5000;
    d_setpoint = 1250;
    app_motion_move_t mv = make_move((uint8_t)G1_LINEAR_MOVE, 50000, 1000, 0U);
    TEST_ASSERT_TRUE(app_motion_addMove(&mv));
    app_motion_run();
    d_setpoint = 1300;
    /* stepsPerMM is 100: 1300 steps = 13 mm. */
    TEST_ASSERT_EQUAL_INT32(13000000, app_motion_getCommandedPosition());
}

/**********************************************************************
 * Program check (app_motion_checkMove)
 **********************************************************************/

/* Check `count` records from a fresh program start; returns the index of the
 * first that breaks a rule, or `count` when none does, with that rule. */
static uint32_t check_program(const app_motion_move_t *records, uint32_t count, app_motion_failure_E *failure,
                              app_motion_programPoint_S *point)
{
    app_motion_beginProgram(point);
    *failure = APP_MOTION_FAILURE_NONE;
    uint32_t i = 0U;
    for (; i < count; i++)
    {
        *failure = app_motion_checkMove(point, &records[i]);
        if (*failure != APP_MOTION_FAILURE_NONE)
        {
            break;
        }
    }
    return i;
}

void test_a_program_within_the_rules_passes_the_check(void)
{
    VIBES_TEST("motion.program-check-passes-a-valid-program",
               "src/APP/app_motion.c#app_motion_checkMove",
               "a program with absolute and relative moves, a waveform and a home command, all inside a 200 mm travel with speeds above zero, checked from 50 mm");
    VIBES_EXPECT("passes", "every record passes");
    VIBES_EXPECT_WHY("ends-where-the-program-does",
                     "the check follows the program to where it leaves the gantry: after the home command, at Jaw Offset plus Homing Offset, then the moves after it from there",
                     "a relative move is judged from where the moves before it end, as it is when it runs");
    VIBES_EXPECT_WHY("nothing-moves",
                     "nothing is sent to the drive",
                     "the program is checked before the test moves at all");
    motion_driveToWaiting();
    d_steps = 50 * 100;
    app_motion_run();
    const uint32_t moves = d_moveCount;
    const uint32_t waves = d_waveformCount;
    const app_motion_move_t program[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 100000, 5000, 0),  /* to 100 mm */
        make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0),
        make_move((uint8_t)G1_LINEAR_MOVE, -40000, 5000, 0),  /* to 60 mm */
        make_waveform(50000, 1000000U, 2U, 0U),               /* 60 to 70 mm and back */
        make_move((uint8_t)G4_DWELL, 0, 0, 100),
        make_move((uint8_t)G28_HOME, 0, 0, 0),                /* ends at 3 + 10 mm */
        make_move((uint8_t)G1_LINEAR_MOVE, 7000, 5000, 0),    /* relative: to 20 mm */
    };
    app_motion_failure_E failure = APP_MOTION_FAILURE_NONE;
    app_motion_programPoint_S point;
    const uint32_t n = sizeof(program) / sizeof(program[0]);
    TEST_ASSERT_EQUAL_UINT32(n, check_program(program, n, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NONE, failure);
    TEST_ASSERT_EQUAL_INT32(20 * 100, point.position);
    TEST_ASSERT_EQUAL_UINT32(moves, d_moveCount);
    TEST_ASSERT_EQUAL_UINT32(waves, d_waveformCount);
}

void test_the_program_check_names_the_first_record_that_breaks_a_rule(void)
{
    VIBES_TEST("motion.program-check-names-the-breaking-record",
               "src/APP/app_motion.c#app_motion_checkMove",
               "programs on a 200 mm travel, checked from 0 mm: one whose third record is a relative move that takes the gantry past the travel after two that stay inside it, one with a move whose speed is zero, one homing on a profile whose Homing Velocity is 0, one with a waveform the machine cannot deliver, one with a waveform of an unknown shape, one with a chirp that holds at its peak, and one whose waveform's far peak is past the travel");
    VIBES_EXPECT_WHY("travel-from-the-moves-before",
                     "the relative move is the record named, as leaving the travel",
                     "where a relative move ends depends on every move before it, so only a check of the whole program in order can judge it");
    VIBES_EXPECT("no-speed", "the move with no speed is named, as having none");
    VIBES_EXPECT("homing-no-speed", "the home command is named, as having no speed");
    VIBES_EXPECT("waveform-too-fast", "the waveform the machine cannot deliver is named, as one it cannot run");
    VIBES_EXPECT("waveform-shape", "the waveform of an unknown shape is named, as one of a shape the firmware does not know");
    VIBES_EXPECT_WHY("chirp-shape", "the chirp that holds is named, as one of a shape the firmware does not know",
                     "a chirp is laid out only as a plain sine, so a hold in one is a shape the firmware cannot run at any speed");
    VIBES_EXPECT("waveform-travel", "the waveform whose far peak is past the travel is named, as leaving the travel");
    VIBES_EXPECT("nothing-moves", "nothing is sent to the drive for any of them");
    motion_driveToWaiting();
    const uint32_t moves = d_moveCount;
    const uint32_t waves = d_waveformCount;
    app_motion_failure_E failure = APP_MOTION_FAILURE_NONE;
    app_motion_programPoint_S point;

    const app_motion_move_t past[] = {
        make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0),
        make_move((uint8_t)G1_LINEAR_MOVE, 150000, 5000, 0),
        make_move((uint8_t)G1_LINEAR_MOVE, 150000, 5000, 0),
    };
    TEST_ASSERT_EQUAL_UINT32(2U, check_program(past, 3U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, failure);

    const app_motion_move_t still[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 10000, 5000, 0),
        make_move((uint8_t)G1_LINEAR_MOVE, 20000, 0, 0),
    };
    TEST_ASSERT_EQUAL_UINT32(1U, check_program(still, 2U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, failure);

    d_machineProfile.homingVelocity = 0;
    motion_init();
    motion_driveToWaiting();
    const app_motion_move_t home[] = { make_move((uint8_t)G28_HOME, 0, 0, 0) };
    TEST_ASSERT_EQUAL_UINT32(0U, check_program(home, 1U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, failure);

    const app_motion_move_t fast[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 50000, 5000, 0),
        make_waveform(50000, 1000000U, 2U, 0U),
    };
    d_waveformFeasible = false;
    TEST_ASSERT_EQUAL_UINT32(1U, check_program(fast, 2U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_WAVEFORM, failure);
    d_waveformFeasible = true;

    const app_motion_move_t odd[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 50000, 5000, 0),
        make_waveform(50000, 1000000U, 2U, 7U),
    };
    TEST_ASSERT_EQUAL_UINT32(1U, check_program(odd, 2U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_WAVEFORM_SHAPE, failure);

    app_motion_move_t heldChirp = make_waveform(10000, 200000U, 3U, 0U);
    heldChirp.wave.endFreqMicroHz = 500000U;
    heldChirp.wave.dwellHighMs = 500U;
    const app_motion_move_t held[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 50000, 5000, 0),
        heldChirp,
    };
    TEST_ASSERT_EQUAL_UINT32(1U, check_program(held, 2U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_WAVEFORM_SHAPE, failure);

    const app_motion_move_t wide[] = {
        make_move((uint8_t)G1_LINEAR_MOVE, 190000, 5000, 0),
        make_waveform(100000, 1000000U, 2U, 0U), /* far peak at 210 mm */
    };
    TEST_ASSERT_EQUAL_UINT32(1U, check_program(wide, 2U, &failure, &point));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_OUTSIDE_TRAVEL, failure);

    TEST_ASSERT_EQUAL_UINT32(moves, d_moveCount);
    TEST_ASSERT_EQUAL_UINT32(waves, d_waveformCount);
}

void test_a_program_starts_in_absolute_positioning(void)
{
    VIBES_TEST("motion.program-starts-absolute",
               "src/APP/app_motion.c#app_motion_beginProgram",
               "a jog run in relative positioning (G91 then a move), then a test program starting with a move to 10 mm and no G90");
    VIBES_EXPECT_WHY("absolute",
                     "the program's move is sent to 10 mm, measured from zero",
                     "a program that does not set its positioning mode means the absolute positions it was written with, whatever the jog before it used");
    motion_driveToWaiting();
    app_motion_move_t g91 = make_move((uint8_t)G91_INCREMENTAL, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g91));
    app_motion_run();
    app_motion_run();
    runOneLinearMove(5000, 5000); /* the jog: 5 mm further */
    d_steps = 5 * 100;
    d_atTarget = true;
    app_motion_run();
    TEST_ASSERT_TRUE(app_motion_isIdle());

    app_motion_programPoint_S point;
    app_motion_beginProgram(&point);
    d_atTarget = false;
    runOneLinearMove(10000, 5000);
    TEST_ASSERT_EQUAL_INT32(10 * 100, d_lastMoveTarget);
}

void test_homing_is_refused_when_restricted_velocity_is_zero(void)
{
    VIBES_TEST("motion.homing-refused-at-zero-restricted-velocity",
               "src/APP/app_motion.c#app_motion_private_planHoming",
               "a machine profile whose Restricted Velocity is 0, then a home command, and the same command judged by the program check");
    VIBES_EXPECT_WHY("refused",
                     "homing is refused before anything moves, and the operator is told Restricted Velocity is 0",
                     "homing ends on the upper end stop, a restriction, and backs off it, which a Restricted Velocity of 0 holds still, so it could never finish");
    VIBES_EXPECT("reported", "the refusal is reported as a move with no speed");
    VIBES_EXPECT("check-names-it", "the program check names the home command as having no speed");
    d_machineProfile.restrictedVelocity = 0;
    motion_init();
    motion_driveToWaiting();
    const uint32_t moves = d_moveCount;
    app_motion_move_t g28 = make_move((uint8_t)G28_HOME, 0, 0, 0);
    TEST_ASSERT_TRUE(app_motion_addMove(&g28));
    app_motion_run();
    app_motion_run();
    TEST_ASSERT_EQUAL_UINT32(moves, d_moveCount);
    TEST_ASSERT_TRUE(app_motion_isIdle());
    TEST_ASSERT_NOT_NULL(strstr(d_notify_lastText, "Restricted Velocity is 0"));
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, app_motion_takeFailure());

    app_motion_programPoint_S point;
    app_motion_beginProgram(&point);
    TEST_ASSERT_EQUAL_INT(APP_MOTION_FAILURE_NO_SPEED, app_motion_checkMove(&point, &g28));
}

int main(void)
{
    UNITY_BEGIN();

    RUN_TEST(test_init_then_enabled_run_enables_stepper_and_waits);
    RUN_TEST(test_disable_stops_disables_and_clears_queue);
    RUN_TEST(test_a_fault_turns_the_drive_off_at_once);
    RUN_TEST(test_waiting_pops_and_starts_move_then_moving);
    RUN_TEST(test_moving_completes_only_when_at_target);
    RUN_TEST(test_the_next_straight_move_is_staged_while_one_runs);
    RUN_TEST(test_the_staged_move_becomes_the_running_one_when_the_drive_switches);
    RUN_TEST(test_the_last_move_still_waits_for_the_gantry_to_settle);
    RUN_TEST(test_a_move_before_a_dwell_is_not_staged);
    RUN_TEST(test_a_relative_move_is_staged_from_where_the_running_one_was_sent);

    RUN_TEST(test_zero_feedrate_move_issues_no_stepper_move);
    RUN_TEST(test_a_crawl_slower_than_one_count_a_second_runs_at_one);
    RUN_TEST(test_incremental_mode_adds_current_position);
    RUN_TEST(test_open_loop_move_chains_from_the_commanded_position);
    RUN_TEST(test_absolute_mode_ignores_current_position);

    RUN_TEST(test_dwell_holds_until_period_elapses);

    RUN_TEST(test_homing_full_sequence);
    RUN_TEST(test_homing_without_a_speed_is_refused);
    RUN_TEST(test_homing_fails_when_target_reached_without_endstop);

    RUN_TEST(test_homing_moves_off_an_endstop_that_is_already_active);
    RUN_TEST(test_homing_fails_when_an_active_endstop_never_releases);
    RUN_TEST(test_homing_backoff_stops_at_the_lower_limit);

    RUN_TEST(test_a_move_toward_the_active_upper_limit_is_refused);
    RUN_TEST(test_a_move_away_from_the_active_upper_limit_runs);
    RUN_TEST(test_a_move_toward_the_active_lower_limit_is_refused);
    RUN_TEST(test_a_move_away_from_the_active_lower_limit_runs);
    RUN_TEST(test_a_running_move_stops_when_the_limit_ahead_of_it_goes_active);
    RUN_TEST(test_a_move_off_a_limit_is_not_stopped_for_settling_a_count_past_its_target);
    RUN_TEST(test_a_move_into_an_active_limit_is_not_handed_to_the_drive_ahead_of_time);
    RUN_TEST(test_a_waveform_does_not_start_on_an_active_travel_limit);
    RUN_TEST(test_a_running_waveform_stops_when_a_travel_limit_goes_active);
    RUN_TEST(test_an_open_loop_move_stops_at_the_limit_its_pulses_head_for);
    RUN_TEST(test_a_limit_is_announced_once_for_as_long_as_it_stays_active);

    RUN_TEST(test_getSetpoint_scales_target_steps_to_nm);
    RUN_TEST(test_getPosition_scales_steps_to_nm);
    RUN_TEST(test_zero_stepsPerMM_yields_zero_setpoint_and_position);

    RUN_TEST(test_a_restricted_machine_moves_at_the_capped_speed);
    RUN_TEST(test_a_restricted_machine_homes_at_the_capped_speed);
    RUN_TEST(test_a_restricted_machine_is_not_sped_up_to_the_cap);
    RUN_TEST(test_an_unrestricted_machine_moves_at_the_speed_it_was_asked_for);
    RUN_TEST(test_a_zero_cap_holds_a_restricted_machine);
    RUN_TEST(test_an_unusable_machine_profile_refuses_every_move);
    RUN_TEST(test_servo_moves_are_scaled_by_the_encoder);
    RUN_TEST(test_a_profile_without_a_servo_scale_refuses_moves);
    RUN_TEST(test_a_profile_that_could_not_be_read_refuses_every_move);
    RUN_TEST(test_a_usable_profile_still_accepts_moves);
    RUN_TEST(test_a_move_that_would_leave_the_travel_is_refused);
    RUN_TEST(test_a_move_to_either_end_of_the_travel_runs);
    RUN_TEST(test_a_carriage_outside_the_travel_can_be_brought_back);
    RUN_TEST(test_a_move_that_lands_just_past_an_edge_runs_to_the_edge);
    RUN_TEST(test_a_refusal_below_zero_names_a_negative_position);
    RUN_TEST(test_a_waveform_that_would_leave_the_travel_is_refused);
    RUN_TEST(test_a_move_outside_the_travel_is_not_staged);
    RUN_TEST(test_addMove_queue_is_bounded);
    RUN_TEST(test_abortAndClear_stops_clears_and_returns_to_waiting);
    RUN_TEST(test_isIdle_false_when_move_queued);

    RUN_TEST(test_waveform_is_handed_to_the_driver_in_the_drivers_units);
    RUN_TEST(test_a_chirp_is_handed_to_the_driver_with_its_end_frequency);
    RUN_TEST(test_a_negative_amplitude_falls_first);
    RUN_TEST(test_a_sine_shape_bit_selects_a_sine);
    RUN_TEST(test_a_waveform_carries_its_speed_limit_to_the_driver);
    RUN_TEST(test_a_waveform_speed_limit_past_any_count_rate_limits_nothing);
    RUN_TEST(test_a_refused_waveform_completes_the_move_instead_of_hanging);
    RUN_TEST(test_a_refused_waveform_is_reported_once_to_test_management);
    RUN_TEST(test_a_waveform_runs_until_the_driver_reports_arrival);
    RUN_TEST(test_the_recorded_setpoint_during_a_waveform_is_the_trajectory);
    RUN_TEST(test_a_linear_move_records_its_trajectory_not_its_destination);
    RUN_TEST(test_the_commanded_position_is_the_drive_trajectory_at_the_moment_it_is_read);
    RUN_TEST(test_a_waveform_with_an_unknown_shape_never_reaches_the_driver);
    RUN_TEST(test_waveform_zero_frequency_completes_without_motion);
    RUN_TEST(test_a_program_within_the_rules_passes_the_check);
    RUN_TEST(test_the_program_check_names_the_first_record_that_breaks_a_rule);
    RUN_TEST(test_a_program_starts_in_absolute_positioning);
    RUN_TEST(test_homing_is_refused_when_restricted_velocity_is_zero);

    return UNITY_END();
}
