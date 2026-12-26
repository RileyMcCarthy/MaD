#ifndef APP_MOTION_H
#define APP_MOTION_H
//
// Created by Riley McCarthy on 25/04/24.
// @brief Pure motion executor: pops moves from a queue and drives the stepper.
//        Knows nothing about manual vs test sources or the SD card.
//        See app_testManagement for the test session lifecycle.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdbool.h>
#include <stdint.h>
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/

/**********************************************************************
 * Typedefs
 **********************************************************************/
typedef enum
{
    APP_MOTION_DISABLED,
    APP_MOTION_WAITING,
    APP_MOTION_MOVING,
    APP_MOTION_COUNT,
} app_motion_state_E;

typedef enum
{
    G0_RAPID_MOVE = 0,
    G1_LINEAR_MOVE = 1,
    G2_CW_ARC_MOVE = 2,
    G3_CCW_ARC_MOVE = 3,
    G4_DWELL = 4,
    G28_HOME = 28,
    G90_ABSOLUTE = 90,
    G91_INCREMENTAL = 91,
    G122_STOP = 122,
    G123_WAVEFORM = 123,
    /* G124 X F: a linear move with the servo FEEDBACK OFF. The trajectory is
     * the same trapezoid as G1, fed straight to the drive; the encoder is only
     * watched, so the drive gets exactly X times servo steps/mm pulses. Meant
     * to be used relative (G91) to measure the drive/encoder pair: a G124 that follows
     * another moves from where the previous one COMMANDED, not from where the
     * encoder says it went. */
    G124_OPEN_LOOP_MOVE = 124,
} app_motion_gcode_E;

/* Why a move came to an end without doing what it asked. app_motion tells the
 * operator as it happens; this is for whoever queued the move. */
typedef enum
{
    APP_MOTION_FAILURE_NONE = 0,
    APP_MOTION_FAILURE_NO_SPEED,  /* a straight move with a speed of zero, or homing with a Homing or Restricted Velocity of zero */
    APP_MOTION_FAILURE_OUTSIDE_TRAVEL, /* a move or waveform that would leave 0 to Position Max */
    APP_MOTION_FAILURE_WAVEFORM,  /* a G123 too fast for the machine, the sample or Restricted Velocity */
    /* A move, or a waveform, heading into an active travel limit
     * (ENDSTOP_UPPER guards decreasing position, ENDSTOP_LOWER increasing
     * position): refused before it started, or stopped once the limit became
     * active. */
    APP_MOTION_FAILURE_TRAVEL_LIMIT,
    /* G28 could not establish the position reference: the upper limit switch
     * did not release, or was not found within Position Max. The position was
     * left as it was. */
    APP_MOTION_FAILURE_HOMING_FAILED,
    APP_MOTION_FAILURE_WAVEFORM_SHAPE, /* a G123 of a shape this firmware does not know: an unknown traverse, or a chirp that is not a plain sine */
    APP_MOTION_FAILURE_COUNT,
} app_motion_failure_E;

typedef enum
{
    APP_MOTION_HOME_START,
    /* The upper travel limit was already active when homing was asked for:
     * the carriage is first moved off it, and the seek starts once the switch
     * has released (see app_motion_private_homing_run). */
    APP_MOTION_HOME_RELEASE,
    APP_MOTION_HOME_MOVING,
    APP_MOTION_HOME_ENDSTOP,
    APP_MOTION_HOME_BACKOFF,
    APP_MOTION_HOME_COMPLETE,
    APP_MOTION_HOME_COUNT,
} app_motion_home_E;

/* A G123 waveform, in the units it arrives in. One cycle is four segments in
 * phase order: hold at +A, traverse down, hold at -A, traverse up.
 *
 * Packed, like the record it sits in: these go to the SD card as raw bytes. */
