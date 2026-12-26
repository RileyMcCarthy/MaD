//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <string.h>
#include <stdlib.h>
/* Not used directly any more, but dropping it changes the header chain into a
 * FlexC internal error inside libc's ioctl.c. Keep it. */
#include <math.h>
#include "HAL_lock.h"

#include "app_motion.h"
#include "app_control.h"
#include "app_notification.h"

#include "dev_servo.h"
#include "dev_nvram.h"

#include "HAL_GPIO.h"
#include "HAL_time.h"

#include "lib_staticQueue.h"
#include "lib_timer.h"
#include "lib_utility.h"

#include "IO_Debug.h"
#include "IO_positionFeedback.h"
#include "watchdog.h"
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/
#define MOTION_QUEUE_SIZE 100

/* Homing asked for with the upper limit switch already active: how far the
 * carriage is moved off the switch to release it, as a multiple of the
 * profile's homingOffset (the distance that clears the switch after a normal
 * homing), and the least it is moved when the profile sets no offset. A
 * switch still active after that travel is one that is not going to release
 * -- stuck, or its loop open -- and homing fails without redefining the
 * position. */
#define APP_MOTION_HOMING_RELEASE_OFFSETS 2
#define APP_MOTION_HOMING_RELEASE_MIN_MM 2

#define APP_MOTION_LOCK_REQ() HAL_lock_try(app_motion_data.lock)
#define APP_MOTION_LOCK_REQ_BLOCK()        \
    while (APP_MOTION_LOCK_REQ() == false) \
    {                                      \
    }
#define APP_MOTION_LOCK_REL() HAL_lock_release(app_motion_data.lock)

/* Actuator abstraction: app_motion speaks these, dev_servo answers. The servo
 * closes its loop on the encoder, so every position, target and feedrate here
 * is in encoder counts and getPosition is the encoder truth. */
#define ACTUATOR_CH DEV_SERVO_CHANNEL_MAIN
#define actuator_enable(en) dev_servo_enable(ACTUATOR_CH, (en))
#define actuator_disableAfterStop() dev_servo_disableAfterStop(ACTUATOR_CH)
#define actuator_move(target, feedrate) dev_servo_moveTo(ACTUATOR_CH, (target), (feedrate))
#define actuator_moveOpenLoop(target, feedrate) dev_servo_moveToOpenLoop(ACTUATOR_CH, (target), (feedrate))
#define actuator_stop() dev_servo_stop(ACTUATOR_CH)
#define actuator_setPosition(p) dev_servo_setPosition(ACTUATOR_CH, (p))
#define actuator_getPosition() dev_servo_getPosition(ACTUATOR_CH)
#define actuator_getTarget() dev_servo_getTarget(ACTUATOR_CH)
#define actuator_atTarget() dev_servo_atTarget(ACTUATOR_CH)
#define actuator_stageNext(target, feedrate) dev_servo_stageNext(ACTUATOR_CH, (target), (feedrate))
#define actuator_setSpeedLimit(limit) dev_servo_setSpeedLimit(ACTUATOR_CH, (limit))
#define actuator_getHandovers() dev_servo_getHandovers(ACTUATOR_CH)
#define actuator_getSetpoint() dev_servo_getSetpoint(ACTUATOR_CH)
#define actuator_getInPositionWindow() dev_servo_getInPositionWindow(ACTUATOR_CH)
#define actuator_startWaveform(wf) dev_servo_startWaveform(ACTUATOR_CH, (wf))

/* Waveform (G123): the DRIVER generates the trajectory.
 *
 * This layer used to generate it here and stream an analytic velocity to the
 * actuator each tick, with an outer position loop bolted on top to claw back
 * what the accel limiter ate on the way in. All of that existed because a
 * sinusoid started from its own centre demands v(0) = 2*pi*f*A instantly, which
 * no accel-limited machine can deliver.
 *
 * dev_servo now runs the waveform from rest where the carriage is, which is
 * one peak of it, for whole cycles back to that peak; the sign of the amplitude
 * says which way it sets off, so the centre is the start plus the amplitude.
 * There is no approach or return move: a program that wants the wave centred
 * somewhere moves the carriage onto a peak first. Every instant is inside the
 * acceleration budget, so there is no lag to correct and nothing for an anchor
 * to do. What is left here is unit conversion and a completion check. */

/**********************************************************************
 * Typedefs
 **********************************************************************/

/* All external state read by this module must be cached here by
 * app_motion_private_processInputs() so the rest of the tick operates on a
 * single consistent snapshot. Do not call external getters from helpers,
 * state-machine handlers, or processOutputs. */
typedef struct
{
    bool motionEnabled;
    bool faulted; /* app_control reports a fault */
    bool limitSpeed;
    int32_t positionSteps;
    bool atTarget;
    uint32_t handovers;  /* staged moves the servo has switched to (dev_servo_getHandovers) */
    int32_t gaugeSetpointSteps;   /* where the move ENDS                */
    int32_t gaugeCommandedSteps;  /* where the trajectory is RIGHT NOW  */
    /* The travel limits (the soft-limit switches). Position is the distance
     * between the jaws, so it DECREASES toward the upper switch, at the top of
     * the column where the jaws meet -- the end homing seeks -- and INCREASES
     * toward the lower one. */
    bool endstopUpperActive;        /* HAL_GPIO_getActive(ENDSTOP_UPPER)      */
    bool endstopLowerActive;        /* HAL_GPIO_getActive(ENDSTOP_LOWER)      */
    int32_t inPositionWindowSteps;  /* the servo's in-position window          */
} app_motion_dataInputs_t;

typedef struct
{
    int32_t setpoint;  // nm — where the move ENDS
    int32_t position;  // nm
} app_motion_outputs_t;

