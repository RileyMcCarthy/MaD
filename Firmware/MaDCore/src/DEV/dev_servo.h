#ifndef DEV_SERVO_H
#define DEV_SERVO_H
//
// Created by Riley McCarthy on 24/06/26.
// @brief Closed-loop position/velocity control of the stepper using the encoder
//        as the single source of truth for position.
// @details Two stages run each tick: a TRAJECTORY GENERATOR shapes a smooth
//          (setpointPos, setpointVel) profile toward the target honouring the
//          commanded feedrate + accel limits (trapezoidal); a FEEDBACK loop then
//          drives the step pin in VELOCITY mode (a commanded pulse frequency) at
//          cmd = setpointVel (feedforward) + Kp*err + Ki*∫err, with err measured
//          against the ENCODER. So the encoder — not a count of emitted pulses —
//          defines where the carriage is, the commanded feedrate is realised
//          (not a slew-to-max), and slip under load is corrected. Run
//          dev_servo_run() at a fixed rate from a dedicated cog.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdint.h>
#include <stdbool.h>
#include "HAL_pulseOut.h"
#include "HAL_GPIO.h"
#include "HAL_encoder.h"
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/
/* dev_servo_setSpeedLimit: no ceiling on the trajectory's speed. */
#define DEV_SERVO_SPEED_UNLIMITED (-1)

/**********************************************************************
 * Typedefs
 **********************************************************************/
typedef enum
{
    DEV_SERVO_CHANNEL_MAIN,
    DEV_SERVO_CHANNEL_COUNT,
} dev_servo_channel_E;

typedef enum
{
    DEV_SERVO_MODE_IDLE,      /* no command: hold where the drive was enabled */
    DEV_SERVO_MODE_POSITION,  /* closed-loop to a position target (encoder counts) */
    DEV_SERVO_MODE_VELOCITY,  /* hold a commanded rate — jog and homing ONLY */
    DEV_SERVO_MODE_OSCILLATE, /* track a periodic trajectory about a centre */
} dev_servo_mode_E;

/* The mode names which GENERATOR fills the setpoint, not a different control
 * law: stage 2 is always `cmdVel = setpointVel + Kp*err`, i.e. position held by
 * modulating velocity. That distinction is the whole reason this enum exists.
 *
 * VELOCITY integrates a rate into its own position reference, so it has NO
 * absolute position intent and drifts from any the caller had. That is correct
 * for a jog or a homing seek, where there is no intended position, and wrong
 * for anything analytic — a waveform driven through it loses the ramp-in
 * deficit permanently (Vpeak^2/2a), which is why OSCILLATE exists rather than
 * the APP layer bolting a second position loop on top. */

/* The TRAVERSE profile -- how the carriage gets from one peak to the other --
 * and nothing else. Dwell and skew are separate, orthogonal parameters that
 * apply to every shape, which is what stops this enum having to grow a variant
 * for every combination ("triangle with a hold", "skewed sine", ...).
 *
 * A traverse is a normalised curve s(u), u and s both in [0,1], with ZERO SLOPE
 * AT BOTH ENDS. That end condition is not decoration: it is what lets a cycle
 * be joined, left, or interrupted by a dwell at either peak without a velocity
 * step the machine cannot deliver. */
typedef enum
{
    DEV_SERVO_WAVE_SINE = 0,     /* s(u) = (1 - cos(pi*u))/2 -- smooth, zero jerk at the ends */
    DEV_SERVO_WAVE_TRIANGLE = 1, /* constant rate with ramps: a trapezoidal rate profile */
    /* 2..255 reserved. The wire carries a whole byte so adding one never
     * shifts a bit offset. */
} dev_servo_wave_E;

/* Convert a wire shape byte into a traverse profile this driver implements.
 *
 * Returns false for any byte outside the set above, leaving *shape untouched.
 * The conversion lives here, next to the enum, so the driver stays the single
 * place that decides which profiles exist: a caller that maps an unrecognised
 * byte onto a default of its own turns "this firmware cannot run your test"
 * into a plausible record of a test that was never performed. */
