//
// Created by Riley McCarthy on 24/06/26.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <math.h>
#include "lib_utility.h"
#include "dev_servo.h"
#include "HAL_lock.h"
#include "HAL_time.h"
#include "IO_Debug.h"
/**********************************************************************
 * Constants
 **********************************************************************/
/* The stall guard's thresholds are LENGTHS (dev_servo.h): dev_servo_init
 * converts them to counts through the profile's encoderStepsPerMM, so they
 * mean 2 mm, 1 mm and 1 mm on any encoder. The counts in the defaults below are the
 * same lengths at 8192 counts/mm, used only for an unprovisioned profile. */
#define DEV_SERVO_STALL_CEILING_UM 2000
#define DEV_SERVO_STALL_BAND_UM 1000
#define DEV_SERVO_STALL_TRAVEL_UM 1000

/* The rest of the tuning that is a physical quantity, each as one: a speed, an
 * acceleration. dev_servo_init converts them with the profile's
 * encoderStepsPerMM too, so they are the same on the machine's 60 counts/mm
 * belt encoder as on an 8192 counts/mm one. Left in counts they were sized for
 * 8192: at 60 counts/mm the integral's backstop stood at 1365 mm/s, which
 * limits nothing, and the fallback speed for a profile with no maxVelocity at
 * 410 mm/s, which is not gentle.
 *
 *  - the integral term's authority: 10 mm/s
 *  - the motion envelope when the profile gives none: 3 mm/s and 30 mm/s^2
 *  - the acceleration below which the trajectory counts as steady, for the
 *    integral's gate: 0.122 mm/s^2, which is one count/s per 1 ms tick at
 *    8192 counts/mm, the figure this was tuned as. Float rounding at cruise
 *    scales with the counts too, so it stays below this on any encoder. */
#define DEV_SERVO_INTEGRAL_LIMIT_UM_S 10000
#define DEV_SERVO_FALLBACK_VELOCITY_UM_S 3000
#define DEV_SERVO_FALLBACK_ACCEL_UM_S2 30000
#define DEV_SERVO_STEADY_ACCEL_NM_S2 122070
/* The same acceleration in counts/s^2 at 8192 counts/mm: what an
 * unprovisioned profile keeps. */
#define DEV_SERVO_STEADY_ACCEL_DEFAULT 1000.0f

/* Compile-time DEFAULTS in encoder counts (servo = 8192 counts/mm). Wiring
 * (pulse/dir/encoder channels) and control tuning (gains, stall guard, loop
 * period) are fixed here; maxVelocity/maxAccel are OVERRIDDEN per channel at
 * init from the machine profile (dev_servo_init) and fall back to these gentle
 * values only if the profile gives none. The counts below are what the lengths
 * and speeds above come to at 8192 counts/mm; a profile with an encoder scale
 * replaces every one of them at init. Tune the gains against the SIL
 * plant model — see dev_servo.h.
 * Positional initializer (no .field = designators): FlexC rejects C99 designated
 * initializers ("Bad constant expression"). Field order MUST match
 * dev_servo_channelConfig_S in dev_servo.h. */
static const dev_servo_channelConfig_S dev_servo_channelConfigDefault[DEV_SERVO_CHANNEL_COUNT] = {
    {
        HAL_PULSE_OUT_CHANNEL_SERVO, /* pulseChannel */
        HAL_GPIO_SERVO_DIR,          /* gpioDirection */
        HAL_GPIO_SERVO_ENA,          /* gpioEnable */
        HAL_ENCODER_CHANNEL_SERVO,   /* encoderChannel */
        1000U,                       /* loopPeriodUs     — 1 kHz control tick (match the cog rate) */
        24576,                       /* maxVelocity      — gentle fallback, 3 mm/s at 8192 counts/mm
                                      *   (DEV_SERVO_FALLBACK_VELOCITY_UM_S); the machine profile normally overrides */
        245760,                      /* maxAccel         — gentle fallback, 30 mm/s^2 at 8192 counts/mm
                                      *   (DEV_SERVO_FALLBACK_ACCEL_UM_S2); the machine profile normally overrides */
        8,                           /* inPositionWindow — 1 um at 8192 counts/mm; dev_servo_init
                                      *   and dev_servo_setInPosition convert the
                                      *   profile's window on its encoder scale */
        1000000U,                    /* settlingTimeUs   — 1 s until the profile's is set */
        8,                           /* kpNum            — cmd += 8*err; ~just under maxAccel/maxVel~=10 edge */
        1,                           /* kpDen */
        0,                           /* kiNum            — integral OFF: unloaded motion needs none;
                                      *                    Ki nulls a steady error under load */
        1,                           /* kiDen */
        81920,                       /* integralLimit    — 10 mm/s of integral authority at 8192 counts/mm
                                      *   (DEV_SERVO_INTEGRAL_LIMIT_UM_S; a backstop: the integral is
                                      *   gated, see dev_servo_private_integrate) */
        /* Stall guard (dev_servo.h). On the SIL twin's drive (20 ms lag,
         * shipped 50 mm/s and 600 mm/s^2 profile) a healthy carriage shows at
         * most 0.86 mm of following error on moves and waveforms, 1.07 mm on
         * full-speed jog reversals, and overshoots a full-speed stop by
         * 0.34 mm. A full-speed cruise HOLDS its ramp error (0.83 mm) for as
         * long as it lasts, since the command is clamped at maxVelocity and
         * leaves the proportional term no headroom to close it. Placeholders
         * on hardware until the real drive's lag is measured. */
        16384,                       /* stallCeiling     — 2 mm at 8192 counts/mm (DEV_SERVO_STALL_CEILING_UM):
                                      *   1.9x the worst healthy error */
        8192,                        /* stallBand        — 1 mm at 8192 counts/mm (DEV_SERVO_STALL_BAND_UM):
                                      *   above the 0.83 mm a cruise holds */
        500U,                        /* stallBandTicks   — held for 500 ms; healthy excursions
                                      *   above 1 mm last at most 231 ms */
        8192,                        /* stallTravel      — 1 mm at 8192 counts/mm (DEV_SERVO_STALL_TRAVEL_UM):
                                      *   pulsed travel judged at a time. On the twin's
                                      *   drive it alone stays quiet to 30 ms of lag
                                      *   (shipped profile), past the band's 22 ms */
        4,                           /* stallProgressDen — the encoder must cover a quarter of it */
        false,                       /* enableActiveLow  — high enables (DMM DYN4 default) */
    },
};

/* The in-position window until the machine profile's is set
 * (dev_servo_setInPosition; the settling time's default is in the table
 * above). The window is a length: the encoder scale differs between machines
 * (8192 counts/mm here, 2400 on the bench), and a window fixed in counts parks
 * a coarse machine several microns off. It is floored at two counts so a
 * one-count encoder flicker cannot unpark a settled axis. */
#define DEV_SERVO_IN_POSITION_WINDOW_UM 1
#define DEV_SERVO_IN_POSITION_MIN_COUNTS 2

/* How long the encoder must stay inside the window before the axis is in
 * position. A carriage overshooting at the end of a move crosses the window in
 * a few ticks (2 um in 2 ms at 1 mm/s) and is not at rest there. One that
 * stays inside this long is slower than the window over this time, 0.1 mm/s
 * for a 1 um window, which a drive's lag cannot carry far. */
#define DEV_SERVO_IN_POSITION_DWELL_US 20000U

/* How long, in closed-loop time constants (1/Kp), the trajectory must hold a
 * steady velocity before the integral may accumulate. Three time constants
 * leave under 5% of a ramp's transient following error, so what is left to
 * integrate is a steady error. */
#define DEV_SERVO_INTEGRAL_SETTLE_TAUS 3.0f

/* Active per-channel config: seeded from the defaults above at init, then
 * maxVelocity/maxAccel are overlaid from the machine profile. All runtime reads
 * go through this (mutable) array, not the const defaults. */
static dev_servo_channelConfig_S dev_servo_channelConfig[DEV_SERVO_CHANNEL_COUNT];

/*********************************************************************
 * Macros
 **********************************************************************/
#define DEV_SERVO_LOCK_REQ_BLOCK()                     \
    while (HAL_lock_try(dev_servo_data.lock) == false) \
    {                                                  \
    }
#define DEV_SERVO_LOCK_REL() (void)HAL_lock_release(dev_servo_data.lock)

/**********************************************************************
 * Typedefs
 **********************************************************************/
/* Level last driven on a drive's enable output. UNKNOWN until the MOTOR cog's
 * first control tick writes it, so that first write always happens. */
typedef enum
{
    DEV_SERVO_ENA_UNKNOWN = 0,
    DEV_SERVO_ENA_INACTIVE,
    DEV_SERVO_ENA_ACTIVE
} dev_servo_enaLevel_E;

typedef struct
{
    bool enabled;
    /* Set by dev_servo_enable when it enables a disabled drive: the first
     * enabled tick holds the carriage where its encoder reads, so enabling
     * never moves the axis -- unless a command has been given since (seq has
     * moved past holdSeq), which then runs from there instead. */
    bool holdHere;
    uint32_t holdSeq;
    /* dev_servo_disableAfterStop: brake to rest, then disable. While set, the
     * tick runs a speed command of zero whatever the mode says. */
    bool stopThenDisable;
    dev_servo_mode_E mode;
    int32_t target;    /* counts (POSITION mode) */
    int32_t feedrate;  /* counts/s cruise speed (POSITION mode), 1..maxVelocity */
    int32_t targetVel; /* counts/s (VELOCITY mode) */
    /* The move that follows the running one (dev_servo_stageNext). When the
     * trajectory reaches `target` the loop switches to it in the same tick,
     * carrying its speed through when both go the same way. Cleared by every
     * other command. */
    bool nextValid;
    int32_t nextTarget;
    int32_t nextFeedrate;
    uint32_t handovers; /* bumped at each switch to the staged move */
    /* Ceiling on the trajectory's speed, counts/s (dev_servo_setSpeedLimit):
     * DEV_SERVO_SPEED_UNLIMITED for none, 0 to hold the trajectory at rest.
     * Not a command: no other command changes it. */
    int32_t speedLimit;
    /* POSITION mode with the feedback stage off (dev_servo_moveToOpenLoop):
     * the trajectory is fed straight to the drive and the encoder is only
     * watched. Cleared by every other command. */
    bool openLoop;
    /* OSCILLATE mode */
    dev_servo_waveform_S wave;
    /* Bumped by every command that changes what "at target" means. dev_servo_run
     * snapshots it with the request and refuses to publish an atTarget verdict
     * computed against a target that was superseded mid-tick — see the publish
     * guard in dev_servo_run and the note on dev_servo_atTarget. */
    uint32_t seq;
    /* Bumped twice by dev_servo_setPosition: to odd before it writes the
     * encoder, back to even once the setpoint is moved into the new frame. A
     * tick that saw it odd, or saw it change, may have read the encoder in one
     * frame and the setpoint in the other (see the frame check in
     * dev_servo_run). `origin` is the position the last one set. */
    uint32_t frame;
    int32_t origin;
} dev_servo_request_S;

typedef struct
{
    int32_t position;
    int32_t velocity;
    int32_t followingError;
    bool atTarget;
    uint32_t handovers; /* switches to a staged move (dev_servo_getHandovers) */
    bool stalled;
    bool settlingTimedOut; /* see dev_servo_isSettlingTimedOut */
    bool ready; /* the control loop has ticked (see dev_servo_isReady) */
    /* Where the trajectory was at setpointUs (HAL_time_getUs, the last tick),
     * how fast it was going and how its speed was changing, so
     * dev_servo_getSetpoint can give it at any moment (counts, counts/s,
     * counts/s^2). */
    float setpoint;
    float setpointVel;
    float setpointAccel;
    uint32_t setpointUs;
} dev_servo_output_S;