typedef struct
{
    app_motion_dataInputs_t inputs;
    lib_staticQueue_S queue;

    bool absoluteMode;
    /* Look-ahead (app_motion_private_stageNext): the straight move that follows
     * the running one, already handed to the servo so it can carry the
     * running move's speed straight into it. */
    bool staged;
    app_motion_move_t stagedMove;
    int32_t stagedEntries;  /* queue entries it takes up, mode changes included */
    bool stagedAbsolute;    /* the positioning mode once those entries have run */
    uint32_t handoversSeen; /* inputs.handovers when it was staged */
    lib_timer_S dwellTimer;
    lib_timer_S endstopTimer;
    int32_t stepsPerMM; /* actuator units per mm: encoder counts (servo) or drive steps (stepper) */
    /* False when the machine profile could not be read or cannot describe the
     * machine. Every distance and feedrate this module emits is scaled by
     * stepsPerMM, so an unusable profile means motion is refused, not guessed. */
    bool profileValid;
    /* Speed cap applied while app_control reports the machine RESTRICTED,
     * in actuator units per second. Zero holds the machine still. */
    int32_t restrictedFeedrate;
    /* The speed limit last handed to the actuator: DEV_SERVO_SPEED_UNLIMITED
     * for none, 0 while the machine is held still. */
    int32_t speedLimit;
    int32_t maxPosition;
    int32_t homingVelocity;
    int32_t homingOffset;
    int32_t jawOffset;
    app_motion_move_t currentMove;
    app_motion_state_E state;
    int lock;
    app_motion_home_E homeState;

    /* The last move that could not be carried out (app_motion_private_fail),
     * held until app_motion_takeFailure() reads it. Without it a refused move
     * drains like a finished one, and the test that asked for it would end as
     * "Test Complete!" with the refusal only in the debug log. */
    app_motion_failure_E failure;

    /* One notification per activation of each travel limit: a jog button held
     * against a limit is refused every time, and told once. Cleared when the
     * switch releases. */
    bool upperLimitNotified;
    bool lowerLimitNotified;

    app_motion_outputs_t output;

    app_motion_move_t queueBuffer[MOTION_QUEUE_SIZE];
} app_motion_data_t;
/**********************************************************************
 * Variable Definitions
 **********************************************************************/
static app_motion_data_t app_motion_data;
/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/

static void app_motion_private_processInputs(void);
static void app_motion_private_applySpeedLimit(void);
static void app_motion_private_processOutputs(void);
static app_motion_state_E app_motion_private_getDesiredState(void);
static void app_motion_private_fail(app_motion_failure_E failure);
static bool app_motion_private_held(void);
static bool app_motion_private_keepToTravel(int32_t from, int32_t *to);
static app_motion_failure_E app_motion_private_planLinear(const app_motion_move_t *move, bool absolute, int32_t from,
                                                         int32_t *steps, int32_t *feedrate);
static app_motion_failure_E app_motion_private_planWaveform(const app_motion_move_t *move, int32_t from,
                                                           dev_servo_waveform_S *wf, int32_t *farPeak);
static int32_t app_motion_private_homingFeedrate(void);
static app_motion_failure_E app_motion_private_planHoming(void);
static void app_motion_private_refuseOutsideTravel(const char *what, int32_t to);
static bool app_motion_private_moveManager_start(void);
static bool app_motion_private_linear_start(void);
static bool app_motion_private_waveform_start(void);
static bool app_motion_private_moveManager_run(void);
static bool app_motion_private_linearMove(const app_motion_move_t *move, bool absolute, int32_t from,
                                         int32_t *steps, int32_t *feedrate);
static void app_motion_private_stageNext(void);
static void app_motion_private_takeHandover(void);
static bool app_motion_private_waveform_run(void);
static bool app_motion_private_limitBlocks(int32_t travel);
static void app_motion_private_limitFail(bool upper);
static bool app_motion_private_stopAtLimit(bool closedLoop);

/**********************************************************************
 * Private Functions
 **********************************************************************/

/* A move that could not be carried out. The moves queued behind it go with
 * it: each was planned from where it would have left the gantry, so running
 * them from anywhere else moves the gantry somewhere nobody asked for. The
 * reason is held for app_motion_takeFailure; the caller has already told the
 * operator what was wrong with the move. */
static void app_motion_private_fail(app_motion_failure_E failure)
{
    lib_staticQueue_empty(&app_motion_data.queue);
    app_motion_data.staged = false;
    APP_MOTION_LOCK_REQ_BLOCK();
    app_motion_data.failure = failure;
    APP_MOTION_LOCK_REL();
}

/* The machine is restricted with a Restricted Velocity of 0: nothing may move
 * (app_motion_private_applySpeedLimit). */
static bool app_motion_private_held(void)
{
    return app_motion_data.speedLimit == 0;
}

/* Whether travel of `travel` counts -- only its sign matters -- heads into a
 * travel limit that is active. The upper switch guards decreasing position and
 * the lower one increasing position, so a move AWAY from an active limit is
 * never blocked: that is the way off it. */
static bool app_motion_private_limitBlocks(int32_t travel)
{
    return ((travel < 0) && app_motion_data.inputs.endstopUpperActive) ||
           ((travel > 0) && app_motion_data.inputs.endstopLowerActive);
}

/* A move heading into an active travel limit. It does not start, or the caller
 * stops it where it is: the drive stays enabled and holds, so the next move --
 * the one that backs off the limit -- can run. */
static void app_motion_private_limitFail(bool upper)
{
    if (upper)
    {
        if (app_motion_data.upperLimitNotified == false)
        {
            app_motion_data.upperLimitNotified = true;
            app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                                  "Upper travel limit reached: motion stopped. Only moves away from it are accepted.");
        }
    }
    else if (app_motion_data.lowerLimitNotified == false)
    {
        app_motion_data.lowerLimitNotified = true;
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                              "Lower travel limit reached: motion stopped. Only moves away from it are accepted.");
    }
    else
    {
        /* already told */
    }
    DEBUG_WARNING("MOTION: %s travel limit active; move dropped\n", upper ? "upper" : "lower");
    app_motion_private_fail(APP_MOTION_FAILURE_TRAVEL_LIMIT);
}

/* The running position move against the travel limits, each tick: a limit
 * that becomes active while the move still has to travel toward it stops the
 * move. True when it did.
 *
 * "Still has to travel toward it" is asked of the trajectory (target against
 * where the trajectory is now) and, in closed loop, of the carriage as well
 * (target against the encoder), and both have to agree. The carriage alone
 * would stop a move off a limit that has arrived and rests a count beyond its
 * target, with the switch still pressed. The trajectory alone would stop a
 * move of a count or two off a limit, whose trajectory starts from where the
 * last move parked the setpoint, which can be on the far side of the new
 * target from the encoder. Open loop has no encoder truth, so its trajectory
 * decides. */
static bool app_motion_private_stopAtLimit(bool closedLoop)
{
    const int32_t trajectory =
        app_motion_data.inputs.gaugeSetpointSteps - app_motion_data.inputs.gaugeCommandedSteps;
    const int32_t carriage = closedLoop
                                 ? (app_motion_data.inputs.gaugeSetpointSteps - app_motion_data.inputs.positionSteps)
                                 : trajectory;
    bool stopped = false;
    if ((trajectory < 0) && (carriage < 0) && app_motion_data.inputs.endstopUpperActive)
    {
        app_motion_private_limitFail(true);
        actuator_stop();
        stopped = true;
    }
    else if ((trajectory > 0) && (carriage > 0) && app_motion_data.inputs.endstopLowerActive)
    {
        app_motion_private_limitFail(false);
        actuator_stop();
        stopped = true;
    }
    else
    {
        /* not heading into an active limit */
    }
    return stopped;
}