bool dev_servo_waveShapeFromWire(uint8_t wire, dev_servo_wave_E *shape);

/* One oscillation, described completely.
 *
 * A struct rather than eight positional arguments because the call site is
 * where these get transposed, and `startWaveform(ch, 0, 10000, 1000000, 2, 0,
 * 0, 500, SINE)` is unreadable in exactly the way that hides a swapped dwell.
 *
 * THE CYCLE, in phase order from 0:
 *
 *     [ hold at +A ] [ traverse down ] [ hold at -A ] [ traverse up ]
 *        dwellHighUs                      dwellLowUs
 *
 * The wave starts at rest at a peak -- the start of the rising traverse, or of
 * the falling one when `startHigh` -- and ends there after whole cycles, so it
 * never asks the carriage for a jump in speed at either end.
 *
 * `freqMicroHz` is the frequency of the WHOLE cycle including both holds, so
 * one cycle always takes 1/f whatever the dwells are; the holds take time from
 * the traverses, not from the period. */
typedef struct
{
    int32_t centreCounts;    /* the mean the wave swings about                       */
    int32_t amplitudeCounts; /* peak excursion from the centre (not peak-to-peak)     */
    uint32_t freqMicroHz;    /* whole-cycle frequency, microhertz                     */
    uint32_t cycles;         /* whole cycles to run                                   */
    uint32_t dwellHighUs;    /* hold at +A, microseconds (0 = none)                   */
    uint32_t dwellLowUs;     /* hold at -A, microseconds (0 = none)                   */
    uint16_t skewPerMille;   /* of the traversing time, the share spent going DOWN;
                              * 500 is symmetric, 800 is slow-load/fast-unload        */
    dev_servo_wave_E shape;  /* traverse profile                                      */
    /* A CHIRP: the frequency sweeps linearly from freqMicroHz to this across
     * the wave, phase-continuous, `cycles` whole cycles still ending it at rest
     * where it started. 0 = no sweep. A plain sine traverse only. */
    uint32_t endFreqMicroHz;
    /* The fastest this wave may move, counts/s, when the request has a limit
     * of its own below the channel's maxVelocity (a test sample's Max
     * velocity). 0 leaves maxVelocity as the only limit. */
    int32_t maxVelocityCounts;
    /* Where the wave starts and ends, at rest: the lower peak (false), so it
     * rises first, or the upper one (true), so it falls first. LAST: flexcc
     * misreads a field that follows a bool in a const-initialised struct. */
    bool startHigh;
} dev_servo_waveform_S;

/* The symmetric, dwell-free case -- a plain sinusoid or triangle. */
#define DEV_SERVO_SKEW_SYMMETRIC 500U

/* Whether the request is a wave this driver can lay out at all, whatever its
 * speed: a traverse profile it implements, and a chirp only as a plain sine
 * (no holds, no skew, no triangle), because holds and skew are laid out as
 * shares of a period, which a sweeping frequency would stretch unevenly. A
 * request that fails this is of a shape the driver does not know, not one too
 * fast for the machine, and is refused as such. */
bool dev_servo_waveformShapeKnown(const dev_servo_waveform_S *waveform);

/* Per-channel wiring + tuning. All control quantities are in ENCODER COUNTS
 * (counts, counts/s, counts/s^2) so the encoder is the one unit of truth; the
 * APP layer converts mm <-> counts. Gains are fixed-point fractions:
 *   cmd = setpointVel + (kpNum/kpDen)*err + (kiNum/kiDen)*∫err  (counts/s). */