typedef struct
{
    dev_servo_request_S req;
    dev_servo_output_S out;

    /* Trajectory generator state (the shaped setpoint the feedback loop tracks).
     *
     * Position is stored as integer counts plus a nanocount remainder so a
     * long cruise cannot lose a fraction of a count to float. `setpointPos`
     * is the published view of that pair (error, telemetry); the profiler
     * advances the integer state, never `setpointPos += v*dt`. FlexC cannot
     * hold a named 64-bit local, so the 32x32->64 divide goes through
     * lib_utility_muldivmod64_unsigned. */
    int32_t setpointCounts;
    uint32_t setpointNano; /* 0 .. 999999999; 1e9 nanocounts = 1 count */
    float setpointPos;     /* counts — published view of counts + nano */
    float setpointVel;     /* counts/s — also the velocity feedforward term */

    float integral;     /* ∫err dt (counts·s) */
    uint32_t steadyUs;  /* how long the setpoint velocity has held steady */
    float commandedVel; /* counts/s actually applied (for telemetry) */
    uint32_t lastTickUs; /* HAL_time_getUs() at the previous tick (for measured dt) */
    float countsPerPulse;   /* encoder counts one step pulse moves the carriage */
    /* counts/s^2: a setpoint velocity changing slower than this is a steady
     * trajectory, not an acceleration -- float rounding at cruise
     * (DEV_SERVO_STEADY_ACCEL_NM_S2 at the profile's encoder scale). */
    float steadyAccel;
    /* Stall guard (see the notes in dev_servo.h). */
    uint32_t stallBandCount; /* consecutive ticks with |error| over stallBand */
    uint32_t emittedLast;    /* pulse engine's running total at the last read */
    float travelPulsed;      /* travel check: counts the pulses since the checkpoint
                              *   should give, signed by direction */
    int32_t travelLow;       /* travel check: lowest encoder reading since the checkpoint */
    int32_t travelHigh;      /* travel check: highest encoder reading since the checkpoint */
    bool stallLatched;       /* a stage has tripped; held until the drive is disabled */
    /* Settling (see inPositionWindow in dev_servo.h). */
    uint32_t insideUs;       /* time inside the window at rest, up to DEV_SERVO_IN_POSITION_DWELL_US */
    uint32_t outsideUs;      /* time outside the window since the trajectory reached its target */
    bool settlingLatched;    /* outside past the settling time; held as stallLatched is */
    /* Oscillator phase as a WRAPPING accumulator: 2^32 counts to the cycle, so
     * the wrap IS the modulo and a completed cycle is just the carry. No
     * elapsed-microsecond counter means no 32-bit duration ceiling -- the old
     * APP-side version capped at 3600 s and silently truncated longer runs --
     * and no float phase to lose precision over a long fatigue test. */
    uint32_t wavePhase;  /* phase run since the wave started; each wrap is one whole cycle */
    uint32_t waveOffset; /* phase of the cycle template where the wave starts (the centre, heading up) */
    bool waveLocked;     /* the follower has caught up with the wave and is passing it through */
    /* Chirp (req.wave.endFreqMicroHz != 0): time into the sweep, its length and
     * its rate of change of frequency, so each tick knows its frequency. */
    float chirpElapsedS;
    float chirpSpanS;
    float chirpSlopeMicroHzPerS;
    /* The follower passed last tick's trajectory through, which sets the
     * setpoint at the START of that tick; it reached `followEnd` by its end. */
    bool followPassed;
    float followEnd;
    uint32_t phaseRemainder; /* sub-LSB carry; see dev_servo_private_phaseStep */
    uint32_t waveCyclesDone;
    /* Cycle geometry as fractions of one period, worked out once when the
     * waveform starts so the 1 kHz tick does no divisions and no sqrt. */
    float waveFracHigh;  /* hold at +A                                   */
    float waveFracDown;  /* traverse +A -> -A                            */
    float waveFracLow;   /* hold at -A                                   */
    float waveFracUp;    /* traverse -A -> +A                            */
    float waveRampDown;  /* TRIANGLE only: ramp share of the down traverse */
    float waveRampUp;    /* TRIANGLE only: ramp share of the up traverse   */
    uint8_t waveSegment; /* dev_servo_waveSegment_E */
    bool wasOpenLoop; /* the previous tick ran with the feedback off */
    uint8_t enaLevel; /* dev_servo_enaLevel_E: last level driven on the enable output */
    bool velActive; /* a velocity pulse train is currently running */
    bool lastCw;    /* direction of the running train (latched at start) */
} dev_servo_channelData_S;

typedef struct
{
    dev_servo_channelData_S channel[DEV_SERVO_CHANNEL_COUNT];
    int32_t lock;
} dev_servo_data_S;
/**********************************************************************
 * Private Variable Definitions
 **********************************************************************/
static dev_servo_data_S dev_servo_data;
/* The profile's encoder scale, from dev_servo_init: dev_servo_setInPosition
 * converts the window with it. 0 for an unprovisioned profile. */
static int32_t dev_servo_encoderStepsPerMM;
/**********************************************************************
 * Private Function Definitions
 **********************************************************************/
static inline int32_t dev_servo_private_iabs(int32_t x) { return (x < 0) ? -x : x; }

/* The count nearest a float position. */
static inline int32_t dev_servo_private_nearestCount(float pos)
{
    return (int32_t)((pos < 0.0f) ? (pos - 0.5f) : (pos + 0.5f));
}

/* A position move's own feedrate, lowered to the speed limit when a moving one
 * is set below it. A move commanded or staged while the limit is set keeps
 * that speed to its end, the limit lifted or not (dev_servo_setSpeedLimit). A
 * hold (a limit of 0) lowers no feedrate: the move waits under it at rest and
 * runs at its own speed once it lifts. */
static int32_t dev_servo_private_keepUnderLimit(int32_t feedrate, int32_t speedLimit)
{
    return ((speedLimit > 0) && (feedrate > speedLimit)) ? speedLimit : feedrate;
}

/* The fastest the trajectory may go: maxVelocity, or the speed limit when one
 * is set below it, a hold included (dev_servo_setSpeedLimit). */
static float dev_servo_private_speedCeiling(const dev_servo_channelConfig_S *cfg, int32_t speedLimit)
{
    return ((speedLimit >= 0) && (speedLimit < cfg->maxVelocity)) ? (float)speedLimit : (float)cfg->maxVelocity;
}

/* Push the commanded velocity (counts/s, signed) to the step pin: set the
 * direction GPIO and the pulse frequency, starting the train if needed. A zero
 * command stops the train. (SERVO_DIR active=false => CW => increasing counts,
 * matching the drive's DIR convention.) */
static void dev_servo_private_applyVelocity(dev_servo_channel_E ch, float vel)
{
    const dev_servo_channelConfig_S *const cfg = &dev_servo_channelConfig[ch];
    dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];

    if (vel == 0.0f)
    {
        if (d->velActive)
        {
            HAL_pulseOut_stop(cfg->pulseChannel);
            d->velActive = false;
        }
        return;
    }

    const bool cw = (vel >= 0.0f);
    /* The pulse engine latches direction at start, so a direction flip while
     * running requires a restart — otherwise pulses keep counting the old way. */
    if (d->velActive && (cw != d->lastCw))
    {
        HAL_pulseOut_stop(cfg->pulseChannel);
        d->velActive = false;
    }
    HAL_GPIO_setActive(cfg->gpioDirection, !cw);
    d->lastCw = cw;
    /* `vel` is encoder counts/s; the drive is pulsed in its own steps, and one
     * step moves the carriage countsPerPulse encoder counts. */
    const uint32_t freq = (uint32_t)(fabsf(vel) / d->countsPerPulse);
    if (!d->velActive)
    {
        HAL_pulseOut_startVelocity(cfg->pulseChannel, freq);
        d->velActive = true;
        d->emittedLast = 0U; /* a (re)started train counts from zero */
    }
    else
    {
        HAL_pulseOut_setFrequency(cfg->pulseChannel, freq);
    }
}

/* Drive the enable output to `enabled`, touching the pin only when the level
 * changes (or has never been written). Called from the control tick only, so
 * the MOTOR cog is the one cog that ever drives the pin. That matters because
 * P2 outputs OR across cogs: dev_servo_init runs on the MAIN cog (the cog
 * manager calls init functions before cogstart), and an inactive-HIGH level
 * driven there would hold the pin high forever, so the drive could never be
 * enabled. Never called under the lock: the pin is HAL, and the decision is
 * this cog's own snapshot. */
static void dev_servo_private_applyEnable(dev_servo_channel_E ch, bool enabled)
{
    dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];
    const uint8_t level = enabled ? (uint8_t)DEV_SERVO_ENA_ACTIVE : (uint8_t)DEV_SERVO_ENA_INACTIVE;
    if (d->enaLevel != level)
    {
        /* A drive enabled by a low input sees the opposite level. */
        HAL_GPIO_setActive(dev_servo_channelConfig[ch].gpioEnable,
                           enabled != dev_servo_channelConfig[ch].enableActiveLow);
        d->enaLevel = level;
    }
}

#define DEV_SERVO_NANOCOUNTS 1000000000U

/* Publish the float view from the integer position. */
static void dev_servo_private_publishSetpoint(dev_servo_channelData_S *d)
{
    d->setpointPos = (float)d->setpointCounts + ((float)d->setpointNano * 1.0e-9f);
}

/* Snap the trajectory to an integer count (park, resync, handover). */
static void dev_servo_private_snapSetpoint(dev_servo_channelData_S *d, int32_t counts)
{
    d->setpointCounts = counts;
    d->setpointNano = 0U;
    d->setpointPos = (float)counts;
}

/* Load an evaluated (float) position into the integer accumulator.
 * Used when the waveform writes a position instead of integrating one. */
static void dev_servo_private_loadSetpoint(dev_servo_channelData_S *d, float pos)
{
    int32_t counts = (int32_t)pos; /* toward zero */
    float frac = pos - (float)counts;
    if (frac < 0.0f)
    {
        counts -= 1;
        frac += 1.0f;
    }
    uint32_t nano = (uint32_t)((frac * 1.0e9f) + 0.5f);
    if (nano >= DEV_SERVO_NANOCOUNTS)
    {
        nano -= DEV_SERVO_NANOCOUNTS;
        counts += 1;
    }
    d->setpointCounts = counts;
    d->setpointNano = nano;
    dev_servo_private_publishSetpoint(d);
}

/* Advance the setpoint by feedVel * elapsedUs / 1e6 counts, exactly.
 *
 * milli-counts/s * microseconds / 1e9 = counts. The remainder is nanocounts
 * and is carried into the next tick, so a 200 mm cruise at 10 mm/s does not
 * accumulate float error. */
static void dev_servo_private_advanceSetpoint(dev_servo_channelData_S *d, float feedVel,
                                             uint32_t elapsedUs)
{
    if ((elapsedUs == 0U) || (feedVel == 0.0f))
    {
        return;
    }
    const bool forward = (feedVel >= 0.0f);
    const float magF = (forward == true) ? feedVel : -feedVel;
    const uint32_t milli = (uint32_t)((magF * 1000.0f) + 0.5f);
    if (milli == 0U)
    {
        return;
    }
    uint32_t remPart = 0U;
    const uint32_t counts =
        lib_utility_muldivmod64_unsigned(milli, elapsedUs, DEV_SERVO_NANOCOUNTS, &remPart);
    if (forward == true)
    {
        uint32_t rem = d->setpointNano + remPart;
        uint32_t extra = 0U;
        if (rem >= DEV_SERVO_NANOCOUNTS)
        {
            rem -= DEV_SERVO_NANOCOUNTS;
            extra = 1U;
        }
        d->setpointNano = rem;
        d->setpointCounts += (int32_t)(counts + extra);
    }
    else
    {
        /* Remainder is a forward fraction of a count; reverse subtracts it,
         * borrowing a whole count when there isn't enough. Adding it on
         * reverse made the profiler hunt through the target. */
        uint32_t extra = 0U;
        if (d->setpointNano >= remPart)
        {
            d->setpointNano -= remPart;
        }
        else
        {
            d->setpointNano = (d->setpointNano + DEV_SERVO_NANOCOUNTS) - remPart;
            extra = 1U;
        }
        d->setpointCounts -= (int32_t)(counts + extra);
    }
    dev_servo_private_publishSetpoint(d);
}