static void app_motion_private_processInputs(void)
{
    app_motion_data.inputs.motionEnabled = app_control_motionEnabled();
    app_motion_data.inputs.faulted = (app_control_getFault() != APP_CONTROL_FAULT_NONE);
    app_motion_data.inputs.limitSpeed = app_control_speedLimited();
    app_motion_data.inputs.positionSteps = actuator_getPosition();
    app_motion_data.inputs.atTarget = actuator_atTarget();
    app_motion_data.inputs.handovers = actuator_getHandovers();
    /* TWO different quantities, and conflating them is why a recorded G1 used
     * to carry a flat line through the middle of its own ramp.
     *
     *  - the TARGET is where the move ENDS. It is what a UI shows as "going
     *    to", and what a host uses to tell that a command has registered and
     *    that the axis has arrived.
     *  - the COMMANDED position is where the trajectory says the machine should
     *    be RIGHT NOW. It is what a recorded sample must carry, because it is
     *    what the specimen was actually being asked for at that instant.
     *
     * For a G1 ramp the first is constant and the second sweeps; for a waveform
     * the first is the centre it will finish at and the second traces the wave. */
    app_motion_data.inputs.gaugeSetpointSteps = actuator_getTarget();
    app_motion_data.inputs.gaugeCommandedSteps = actuator_getSetpoint();
    app_motion_data.inputs.endstopUpperActive = HAL_GPIO_getActive(HAL_GPIO_ENDSTOP_UPPER);
    app_motion_data.inputs.endstopLowerActive = HAL_GPIO_getActive(HAL_GPIO_ENDSTOP_LOWER);
    if (app_motion_data.inputs.endstopUpperActive == false)
    {
        app_motion_data.upperLimitNotified = false;
    }
    if (app_motion_data.inputs.endstopLowerActive == false)
    {
        app_motion_data.lowerLimitNotified = false;
    }
    app_motion_data.inputs.inPositionWindowSteps = actuator_getInPositionWindow();
}

/* RESTRICTED is entered on an endstop, an open door, or a sample or the frame
 * past its force or length limit. While it lasts every move is capped at
 * Restricted Velocity, so the operator decides how fast the machine may be
 * moved to get out of it. The cap is the actuator's speed limit, not a lower
 * feedrate on the moves this module sends: the limit holds whatever the
 * actuator is running when the restriction arrives -- the move under way, the
 * one staged behind it, homing, a waveform -- and lifts when it clears. A move
 * sent or staged while it is set, and the move staged when it is set, keep the
 * cap to their end: a force crossing its limit can restrict the machine for a
 * single millisecond, and the next move is the one heading back into it.
 *
 * A Restricted Velocity of 0 is no motion while restricted: the actuator holds
 * whatever it is running at rest, its target kept, and no queued move starts
 * (app_motion_private_held). Everything carries on from where it was held once
 * the restriction clears; turning motion off drops the queue as ever. */
static void app_motion_private_applySpeedLimit(void)
{
    const int32_t limit =
        app_motion_data.inputs.limitSpeed ? app_motion_data.restrictedFeedrate : DEV_SERVO_SPEED_UNLIMITED;
    if (limit != app_motion_data.speedLimit)
    {
        DEBUG_INFO("RESTRICTED: speed limit %d steps/s\n", limit);
        actuator_setSpeedLimit(limit);
        app_motion_data.speedLimit = limit;
    }
}

static void app_motion_private_processOutputs(void)
{
    int32_t setpoint = 0;
    if (app_motion_data.stepsPerMM != 0)
    {
        setpoint = (int32_t)(((int64_t)app_motion_data.inputs.gaugeSetpointSteps * (int64_t)LIB_UTILITY_NM_PER_MM) / app_motion_data.stepsPerMM);
    }
    APP_MOTION_LOCK_REQ_BLOCK();
    app_motion_data.output.setpoint = setpoint;
    APP_MOTION_LOCK_REL();
}

static app_motion_state_E app_motion_private_getDesiredState(void)
{
    app_motion_state_E desiredState = app_motion_data.state;
    if (app_motion_data.inputs.motionEnabled == false)
    {
        lib_staticQueue_empty(&app_motion_data.queue);
        /* A fault -- an emergency stop, a lost drive, a stall -- takes the
         * drive's power at once. Disabled with nothing wrong, the drive brakes
         * to rest first, so the carriage stops where it was stopped instead
         * of coasting on. */
        if (app_motion_data.inputs.faulted)
        {
            actuator_stop();
            actuator_enable(false);
        }
        else
        {
            actuator_disableAfterStop();
        }
        app_motion_data.staged = false;
        desiredState = APP_MOTION_DISABLED;
    }
    else
    {
        switch (app_motion_data.state)
        {
        case APP_MOTION_DISABLED:
            actuator_enable(true);
            desiredState = APP_MOTION_WAITING;
            break;
        case APP_MOTION_WAITING:
            /* A move that is refused as it starts never runs: the planner
             * stays waiting, and the refusal has already dropped the moves
             * queued behind it. A held machine starts nothing. */
            if ((app_motion_private_held() == false) &&
                lib_staticQueue_pop(&app_motion_data.queue, &app_motion_data.currentMove) &&
                app_motion_private_moveManager_start())
            {
                desiredState = APP_MOTION_MOVING;
            }
            break;
        case APP_MOTION_MOVING:
            if (app_motion_private_moveManager_run())
            {
                desiredState = APP_MOTION_WAITING;
            }
            break;
        case APP_MOTION_COUNT:
        default:
            break;
        }
    }
    return desiredState;
}

/* Whether a move from `from` that ends at `*to` (counts) keeps to the travel,
 * 0 to Position Max. A move may end outside it only on the side it starts,
 * and no further out than it starts, so a carriage left outside -- by homing,
 * or by a smaller Position Max -- can always be brought back in. Homing itself
 * is not judged: it seeks the end stop wherever that is.
 *
 * An end is as wide as the carriage's resting band: a target within one
 * in-position window plus one micrometre past it is on it, and `*to` is moved
 * onto the end. A relative move is measured from the encoder, which rests
 * anywhere within the window of where the last move parked, and a target is
 * sent in whole micrometres, so a move back to where the carriage started can
 * land that far past the end it started on. */
static bool app_motion_private_keepToTravel(int32_t from, int32_t *to)
{
    const int32_t top = app_motion_data.maxPosition * app_motion_data.stepsPerMM;
    const int32_t oneMicron = (app_motion_data.stepsPerMM + 999) / 1000;
    const int32_t edge = app_motion_data.inputs.inPositionWindowSteps + oneMicron;
    bool within = true;
    if (*to < 0)
    {
        if (*to >= -edge)
        {
            *to = 0;
        }
        else
        {
            within = (from < 0) && (*to >= from);
        }
    }
    else if (*to > top)
    {
        if (*to <= (top + edge))
        {
            *to = top;
        }
        else
        {
            within = (from > top) && (*to <= from);
        }
    }
    else
    {
        /* Inside the travel: nothing to judge. */
    }
    return within;
}