typedef struct
{
    HAL_pulseOut_channel_E pulseChannel;
    HAL_GPIO_channel_E gpioDirection;
    /* The drive's enable input. Driven by the control loop (the MOTOR cog)
     * alone, from dev_servo_enable's state: inactive from the first control
     * tick until the actuator is enabled, and again on every path that
     * disables it. dev_servo_init does not touch it (init runs on the MAIN
     * cog, and P2 outputs OR across cogs). */
    HAL_GPIO_channel_E gpioEnable;
    HAL_encoder_channel_E encoderChannel;

    uint32_t loopPeriodUs;     /* nominal control-tick period (must match the cog rate) */
    int32_t maxVelocity;       /* counts/s — hard safety clamp on commanded velocity */
    int32_t maxAccel;          /* counts/s^2 — trajectory accel/decel limit */
    /* IN POSITION. A position move, or a waveform's return to rest, is in
     * position once its trajectory has reached the target and the encoder
     * has stayed within inPositionWindow of it for 20 ms: an overshooting
     * carriage that only crosses the window is not in position. The loop
     * parks while the encoder is inside: no pulses, the setpoint snapped to
     * the target. An encoder that leaves the window re-engages the loop.
     *
     * SETTLING. From the tick the trajectory reaches its target, the encoder
     * may be outside the window for settlingTimeUs: an overshoot at the stop,
     * or the last of the lag, that comes back inside in that time is normal.
     * Outside for longer in all -- the clock holding while the encoder is
     * inside, and restarting once the axis is in position -- the settling
     * timeout LATCHES, as a stall does (dev_servo_isSettlingTimedOut). Moves that hand over at speed
     * never come to rest on their target, so only the last one is judged;
     * the hold a drive starts in, before any move, is not judged at all.
     *
     * Both come from the machine profile (dev_servo_setInPosition). */
    int32_t inPositionWindow;  /* counts: the profile's window (um) on its encoder
                                * scale, truncated, floored at 2 counts so a
                                * one-count flicker cannot unpark a settled
                                * axis: 8 counts (0.977 um) for 1 um at 8192
                                * counts/mm, 2 (0.83 um) at 2400. */
    uint32_t settlingTimeUs;   /* the profile's settling time, in microseconds */
    int32_t kpNum;             /* proportional gain numerator   (cmd += kpNum*err/kpDen) */
    int32_t kpDen;             /* proportional gain denominator */
    int32_t kiNum;             /* integral gain numerator (1/s^2): cmd += kiNum*∫err/kiDen */
    int32_t kiDen;             /* integral gain denominator (kiNum=0 disables the term) */
    int32_t integralLimit;     /* counts/s — backstop clamp on the integral contribution:
                                * 10 mm/s, set at init from the profile's encoder
                                * scale (81920 at 8192 counts/mm, 600 at 60).
                                * The integral only accumulates once the trajectory
                                * has held a steady velocity for 3/Kp seconds, and
                                * not while the command is saturated, so a ramp's
                                * transient lag is not learned and returned as
                                * overshoot; a steady error under load still is
                                * nulled. */

    /* Stall guard: two stages on the following error, and a travel check on
     * the step pulses.
     *
     * The following error is the setpoint minus the encoder, so it measures
     * the carriage not being where the loop is driving it. A jam at speed, a
     * carriage that crawls, slips or cannot keep up, and a reversed encoder or
     * drive direction all make it grow; a carriage that follows, however it
     * lags, keeps it bounded.
     *
     * It cannot see a carriage that moves while its encoder does not (a dead
     * encoder, a slipped coupling), nor a jam close to the target: once the
     * setpoint has arrived, the error stops growing, and the proportional term
     * keeps pulsing the drive at Kp x error for as long as it lasts. The
     * TRAVEL CHECK sees both, because it judges the encoder against the step
     * pulses the drive is actually sent.
     *
     * HARD CEILING: |error| above stallCeiling stalls on that tick. It is the
     * runaway case -- a reversed direction, where the loop's own correction
     * drives the carriage further off, or a jam at speed -- so it does not
     * wait. It sits well above the largest error a healthy drive shows, so
     * the coast through a full-speed stop or a reversal, and the lag through
     * an acceleration ramp, never reach it.
     *
     * SOFT BAND: |error| above stallBand for stallBandTicks consecutive ticks
     * stalls too. It is the slow case -- a carriage that moves the right way
     * but stays too far behind, or a jam at a speed too low to reach the
     * ceiling soon. The persistence is what lets the band sit lower than the
     * ceiling: a healthy error passes through it briefly, on a ramp or a
     * stop, and drops back before the time is up.
     *
     * TRAVEL CHECK: the guard totals the pulses' travel in encoder counts
     * (pulses x encoder counts per pulse, signed by direction) from a
     * checkpoint. Once that net travel reaches stallTravel, the encoder must
     * have covered at least 1/stallProgressDen of it in the same direction,
     * measured from the furthest point it reached the OTHER way since the
     * checkpoint. If it has, the checkpoint moves to here; if not, it is a
     * stall. Judging by distance, not time, bounds how far a carriage can be
     * driven blind at any speed: a dead encoder or a jam is reported within
     * two stallTravels of pulses wherever it happens -- at the slowest feed,
     * near the target, or during a small waveform, since the travel is net
     * and a drifting oscillation adds up. (Two, not one: a window that had
     * already seen its quarter when the encoder stopped passes once more.)
     * Measuring from the furthest point the other way excuses the coast of a
     * lagging drive through a stop or a reversal, which runs against the new
     * pulses before the carriage turns. A reversed encoder never turns, so it
     * makes no progress from that point and is caught like a dead one. The
     * 1/stallProgressDen margin absorbs drive lag through acceleration and a
     * profile scale that is off by up to that factor. A jammed drive that is
     * still powered buzzes its encoder by a few counts (measured: +-15), which
     * is far short of a quarter of stallTravel.
     *
     * The ceiling (2 mm), the band (1 mm) and the travel (1 mm) are lengths:
     * dev_servo_init converts them to counts with the profile's
     * encoderStepsPerMM, so a 2400 counts/mm encoder trips past 4800 and 2400
     * counts and judges every 2400 counts of pulses. Only an unprovisioned
     * profile (encoderStepsPerMM <= 0) keeps the default counts, which are
     * those lengths at 8192 counts/mm.
     *
     * The values are derived from the SIL twin's drive (a 20 ms first-order
     * lag, the shipped 50 mm/s and 600 mm/s^2 profile; see the defaults in
     * dev_servo.c). The real drive's lag has not been measured, so they are
     * placeholders on hardware until it is.
     *
     * A verdict LATCHES: it holds until the drive is disabled (the operator's
     * acknowledgement, in app_control) or its position is redefined
     * (dev_servo_setPosition, which zeroes the error with it). A new move, a
     * speed command or a stop does not clear it. So a runaway that trips the
     * ceiling for one tick is still reported to a reader that only looks
     * every few ticks. */
    int32_t stallCeiling;     /* counts (2 mm via encoderStepsPerMM): |following error| above => stall at once */
    int32_t stallBand;        /* counts (1 mm via encoderStepsPerMM): |following error| above ...              */
    uint32_t stallBandTicks;  /* ... for this many consecutive ticks => stall    */
    int32_t stallTravel;      /* counts (1 mm via encoderStepsPerMM): net pulsed travel judged at a time */
    int32_t stallProgressDen; /* the encoder must cover at least 1/this of it  */
    /* Which level of gpioEnable enables the drive. false: driven active
     * (high) enables it, as on the DMM DYN4 by default; true: driven low
     * enables it, for a drive whose enable input disables it while energized.
     * The drive decides this, so it comes from the machine profile
     * (dev_servo_setEnableActiveLow). LAST in the struct on purpose: flexcc
     * initialises a field that follows a bool in a const table a few bytes
     * off from where it reads it (see dev_nvram_channelConfig_t), so a bool
     * mid-struct would shift every field after it on the P2. */
    bool enableActiveLow;
} dev_servo_channelConfig_S;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
/* @param maxVelocityCounts, maxAccelCounts  Machine-profile limits, in encoder
 *   counts/s and counts/s^2, that OVERRIDE the compile-time defaults for every
 *   channel. Pass <=0 for either to keep the built-in (gentle) fallback,
 *   3 mm/s and 30 mm/s^2 at the encoder scale given. The
 *   caller owns the mm->counts conversion (limit_mmps * encoderStepsPerMM),
 *   keeping this module unit-agnostic (see the ENCODER COUNTS note above). *
 * @param encoderStepsPerMM, servoStepsPerMM  Machine-profile scales. Their
 *   ratio is how many encoder counts one step pulse moves the carriage: the
 *   drive is pulsed at the commanded counts/s divided by it. Pass <=0 for
 *   either to assume one count per pulse. encoderStepsPerMM also converts the
 *   stall guard's 2 mm ceiling, 1 mm band and 1 mm travel and the in-position
 *   window (see inPositionWindow) to counts, and scales the integral's 10 mm/s
 *   authority, the fallback envelope and the integral gate's
 *   steady-trajectory threshold; <=0 keeps their 8192 counts/mm defaults. The
 *   window is 1 um and the settling time 1 s until dev_servo_setInPosition
 *   sets the profile's. */