/* A length in microns as encoder counts at `countsPerMM`, rounded to the
 * nearest count. */
static int32_t dev_servo_private_countsFromUm(int32_t um, int32_t countsPerMM)
{
    return (int32_t)((((int64_t)um * (int64_t)countsPerMM) + 500) / 1000);
}

/* The in-position window for `um` at `countsPerMM`: truncated, so it is never
 * wider than the length asked for, and floored at
 * DEV_SERVO_IN_POSITION_MIN_COUNTS. */
static int32_t dev_servo_private_windowCounts(int32_t um, int32_t countsPerMM)
{
    /* At most a metre, so the counts fit an int32 on any encoder under
     * 2 million counts/mm. One expression: flexcc cannot hold a named 64-bit
     * local. */
    const int32_t length = (um > 1000000) ? 1000000 : um;
    int32_t counts = (int32_t)(((int64_t)length * (int64_t)countsPerMM) / 1000);
    if (counts < DEV_SERVO_IN_POSITION_MIN_COUNTS)
    {
        counts = DEV_SERVO_IN_POSITION_MIN_COUNTS;
    }
    return counts;
}

/* Open a fresh travel-check window at encoder reading `pos`. */
static void dev_servo_private_travelCheckpoint(dev_servo_channelData_S *d, int32_t pos)
{
    d->travelPulsed = 0.0f;
    d->travelLow = pos;
    d->travelHigh = pos;
}

/* One tick of the travel check (dev_servo.h). `pulsed` is the encoder counts
 * the pulses emitted since the last tick should give, signed by direction.
 * Returns true when the encoder has not covered its share of them. */
static bool dev_servo_private_travelCheck(dev_servo_channelData_S *d,
                                          const dev_servo_channelConfig_S *cfg,
                                          int32_t pos, float pulsed)
{
    bool stalled = false;
    d->travelPulsed += pulsed;
    if (pos < d->travelLow) { d->travelLow = pos; }
    if (pos > d->travelHigh) { d->travelHigh = pos; }
    const float reach = fabsf(d->travelPulsed);
    if (reach >= (float)cfg->stallTravel)
    {
        /* Progress in the pulses' direction, from the furthest point the
         * encoder reached the other way: a lagging drive's coast through a
         * stop or a reversal runs against the new pulses before it turns. */
        const int32_t progress = (d->travelPulsed > 0.0f) ? (pos - d->travelLow) : (d->travelHigh - pos);
        if (((float)progress * (float)cfg->stallProgressDen) < reach)
        {
            stalled = true;
        }
        else
        {
            dev_servo_private_travelCheckpoint(d, pos);
        }
    }
    return stalled;
}

/* One tick of the stall guard (rules in dev_servo.h). `error` is this tick's
 * following error, `pos` its encoder reading and `pulsed` the travel the
 * pulses emitted since the last tick should give. Returns the stall verdict,
 * which latches. */
static bool dev_servo_private_stallGuard(dev_servo_channelData_S *d,
                                         const dev_servo_channelConfig_S *cfg,
                                         float error, int32_t pos, float pulsed)
{
    const float magnitude = fabsf(error);
    if (magnitude > (float)cfg->stallBand)
    {
        if (d->stallBandCount < cfg->stallBandTicks)
        {
            d->stallBandCount++;
        }
    }
    else
    {
        d->stallBandCount = 0U;
    }
    const bool travelShort = dev_servo_private_travelCheck(d, cfg, pos, pulsed);
    if ((magnitude > (float)cfg->stallCeiling) || (d->stallBandCount >= cfg->stallBandTicks) ||
        travelShort)
    {
        d->stallLatched = true;
    }
    return d->stallLatched;
}

/* One tick of the arrival check (see inPositionWindow in dev_servo.h).
 * `inside` is whether this tick has the trajectory at rest and the encoder
 * within the window; elapsedUs is the tick's length. True once it has been
 * inside for DEV_SERVO_IN_POSITION_DWELL_US without a break. */
static bool dev_servo_private_inPosition(dev_servo_channelData_S *d, bool inside, uint32_t elapsedUs)
{
    if (inside == false)
    {
        d->insideUs = 0U;
    }
    else if (elapsedUs >= (DEV_SERVO_IN_POSITION_DWELL_US - d->insideUs))
    {
        d->insideUs = DEV_SERVO_IN_POSITION_DWELL_US;
    }
    else
    {
        d->insideUs += elapsedUs;
    }
    return d->insideUs >= DEV_SERVO_IN_POSITION_DWELL_US;
}

/* One tick of the settling check (see inPositionWindow in dev_servo.h).
 * `restart` is whether there is nothing to judge: the trajectory is not at rest
 * on its target, or the axis is in position on it. `outside` is whether the
 * encoder is outside the window; inside but not yet in position, the clock
 * holds. elapsedUs is the tick's length. Returns the settling-timeout verdict,
 * which latches. */
static bool dev_servo_private_settlingGuard(dev_servo_channelData_S *d,
                                            const dev_servo_channelConfig_S *cfg,
                                            bool restart, bool outside, uint32_t elapsedUs)
{
    if (restart)
    {
        d->outsideUs = 0U;
    }
    else if (outside)
    {
        d->outsideUs = (d->outsideUs <= (0xFFFFFFFFU - elapsedUs)) ? (d->outsideUs + elapsedUs) : 0xFFFFFFFFU;
        if (d->outsideUs > cfg->settlingTimeUs)
        {
            d->settlingLatched = true;
        }
    }
    else
    {
        /* inside, not yet for long enough */
    }
    return d->settlingLatched;
}

/* One tick of the integral term; returns Ki*∫err (counts/s).
 *
 * The integral exists for ONE job: a steady error that the proportional term
 * can only reduce, never remove -- a sample pulling against the drive, which
 * leaves P alone standing off by load/Kp. It must not learn anything else.
 * Integrated unconditionally it also learns the TRANSIENT following error of
 * every ramp (the machine lags its trajectory while that accelerates), and
 * hands it back as overshoot when the move stops: 3.7 um with Ki 0, 16.2 um
 * with Ki 12.5 and 50.8 um with Ki 50 on the bench (2400 counts/mm, Kp 10,
 * a 10 mm move at 5 mm/s and 50 mm/s^2).
 *
 * So it accumulates only once the trajectory has held a steady velocity --
 * cruise, a hold, a parked target -- for DEV_SERVO_INTEGRAL_SETTLE_TAUS
 * closed-loop time constants, by when the ramp's transient has decayed and
 * whatever error is left is a steady one. While the trajectory accelerates
 * (ramps, the braking curve, a waveform) it is FROZEN, not cleared: a load
 * learned at cruise is still there when the move stops, so the term keeps
 * holding against it. And it never grows while the command is clamped at
 * maxVelocity in the direction it would push (conditional integration), so a
 * saturated stretch cannot wind it up either. integralLimit stays as a
 * backstop on its authority. */
static float dev_servo_private_integrate(dev_servo_channelData_S *d,
                                         const dev_servo_channelConfig_S *cfg,
                                         float error, float feedVel, float kp,
                                         bool steady, uint32_t elapsedUs, float dt)
{
    if (cfg->kiNum == 0)
    {
        d->integral = 0.0f;
        return 0.0f;
    }
    const float ki = (float)cfg->kiNum / (float)cfg->kiDen;

    if (steady == false)
    {
        d->steadyUs = 0U;
    }
    else if (d->steadyUs <= (0xFFFFFFFFU - elapsedUs))
    {
        d->steadyUs += elapsedUs;
    }
    else
    {
        d->steadyUs = 0xFFFFFFFFU;
    }

    const float settleUs = (kp > 0.0f) ? ((DEV_SERVO_INTEGRAL_SETTLE_TAUS * 1000000.0f) / kp) : 0.0f;
    if ((float)d->steadyUs >= settleUs)
    {
        float candidate = d->integral + (error * dt);
        const float maxIntegral = (float)cfg->integralLimit / ki;
        if (candidate > maxIntegral) { candidate = maxIntegral; }
        if (candidate < -maxIntegral) { candidate = -maxIntegral; }
        const float maxVel = (float)cfg->maxVelocity;
        const float unclamped = feedVel + (kp * error) + (ki * candidate);
        const bool saturated = ((unclamped > maxVel) && (error > 0.0f)) ||
                               ((unclamped < -maxVel) && (error < 0.0f));
        if (saturated == false)
        {
            d->integral = candidate;
        }
    }
    return ki * d->integral;
}

/* Reset all dynamic state to "holding at the current encoder position". */
static void dev_servo_private_resync(dev_servo_channel_E ch, int32_t pos)
{
    dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];
    dev_servo_private_snapSetpoint(d, pos);
    d->setpointVel = 0.0f;
    d->integral = 0.0f;
    d->steadyUs = 0U;
    d->commandedVel = 0.0f;
    d->stallBandCount = 0U;
    dev_servo_private_travelCheckpoint(d, pos);
    d->stallLatched = false;
    d->outsideUs = 0U;
    d->settlingLatched = false;
}

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
bool dev_servo_waveShapeFromWire(uint8_t wire, dev_servo_wave_E *shape)
{
    if (shape == NULL)
    {
        return false;
    }
    bool known = true;
    switch (wire)
    {
    case (uint8_t)DEV_SERVO_WAVE_SINE:
        *shape = DEV_SERVO_WAVE_SINE;
        break;
    case (uint8_t)DEV_SERVO_WAVE_TRIANGLE:
        *shape = DEV_SERVO_WAVE_TRIANGLE;
        break;
    default:
        known = false;
        break;
    }
    return known;
}