/* Refuse a move (or waveform) that would take the carriage to `to` counts,
 * outside the travel, naming where that is. */
static void app_motion_private_refuseOutsideTravel(const char *what, int32_t to)
{
    const int32_t um = (int32_t)(((int64_t)to * 1000LL) / app_motion_data.stepsPerMM);
    const int32_t umAbs = (um < 0) ? -um : um;
    DEBUG_WARNING("%s refused: %d counts is outside the travel\n", what, to);
    app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s refused: %s%d.%03d mm is outside the travel, 0 to %d mm",
                          what, (to < 0) ? "-" : "", (int)(umAbs / 1000), (int)(umAbs % 1000),
                          (int)app_motion_data.maxPosition);
    app_motion_private_fail(APP_MOTION_FAILURE_OUTSIDE_TRAVEL);
}

/* The rules every straight move (G0, G1, G124) is judged by before it starts,
 * wherever it starts from: a speed above zero, and an end inside the travel.
 * Its target and feedrate in counts land in `*steps` and `*feedrate`; a target
 * in the resting band past an end is moved onto that end (keepToTravel). The
 * program check (app_motion_checkMove) applies the same rules to a whole
 * program before it runs. */
static app_motion_failure_E app_motion_private_planLinear(const app_motion_move_t *move, bool absolute, int32_t from,
                                                         int32_t *steps, int32_t *feedrate)
{
    app_motion_failure_E failure = APP_MOTION_FAILURE_NONE;
    if (!app_motion_private_linearMove(move, absolute, from, steps, feedrate))
    {
        failure = APP_MOTION_FAILURE_NO_SPEED;
    }
    else if (!app_motion_private_keepToTravel(from, steps))
    {
        failure = APP_MOTION_FAILURE_OUTSIDE_TRAVEL;
    }
    else
    {
        /* within the rules */
    }
    return failure;
}

/* The G123 `move`, started at rest at `from` counts, as the driver takes it,
 * and the rules it is judged by before it starts: its far peak inside the
 * travel, a shape the driver knows (a chirp only as a plain sine), and a
 * cycle the machine's envelope (Velocity Max, Acceleration Max) and the wave's
 * own speed limit can deliver. The far peak lands in `*farPeak`. The speed
 * limit of a restricted machine is not part of this: it is judged as the
 * waveform starts. Shared with the program check (app_motion_checkMove). */
static app_motion_failure_E app_motion_private_planWaveform(const app_motion_move_t *move, int32_t from,
                                                           dev_servo_waveform_S *wf, int32_t *farPeak)
{
    /* A cosine from rest where the carriage is: that point is a peak of the
     * wave and where it ends. A positive amplitude rises from it first, so the
     * centre is above it; a negative one falls first. */
    const app_motion_waveform_t *const req = &move->wave;
    memset(wf, 0, sizeof(*wf));
    /* 0.1 um units on the wire -> encoder counts. int64 intermediate: at
     * 3000 mm and 8192 steps/mm this is 2.4e11 before the divide. */
    const int32_t amplitude =
        (int32_t)(((int64_t)req->amplitudeTenthUm * app_motion_data.stepsPerMM) / 10000LL);
    wf->centreCounts = from + amplitude;
    wf->amplitudeCounts = (amplitude < 0) ? -amplitude : amplitude;
    wf->startHigh = (amplitude < 0);
    wf->freqMicroHz = req->freqMicroHz;
    wf->cycles = req->cycles;
    wf->dwellHighUs = req->dwellHighMs * 1000U;
    wf->dwellLowUs = req->dwellLowMs * 1000U;
    wf->skewPerMille = req->skewPerMille;
    wf->endFreqMicroHz = req->endFreqMicroHz;
    /* The speed the wave may not exceed, um/s -> counts/s; zero or less leaves
     * the machine's limits as its only ones. A limit too fast for a count rate
     * to hold is past the machine's Velocity Max as well, so it is no limit,
     * never a wrapped one. */
    const int32_t ceiling = move->f;
    wf->maxVelocityCounts = 0;
    if ((ceiling > 0) && (app_motion_data.stepsPerMM > 0) &&
        ((ceiling / 1000) < (INT32_MAX / app_motion_data.stepsPerMM)))
    {
        wf->maxVelocityCounts = (int32_t)(((int64_t)ceiling * app_motion_data.stepsPerMM) / 1000LL);
    }

    /* The wave runs between where the carriage is and its other peak, two
     * amplitudes away in the direction of the amplitude's sign. A wave cannot
     * be moved onto the end of the travel without changing its amplitude, so
     * a far peak in the resting band past an end runs as it is. */
    *farPeak = from + (2 * amplitude);
    int32_t keptPeak = *farPeak;
    app_motion_failure_E failure = APP_MOTION_FAILURE_NONE;
    if (!app_motion_private_keepToTravel(from, &keptPeak))
    {
        failure = APP_MOTION_FAILURE_OUTSIDE_TRAVEL;
    }
    /* An unrecognised traverse profile is REFUSED, not defaulted. The wire
     * carries a whole byte and only 0 and 1 are defined, so a newer host asking
     * this firmware for a profile it has never heard of must fail loudly:
     * mapping the unknown byte onto a sine would run a specimen through a
     * loading nobody asked for and file the result under the shape that was
     * requested. The driver owns the set of profiles that exist, so it owns the
     * conversion too, and which of them a chirp may be. */
    else if (!dev_servo_waveShapeFromWire(req->shape, &wf->shape) || !dev_servo_waveformShapeKnown(wf))
    {
        failure = APP_MOTION_FAILURE_WAVEFORM_SHAPE;
    }
    /* Refused, not approximated. The driver rejects a waveform whose peak
     * velocity or acceleration the machine cannot deliver, or whose holds
     * leave no time to move, because running a smaller one instead gives a
     * specimen that never saw the loading the report claims it did. */
    else if (!dev_servo_waveformFeasible(ACTUATOR_CH, wf))
    {
        failure = APP_MOTION_FAILURE_WAVEFORM;
    }
    else
    {
        /* within the rules */
    }
    return failure;
}

/* Homing's speed in counts/s. */
static int32_t app_motion_private_homingFeedrate(void)
{
    return app_motion_data.homingVelocity * app_motion_data.stepsPerMM;
}

/* Whether G28 can finish on this profile, judged before it starts: it needs a
 * Homing Velocity above zero, and a Restricted Velocity above zero, because
 * it ends on the upper end stop -- a restriction -- and backs off it, which a
 * Restricted Velocity of 0 holds still. Shared with the program check. */
static app_motion_failure_E app_motion_private_planHoming(void)
{
    return ((app_motion_private_homingFeedrate() > 0) && (app_motion_data.restrictedFeedrate > 0))
               ? APP_MOTION_FAILURE_NONE
               : APP_MOTION_FAILURE_NO_SPEED;
}