void dev_servo_init(int lock, int32_t maxVelocityCounts, int32_t maxAccelCounts,
                    int32_t encoderStepsPerMM, int32_t servoStepsPerMM);
/* The loop gains from the machine profile, in thousandths (servoKp, servoKi).
 * A kp of 0 or less keeps the built-in default; a ki of 0 switches the
 * integral off. Call once after dev_servo_init, before the loop runs. */
void dev_servo_setGains(int32_t kpMilli, int32_t kiMilli);
/* The drive's enable polarity from the machine profile (servoEnableActiveLow):
 * true makes a LOW enable output the enabled state. Call once after
 * dev_servo_init, before the loop runs; the first control tick drives the
 * output to the disabled level for this polarity. */
void dev_servo_setEnableActiveLow(bool activeLow);
/* The in-position window (um) and settling time (ms) from the machine profile
 * (servoInPositionWindow, servoSettlingTime; see inPositionWindow). Either at
 * 0 or less keeps its default. Call once after dev_servo_init, before the loop
 * runs. */
void dev_servo_setInPosition(int32_t windowUm, int32_t settlingTimeMs);
void dev_servo_run(void); /* one control tick; call at a fixed rate from a cog */

/* Request the drive enabled or disabled. The next control tick applies it:
 * it drives the enable output (gpioEnable) to match, and while disabled emits
 * no pulses. Disabled is the state from dev_servo_init; the enable output is
 * first driven (inactive) by the first control tick, not by init.
 * Enabling a disabled drive never moves the axis: whatever was running or
 * commanded before is dropped, and the first enabled tick holds the carriage
 * where its encoder reads then, however far it was moved while the drive was
 * off. A command given after the enable runs from there. */