void dev_servo_init(int lock, int32_t maxVelocityCounts, int32_t maxAccelCounts,
                    int32_t encoderStepsPerMM, int32_t servoStepsPerMM)
{
    const float countsPerPulse = ((encoderStepsPerMM > 0) && (servoStepsPerMM > 0))
                                     ? ((float)encoderStepsPerMM / (float)servoStepsPerMM)
                                     : 1.0f;
    dev_servo_data.lock = lock;
    dev_servo_encoderStepsPerMM = (encoderStepsPerMM > 0) ? encoderStepsPerMM : 0;
    for (dev_servo_channel_E ch = (dev_servo_channel_E)0; ch < DEV_SERVO_CHANNEL_COUNT; ch++)
    {
        /* Seed the active config from the compile-time defaults, then overlay the
         * machine-profile limits (already in encoder counts). A non-positive limit
         * means the profile is unprovisioned => keep the gentle default. */
        dev_servo_channelConfig[ch] = dev_servo_channelConfigDefault[ch];
        float steadyAccel = DEV_SERVO_STEADY_ACCEL_DEFAULT;
        if (encoderStepsPerMM > 0)
        {
            /* The speeds and accelerations, at this encoder's scale. The
             * fallback envelope first: the profile's own limits, below,
             * replace it when it has them. */
            dev_servo_channelConfig[ch].maxVelocity =
                dev_servo_private_countsFromUm(DEV_SERVO_FALLBACK_VELOCITY_UM_S, encoderStepsPerMM);
            dev_servo_channelConfig[ch].maxAccel =
                dev_servo_private_countsFromUm(DEV_SERVO_FALLBACK_ACCEL_UM_S2, encoderStepsPerMM);
            dev_servo_channelConfig[ch].integralLimit =
                dev_servo_private_countsFromUm(DEV_SERVO_INTEGRAL_LIMIT_UM_S, encoderStepsPerMM);
            steadyAccel = ((float)DEV_SERVO_STEADY_ACCEL_NM_S2 * (float)encoderStepsPerMM) / 1000000.0f;
        }
        if (maxVelocityCounts > 0) { dev_servo_channelConfig[ch].maxVelocity = maxVelocityCounts; }
        if (maxAccelCounts > 0) { dev_servo_channelConfig[ch].maxAccel = maxAccelCounts; }
        if (encoderStepsPerMM > 0)
        {
            dev_servo_channelConfig[ch].stallCeiling =
                dev_servo_private_countsFromUm(DEV_SERVO_STALL_CEILING_UM, encoderStepsPerMM);
            dev_servo_channelConfig[ch].stallBand =
                dev_servo_private_countsFromUm(DEV_SERVO_STALL_BAND_UM, encoderStepsPerMM);
            dev_servo_channelConfig[ch].stallTravel =
                dev_servo_private_countsFromUm(DEV_SERVO_STALL_TRAVEL_UM, encoderStepsPerMM);
            dev_servo_channelConfig[ch].inPositionWindow =
                dev_servo_private_windowCounts(DEV_SERVO_IN_POSITION_WINDOW_UM, encoderStepsPerMM);
        }

        dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];
        const int32_t pos = HAL_encoder_value(dev_servo_channelConfig[ch].encoderChannel);
        d->req.enabled = false;
        d->req.holdHere = false;
        d->req.mode = DEV_SERVO_MODE_IDLE;
        d->req.target = pos;
        d->req.feedrate = dev_servo_channelConfig[ch].maxVelocity;
        d->req.targetVel = 0;
        d->req.speedLimit = DEV_SERVO_SPEED_UNLIMITED;
        d->req.frame = 0U;
        d->req.origin = pos;
        d->out.position = pos;
        d->out.velocity = 0;
        d->out.followingError = 0;
        d->out.atTarget = true;
        d->out.stalled = false;
        d->out.settlingTimedOut = false;
        d->out.ready = false; /* not ready until the cog has run a control tick */
        d->out.setpoint = (float)pos;
        d->out.setpointVel = 0.0f;
        d->out.setpointAccel = 0.0f;
        d->out.setpointUs = HAL_time_getUs();
        d->velActive = false;
        d->lastCw = true;
        d->countsPerPulse = countsPerPulse;
        d->steadyAccel = steadyAccel;
        dev_servo_private_resync(ch, pos);
        /* The drive starts disabled, but the enable output is NOT written here:
         * init runs on the MAIN cog, and only the MOTOR cog may drive the pin
         * (see dev_servo_private_applyEnable). The first control tick drives it
         * inactive, before any tick can start a pulse train. */
        d->enaLevel = (uint8_t)DEV_SERVO_ENA_UNKNOWN;
    }
}

/* One cycle of phase, as a wrapping 32-bit accumulator. */
#define DEV_SERVO_PHASE_ONE_CYCLE 4294967296.0f

/* A waveform runs in two segments, both through the shared follower
 * (dev_servo_private_follow), which passes the desired trajectory through
 * unchanged wherever the machine's speed and acceleration allow it and catches
 * up at the acceleration limit wherever they do not.
 *
 * It starts at rest at a PEAK -- where the carriage is -- and ends there after
 * whole cycles: a cosine, which asks for no jump in speed at either end, so a
 * feasible wave is followed exactly from its first tick. (Started at its
 * centre, a sinusoid would ask a carriage at rest for its full speed at once.)
 * After the last cycle the desired position is that peak at rest. */
typedef enum
{
    DEV_SERVO_WAVE_RUN = 0, /* the cycles, evaluated from phase                 */
    DEV_SERVO_WAVE_SETTLE   /* after the last cycle: rest where it started */
} dev_servo_waveSegment_E;
#define DEV_SERVO_PI 3.14159265358979f

/* Peak rate and peak acceleration a shape demands at amplitude A and frequency f. */
/* Solve ONE traverse: can the machine cover 2A in `tau` seconds with this
 * profile, and if so what share of it is spent ramping?
 *
 * Each traverse is solved on its own because skew and dwell make the two
 * halves different lengths. A cycle can be perfectly achievable going down and
 * impossible coming back up, and approving it on an average would run a
 * profile the specimen never saw. */
static bool dev_servo_private_solveTraverse(dev_servo_wave_E shape, float amplitude, float tau,
                                            float maxVel, float maxAccel, float *ramp)
{
    *ramp = 0.0f;
    if ((tau <= 0.0f) || (amplitude <= 0.0f))
    {
        return false;
    }

    if (shape == DEV_SERVO_WAVE_TRIANGLE)
    {
        /* 2A = v*tau - v^2/a, with the ramp time v/a. Writing r for the ramp's
         * share of tau collapses the whole profile onto r alone:
         *     r = (1 - sqrt(1 - 8A/(a*tau^2))) / 2
         * and the traverse is feasible exactly when that root is real -- i.e.
         * when a*tau^2 >= 8A. r -> 0.5 is a pure triangular rate with no
         * cruise at all; smaller r is a longer cruise. */
        const float k = (8.0f * amplitude) / (maxAccel * tau * tau);
        if (k > 1.0f)
        {
            return false;
        }
        const float r = 0.5f * (1.0f - sqrtf(1.0f - k));
        if ((maxAccel * tau * r) > maxVel)
        {
            return false;
        }
        *ramp = r;
        return true;
    }

    /* Half-cosine over tau covering 2A: x = A*cos(pi*t/tau), so the peak rate
     * is pi*A/tau and the peak acceleration pi^2*A/tau^2. */
    const float peakVel = (DEV_SERVO_PI * amplitude) / tau;
    const float peakAccel = (DEV_SERVO_PI * DEV_SERVO_PI * amplitude) / (tau * tau);
    return (peakVel <= maxVel) && (peakAccel <= maxAccel);
}

/* Lay out one cycle and decide whether the machine can run it.
 *
 * Everything the tick needs is reduced to fractions of a period here, once, so
 * the 1 kHz loop does no division and no square root. */
static bool dev_servo_private_planWaveform(float maxVel, float maxAccel,
                                           const dev_servo_waveform_S *wf, float *fracHigh,
                                           float *fracDown, float *fracLow, float *fracUp,
                                           float *rampDown, float *rampUp)
{
    if ((wf == NULL) || (wf->amplitudeCounts <= 0) || (wf->freqMicroHz == 0U) ||
        (wf->cycles == 0U) || (wf->skewPerMille == 0U) || (wf->skewPerMille >= 1000U))
    {
        return false;
    }
    if (!dev_servo_waveformShapeKnown(wf))
    {
        return false;
    }

    /* Judged at the highest frequency it reaches, where its speed and
     * acceleration peak -- for a chirp, whichever end that is. */
    const uint32_t planFreq = (wf->endFreqMicroHz > wf->freqMicroHz) ? wf->endFreqMicroHz : wf->freqMicroHz;
    const float periodS = 1000000.0f / (float)planFreq;
    const float highS = (float)wf->dwellHighUs / 1000000.0f;
    const float lowS = (float)wf->dwellLowUs / 1000000.0f;
    const float traverseS = periodS - highS - lowS;
    if (traverseS <= 0.0f)
    {
        return false; /* the holds asked for more than the whole period */
    }

    const float amplitude = (float)wf->amplitudeCounts;
    const float tauDown = traverseS * ((float)wf->skewPerMille / 1000.0f);
    const float tauUp = traverseS - tauDown;
    /* A request may bring a speed limit of its own, below the one it is
     * judged against. */
    const float ceiling = ((wf->maxVelocityCounts > 0) && ((float)wf->maxVelocityCounts < maxVel))
                              ? (float)wf->maxVelocityCounts
                              : maxVel;

    if (!dev_servo_private_solveTraverse(wf->shape, amplitude, tauDown, ceiling, maxAccel, rampDown))
    {
        return false;
    }
    if (!dev_servo_private_solveTraverse(wf->shape, amplitude, tauUp, ceiling, maxAccel, rampUp))
    {
        return false;
    }

    *fracHigh = highS / periodS;
    *fracDown = tauDown / periodS;
    *fracLow = lowS / periodS;
    *fracUp = tauUp / periodS;
    return true;
}

/* A normalised TRAVERSE: u in [0,1] -> share of the peak-to-peak distance
 * covered, with zero slope at both ends so it can be joined to a dwell (or to
 * rest) without a velocity step.
 *
 * `ramp` is the share of the traverse spent accelerating, and is the ONLY
 * parameter a trapezoid needs -- the cruise rate, the ramp time and the
 * distances all follow from it, which is why it is solved once at accept time
 * rather than per tick. */
static float dev_servo_private_traverse(dev_servo_wave_E shape, float ramp, float u)
{
    if (shape == DEV_SERVO_WAVE_TRIANGLE)
    {
        /* Trapezoidal rate. A literal triangle reverses velocity instantly at
         * the corners, which demands infinite acceleration; this is the
         * deliverable realisation of "constant strain rate", and the rounding
         * it puts on each corner is `ramp` wide. */
        const float flat = 1.0f - ramp;
        if (ramp <= 0.0f)
        {
            return u; /* degenerate: pure cruise */
        }
        if (u < ramp)
        {
            return (u * u) / (2.0f * ramp * flat);
        }
        if (u <= flat)
        {
            return (u - (0.5f * ramp)) / flat;
        }
        const float w = 1.0f - u;
        return 1.0f - ((w * w) / (2.0f * ramp * flat));
    }
    /* Half-cosine: smooth, and with no dwell and no skew the whole cycle is
     * exactly A*cos(2*pi*phase) -- the plain sinusoid falls out of the template
     * rather than being a separate case. */
    return 0.5f * (1.0f - cosf(DEV_SERVO_PI * u));
}

/* The waveform's EXCURSION FROM ITS CENTRE at a given phase.
 *
 * Excursion, not absolute position, precisely so that the caller can difference
 * two phases on small numbers. The centre can be 24,576,000 counts out at the
 * far end of the machine, where a float's ulp is 2 counts; differencing two
 * absolute positions there would fold a rounding error into a per-tick
 * displacement of only ~63 counts.
 *
 * The cycle, in phase order from 0:
 *     [ hold at +A ] [ traverse down ] [ hold at -A ] [ traverse up ]
 */
static float dev_servo_private_waveExcursion(const dev_servo_channelData_S *d, float phase)
{
    const float amplitude = (float)d->req.wave.amplitudeCounts;
    const dev_servo_wave_E shape = d->req.wave.shape;

    float p = phase;
    if (p < d->waveFracHigh)
    {
        return amplitude; /* held at the top */
    }
    p -= d->waveFracHigh;

    if (p < d->waveFracDown)
    {
        const float u = p / d->waveFracDown;
        return amplitude - (2.0f * amplitude * dev_servo_private_traverse(shape, d->waveRampDown, u));
    }
    p -= d->waveFracDown;

    if (p < d->waveFracLow)
    {
        return -amplitude; /* held at the bottom */
    }
    p -= d->waveFracLow;

    if (d->waveFracUp <= 0.0f)
    {
        return -amplitude;
    }
    float u = p / d->waveFracUp;
    if (u > 1.0f)
    {
        u = 1.0f; /* the last partial tick of the cycle */
    }
    return -amplitude + (2.0f * amplitude * dev_servo_private_traverse(shape, d->waveRampUp, u));
}