/* G28: find the upper limit switch and define the position there.
 *
 * The reference is the switch's EDGE -- the point where it goes active as the
 * carriage arrives -- so the seek has to start with the switch released. A
 * switch that is already active says only that the carriage is somewhere
 * inside its actuation zone, or that its loop is open (a normally-closed
 * switch reads active with a wire off, wherever the carriage is), and taking
 * the position from that puts the zero wherever the carriage happens to stand.
 * So homing first moves off an active switch, starts the seek once it
 * releases, and fails -- leaving the position alone -- if it does not release
 * or is never found.
 *
 * The seek is the one move allowed toward the upper limit while it goes
 * active: finding it is the point. The two moves away from it obey the lower
 * limit like any other. */
static bool app_motion_private_homing_run(void)
{
    bool complete = false;
    const int32_t homingFeedrate = app_motion_private_homingFeedrate();
    const int32_t seekSteps = app_motion_data.stepsPerMM * app_motion_data.maxPosition;
    switch (app_motion_data.homeState)
    {
    case APP_MOTION_HOME_START:
        if (app_motion_data.inputs.endstopUpperActive)
        {
            int32_t releaseMM = APP_MOTION_HOMING_RELEASE_OFFSETS * app_motion_data.homingOffset;
            if (releaseMM < APP_MOTION_HOMING_RELEASE_MIN_MM)
            {
                releaseMM = APP_MOTION_HOMING_RELEASE_MIN_MM;
            }
            DEBUG_INFO("Homing: upper limit already active, releasing over %d mm\n", releaseMM);
            (void)actuator_move(app_motion_data.inputs.positionSteps + (app_motion_data.stepsPerMM * releaseMM),
                                homingFeedrate);
            app_motion_data.homeState = APP_MOTION_HOME_RELEASE;
        }
        else
        {
            DEBUG_INFO("%s", "Homing Moving\n");
            (void)actuator_move(app_motion_data.inputs.positionSteps - seekSteps, homingFeedrate);
            app_motion_data.homeState = APP_MOTION_HOME_MOVING;
        }
        break;
    case APP_MOTION_HOME_RELEASE:
        if (app_motion_data.inputs.endstopLowerActive)
        {
            app_motion_private_limitFail(false);
            actuator_stop();
            complete = true;
        }
        else if (app_motion_data.inputs.endstopUpperActive == false)
        {
            DEBUG_INFO("%s", "Homing: upper limit released, seeking\n");
            (void)actuator_move(app_motion_data.inputs.positionSteps - seekSteps, homingFeedrate);
            app_motion_data.homeState = APP_MOTION_HOME_MOVING;
        }
        else if (app_motion_data.inputs.atTarget)
        {
            DEBUG_ERROR("%s", "Homing failed: the upper limit did not release\n");
            app_notification_send(APP_NOTIFICATION_TYPE_ERROR, "%s",
                                  "Homing failed: the upper limit switch stayed active. Check the switch and its wiring.");
            app_motion_private_fail(APP_MOTION_FAILURE_HOMING_FAILED);
            actuator_stop();
            complete = true;
        }
        else
        {
            /* still moving off the switch */
        }
        break;
    case APP_MOTION_HOME_MOVING:
        if (app_motion_data.inputs.endstopUpperActive)
        {
            DEBUG_INFO("%s", "Homing Endstop\n");
            lib_timer_start(&app_motion_data.endstopTimer);
            actuator_stop();
            app_motion_data.homeState = APP_MOTION_HOME_ENDSTOP;
        }
        else if (app_motion_data.inputs.atTarget)
        {
            /* The whole of Position Max was covered without the switch going
             * active. The position is left as it was: there is nothing to
             * define it from. */
            DEBUG_ERROR("%s", "Homing failed: the upper limit was not found\n");
            app_notification_send(APP_NOTIFICATION_TYPE_ERROR, "%s",
                                  "Homing failed: the upper limit switch was not found within Position Max; the origin is not set");
            app_motion_private_fail(APP_MOTION_FAILURE_HOMING_FAILED);
            actuator_stop();
            complete = true;
        }
        else
        {
            /* still seeking */
        }
        break;
    case APP_MOTION_HOME_ENDSTOP:
        if (lib_timer_expired(&app_motion_data.endstopTimer))
        {
            DEBUG_INFO("%s", "Homing Backoff\n");
            // Set both encoder and stepper positions to jaw offset to establish coordinate system.
            // Important: set encoder synchronously before starting backoff move so pulse-out
            // snapshots the correct base position.
            const int32_t jawOffsetSteps = app_motion_data.stepsPerMM * app_motion_data.jawOffset;
            const int32_t homingOffsetSteps = app_motion_data.stepsPerMM * app_motion_data.homingOffset;
            (void)IO_positionFeedback_setValue(
                IO_POSITION_FEEDBACK_CHANNEL_SERVO_FEEDBACK,
                LIB_UTILITY_MM_TO_NM(app_motion_data.jawOffset));
            actuator_setPosition(jawOffsetSteps);
            (void)actuator_move(jawOffsetSteps + homingOffsetSteps, homingFeedrate);
            app_motion_data.homeState = APP_MOTION_HOME_BACKOFF;
        }
        break;
    case APP_MOTION_HOME_BACKOFF:
        if (app_motion_data.inputs.endstopLowerActive)
        {
            app_motion_private_limitFail(false);
            actuator_stop();
            complete = true;
        }
        else if (app_motion_data.inputs.atTarget)
        {
            DEBUG_INFO("%s", "Homing complete\n");
            app_motion_data.homeState = APP_MOTION_HOME_COMPLETE;
        }
        break;
    case APP_MOTION_HOME_COMPLETE:
        complete = true;
        app_motion_data.homeState = APP_MOTION_HOME_START;
        break;
    case APP_MOTION_HOME_COUNT:
    default:
        break;
    }
    return complete;
}

/* Start the move just popped. False when it is refused: it never runs, and
 * app_motion_private_fail has already dropped the moves behind it. */