void dev_servo_enable(dev_servo_channel_E ch, bool enable);
/* Stop, then disable: the trajectory brakes to rest at maxAccel with the loop
 * closed and the drive still enabled, and the next control tick after it is at
 * rest disables the drive as dev_servo_enable(false) does. That takes about
 * speed/maxAccel. Every other command is ignored until then. A stalled drive,
 * which is not following the trajectory anyway, is disabled at once. Nothing
 * happens to a drive already disabled; dev_servo_enable(true) cancels it. */
void dev_servo_disableAfterStop(dev_servo_channel_E ch);
/* Closed-loop position move to `targetCounts` at `feedrateCountsPerSec`. A
 * feedrate above maxVelocity runs at maxVelocity. A feedrate of zero or less
 * is REFUSED: it returns false and the command already running is left as it
 * is. A speed of nothing has no trajectory, and reading it as "as fast as
 * allowed" would turn a crawl that rounded to zero, or an unset profile speed,
 * into the machine's fastest move. */
bool dev_servo_moveTo(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec);
/* The same move with the FEEDBACK STAGE OFF: the trapezoid is planned and fed
 * to the drive exactly as for moveTo (in encoder counts, pulsed at the
 * profile's servo/encoder ratio), but nothing is added from the encoder and
 * the stall guard does not run. Arrival is the trajectory reaching its target,
 * so the pulses sent are the target distance times that ratio whatever the
 * encoder does. Any later command restores the feedback, restarting the
 * setpoint from the encoder. Used to measure the drive/encoder pair (motor
 * calibration), not to position anything. Feedrate, and the refusal of a zero
 * one, as for moveTo. */