/* A fraction of a cycle, [0, 1), as phase (2^32 to the cycle). Converted at
 * half scale and doubled: FlexC turns a float into an integer through a signed
 * 32-bit one, which saturates at 2^31 - 1, so any phase of half a cycle or
 * more converted directly comes out as half a cycle. */
static uint32_t dev_servo_private_phaseOfFraction(float fraction)
{
    return ((uint32_t)(fraction * 2147483648.0f)) << 1;
}

/* How far the phase advances in `elapsedUs`, EXACTLY.
 *
 * The obvious `(uint32_t)(freqHz * dt * 2^32)` throws away the fraction of a
 * phase unit every single tick, always in the same direction. At 1 Hz on a 1 ms
 * tick it loses 0.296 units per tick, which is 1.9 um of position error after
 * an hour and 45.7 um after a day (amplitude 10000 counts) -- a fatigue run is
 * exactly the case where that matters, and exactly the case nobody tests.
 *
 * There is no need to approximate at all. The increment is
 *
 *     freqMicroHz * elapsedUs * 2^32 / 1e12
 *
 * and 1e12 = 2^12 * 5^12, so the 2^12 cancels and the ratio is EXACTLY
 * 2^20 / 5^12 -- two integers. Dividing by 5^12 and carrying the remainder
 * into the next tick makes the accumulated phase exact for all time, whatever
 * the tick jitter. Measured over 24 h of jittered ticks: 0.047 phase units,
 * which is the bounded sub-LSB carry rather than drift.
 *
 * Every intermediate is proved below to fit in 64 bits, and no 64-bit ternary
 * appears here -- FlexC miscompiles `dest64 = cond ? A : B`, dropping the high
 * word. Only 64-bit multiply and divide, which it compiles correctly. */
#define DEV_SERVO_PHASE_NUM 1048576U  /* 2^20 */
#define DEV_SERVO_PHASE_DEN 244140625U /* 5^12 */

static uint32_t dev_servo_private_phaseStep(dev_servo_channelData_S *d, uint32_t freqMicroHz,
                                            uint32_t elapsedUs)
{
    /* Split so that every intermediate OUTSIDE the 64-bit helper fits in 32
     * bits, which is not a style preference: FlexC cannot compile a NAMED
     * 64-bit local (see lib_utility_muldivmod64_unsigned), and this needs to
     * carry a remainder between statements. The helper reaches the P2's CORDIC
     * instead (QMUL then SETQ+QDIV), which is also faster than a software
     * 64-bit divide would have been.
     *
     *     n = freq * elapsed            = q * 5^12 + r
     *     n * 2^20 / 5^12               = q * 2^20 + (r * 2^20 + carry) / 5^12
     */
    uint32_t r = 0U;
    const uint32_t q = lib_utility_muldivmod64_unsigned(freqMicroHz, elapsedUs,
                                                        DEV_SERVO_PHASE_DEN, &r);
    uint32_t rem = 0U;
    uint32_t qFrac = lib_utility_muldivmod64_unsigned(r, DEV_SERVO_PHASE_NUM,
                                                      DEV_SERVO_PHASE_DEN, &rem);

    /* Carry the fraction this tick could not represent into the next one. Both
     * terms are below 5^12, so the sum cannot overflow and at most one whole
     * unit is ever carried out. */
    uint32_t carried = rem + d->phaseRemainder;
    if (carried >= DEV_SERVO_PHASE_DEN)
    {
        carried -= DEV_SERVO_PHASE_DEN;
        qFrac++;
    }
    d->phaseRemainder = carried;

    /* q is WHOLE cycles per tick. More than one is a waveform that was never
     * sampled at all; feasibility rejects those long before here, so this is a
     * guard against absurd input rather than a working path. */
    if (q >= 4096U)
    {
        return 0xFFFFFFFFU;
    }
    const uint32_t whole = q * DEV_SERVO_PHASE_NUM;
    if (qFrac > (0xFFFFFFFFU - whole))
    {
        return 0xFFFFFFFFU;
    }
    return whole + qFrac;
}

static void dev_servo_private_oscillate(dev_servo_channelData_S *d, float dt, uint32_t elapsedUs,
                                        float *pos, float *vel)
{
    /* The template is evaluated `waveOffset` in, so the wave starts at its
     * centre; the wrap of wavePhase itself still marks each whole cycle. */
    const float phase = (float)(d->wavePhase + d->waveOffset) / DEV_SERVO_PHASE_ONE_CYCLE; /* [0,1) */

    /* Advance first, so the tick's END phase is known and the velocity below
     * can be the interval's true average. The wrap IS the cycle boundary --
     * no modulo, no elapsed counter. */
    /* A chirp's frequency at the MIDDLE of this tick: the phase it gains is
     * then exact to second order, so the sweep's whole cycles still end it at
     * rest where it started. */
    uint32_t freq = d->req.wave.freqMicroHz;
    if (d->req.wave.endFreqMicroHz != 0U)
    {
        float t = d->chirpElapsedS + (0.5f * dt);
        if (t > d->chirpSpanS) { t = d->chirpSpanS; }
        freq = (uint32_t)(((float)d->req.wave.freqMicroHz + (d->chirpSlopeMicroHzPerS * t)) + 0.5f);
        d->chirpElapsedS += dt;
    }
    const uint32_t step = dev_servo_private_phaseStep(d, freq, elapsedUs);
    const uint32_t next = d->wavePhase + step;
    const float nextPhase = (float)(next + d->waveOffset) / DEV_SERVO_PHASE_ONE_CYCLE;

    const float excursion = dev_servo_private_waveExcursion(d, phase);
    *pos = (float)d->req.wave.centreCounts + excursion;

    /* Command the AVERAGE velocity across the tick, not the instantaneous
     * velocity at its start.
     *
     * They differ by `a*dt/2`, and that difference is not noise: it is a bias
     * of one sign for the whole half cycle, so the position loop has to stand
     * off by `a*dt/(2*kp)` to generate it -- a standing tracking error of
     * ~25 counts (3 um) on this machine, present even against a perfect plant.
     * Differencing the evaluated waveform removes it exactly, for any shape,
     * and leaves the proportional term with nothing to do but reject real
     * disturbances. The wave is periodic in phase, so this stays exact across
     * the wrap. */
    *vel = (dev_servo_private_waveExcursion(d, nextPhase) - excursion) / dt;

    if (next < d->wavePhase)
    {
        d->waveCyclesDone++;
    }
    d->wavePhase = next;
}

/* The shared follower: turn a DESIRED trajectory -- `want` at the start of
 * this tick, moving at `wantVel` across it -- into the commanded setpoint, so
 * the machine is never asked for more than `maxVel` (maxVelocity, or the speed
 * limit under it) or its acceleration limit.
 *
 * Where the desired trajectory is within them the follower passes it through
 * unchanged, so a feasible trajectory is followed exactly. Where it is not --
 * a sinusoid joined at its centre from rest -- it asks for the desired speed
 * plus a correction that closes the gap no faster than half the acceleration
 * budget could brake it again, and leaves the caller's accel-limited profiler
 * to deliver that. The other half of the budget is left for following the
 * trajectory's own changes of speed while it catches up.
 *
 * Returns true when it passed the trajectory through (the setpoint is set);
 * false when the caller must profile toward `*desiredVel`. */
static bool dev_servo_private_follow(dev_servo_channelData_S *d, const dev_servo_channelConfig_S *cfg,
                                     float maxVel, float want, float wantVel, float dt, float *desiredVel)
{
    const float maxDv = (float)cfg->maxAccel * dt;
    /* Where the commanded setpoint is at the start of this tick. A passed
     * through tick sets it at its own start and moves it no further, so it
     * ended where that tick's trajectory did. */
    const float here = d->followPassed
                           ? d->followEnd
                           : ((float)d->setpointCounts + ((float)d->setpointNano * 1.0e-9f));
    const float gap = want - here;
    /* "Within the limits" with room for rounding: to join, within half a
     * count, plus one float step of the position far down the machine where a
     * float is coarser than a count; and 5% on the change of speed, which a trajectory planned
     * right at the acceleration limit meets exactly and float noise crosses. */
    const float onTrack = 0.5f + (fabsf(want) * 1.2e-7f);
    /* Once passing through, the setpoint IS the trajectory every tick, so only
     * its speed can leave the limits; the position check is for joining. */
    const bool onIt = d->followPassed || (fabsf(gap) <= onTrack);
    if (onIt && (fabsf(wantVel - d->setpointVel) <= (maxDv * 1.05f)) && (fabsf(wantVel) <= maxVel))
    {
        dev_servo_private_loadSetpoint(d, want);
        d->setpointVel = wantVel;
        d->followPassed = true;
        d->followEnd = want + (wantVel * dt);
        return true;
    }
    if (d->followPassed)
    {
        /* Leaving pass-through: put the setpoint where that tick ended, so
         * the profiler continues from there rather than from its start. */
        dev_servo_private_loadSetpoint(d, here);
        d->followPassed = false;
    }
    float close = sqrtf((float)cfg->maxAccel * fabsf(gap)); /* sqrt(2 * (a/2) * |gap|) */
    const float landing = fabsf(gap) / dt;
    if (landing < close) { close = landing; }
    float v = wantVel + ((gap >= 0.0f) ? close : -close);
    if (v > maxVel) { v = maxVel; }
    if (v < -maxVel) { v = -maxVel; }
    *desiredVel = v;
    return false;
}