static bool app_motion_private_moveManager_start(void)
{
    bool started = true;
    switch (app_motion_data.currentMove.g)
    {
    case G0_RAPID_MOVE:
    case G1_LINEAR_MOVE:
    case G124_OPEN_LOOP_MOVE:
        started = app_motion_private_linear_start();
        break;
    case G2_CW_ARC_MOVE:
    case G3_CCW_ARC_MOVE:
    case G4_DWELL:
        DEBUG_INFO("G4 command pausing for %u ms", app_motion_data.currentMove.p);
        lib_timer_init(&app_motion_data.dwellTimer, app_motion_data.currentMove.p);
        lib_timer_start(&app_motion_data.dwellTimer);
        app_motion_data.staged = false;
        break;
    case G28_HOME:
        /* Refused before it starts rather than left to wait for ever: every
         * homing move after it runs at the same speed, so the driver accepts
         * them all. */
        if (app_motion_private_planHoming() != APP_MOTION_FAILURE_NONE)
        {
            app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                                  (app_motion_private_homingFeedrate() <= 0)
                                      ? "Homing refused: Homing Velocity must be above 0"
                                      : "Homing refused: Restricted Velocity is 0, so the machine cannot back off the end stop it homes to");
            app_motion_private_fail(APP_MOTION_FAILURE_NO_SPEED);
            started = false;
        }
        else
        {
            DEBUG_INFO("%s", "Homing\n");
            app_motion_data.homeState = APP_MOTION_HOME_START;
            app_motion_data.staged = false;
        }
        break;
    case G90_ABSOLUTE:
        app_motion_data.absoluteMode = true;
        break;
    case G91_INCREMENTAL:
        app_motion_data.absoluteMode = false;
        break;
    case G122_STOP:
        /* Test lifecycle owns G122. app_testManagement intercepts it before
         * pushing to motion; this case is defensive and treats it as a no-op. */
        break;
    case G123_WAVEFORM:
        started = app_motion_private_waveform_start();
        break;
    default:
        break;
    }
    return started;
}

/* G0 / G1 / G124: a straight move, closed or open loop. */
static bool app_motion_private_linear_start(void)
{
    const bool openLoop = (app_motion_data.currentMove.g == G124_OPEN_LOOP_MOVE);
    /* Relative to where the machine IS -- except open loop, which has no
     * encoder truth: its moves chain from where the last one was COMMANDED, so
     * a G124 out and a G124 back send equal pulse counts however far the
     * encoder disagreed. */
    const int32_t from = openLoop ? app_motion_data.inputs.gaugeCommandedSteps
                                  : app_motion_data.inputs.positionSteps;
    int32_t steps = 0;
    int32_t feedrate = 0;
    bool started = false;
    const app_motion_failure_E failure =
        app_motion_private_planLinear(&app_motion_data.currentMove, app_motion_data.absoluteMode, from, &steps,
                                      &feedrate);
    if (failure == APP_MOTION_FAILURE_NO_SPEED)
    {
        /* A move with no speed has nowhere to go in any time: refused, so the
         * program does not wait on an arrival that cannot come. */
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", "Move refused: its speed is 0");
        app_motion_private_fail(APP_MOTION_FAILURE_NO_SPEED);
    }
    else if (failure == APP_MOTION_FAILURE_OUTSIDE_TRAVEL)
    {
        /* Refused rather than stopped at the limit: a move cut short leaves a
         * program, or a jog, somewhere other than where it was written to go. */
        app_motion_private_refuseOutsideTravel("Move", steps);
    }
    else if (app_motion_private_limitBlocks(steps - from))
    {
        /* Deeper into a limit that is already active: not sent to the drive at
         * all. A move the other way is the way off it. */
        app_motion_private_limitFail(steps < from);
    }
    else
    {
        /* Accepted: linearMove gives every move it passes a feedrate of at
         * least one count a second, and the driver refuses only a lower one. */
        if (openLoop)
        {
            (void)actuator_moveOpenLoop(steps, feedrate);
        }
        else
        {
            (void)actuator_move(steps, feedrate);
        }
        started = true;
    }
    return started;
}

/* G123: hand the waveform to the driver. */
static bool app_motion_private_waveform_start(void)
{
    const app_motion_waveform_t *const req = &app_motion_data.currentMove.wave;
    dev_servo_waveform_S wf;
    int32_t farPeak = 0;
    const app_motion_failure_E failure = app_motion_private_planWaveform(
        &app_motion_data.currentMove, app_motion_data.inputs.positionSteps, &wf, &farPeak);
    bool started = false;
    if (failure == APP_MOTION_FAILURE_OUTSIDE_TRAVEL)
    {
        app_motion_private_refuseOutsideTravel("Waveform", farPeak);
    }
    else if (failure == APP_MOTION_FAILURE_WAVEFORM_SHAPE)
    {
        DEBUG_ERROR("G123 REFUSED: unknown shape=%u (chirp to %u uHz)\n", (unsigned)req->shape,
                    (unsigned)req->endFreqMicroHz);
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                              "Waveform refused: this firmware does not know its shape");
        app_motion_private_fail(APP_MOTION_FAILURE_WAVEFORM_SHAPE);
    }
    else if (failure == APP_MOTION_FAILURE_WAVEFORM)
    {
        DEBUG_ERROR("G123 REFUSED: amp=%d steps freq=%u uHz dwell=%u/%u ms skew=%u limit=%d steps/s\n",
                    wf.amplitudeCounts, wf.freqMicroHz, req->dwellHighMs,
                    req->dwellLowMs, (unsigned)req->skewPerMille, wf.maxVelocityCounts);
        /* Under a sample's Max velocity, that is the likelier reason. */
        const char *reason = "Waveform refused: too fast for the machine's speed or acceleration";
        if (wf.maxVelocityCounts > 0)
        {
            reason = "Waveform refused: too fast for the sample's Max velocity, or for the machine's speed or acceleration";
        }
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s", reason);
        app_motion_private_fail(APP_MOTION_FAILURE_WAVEFORM);
    }
    else if (app_motion_data.inputs.endstopUpperActive || app_motion_data.inputs.endstopLowerActive)
    {
        /* A wave travels both ways from where it starts and comes back to it
         * every cycle, so one that starts on a travel limit returns to that
         * limit for as long as it runs. It is not started. */
        app_motion_private_limitFail(app_motion_data.inputs.endstopUpperActive);
    }
    else if (!actuator_startWaveform(&wf))
    {
        /* The machine can run it, so the driver refused it for the speed
         * limit of the restricted machine. */
        DEBUG_ERROR("G123 REFUSED under the speed limit of %d steps/s\n", app_motion_data.speedLimit);
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                              "Waveform refused: too fast for Restricted Velocity");
        app_motion_private_fail(APP_MOTION_FAILURE_WAVEFORM);
    }
    else
    {
        /* The CENTRE is the number that explains a waveform that runs into an
         * endstop: the wave swings +/-amplitude about wherever the carriage
         * happened to be when this move started. */
        DEBUG_INFO("G123: centre=%d amp=%d steps freq=%u uHz cycles=%u shape=%u "
                   "dwell=%u/%u ms skew=%u\n",
                   wf.centreCounts, wf.amplitudeCounts, wf.freqMicroHz, wf.cycles,
                   (unsigned)req->shape, req->dwellHighMs, req->dwellLowMs,
                   (unsigned)req->skewPerMille);
        started = true;
    }
    return started;
}