bool dev_servo_moveToOpenLoop(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec);
void dev_servo_setVelocity(dev_servo_channel_E ch, int32_t velCountsPerSec);

/* Oscillate about `centreCounts` for `cycles` whole cycles, then stop.
 *
 * The driver owns the phase and advances it on its OWN control tick, so the
 * trajectory is sampled with the same dt that closes the loop. Handing it a
 * setpoint per tick from another cog instead would cross an unsynchronised
 * 1 kHz boundary (app_motion runs on CONTROL, this runs on MOTOR) and write
 * that beat straight into the position reference.
 *
 * Returns false and does nothing if the request is not achievable within the
 * configured maxVelocity/maxAccel, or within the request's own
 * maxVelocityCounts when it sets a lower one — see dev_servo_waveformFeasible. A caller
 * that ignores that gets a profile it did not ask for, which on a fatigue test
 * is a result that does not match the request. */
bool dev_servo_startWaveform(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform);

/* Whether that request fits the machine's envelope (maxVelocity, maxAccel)
 * and its own maxVelocityCounts, without starting it. The speed limit in force
 * is not part of it: a restriction comes and goes, and dev_servo_startWaveform
 * judges a waveform against it as it starts.
 *
 * Checks EACH traverse separately, because skew and dwell make them different
 * lengths: a cycle can be perfectly achievable in one direction and impossible
 * in the other, and approving it on an average would run a profile the
 * specimen never saw. */
bool dev_servo_waveformFeasible(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform);

/* Whole cycles completed so far; the move is done when this reaches `cycles`. */
uint32_t dev_servo_waveformCyclesDone(dev_servo_channel_E ch); /* closed-loop velocity hold */
void dev_servo_stop(dev_servo_channel_E ch);
/* Homing: define the encoder reference. Safe against a control tick running on
 * the MOTOR cog at the same time: a tick that read the encoder in one frame and
 * the setpoint in the other neither judges a stall nor keeps the old frame's
 * setpoint (see the frame check in dev_servo_run). */
void dev_servo_setPosition(dev_servo_channel_E ch, int32_t counts);

int32_t dev_servo_getPosition(dev_servo_channel_E ch); /* encoder — single source of truth */
int32_t dev_servo_getVelocity(dev_servo_channel_E ch); /* current commanded velocity (counts/s) */
int32_t dev_servo_getFollowingError(dev_servo_channel_E ch); /* setpoint - encoder (counts) */
/* Where the running command ends, in counts: a position move's target, or the
 * peak a waveform finishes at. A speed command and a stop have no end, so for
 * them it is where the trajectory is now -- after a stop, where the gantry
 * came to rest. */