void dev_servo_run(void)
{
    for (dev_servo_channel_E ch = (dev_servo_channel_E)0; ch < DEV_SERVO_CHANNEL_COUNT; ch++)
    {
        const dev_servo_channelConfig_S *const cfg = &dev_servo_channelConfig[ch];
        dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];

        /* Snapshot the request under lock (commands come from another cog). */
        DEV_SERVO_LOCK_REQ_BLOCK();
        bool enabled = d->req.enabled;
        const bool holdHere = d->req.holdHere;
        const bool holdTarget = holdHere && (d->req.seq == d->req.holdSeq);
        const bool stopping = d->req.stopThenDisable;
        const dev_servo_mode_E mode = stopping ? DEV_SERVO_MODE_VELOCITY : d->req.mode;
        int32_t target = d->req.target;
        int32_t feedrate = d->req.feedrate;
        const int32_t targetVel = stopping ? 0 : d->req.targetVel;
        const bool openLoop = (mode == DEV_SERVO_MODE_POSITION) && d->req.openLoop;
        uint32_t seq = d->req.seq;
        bool nextValid = d->req.nextValid && (mode == DEV_SERVO_MODE_POSITION) && (openLoop == false);
        const int32_t nextTarget = d->req.nextTarget;
        const int32_t nextFeedrate = d->req.nextFeedrate;
        const uint32_t frame = d->req.frame;
        const int32_t speedLimit = d->req.speedLimit;
        DEV_SERVO_LOCK_REL();

        const int32_t pos = HAL_encoder_value(cfg->encoderChannel); /* the one source of truth */

        /* Measured tick period: a fixed nominal dt is wrong whenever the tick
         * actually drifts (SIL poll-sleep, real-world jitter), which corrupts the
         * feedforward velocity. Measure it and guard the first tick / outliers. */
        const uint32_t nowUs = HAL_time_getUs();
        uint32_t elapsedUs = nowUs - d->lastTickUs; /* wrap-safe (uint32) */
        d->lastTickUs = nowUs;
        if ((elapsedUs == 0U) || (elapsedUs > 100000U))
        {
            elapsedUs = cfg->loopPeriodUs;
        }
        const float dt = (float)elapsedUs / 1000000.0f;

        /* A stop-then-disable disables once the trajectory is at rest, or at
         * once on a drive that is not following it. */
        if (stopping && ((fabsf(d->setpointVel) < 1.0f) || d->stallLatched))
        {
            DEV_SERVO_LOCK_REQ_BLOCK();
            if (d->req.stopThenDisable)
            {
                /* Left holding still, so enabling again starts no old move. */
                d->req.enabled = false;
                d->req.stopThenDisable = false;
                d->req.mode = DEV_SERVO_MODE_VELOCITY;
                d->req.targetVel = 0;
                enabled = false;
            }
            DEV_SERVO_LOCK_REL();
        }

        if (enabled == false)
        {
            /* Pulses stop first, then the drive is disabled. */
            dev_servo_private_applyVelocity(ch, 0.0f);
            dev_servo_private_applyEnable(ch, false);
            dev_servo_private_resync(ch, pos);
            DEV_SERVO_LOCK_REQ_BLOCK();
            d->out.position = pos;
            d->out.velocity = 0;
            d->out.followingError = 0;
            /* Disabled => nothing outstanding, but only if no command landed
             * mid-tick (that command's target has not been evaluated yet). */
            d->out.atTarget = (d->req.seq == seq);
            d->out.stalled = false;
            d->out.settlingTimedOut = false;
            d->out.ready = true; /* disabled but alive — the loop is still ticking */
            d->out.setpoint = (float)pos;
            d->out.setpointVel = 0.0f;
            d->out.setpointAccel = 0.0f;
            d->out.setpointUs = nowUs;
            DEV_SERVO_LOCK_REL();
            d->wasOpenLoop = false;
            d->insideUs = 0U;
            continue;
        }

        if (holdHere)
        {
            /* The drive has just been enabled: it holds here, unless a command
             * has been given since, including one that landed after the
             * snapshot. Either way the trajectory starts from the encoder. */
            DEV_SERVO_LOCK_REQ_BLOCK();
            if (holdTarget && (d->req.seq == seq))
            {
                d->req.target = pos;
                target = pos;
            }
            d->req.holdHere = false;
            DEV_SERVO_LOCK_REL();
            dev_servo_private_resync(ch, pos);
        }

        if (d->wasOpenLoop && (openLoop == false))
        {
            /* Leaving an open-loop move. Its trajectory counted PULSES, and
             * where the encoder ended up is the only position the closed loop
             * may trust, so the setpoint restarts there -- otherwise the first
             * closed-loop tick would drag the carriage back by however far the
             * pulses and the encoder disagreed. */
            dev_servo_private_resync(ch, pos);
        }
        d->wasOpenLoop = openLoop;

        /* Enable the drive before this tick can start a pulse train. */
        dev_servo_private_applyEnable(ch, true);

        const float maxVel = (float)cfg->maxVelocity;
        /* Stage 1 generates no trajectory faster than this; stage 2 keeps
         * maxVel, so the loop can still correct a carriage that lags. */
        const float vCeiling = dev_servo_private_speedCeiling(cfg, speedLimit);
        /* The setpoint velocity before stage 1 moves it: whether it changed
         * this tick is what the integral gate asks (see _integrate). */
        const float spVelBefore = d->setpointVel;

        /* ---- Handover to a staged move ----
         * Once this tick would carry the trajectory onto (or past) the running
         * move's target -- or it has come to rest there -- the staged move
         * becomes the running one before anything else is computed, so the
         * setpoint carries on toward the new target with its speed intact. A
         * new seq keeps the old target's arrival from being reported for it. */
        if (nextValid)
        {
            const float here = (float)d->setpointCounts + ((float)d->setpointNano * 1.0e-9f);
            const float remaining = (float)target - here;
            const bool reachesThisTick =
                ((remaining * d->setpointVel) >= 0.0f) && (fabsf(remaining) <= (fabsf(d->setpointVel) * dt));
            const bool restsThere =
                (fabsf(remaining) <= (float)cfg->inPositionWindow) && (fabsf(d->setpointVel) < 1.0f);
            if (reachesThisTick || restsThere)
            {
                DEV_SERVO_LOCK_REQ_BLOCK();
                if ((d->req.seq == seq) && d->req.nextValid)
                {
                    d->req.target = d->req.nextTarget;
                    d->req.feedrate = d->req.nextFeedrate;
                    d->req.nextValid = false;
                    d->req.seq++;
                    d->req.handovers++;
                    target = d->req.target;
                    feedrate = d->req.feedrate;
                    seq = d->req.seq;
                }
                DEV_SERVO_LOCK_REL();
                nextValid = false;
            }
        }

        /* ---- Stage 1: trajectory generator -> (setpointVel, setpointPos) ---- */
        float desiredSpVel = 0.0f;
        bool atTarget = false;
        /* The trajectory is at rest on its target: from here the encoder has
         * the settling time to be in position (see inPositionWindow). */
        bool trajectoryArrived = false;
        /* Whether this tick's setpoint was written directly (a trajectory the
         * follower passed through) rather than profiled toward a speed. */
        bool evaluated = false;
        int32_t profileTarget = target;
        const float profileCruise = ((float)feedrate < vCeiling) ? (float)feedrate : vCeiling;

        if (mode == DEV_SERVO_MODE_OSCILLATE)
        {
            /* What the wave wants this tick: the cycles, evaluated from phase
             * (so there is no accumulator to drift), then rest where it began. */
            float want = (float)target;
            float wantVel = 0.0f;
            if (d->waveSegment == (uint8_t)DEV_SERVO_WAVE_RUN)
            {
                dev_servo_private_oscillate(d, dt, elapsedUs, &want, &wantVel);
                if (d->waveCyclesDone >= d->req.wave.cycles)
                {
                    /* Whole cycles done, back at the starting peak. Stop
                     * evaluating HERE: letting the phase run on leaves a phantom
                     * setpoint walking away from a machine that should be parking. */
                    d->waveSegment = (uint8_t)DEV_SERVO_WAVE_SETTLE;
                }
            }
            evaluated = dev_servo_private_follow(d, cfg, vCeiling, want, wantVel, dt, &desiredSpVel);
            if (evaluated && (d->waveSegment == (uint8_t)DEV_SERVO_WAVE_RUN))
            {
                d->waveLocked = true;
            }
            if ((d->waveSegment == (uint8_t)DEV_SERVO_WAVE_SETTLE) && evaluated)
            {
                trajectoryArrived = true;
                if (dev_servo_private_iabs(target - pos) <= cfg->inPositionWindow)
                {
                    atTarget = true; /* the waveform is done: at rest where it started */
                }
            }
        }

        if (mode == DEV_SERVO_MODE_VELOCITY)
        {
            desiredSpVel = (float)targetVel;
            if (desiredSpVel > vCeiling) { desiredSpVel = vCeiling; }
            if (desiredSpVel < -vCeiling) { desiredSpVel = -vCeiling; }
        }
        else if ((!evaluated) && (mode != DEV_SERVO_MODE_OSCILLATE))
        {
            const float posNow =
                (float)d->setpointCounts + ((float)d->setpointNano * 1.0e-9f);
            const float dist = (float)profileTarget - posNow; /* remaining (setpoint frame) */
            const float adist = fabsf(dist);
            const float cruise = profileCruise; /* 1..maxVelocity, under any speed limit */
            const float accel = (float)cfg->maxAccel;
            /* The speed to arrive at. Zero unless a staged move follows in the
             * same direction: then the slower of the two feedrates, and no more
             * than the next move could still stop from within its own length,
             * since nothing may follow it. */
            float exitVel = 0.0f;
            if (nextValid && (mode == DEV_SERVO_MODE_POSITION))
            {
                const float after = (float)nextTarget - (float)target;
                if ((after != 0.0f) && ((after > 0.0f) == (dist >= 0.0f)))
                {
                    exitVel = (cruise < (float)nextFeedrate) ? cruise : (float)nextFeedrate;
                    const float vNextStop = sqrtf(2.0f * accel * fabsf(after));
                    if (vNextStop < exitVel) { exitVel = vNextStop; }
                }
            }
            /* The fastest speed to END this tick at from which the setpoint can
             * still brake to the exit speed by the target -- judged from where
             * the tick leaves it, not where the tick starts. The tick advances
             * by the average of its start and end speeds, v0 and v1, so it
             * leaves d - (v0 + v1)*dt/2 to go; braking from v1 to the exit
             * speed takes (v1^2 - exit^2)/2a of that, and braking to rest in
             * whole ticks up to a*dt^2/8 more. Solved for v1, with h = a*dt/2:
             *
             *     v1 = sqrt(h^2 + exit^2 + 2a*(d - margin) - a*v0*dt) - h
             *
             * Judged from the distance at the start of the tick instead, every
             * stop begins a tick late and carries the setpoint a tick of travel
             * past the target before it turns back. A tick never passes the
             * target either: (v0 + v1)*dt/2 <= d is part of the same bound, so
             * the law lands on the target with no reach cap and no singularity.
             * Arriving at speed hands over first (above). */
            const float halfDv = 0.5f * accel * dt;
            const float v0 = (dist >= 0.0f) ? d->setpointVel : -d->setpointVel; /* toward the target */
            const float margin = (exitVel > 0.0f) ? 0.0f : (0.125f * accel * dt * dt);
            const float radicand = (halfDv * halfDv) + (exitVel * exitVel) + (2.0f * accel * (adist - margin)) -
                                   (accel * v0 * dt);
            const float vBrake = (radicand > (halfDv * halfDv)) ? (sqrtf(radicand) - halfDv) : 0.0f;
            const float speed = (cruise < vBrake) ? cruise : vBrake;
            desiredSpVel = (dist >= 0.0f) ? speed : -speed;

            const int32_t window = cfg->inPositionWindow;
            /* Open loop has no encoder truth to arrive by: it has arrived when
             * its own trajectory has, and it is not judged on settling. Nor is
             * the hold a drive starts in (IDLE): no move was commanded, and a
             * stepper drive snaps to its nearest detent as it is enabled. */
            const int32_t arriveFrom = openLoop ? d->setpointCounts : pos;
            if (fabsf(d->setpointVel) < 1.0f)
            {
                trajectoryArrived = (mode == DEV_SERVO_MODE_POSITION) && (openLoop == false) &&
                                    (fabsf((float)profileTarget - posNow) <= (float)window);
                if (dev_servo_private_iabs(profileTarget - arriveFrom) <= window)
                {
                    atTarget = true; /* in position, and the profile has wound down */
                }
            }
        }

        /* What stage 2 feeds forward, and how far the setpoint moves this tick.
         * The advance is applied AFTER the error is taken, so the loop always
         * compares the machine against the setpoint at the START of the
         * interval -- the convention an evaluated trajectory gets for free. */
        float feedVel = d->setpointVel;
        if (evaluated == false)
        {
            /* Accel-limit the setpoint velocity toward the desired (trapezoid ramp). */
            const float maxDv = (float)cfg->maxAccel * dt;
            float dv = desiredSpVel - d->setpointVel;
            if (dv > maxDv) { dv = maxDv; }
            if (dv < -maxDv) { dv = -maxDv; }
            const float vStart = d->setpointVel;
            d->setpointVel += dv; /* velocity at the END of the interval */
            /* Command the interval AVERAGE, which is exactly the displacement
             * the setpoint makes this tick. Commanding the end velocity instead
             * drives the machine to the end-of-tick setpoint by the tick's
             * START, leaving it one tick of travel AHEAD of its own trajectory
             * -- 5 um at 5 mm/s, 24 um at 25 mm/s. */
            feedVel = 0.5f * (vStart + d->setpointVel);
        }

        /* ---- Stage 2: feedback = feedforward + Kp*err + Ki*∫err ---- */
        const float error = d->setpointPos - (float)pos;
        const float kp = (float)cfg->kpNum / (float)cfg->kpDen;

        const bool steady = (fabsf(d->setpointVel - spVelBefore) <= (d->steadyAccel * dt));
        /* Open loop learns nothing: the feedback is off, so its error is the
         * pulses and the encoder disagreeing, not a load to hold against. The
         * steady clock restarts too, so closed loop settles before it learns. */
        float iTerm = 0.0f;
        if (openLoop == false)
        {
            iTerm = dev_servo_private_integrate(d, cfg, error, feedVel, kp, steady, elapsedUs, dt);
        }
        else
        {
            d->steadyUs = 0U;
        }

        /* Open loop: the trajectory alone drives the pulses. */
        float cmdVel = openLoop ? feedVel : (feedVel + (kp * error) + iTerm);
        if (cmdVel > maxVel) { cmdVel = maxVel; }
        if (cmdVel < -maxVel) { cmdVel = -maxVel; }

        /* The error and the command are taken; the setpoint may now move on.
         * Before the park, so that parking stays the LAST word on it. */
        if (evaluated == false)
        {
            dev_servo_private_advanceSetpoint(d, feedVel, elapsedUs);
        }

        if (atTarget)
        {
            /* Park: stop pulsing, hold on the stepper's detent torque, snap the
             * setpoint to the target, and bleed the integral so a later move
             * starts clean. A carriage outside the window, pushed there or
             * passing through, re-engages the loop on the next tick. */
            cmdVel = 0.0f;
            d->setpointVel = 0.0f;
            dev_servo_private_snapSetpoint(d, profileTarget);
            d->integral = 0.0f;
        }

        /* ---- Apply, then advance the pulse engine (drives the SIL encoder). ---- */
        d->commandedVel = cmdVel;
        dev_servo_private_applyVelocity(ch, cmdVel);
        /* Encoder counts the pulses emitted since the last tick should give,
         * signed by the direction they were sent in (the travel check). */
        float pulsed = 0.0f;
        if (d->velActive)
        {
            uint32_t emitted = 0U; /* the engine's running total since the train started */
            (void)HAL_pulseOut_run(cfg->pulseChannel, &emitted);
            const uint32_t pulses = emitted - d->emittedLast; /* wrap-safe */
            d->emittedLast = emitted;
            pulsed = (float)pulses * d->countsPerPulse;
            if (d->lastCw == false)
            {
                pulsed = -pulsed;
            }
        }

        const bool inPosition = dev_servo_private_inPosition(d, atTarget, elapsedUs);

        DEV_SERVO_LOCK_REQ_BLOCK();
        /* The frame check. dev_servo_setPosition runs on another cog, and it
         * moves the encoder's frame and this channel's setpoint at different
         * moments. A tick that overlapped it may have read the encoder in one
         * frame and the setpoint in the other, so its following error is the
         * frame shift, not a fault. Such a tick judges no stall, and if the
         * redefinition finished during it, the setpoint is put back into the
         * new frame: this tick's own writes may have overwritten it. */
        const uint32_t frameNow = d->req.frame;
        bool resynced = false;
        const bool oneFrame = (frameNow == frame) && ((frame & 1U) == 0U);
        if ((oneFrame == false) && ((frameNow & 1U) == 0U))
        {
            dev_servo_private_resync(ch, d->req.origin);
            resynced = true;
        }
        /* ---- Stall guard: the encoder isn't where the loop is driving it. ----
         * Not with the feedback off: an encoder that does not follow, or runs
         * backwards, is exactly what an open-loop move is used to find out, so
         * it must not fault the machine. Its band count and travel window
         * restart here, so the guard starts fresh when the feedback comes back. */
        bool stalled = d->stallLatched;
        bool settlingTimedOut = d->settlingLatched;
        if (openLoop)
        {
            d->stallBandCount = 0U;
            dev_servo_private_travelCheckpoint(d, pos);
            d->outsideUs = 0U;
        }
        else if (oneFrame)
        {
            stalled = dev_servo_private_stallGuard(d, cfg, error, pos, pulsed);
            settlingTimedOut =
                dev_servo_private_settlingGuard(d, cfg, (trajectoryArrived == false) || inPosition,
                                                atTarget == false, elapsedUs);
        }
        else
        {
            /* a frame shift is not a fault (above) */
        }
        d->out.position = pos;
        d->out.velocity = (int32_t)d->commandedVel;
        d->out.followingError = (int32_t)error;
        /* Only publish a verdict for the target this tick actually evaluated. A
         * command that landed after the snapshot above changed the goalposts, so
         * report "not there yet" and let the next tick judge the new target. */
        d->out.atTarget = inPosition && (d->req.seq == seq);
        d->out.handovers = d->req.handovers;
        d->out.stalled = stalled;
        d->out.settlingTimedOut = settlingTimedOut;
        d->out.ready = true;
        /* Where the trajectory is as this tick's interval ends, which is now:
         * a profiled setpoint has just been advanced to it, and a trajectory
         * passed through reaches it by the end of the tick (followEnd). */
        d->out.setpoint = (evaluated && (atTarget == false) && (resynced == false)) ? d->followEnd : d->setpointPos;
        d->out.setpointVel = d->setpointVel;
        d->out.setpointAccel = (d->setpointVel - spVelBefore) / dt;
        d->out.setpointUs = nowUs;
        DEV_SERVO_LOCK_REL();
    }
}