/* A waveform is complete when the DRIVER says so.
 *
 * There is nothing to step here. dev_servo owns the phase, counts the cycles,
 * and brings the wave to rest on the peak it started from, so this layer
 * neither knows nor needs to know how far through the run it is. */
static bool app_motion_private_waveform_run(void)
{
    if (app_motion_data.inputs.endstopUpperActive || app_motion_data.inputs.endstopLowerActive)
    {
        /* A limit can only have gone active because the wave carried the
         * carriage onto it, and the next cycle would carry it there again. */
        app_motion_private_limitFail(app_motion_data.inputs.endstopUpperActive);
        actuator_stop();
        return true;
    }
    return app_motion_data.inputs.atTarget;
}

/* Target (counts) and feedrate (counts/s) of a straight move, in `absolute`
 * or relative positioning; relative moves are measured from `from`. False for
 * a move with no speed, which must not be sent to the drive. */
static bool app_motion_private_linearMove(const app_motion_move_t *move, bool absolute, int32_t from,
                                         int32_t *steps, int32_t *feedrate)
{
    /* move.x on SD is machine µm (host converts sample G-code at upload). */
    *steps = (int32_t)(((int64_t)move->x * app_motion_data.stepsPerMM) / 1000LL);
    *feedrate = (int32_t)(((int64_t)move->f * app_motion_data.stepsPerMM) / 1000LL);
    /* A speed slower than one encoder count a second converts to under one
     * count a second: it runs at one, the slowest the servo is asked for, so a
     * crawl stays a crawl on a coarse encoder. */
    if (*feedrate < 1)
    {
        *feedrate = 1;
    }
    if (absolute == false)
    {
        *steps += from;
    }
    return move->f > 0;
}

/* Look-ahead: when the next move to run (past any G90/G91, which take no time)
 * is another straight move, hand it to the servo now. The servo then switches
 * to it the moment the running move's trajectory arrives, carrying its speed
 * through when both go the same way, instead of stopping at every junction of
 * a program. A relative move continues from where the running one was SENT,
 * which is exactly where its trajectory ends. The queue is CONTROL-cog-only,
 * as in app_motion_isIdle, so it is read here without the lock. */
static void app_motion_private_stageNext(void)
{
    bool absolute = app_motion_data.absoluteMode;
    app_motion_move_t next;
    for (int32_t i = 0; lib_staticQueue_peek(&app_motion_data.queue, i, &next); i++)
    {
        if ((next.g == G90_ABSOLUTE) || (next.g == G91_INCREMENTAL))
        {
            absolute = (next.g == G90_ABSOLUTE);
            continue;
        }
        int32_t steps = 0;
        int32_t feedrate = 0;
        /* A move that would be refused -- outside the travel, or heading into
         * an active travel limit -- is not staged: it is refused when it
         * becomes the running one, after this one has settled. */
        if (((next.g == G0_RAPID_MOVE) || (next.g == G1_LINEAR_MOVE)) &&
            (app_motion_private_planLinear(&next, absolute, app_motion_data.inputs.gaugeSetpointSteps, &steps,
                                           &feedrate) == APP_MOTION_FAILURE_NONE) &&
            (app_motion_private_limitBlocks(steps - app_motion_data.inputs.gaugeSetpointSteps) == false) &&
            actuator_stageNext(steps, feedrate))
        {
            app_motion_data.staged = true;
            app_motion_data.stagedMove = next;
            app_motion_data.stagedEntries = i + 1;
            app_motion_data.stagedAbsolute = absolute;
            app_motion_data.handoversSeen = app_motion_data.inputs.handovers;
        }
        break;
    }
}

/* The servo has switched to the staged move: it is now the running one. */
static void app_motion_private_takeHandover(void)
{
    for (int32_t i = 0; i < app_motion_data.stagedEntries; i++)
    {
        (void)lib_staticQueue_pop(&app_motion_data.queue, NULL);
    }
    app_motion_data.absoluteMode = app_motion_data.stagedAbsolute;
    app_motion_data.currentMove = app_motion_data.stagedMove;
    app_motion_data.staged = false;
}

static bool app_motion_private_moveManager_run(void)
{
    bool moveComplete = false;
    switch (app_motion_data.currentMove.g)
    {
    case G0_RAPID_MOVE:
    case G1_LINEAR_MOVE:
        if (app_motion_private_stopAtLimit(true))
        {
            moveComplete = true;
        }
        else if (app_motion_data.staged)
        {
            if (app_motion_data.inputs.handovers != app_motion_data.handoversSeen)
            {
                app_motion_private_takeHandover();
                app_motion_private_stageNext();
            }
        }
        else if (app_motion_data.inputs.atTarget)
        {
            /* The last straight move before anything else (a dwell, homing, a
             * waveform, the end of a program or a jog) waits to be in
             * position. One that does not get there within the settling time
             * faults the servo, which disables motion and empties the queue. */
            moveComplete = true;
        }
        else
        {
            app_motion_private_stageNext();
        }
        break;
    case G124_OPEN_LOOP_MOVE:
        moveComplete = app_motion_private_stopAtLimit(false) || app_motion_data.inputs.atTarget;
        break;
    case G2_CW_ARC_MOVE:
    case G3_CCW_ARC_MOVE:
    case G4_DWELL:
        moveComplete = lib_timer_expired(&app_motion_data.dwellTimer);
        break;
    case G28_HOME:
        moveComplete = app_motion_private_homing_run();
        break;
    case G90_ABSOLUTE:
    case G91_INCREMENTAL:
    case G122_STOP:
        moveComplete = true;
        break;
    case G123_WAVEFORM:
        moveComplete = app_motion_private_waveform_run();
        break;
    default:
        break;
    }
    return moveComplete;
}

/**********************************************************************
 * Function Definitions
 **********************************************************************/