typedef struct __attribute__((packed))
{
    int32_t amplitudeTenthUm; /* peak excursion from the centre, 0.1 um units  */
    uint32_t freqMicroHz;     /* WHOLE-cycle frequency, holds included         */
    uint32_t cycles;
    uint32_t dwellHighMs;     /* hold at the upper peak                        */
    uint32_t dwellLowMs;      /* hold at the lower peak                        */
    uint16_t skewPerMille;    /* share of the traversing time spent descending */
    uint32_t endFreqMicroHz;  /* chirp: frequency it sweeps to; 0 = no sweep    */
    uint8_t shape;            /* traverse profile: 0 sine, 1 triangle          */
} app_motion_waveform_t;

typedef struct __attribute__((packed))
{
    uint8_t g;  // Gcode command
    int32_t x;  // Position in um
    /* Feedrate in um/s. A straight move runs at it. A G123 waveform has no
     * single speed, so for one it is the speed the wave may not exceed
     * anywhere in its cycle (0: only the machine's Velocity Max). */
    int32_t f;
    uint32_t p; // ms to pause motion
    /* G123 only. A waveform does not fit a general move's position / feedrate /
     * pause slots, and smuggling it through them is how the shape bit came to
     * live in the top byte of the feedrate -- where it was then ignored
     * entirely, so every triangle ever run was a sine. It gets its own fields. */
    app_motion_waveform_t wave;
} app_motion_move_t;

/* Where a program has left the carriage, record by record, for the program
 * check (app_motion_checkMove). */
typedef struct
{
    int32_t position; /* counts: where the moves so far end */
    bool absolute;    /* the positioning mode (G90/G91) they leave. LAST: see dev_servo_waveform_S */
} app_motion_programPoint_S;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
void app_motion_init(int lock);
void app_motion_run(void);

// Push a move onto the queue. Returns false if the queue is full, or if the
// machine profile is unusable.
bool app_motion_addMove(const app_motion_move_t *move);

// Whether the machine profile read at boot can describe the machine (both
// steps/mm above zero). While it cannot, every move is refused. Fixed at
// app_motion_init, before the cogs start, so any cog may read it.
bool app_motion_isProfileUsable(void);

// Stop the in-flight move (if any) and empty the queue. Used by
// app_testManagement on test end.
void app_motion_abortAndClear(void);

// True when there is no queued or in-flight move (state WAITING + empty queue).
// Used by app_testManagement to drain the motion before completing a test.
bool app_motion_isIdle(void);

// The last move that could not be carried out since the last call, or
// APP_MOTION_FAILURE_NONE; reading it clears it. A move that fails takes the
// moves queued behind it with it. Used by app_testManagement so a test whose
// program could not run ends with a warning instead of "Test Complete!".
app_motion_failure_E app_motion_takeFailure(void);

// A test program starts here: positioning returns to absolute (G90), so a
// jog's G91 never carries into it, and `point` is set to where the carriage
// is now in that mode. Call with motion idle (nothing queued or moving), on
// the CONTROL cog.
void app_motion_beginProgram(app_motion_programPoint_S *point);

// Judge one program record, from `point`, by the rules it is held to when it
// runs, without moving anything: a straight move needs a speed above zero,
// homing a Homing Velocity and a Restricted Velocity above zero (it backs off
// the end stop it homes to, a restriction), a move or waveform must keep to the travel (0 to Position Max),
// and a waveform must be of a known shape (a chirp only a plain sine) and within the machine's Velocity
// Max and Acceleration Max and its own speed limit (move.f). `point` moves on
// to where the record leaves the carriage. Returns the rule it breaks, or
// APP_MOTION_FAILURE_NONE. What only the moment can tell -- an active travel
// limit, a restriction, a homing switch that does not release -- is judged as
// the record runs. On the CONTROL cog.
app_motion_failure_E app_motion_checkMove(app_motion_programPoint_S *point, const app_motion_move_t *move);

// Getters
int32_t app_motion_getSetpoint(void);
/* Where the trajectory says the machine should be RIGHT NOW, in nanometres --
 * as opposed to getSetpoint(), which is where the move ENDS. A recorded sample
 * carries this one: it is what the specimen was being asked for at that
 * instant, and comparing it against the measured position is the only way a
 * tracking error is visible in the data at all. */
int32_t app_motion_getCommandedPosition(void);
int32_t app_motion_getPosition(void);

/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* APP_MOTION_H */