void dev_servo_setGains(int32_t kpMilli, int32_t kiMilli)
{
    for (dev_servo_channel_E ch = (dev_servo_channel_E)0; ch < DEV_SERVO_CHANNEL_COUNT; ch++)
    {
        if (kpMilli > 0)
        {
            dev_servo_channelConfig[ch].kpNum = kpMilli;
            dev_servo_channelConfig[ch].kpDen = 1000;
        }
        if (kiMilli >= 0)
        {
            dev_servo_channelConfig[ch].kiNum = kiMilli;
            dev_servo_channelConfig[ch].kiDen = 1000;
        }
    }
}

void dev_servo_setEnableActiveLow(bool activeLow)
{
    for (dev_servo_channel_E ch = (dev_servo_channel_E)0; ch < DEV_SERVO_CHANNEL_COUNT; ch++)
    {
        dev_servo_channelConfig[ch].enableActiveLow = activeLow;
    }
}
void dev_servo_setInPosition(int32_t windowUm, int32_t settlingTimeMs)
{
    for (dev_servo_channel_E ch = (dev_servo_channel_E)0; ch < DEV_SERVO_CHANNEL_COUNT; ch++)
    {
        /* An unprovisioned scale keeps the default window, as init does. */
        if ((windowUm > 0) && (dev_servo_encoderStepsPerMM > 0))
        {
            dev_servo_channelConfig[ch].inPositionWindow =
                dev_servo_private_windowCounts(windowUm, dev_servo_encoderStepsPerMM);
        }
        if (settlingTimeMs > 0)
        {
            /* The longest that fits in microseconds, 71 minutes. */
            const uint32_t ms = ((uint32_t)settlingTimeMs > 4294967U) ? 4294967U : (uint32_t)settlingTimeMs;
            dev_servo_channelConfig[ch].settlingTimeUs = ms * 1000U;
        }
    }
}

void dev_servo_enable(dev_servo_channel_E ch, bool enable)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_request_S *const req = &dev_servo_data.channel[ch].req;
    if (enable && (req->enabled == false))
    {
        /* Whatever was running or commanded before is over: the drive comes
         * back holding the carriage where it is (see holdHere). */
        req->holdHere = true;
        req->mode = DEV_SERVO_MODE_IDLE;
        req->openLoop = false;
        req->nextValid = false;
        req->seq++;
        req->holdSeq = req->seq;
        dev_servo_data.channel[ch].out.atTarget = false;
    }
    req->enabled = enable;
    req->stopThenDisable = false;
    DEV_SERVO_LOCK_REL();
}

void dev_servo_disableAfterStop(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_request_S *const req = &dev_servo_data.channel[ch].req;
    if (req->enabled && (req->stopThenDisable == false))
    {
        req->stopThenDisable = true;
        req->mode = DEV_SERVO_MODE_VELOCITY;
        req->targetVel = 0;
        req->nextValid = false;
        req->seq++;
        dev_servo_data.channel[ch].out.atTarget = false;
    }
    DEV_SERVO_LOCK_REL();
}

/* Both position moves, in one lock: a move and its feedback mode must land
 * together, or the control tick in between would run the new target with the
 * old mode. */
static bool dev_servo_private_move(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec,
                                   bool openLoop)
{
    if ((ch >= DEV_SERVO_CHANNEL_COUNT) || (feedrateCountsPerSec <= 0))
    {
        return false;
    }
    const int32_t maxVel = dev_servo_channelConfig[ch].maxVelocity;
    int32_t feedrate = (feedrateCountsPerSec > maxVel) ? maxVel : feedrateCountsPerSec;
    DEV_SERVO_LOCK_REQ_BLOCK();
    feedrate = dev_servo_private_keepUnderLimit(feedrate, dev_servo_data.channel[ch].req.speedLimit);
    dev_servo_data.channel[ch].req.mode = DEV_SERVO_MODE_POSITION;
    dev_servo_data.channel[ch].req.openLoop = openLoop;
    dev_servo_data.channel[ch].req.target = targetCounts;
    dev_servo_data.channel[ch].req.feedrate = feedrate;
    /* A fresh target invalidates the previous verdict: the caller must not see
     * the "parked at the last target" true and conclude this move is already
     * done (that would retire every move the instant it is issued). */
    dev_servo_data.channel[ch].req.seq++;
    dev_servo_data.channel[ch].out.atTarget = false;
    dev_servo_data.channel[ch].req.nextValid = false;
    DEV_SERVO_LOCK_REL();
    return true;
}

bool dev_servo_moveTo(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    return dev_servo_private_move(ch, targetCounts, feedrateCountsPerSec, false);
}

bool dev_servo_moveToOpenLoop(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    return dev_servo_private_move(ch, targetCounts, feedrateCountsPerSec, true);
}

void dev_servo_setVelocity(dev_servo_channel_E ch, int32_t velCountsPerSec)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_data.channel[ch].req.mode = DEV_SERVO_MODE_VELOCITY;
    dev_servo_data.channel[ch].req.targetVel = velCountsPerSec;
    /* Leaving the position-target regime: the old verdict no longer describes
     * anything the caller can act on. */
    dev_servo_data.channel[ch].req.seq++;
    dev_servo_data.channel[ch].out.atTarget = false;
    dev_servo_data.channel[ch].req.nextValid = false;
    DEV_SERVO_LOCK_REL();
}

bool dev_servo_waveformShapeKnown(const dev_servo_waveform_S *waveform)
{
    /* A traverse profile this driver does not implement is REFUSED, not
     * quietly run as a sine. A newer host asking for a shape an older
     * firmware has never heard of must fail loudly -- silently substituting
     * one is the failure mode that produces a plausible-looking result from a
     * test that was never performed. */
    bool known = (waveform != NULL) &&
                 ((waveform->shape == DEV_SERVO_WAVE_SINE) || (waveform->shape == DEV_SERVO_WAVE_TRIANGLE));
    /* A chirp is a plain sine: holds and skew are laid out in fractions of a
     * period, which a sweeping frequency would stretch and squeeze unevenly. */
    if (known && (waveform->endFreqMicroHz != 0U))
    {
        known = (waveform->shape == DEV_SERVO_WAVE_SINE) && (waveform->dwellHighUs == 0U) &&
                (waveform->dwellLowUs == 0U) && (waveform->skewPerMille == DEV_SERVO_SKEW_SYMMETRIC);
    }
    return known;
}