int32_t dev_servo_getTarget(dev_servo_channel_E ch);
/* The trajectory's own commanded position at the moment it is asked, in
 * counts: where the last control tick left it, moved on at its speed and
 * acceleration for the time since, and no further than where a braking
 * trajectory comes to rest. So a reader on another cog gets the trajectory at its own
 * instant, however its clock and the control tick's fall against each other.
 *
 * Distinct from the target: a target is where a move ENDS, whereas this is
 * where the profile says the machine should be right NOW. For a waveform those
 * are wholly different -- the target is the centre it will finish at, while
 * this traces the wave. It is the number a recorded sample should carry as its
 * setpoint, because it is what the specimen was actually being asked for. */
int32_t dev_servo_getSetpoint(dev_servo_channel_E ch);
/* The in-position window, in counts (see inPositionWindow): a carriage parked
 * on a target reads anywhere within this of it. Fixed once the profile's has
 * been set (dev_servo_setInPosition). */
int32_t dev_servo_getInPositionWindow(dev_servo_channel_E ch);
/* True only once the control loop has evaluated the CURRENT target and found the
 * axis in position on it (see inPositionWindow). Any new command (moveTo/setVelocity/stop/setPosition)
 * clears it, so a caller that issues a move and polls this can never see the
 * previous move's "arrived" and retire the new move without moving. */
bool dev_servo_atTarget(dev_servo_channel_E ch);
/* Stage the move that follows the running closed-loop position move. When the
 * running move's trajectory reaches its target the loop switches to this one in
 * the same control tick, without waiting for the encoder to settle. If both go
 * the same way the running move arrives at speed -- the slower of the two
 * feedrates, capped so this one could still stop within its own length -- and
 * otherwise it stops first. Any other command clears it; only a closed-loop
 * position move accepts it. Feedrate as for moveTo. True when it was staged:
 * false for a zero feedrate, or when the running command is not a closed-loop
 * position move, so the caller never waits for a switch that cannot come. */
bool dev_servo_stageNext(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec);
/* A ceiling on the speed of the trajectory, in counts/s, from the next control
 * tick until it is changed; DEV_SERVO_SPEED_UNLIMITED (any negative value)
 * lifts it. maxVelocity still applies under it. It holds every command,
 * because it is applied where the trajectory is generated: the position move
 * running when it is set (which brakes to it at maxAccel), the one staged
 * behind it, a speed command, and a waveform. A waveform is judged against it
 * as it starts, and refused if its peak speed is above it; one already
 * running is held to it, falls behind the wave, and catches up at the limit
 * once the wave slows or the limit lifts. A position move commanded or staged
 * while it is set, and the move staged when it is set, take it as their own
 * feedrate and keep it to their end, so a limit lifted a tick later does not
 * speed them back up; the move already running when it is set returns to its
 * own speed once it lifts.
 *
 * A limit of 0 HOLDS: the trajectory brakes to rest at maxAccel and stays
 * there, its target kept, for as long as the limit stands. A move commanded
 * or staged under a hold keeps its own feedrate, and every command picks up
 * where it was held once the limit lifts. app_motion sets the limit while the
 * machine is RESTRICTED. */
void dev_servo_setSpeedLimit(dev_servo_channel_E ch, int32_t limitCountsPerSec);
/* How many times the loop has switched to a staged move; the caller compares
 * it with the count when it staged one to learn that the switch happened. */
uint32_t dev_servo_getHandovers(dev_servo_channel_E ch);
bool dev_servo_isStalled(dev_servo_channel_E ch);
/* The axis stayed outside the in-position window for longer than the settling
 * time after its trajectory reached the target (see inPositionWindow). Latches
 * like a stall: held until the drive is disabled or its position redefined. */
bool dev_servo_isSettlingTimedOut(dev_servo_channel_E ch);
/* Liveness of the control loop: false until dev_servo_run() has completed a tick,
 * true from then on. APP gates the machine on this,
 * so it must reflect "the MOTOR cog is servicing the actuator" only — a mechanical
 * fault is reported by dev_servo_isStalled, not here. */
bool dev_servo_isReady(dev_servo_channel_E ch);
/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* DEV_SERVO_H */