void app_motion_init(int lock)
{
    app_motion_data.lock = lock;
    app_motion_data.absoluteMode = true; // Default absolute cordinates
    app_motion_data.staged = false;
    app_motion_data.speedLimit = DEV_SERVO_SPEED_UNLIMITED;
    MachineProfile machineProfile;
    memset(&machineProfile, 0, sizeof(machineProfile));
    const bool profileRead =
        dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &machineProfile, sizeof(MachineProfile));
    /* stepsPerMM converts every distance and every feedrate this module emits,
     * so a zero makes each of them zero: `steps = um * 0 / 1000` sends every
     * move, absolute or relative, to encoder count 0 from wherever the
     * carriage is, and it takes only an unprovisioned or short profile.bin to
     * reach. The same value divides twice in the G0/G1 debug logging, so the
     * debug build traps on it first.
     *
     * A profile that cannot describe the machine is not repaired with a
     * default: a guessed steps/mm would run every test at the wrong scale and
     * report it as correct. Motion is refused until a real one is written.
     *
     * The servo's unit is the ENCODER count -- positions, targets and feedrates
     * are all closed on the encoder -- so the encoder's scale converts them.
     * The servo's own scale is still required: dev_servo pulses the drive by
     * the ratio of the two, and without it would be guessing how far a step
     * goes. */
    const int32_t actuatorStepsPerMM = machineProfile.encoderStepsPerMM;
    const bool scalesValid = (machineProfile.encoderStepsPerMM > 0) && (machineProfile.servoStepsPerMM > 0);
    app_motion_data.profileValid = profileRead && scalesValid;
    if (!app_motion_data.profileValid)
    {
        DEBUG_ERROR("MOTION: unusable machine profile (read=%d encoderStepsPerMM=%d servoStepsPerMM=%d); refusing motion\n",
                    (int)profileRead, (int)machineProfile.encoderStepsPerMM, (int)machineProfile.servoStepsPerMM);
        app_notification_send(APP_NOTIFICATION_TYPE_ERROR, "%s",
                              "Machine profile is missing or invalid; motion is refused until it is set");
    }
    app_motion_data.stepsPerMM = actuatorStepsPerMM;
    app_motion_data.maxPosition = machineProfile.maxPosition;
    app_motion_data.homingVelocity = machineProfile.homingVelocity;
    app_motion_data.homingOffset = machineProfile.homingOffset;
    app_motion_data.jawOffset = machineProfile.jawOffset;
    /* In the drive's own units, as the actuator's speed limit takes it. Zero
     * holds the machine still while it is restricted. */
    app_motion_data.restrictedFeedrate =
        (int32_t)(((int64_t)machineProfile.restrictedVelocity * actuatorStepsPerMM));
    /* The move queue needs no locking: it is touched ONLY by the CONTROL cog
     * (app_testManagement pushes — test feed + staged manual moves — and
     * app_motion pops/clears, all from the same run loop). Manual moves from
     * the COMMUNICATION cog go through app_testManagement's request slots, not
     * this queue. Single-cog access ⇒ within the queue's SPSC contract. */
    (void)lib_staticQueue_init(&app_motion_data.queue, app_motion_data.queueBuffer, MOTION_QUEUE_SIZE, sizeof(app_motion_move_t));
    lib_timer_init(&app_motion_data.endstopTimer, 1000);
}

void app_motion_run(void)
{
    app_motion_private_processInputs();
    app_motion_private_applySpeedLimit();
    app_motion_data.state = app_motion_private_getDesiredState();
    app_motion_private_processOutputs();
}

bool app_motion_addMove(const app_motion_move_t *move)
{
    if (!app_motion_data.profileValid)
    {
        /* Refused at the door rather than at the conversion: a move that never
         * enters the queue cannot be started, and the caller gets a false it
         * can report instead of a test that runs at an unknown scale. */
        return false;
    }
    return lib_staticQueue_push(&app_motion_data.queue, (void *)move);
}

bool app_motion_isProfileUsable(void)
{
    return app_motion_data.profileValid;
}

void app_motion_abortAndClear(void)
{
    actuator_stop();
    app_motion_data.staged = false;
    lib_staticQueue_empty(&app_motion_data.queue);
    if (app_motion_data.state == APP_MOTION_MOVING)
    {
        app_motion_data.state = APP_MOTION_WAITING;
    }
}

bool app_motion_isIdle(void)
{
    APP_MOTION_LOCK_REQ_BLOCK();
    const app_motion_state_E state = app_motion_data.state;
    APP_MOTION_LOCK_REL();
    /* Unlocked isempty is safe: the queue is CONTROL-cog-only and this is
     * called from app_testManagement's run loop on that same cog. */
    return (state == APP_MOTION_WAITING) &&
           lib_staticQueue_isempty(&app_motion_data.queue);
}

void app_motion_beginProgram(app_motion_programPoint_S *point)
{
    app_motion_data.absoluteMode = true;
    point->position = app_motion_data.inputs.positionSteps;
    point->absolute = true;
}

app_motion_failure_E app_motion_checkMove(app_motion_programPoint_S *point, const app_motion_move_t *move)
{
    app_motion_failure_E failure = APP_MOTION_FAILURE_NONE;
    switch (move->g)
    {
    case G0_RAPID_MOVE:
    case G1_LINEAR_MOVE:
    case G124_OPEN_LOOP_MOVE:
    {
        int32_t steps = 0;
        int32_t feedrate = 0;
        failure = app_motion_private_planLinear(move, point->absolute, point->position, &steps, &feedrate);
        point->position = steps;
        break;
    }
    case G28_HOME:
        failure = app_motion_private_planHoming();
        /* Homing ends backed off the switch, at Jaw Offset plus Homing
         * Offset. */
        point->position = app_motion_data.stepsPerMM * (app_motion_data.jawOffset + app_motion_data.homingOffset);
        break;
    case G90_ABSOLUTE:
        point->absolute = true;
        break;
    case G91_INCREMENTAL:
        point->absolute = false;
        break;
    case G123_WAVEFORM:
    {
        /* Whole cycles end at rest where the wave started. */
        dev_servo_waveform_S wf;
        int32_t farPeak = 0;
        failure = app_motion_private_planWaveform(move, point->position, &wf, &farPeak);
        break;
    }
    default:
        /* A dwell (and G2/G3, run as one) or the end of the program: no
         * travel. */
        break;
    }
    return failure;
}

app_motion_failure_E app_motion_takeFailure(void)
{
    APP_MOTION_LOCK_REQ_BLOCK();
    const app_motion_failure_E failure = app_motion_data.failure;
    app_motion_data.failure = APP_MOTION_FAILURE_NONE;
    APP_MOTION_LOCK_REL();
    return failure;
}

/* Read from the drive when asked, not from this module's last run: the
 * recorder samples on its own cog every millisecond, and this module's cog can
 * go several milliseconds between runs at a move handover. stepsPerMM is set
 * once at init. */
int32_t app_motion_getCommandedPosition(void)
{
    int32_t commanded = 0;
    if (app_motion_data.stepsPerMM != 0)
    {
        commanded = (int32_t)(((int64_t)actuator_getSetpoint() * (int64_t)LIB_UTILITY_NM_PER_MM) / app_motion_data.stepsPerMM);
    }
    return commanded;
}

int32_t app_motion_getSetpoint(void)
{
    APP_MOTION_LOCK_REQ_BLOCK();
    int32_t setpoint = app_motion_data.output.setpoint;
    APP_MOTION_LOCK_REL();
    return setpoint;
}

int32_t app_motion_getPosition(void)
{
    int32_t position = 0;
    APP_MOTION_LOCK_REQ_BLOCK();
    if (app_motion_data.stepsPerMM != 0)
    {
        position = (int32_t)(((int64_t)app_motion_data.inputs.positionSteps * 1000LL) / app_motion_data.stepsPerMM);
    }
    APP_MOTION_LOCK_REL();
    return position;
}