bool dev_servo_waveformFeasible(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT)
    {
        return false;
    }
    float fracHigh = 0.0f;
    float fracDown = 0.0f;
    float fracLow = 0.0f;
    float fracUp = 0.0f;
    float rampDown = 0.0f;
    float rampUp = 0.0f;
    const dev_servo_channelConfig_S *const cfg = &dev_servo_channelConfig[ch];
    /* Rejected rather than approximated. Running whatever the limiter allows
     * instead produces data that does not match the request -- on a fatigue
     * test, a specimen that never saw the loading it is reported to have
     * seen. */
    return dev_servo_private_planWaveform((float)cfg->maxVelocity, (float)cfg->maxAccel, waveform, &fracHigh,
                                          &fracDown, &fracLow, &fracUp, &rampDown, &rampUp);
}

bool dev_servo_startWaveform(dev_servo_channel_E ch, const dev_servo_waveform_S *waveform)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT)
    {
        return false;
    }
    float fracHigh = 0.0f;
    float fracDown = 0.0f;
    float fracLow = 0.0f;
    float fracUp = 0.0f;
    float rampDown = 0.0f;
    float rampUp = 0.0f;
    DEV_SERVO_LOCK_REQ_BLOCK();
    const int32_t speedLimit = dev_servo_data.channel[ch].req.speedLimit;
    DEV_SERVO_LOCK_REL();
    const dev_servo_channelConfig_S *const cfg = &dev_servo_channelConfig[ch];
    if (!dev_servo_private_planWaveform(dev_servo_private_speedCeiling(cfg, speedLimit), (float)cfg->maxAccel,
                                        waveform, &fracHigh, &fracDown, &fracLow, &fracUp, &rampDown, &rampUp))
    {
        return false;
    }

    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_data.channel[ch].req.mode = DEV_SERVO_MODE_OSCILLATE;
    dev_servo_data.channel[ch].req.wave = *waveform;
    dev_servo_data.channel[ch].waveFracHigh = fracHigh;
    dev_servo_data.channel[ch].waveFracDown = fracDown;
    dev_servo_data.channel[ch].waveFracLow = fracLow;
    dev_servo_data.channel[ch].waveFracUp = fracUp;
    dev_servo_data.channel[ch].waveRampDown = rampDown;
    dev_servo_data.channel[ch].waveRampUp = rampUp;
    /* The wave starts at rest at a peak: in the cycle template ([hold +A]
     * [down][hold -A][up]) the start of the rising traverse, or of the falling
     * one when it starts high. Whole cycles from there end back there, so
     * `atTarget` means the WAVEFORM is done -- one completion concept for the
     * command -- and the target is that peak. */
    float startPhase = waveform->startHigh ? fracHigh : (fracHigh + fracDown + fracLow);
    if (startPhase >= 1.0f) { startPhase -= 1.0f; }
    uint32_t offset = dev_servo_private_phaseOfFraction(startPhase);
    if (offset >= 4294967040U) { offset = 0U; } /* within a float ulp of a whole cycle */
    dev_servo_data.channel[ch].req.target = waveform->startHigh
                                                ? (waveform->centreCounts + waveform->amplitudeCounts)
                                                : (waveform->centreCounts - waveform->amplitudeCounts);
    dev_servo_data.channel[ch].waveSegment = (uint8_t)DEV_SERVO_WAVE_RUN;
    dev_servo_data.channel[ch].waveOffset = offset;
    dev_servo_data.channel[ch].waveLocked = false;
    /* A chirp's sweep: its whole cycles span 2N / (f0 + f1) seconds, the
     * frequency rising (or falling) linearly across it. */
    dev_servo_data.channel[ch].chirpElapsedS = 0.0f;
    dev_servo_data.channel[ch].chirpSpanS = 0.0f;
    dev_servo_data.channel[ch].chirpSlopeMicroHzPerS = 0.0f;
    if (waveform->endFreqMicroHz != 0U)
    {
        const float sumHz = ((float)waveform->freqMicroHz + (float)waveform->endFreqMicroHz) / 1000000.0f;
        const float span = (2.0f * (float)waveform->cycles) / sumHz;
        dev_servo_data.channel[ch].chirpSpanS = span;
        dev_servo_data.channel[ch].chirpSlopeMicroHzPerS =
            ((float)waveform->endFreqMicroHz - (float)waveform->freqMicroHz) / span;
    }
    dev_servo_data.channel[ch].followPassed = false;
    dev_servo_data.channel[ch].wavePhase = 0U;
    dev_servo_data.channel[ch].phaseRemainder = 0U;
    dev_servo_data.channel[ch].waveCyclesDone = 0U;
    dev_servo_data.channel[ch].req.seq++;
    dev_servo_data.channel[ch].out.atTarget = false;
    dev_servo_data.channel[ch].req.nextValid = false;
    DEV_SERVO_LOCK_REL();
    return true;
}

uint32_t dev_servo_waveformCyclesDone(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0U; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const uint32_t done = dev_servo_data.channel[ch].waveCyclesDone;
    DEV_SERVO_LOCK_REL();
    return done;
}

void dev_servo_stop(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    /* Smooth decel to rest: ramp the velocity setpoint to zero, then hold. */
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_data.channel[ch].req.mode = DEV_SERVO_MODE_VELOCITY;
    dev_servo_data.channel[ch].req.targetVel = 0;
    dev_servo_data.channel[ch].req.seq++;
    dev_servo_data.channel[ch].out.atTarget = false;
    dev_servo_data.channel[ch].req.nextValid = false;
    DEV_SERVO_LOCK_REL();
}

void dev_servo_setPosition(dev_servo_channel_E ch, int32_t counts)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    /* Odd while the frame is being redefined (see the frame check in
     * dev_servo_run), so that a tick reading the encoder after the write below
     * knows its setpoint may still be in the old frame. */
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_data.channel[ch].req.frame++;
    DEV_SERVO_LOCK_REL();
    HAL_encoder_set(dev_servo_channelConfig[ch].encoderChannel, counts);
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_data.channel[ch].req.target = counts;
    dev_servo_data.channel[ch].req.origin = counts;
    dev_servo_private_resync(ch, counts);
    dev_servo_data.channel[ch].out.setpoint = (float)counts;
    dev_servo_data.channel[ch].out.setpointVel = 0.0f;
    dev_servo_data.channel[ch].out.setpointAccel = 0.0f;
    dev_servo_data.channel[ch].out.setpointUs = HAL_time_getUs();
    dev_servo_data.channel[ch].req.frame++; /* even: the new frame is in place */
    /* Re-defining the coordinate frame moves the target with it; re-judge. */
    dev_servo_data.channel[ch].req.seq++;
    dev_servo_data.channel[ch].out.atTarget = false;
    dev_servo_data.channel[ch].req.nextValid = false;
    DEV_SERVO_LOCK_REL();
}

int32_t dev_servo_getPosition(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const int32_t pos = dev_servo_data.channel[ch].out.position;
    DEV_SERVO_LOCK_REL();
    return pos;
}

int32_t dev_servo_getSetpoint(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const dev_servo_output_S *const out = &dev_servo_data.channel[ch].out;
    const float start = out->setpoint;
    const float vel = out->setpointVel;
    const float accel = out->setpointAccel;
    const uint32_t fromUs = out->setpointUs;
    DEV_SERVO_LOCK_REL();
    /* Signed: a tick may have stamped its interval a moment after this read
     * the clock on another cog. */
    int32_t sinceUs = (int32_t)(HAL_time_getUs() - fromUs);
    if (sinceUs < 0) { sinceUs = 0; }
    float t = (float)sinceUs * 1.0e-6f;
    /* A trajectory that is braking, or has come to rest, stays at rest: it
     * never turns back on its own. */
    if (((vel * accel) <= 0.0f) && (accel != 0.0f) && (t > (-vel / accel)))
    {
        t = -vel / accel;
    }
    return dev_servo_private_nearestCount(start + (vel * t) + (0.5f * accel * t * t));
}

int32_t dev_servo_getInPositionWindow(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    return dev_servo_channelConfig[ch].inPositionWindow;
}

int32_t dev_servo_getVelocity(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const int32_t vel = dev_servo_data.channel[ch].out.velocity;
    DEV_SERVO_LOCK_REL();
    return vel;
}

int32_t dev_servo_getFollowingError(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const int32_t err = dev_servo_data.channel[ch].out.followingError;
    DEV_SERVO_LOCK_REL();
    return err;
}

int32_t dev_servo_getTarget(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];
    /* A position move and a waveform end somewhere; a speed command and a stop
     * do not, so where they are holding the trajectory is the only end there
     * is -- and once stopped, that is where the gantry rests. */
    const bool hasEnd = (d->req.mode == DEV_SERVO_MODE_POSITION) || (d->req.mode == DEV_SERVO_MODE_OSCILLATE);
    const int32_t target = hasEnd ? d->req.target : dev_servo_private_nearestCount(d->setpointPos);
    DEV_SERVO_LOCK_REL();
    return target;
}

bool dev_servo_stageNext(dev_servo_channel_E ch, int32_t targetCounts, int32_t feedrateCountsPerSec)
{
    if ((ch >= DEV_SERVO_CHANNEL_COUNT) || (feedrateCountsPerSec <= 0))
    {
        return false;
    }
    const int32_t maxVel = dev_servo_channelConfig[ch].maxVelocity;
    const int32_t feedrate = (feedrateCountsPerSec > maxVel) ? maxVel : feedrateCountsPerSec;
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_channelData_S *const d = &dev_servo_data.channel[ch];
    /* Only a closed-loop position move hands over; anything else refuses it. */
    const bool staged = (d->req.mode == DEV_SERVO_MODE_POSITION) && (d->req.openLoop == false);
    if (staged)
    {
        d->req.nextTarget = targetCounts;
        d->req.nextFeedrate = dev_servo_private_keepUnderLimit(feedrate, d->req.speedLimit);
        d->req.nextValid = true;
    }
    DEV_SERVO_LOCK_REL();
    return staged;
}

void dev_servo_setSpeedLimit(dev_servo_channel_E ch, int32_t limitCountsPerSec)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return; }
    const int32_t limit = (limitCountsPerSec >= 0) ? limitCountsPerSec : DEV_SERVO_SPEED_UNLIMITED;
    DEV_SERVO_LOCK_REQ_BLOCK();
    dev_servo_request_S *const req = &dev_servo_data.channel[ch].req;
    req->speedLimit = limit;
    /* Under the same lock as the handover, so the staged move is lowered
     * before the loop switches to it or not at all. */
    if (req->nextValid)
    {
        req->nextFeedrate = dev_servo_private_keepUnderLimit(req->nextFeedrate, limit);
    }
    DEV_SERVO_LOCK_REL();
}

uint32_t dev_servo_getHandovers(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return 0U; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const uint32_t n = dev_servo_data.channel[ch].out.handovers;
    DEV_SERVO_LOCK_REL();
    return n;
}

bool dev_servo_atTarget(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return false; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const bool at = dev_servo_data.channel[ch].out.atTarget;
    DEV_SERVO_LOCK_REL();
    return at;
}

bool dev_servo_isStalled(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return false; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const bool st = dev_servo_data.channel[ch].out.stalled;
    DEV_SERVO_LOCK_REL();
    return st;
}
bool dev_servo_isSettlingTimedOut(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return false; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const bool timedOut = dev_servo_data.channel[ch].out.settlingTimedOut;
    DEV_SERVO_LOCK_REL();
    return timedOut;
}

bool dev_servo_isReady(dev_servo_channel_E ch)
{
    if (ch >= DEV_SERVO_CHANNEL_COUNT) { return false; }
    DEV_SERVO_LOCK_REQ_BLOCK();
    const bool ready = dev_servo_data.channel[ch].out.ready;
    DEV_SERVO_LOCK_REL();
    return ready;
}
/**********************************************************************
 * End of File
 **********************************************************************/
