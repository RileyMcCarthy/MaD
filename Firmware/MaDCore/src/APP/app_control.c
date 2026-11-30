//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include "app_control.h"
#include "IO_Debug.h"
#include "app_gauge.h"
#include "app_monitor.h"
#include "app_messageSlave.h"
#include "app_testManagement.h"

#include "dev_nvram.h"
#include "dev_cogManager.h"
#include "dev_forceGauge.h"
#include "dev_servo.h"
#include "watchdog.h"

#include "HAL_GPIO.h"
#include "HAL_chargePump.h"
#include "HAL_lock.h"
#include "HAL_time.h"
#include <string.h>
/**********************************************************************
 * Constants
 **********************************************************************/

/* The force, as a percentage of the load cell's rated capacity
 * (loadCellCapacity), past which the machine faults. A cell is specified to
 * survive a safe overload of about 150% of capacity and the drive can push
 * well past that (a NEMA17 on the belt reaches about 65 N against a 2 kg
 * cell's 30 N), so the machine stops driving at 120%: clear of a test that
 * legitimately runs the cell to its full scale, and with margin left for the
 * distance the carriage takes to stop. */
#define APP_CONTROL_OVERLOAD_PERCENT 120

/* How long after the charge pump starts -- and with it the contactor that
 * powers the drive -- the drive is given to report ready before a not-ready
 * input is a fault. A placeholder until a drive's start-up is measured. */
#define APP_CONTROL_SERVO_READY_TIME_MS (2000U)

/*********************************************************************
 * Macros
 **********************************************************************/
#define APP_CONTROL_LOCK_REQ() HAL_lock_try(app_control_data.lock)
#define APP_CONTROL_LOCK_REQ_BLOCK()        \
    while (APP_CONTROL_LOCK_REQ() == false) \
    {                                       \
    }
#define APP_CONTROL_LOCK_REL() (void)HAL_lock_release(app_control_data.lock)

/**********************************************************************
 * Typedefs
 **********************************************************************/

typedef struct
{
    bool triggerMotionEnabled;
    bool triggerMotionDisabled;
} app_control_request_S;

typedef struct
{
    bool motionEnabled;
    bool limitSpeed;
} app_control_output_S;

typedef struct
{
    /* mN: |machine force| past this is the MACHINE_TENSION restriction. */
    int32_t maxMachineTension;
    /* mN: |machine force| past this is FORCE_OVERLOAD. Zero when the profile
     * gives no capacity to judge against, which switches the check off. */
    int32_t overloadForce;
    /* How the drive's ready output is wired (servoReadyInput). */
    app_control_servoReadyInput_E servoReadyInput;
} app_control_nvram_S;

typedef struct
{
    app_control_request_S request;

    bool fault[APP_CONTROL_FAULT_COUNT];
    bool restriction[APP_CONTROL_RESTRICTION_COUNT];
    app_control_output_S out;

    bool motionEnabled;
    bool testRunning;
    /* Sticky, for every fault (app_control.h): one seen while motion
     * is enabled stops the machine and stays reported until the operator
     * disables motion. See processFaults for why they cannot self-clear. */
    bool latched[APP_CONTROL_FAULT_COUNT];
    app_control_fault_E faultedReason;
    app_control_restriction_E restrictedReason;

    app_control_state_E state;
    app_control_nvram_S nvram;
    /* When the charge pump last started feeding, powering the drive; held
     * only while it feeds (drivePowered). */
    uint32_t drivePoweredMs;
    bool drivePowered;


    int32_t lock;
} app_control_data_S;
/**********************************************************************
 * External Variables
 **********************************************************************/

/**********************************************************************
 * Private Variable Definitions
 **********************************************************************/
static app_control_data_S app_control_data;

/* The order in which simultaneous faults are reported: the first one in this
 * list that is active is the reason given. Causes come before their
 * consequences, so the reason names where to look.
 *
 * It is not the enum's order, which is the wire's and cannot move. The
 * emergency-stop inputs are why: pressing the emergency stop, or tripping an
 * end-of-travel emergency switch, opens the relay chain, and the chain's lost
 * power (ESD_POWER) is the consequence every one of them shares. ESD_POWER
 * comes first in the enum, so reported in enum order it hid which input did
 * it. Here the three inputs come first and ESD_POWER is what is left when
 * none of them explains the lost power.
 *
 * A drive that is not ready comes after the emergency-stop chain, which takes
 * its power, and before the stall it causes.
 *
 * An overloaded cell comes before the stall it may also cause, and after the
 * gauge's own link: a gauge that has stopped answering has no reading to be
 * overloaded by. A settling timeout comes last: an axis that has stalled does
 * not settle either. */
static const app_control_fault_E app_control_faultPriority[] = {
    APP_CONTROL_FAULT_COG,
    APP_CONTROL_FAULT_WATCHDOG,
    APP_CONTROL_FAULT_ESD_SWITCH,
    APP_CONTROL_FAULT_ESD_UPPER,
    APP_CONTROL_FAULT_ESD_LOWER,
    APP_CONTROL_FAULT_ESD_POWER,
    APP_CONTROL_FAULT_SERVO_NOT_READY,
    APP_CONTROL_FAULT_SERVO_COMMUNICATION,
    APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
    APP_CONTROL_FAULT_FORCE_OVERLOAD,
    APP_CONTROL_FAULT_SERVO_STALL,
    APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT,
};
#define APP_CONTROL_FAULT_PRIORITY_COUNT (sizeof(app_control_faultPriority) / sizeof(app_control_faultPriority[0]))
/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/

static void app_control_private_processRequests(void);
static app_control_fault_E app_control_private_processFaults(void);
static app_control_restriction_E app_control_private_processRestrictions(void);
static app_control_state_E app_control_private_getDesiredState(void);
static void app_control_private_driveChargePump(void);
static bool app_control_private_latching(app_control_fault_E fault, bool live);
static bool app_control_private_servoNotReady(void);

/**********************************************************************
 * Private Function Definitions
 **********************************************************************/

static void app_control_private_processRequests(void)
{
    APP_CONTROL_LOCK_REQ_BLOCK();
    if (app_control_data.request.triggerMotionEnabled)
    {
        DEBUG_INFO("%s", "CONTROL: motion enable requested\n");
        app_control_data.motionEnabled = true;
        app_control_data.request.triggerMotionEnabled = false;
    }

    if (app_control_data.request.triggerMotionDisabled)
    {
        /* Who turned motion off is the first question whenever a test ends
         * with "motion disabled", and nothing recorded it until now. */
        DEBUG_INFO("%s", "CONTROL: motion DISABLE requested\n");
        app_control_data.motionEnabled = false;
        app_control_data.request.triggerMotionDisabled = false;
        /* The operator's acknowledgement of a latched fault. Nothing else
         * clears one -- a jam has to be cleared by hand, an emergency stop
         * released and its circuit reset -- and asking for motion off is the
         * one action that says someone has looked at the machine. A cause that
         * is still present keeps its fault, live, and motion stays refused
         * until it has gone. */
        memset(app_control_data.latched, 0, sizeof(app_control_data.latched));
    }
    APP_CONTROL_LOCK_REL();
}

/* A fault's latch (app_control.h). `live` is its cause, read this tick.
 * Returns whether the fault stands: its cause is present, or it was
 * while motion was enabled and nobody has acknowledged it since.
 *
 * Latching only while motion is ENABLED is what makes the acknowledgement take
 * effect on the first press: processRequests has already cleared both the
 * latch and motionEnabled by the time this runs, so a cause still present on
 * that tick -- the residue of the one that stopped the machine -- does not
 * re-arm it. */
static bool app_control_private_latching(app_control_fault_E fault, bool live)
{
    if (app_control_data.motionEnabled && live)
    {
        app_control_data.latched[fault] = true;
    }
    return live || app_control_data.latched[fault];
}


/* The drive's ready output reads not ready, judged only where it means
 * something: the input is wired, and the drive has been powered for its
 * start-up time. */
static bool app_control_private_servoNotReady(void)
{
    bool notReady = false;
    if ((app_control_data.nvram.servoReadyInput != APP_CONTROL_SERVO_READY_NOT_WIRED) &&
        app_control_data.drivePowered &&
        ((HAL_time_getMs() - app_control_data.drivePoweredMs) >= APP_CONTROL_SERVO_READY_TIME_MS))
    {
        const bool high = HAL_GPIO_getActive(HAL_GPIO_SERVO_RDY);
        const bool ready = (app_control_data.nvram.servoReadyInput == APP_CONTROL_SERVO_READY_WHEN_HIGH) ? high
                                                                                                         : (high == false);
        notReady = (ready == false);
    }
    return notReady;
}

static app_control_fault_E app_control_private_processFaults(void)
{
    bool live[APP_CONTROL_FAULT_COUNT] = {false};

    live[APP_CONTROL_FAULT_COG] = dev_cogManager_isAllRunning() == false;
    live[APP_CONTROL_FAULT_WATCHDOG] = watchdog_isAllAlive() == false;
    live[APP_CONTROL_FAULT_ESD_POWER] = HAL_GPIO_getActive(HAL_GPIO_ESD_POWER);
    live[APP_CONTROL_FAULT_ESD_SWITCH] = HAL_GPIO_getActive(HAL_GPIO_ESD_SWITCH);
    live[APP_CONTROL_FAULT_ESD_UPPER] = HAL_GPIO_getActive(HAL_GPIO_ESD_UPPER);
    live[APP_CONTROL_FAULT_ESD_LOWER] = HAL_GPIO_getActive(HAL_GPIO_ESD_LOWER);
    /* What SERVO_COMMUNICATION reads is the MOTOR cog's liveness, whatever the
     * fault is called: dev_servo's ready means "the control loop has ticked",
     * and it stays true while the servo is disabled, because the loop keeps
     * ticking. One false reading means the loop has stopped. */
    live[APP_CONTROL_FAULT_SERVO_COMMUNICATION] = dev_servo_isReady(DEV_SERVO_CHANNEL_MAIN) == false;
    /* dev_forceGauge reports ready as alive: a missed reply keeps it ready
     * while the driver re-reads, and it goes unready only once the driver has
     * spent its retries and torn the ADC down. */
    live[APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION] = dev_forceGauge_isReady(DEV_FORCEGAUGE_CHANNEL_MAIN) == false;
    /* Overload: the load cell past its capacity by the overload margin, in
     * either direction, in any state (a jog can crush a cell as surely as a
     * test can), judged on the machine's own force, since the sample frame's
     * zero is wherever the operator last set it. Off while the profile gives
     * no capacity (overloadForce 0). */
    const int32_t machineForce = app_gauge_getForce(APP_GAUGE_COORD_MACHINE);
    live[APP_CONTROL_FAULT_FORCE_OVERLOAD] = (app_control_data.nvram.overloadForce > 0) &&
                                             ((machineForce > app_control_data.nvram.overloadForce) ||
                                              (machineForce < -app_control_data.nvram.overloadForce));
    /* A stall (the encoder not following where the drive is driving it, see
     * dev_servo.h) and a settling timeout (the axis not in position within the
     * Settling Time) describe the axis being driven. With motion off nothing is
     * driven, so neither is a fault then. */
    live[APP_CONTROL_FAULT_SERVO_STALL] = app_control_data.motionEnabled && dev_servo_isStalled(DEV_SERVO_CHANNEL_MAIN);
    live[APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT] =
        app_control_data.motionEnabled && dev_servo_isSettlingTimedOut(DEV_SERVO_CHANNEL_MAIN);
    /* The drive is powered through the charge pump's contactor, so it can only
     * be ready while motion is allowed, and it takes a moment to come up. */
    live[APP_CONTROL_FAULT_SERVO_NOT_READY] = app_control_private_servoNotReady();

    /* Every fault latches (app_control.h). The request for motion outlives a
     * fault, so a fault that went away by itself would switch the drive back
     * on with nobody asking: an emergency stop released, a gauge plugged back
     * in, a core restarted. Several causes also vanish because the fault
     * acted: disabling the drive clears dev_servo's stall and settling
     * verdicts and lets an overloaded cell relax. The first active fault in
     * the reporting order is the reason. */
    app_control_fault_E reason = APP_CONTROL_FAULT_NONE;
    for (uint32_t index = 0U; index < APP_CONTROL_FAULT_PRIORITY_COUNT; index++)
    {
        const app_control_fault_E fault = app_control_faultPriority[index];
        app_control_data.fault[fault] = app_control_private_latching(fault, live[fault]);
        if (app_control_data.fault[fault] && (reason == APP_CONTROL_FAULT_NONE))
        {
            reason = fault;
        }
    }

    return reason;
}

static app_control_restriction_E app_control_private_processRestrictions(void)
{
    /* The sample profile on the machine is the active one from the moment it
     * is written: app_monitor checks its limits (maxForce mN, maxDisplacement
     * nm) continuously, and a limit passed restricts jogs as surely as a
     * test's moves. A test past one also ends (app_testManagement). */
    app_control_data.restriction[APP_CONTROL_RESTRICTION_SAMPLE_TENSION] = app_monitor_isForceExceeded();
    app_control_data.restriction[APP_CONTROL_RESTRICTION_SAMPLE_LENGTH] = app_monitor_isDisplacementExceeded();

    /* Tensile Force Max bounds the force's magnitude: compression past -max
     * restricts as tension past +max does. */
    const int32_t machineForce = app_gauge_getForce(APP_GAUGE_COORD_MACHINE);
    app_control_data.restriction[APP_CONTROL_RESTRICTION_MACHINE_TENSION] =
        (machineForce > app_control_data.nvram.maxMachineTension) ||
        (machineForce < -app_control_data.nvram.maxMachineTension);
    app_control_data.restriction[APP_CONTROL_RESTRICTION_UPPER_ENDSTOP] = HAL_GPIO_getActive(HAL_GPIO_ENDSTOP_UPPER);
    app_control_data.restriction[APP_CONTROL_RESTRICTION_LOWER_ENDSTOP] = HAL_GPIO_getActive(HAL_GPIO_ENDSTOP_LOWER);
    app_control_data.restriction[APP_CONTROL_RESTRICTION_DOOR] = HAL_GPIO_getActive(HAL_GPIO_ENDSTOP_DOOR);

    // Select the first condition as the reason
    app_control_restriction_E condition = APP_CONTROL_RESTRICTION_NONE;
    for (app_control_restriction_E index = (app_control_restriction_E)0U; index < APP_CONTROL_RESTRICTION_COUNT; index++)
    {
        if (app_control_data.restriction[index])
        {
            condition = index;
            break;
        }
    }

    return condition;
}

static app_control_state_E app_control_private_getDesiredState(void)
{
    app_control_state_E desiredState;
    if (app_control_data.faultedReason != APP_CONTROL_FAULT_NONE)
    {
        desiredState = APP_CONTROL_STATE_DISABLED;
    }
    else if (app_control_data.motionEnabled == false)
    {
        desiredState = APP_CONTROL_STATE_DISABLED;
    }
    else if (app_control_data.restrictedReason != APP_CONTROL_RESTRICTION_NONE)
    {
        desiredState = APP_CONTROL_STATE_RESTRICTED;
    }
    else if (app_control_data.testRunning == false)
    {
        desiredState = APP_CONTROL_STATE_MANUAL;
    }
    else
    {
        desiredState = APP_CONTROL_STATE_TEST;
    }
    return desiredState;
}

static void app_control_private_setOutput(void)
{
    APP_CONTROL_LOCK_REQ_BLOCK();
    switch (app_control_data.state)
    {
    case APP_CONTROL_STATE_DISABLED:
        app_control_data.out.motionEnabled = false;
        app_control_data.out.limitSpeed = false;
        break;
    case APP_CONTROL_STATE_RESTRICTED:
        app_control_data.out.motionEnabled = true;
        app_control_data.out.limitSpeed = true;
        break;
    case APP_CONTROL_STATE_MANUAL:
        app_control_data.out.motionEnabled = true;
        app_control_data.out.limitSpeed = false;
        break;
    case APP_CONTROL_STATE_TEST:
        app_control_data.out.motionEnabled = true;
        app_control_data.out.limitSpeed = false;
        break;
    case APP_CONTROL_STATE_COUNT:
    default:
        break;
    }
    APP_CONTROL_LOCK_REL();
}
/* The drive's charge pump runs exactly while motion is allowed, so the safety
 * contactor drops on motion off, on any fault -- a dead or unresponsive cog
 * and a starved watchdog among them -- and, because each feed lasts only
 * `holdMs`, when this cog itself stops getting here. Called on this cog, with
 * no lock held: the pump is this cog's alone. */
static void app_control_private_driveChargePump(void)
{
    if (app_control_data.state == APP_CONTROL_STATE_DISABLED)
    {
        HAL_chargePump_stop();
        app_control_data.drivePowered = false;
    }
    else
    {
        HAL_chargePump_feed();
        if (app_control_data.drivePowered == false)
        {
            app_control_data.drivePowered = true;
            app_control_data.drivePoweredMs = HAL_time_getMs();
        }
    }
}
/**********************************************************************
 * Public Function Definitions
 **********************************************************************/

void app_control_init(int lock)
{
    app_control_data.lock = lock;
    app_control_data.state = APP_CONTROL_STATE_DISABLED;
    MachineProfile machineProfile;
    (void)dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &machineProfile, sizeof(MachineProfile));
    app_control_data.nvram.maxMachineTension = machineProfile.maxForceTensile;
    /* Anything but the two wired settings is the input ignored, as a profile
     * from before the setting existed reads (0). */
    app_control_data.nvram.servoReadyInput = APP_CONTROL_SERVO_READY_NOT_WIRED;
    if ((machineProfile.servoReadyInput == (int)APP_CONTROL_SERVO_READY_WHEN_HIGH) ||
        (machineProfile.servoReadyInput == (int)APP_CONTROL_SERVO_READY_WHEN_LOW))
    {
        app_control_data.nvram.servoReadyInput = (app_control_servoReadyInput_E)machineProfile.servoReadyInput;
    }
    app_control_data.drivePowered = false;
    app_control_data.drivePoweredMs = 0U;
    /* int64 intermediate: a 20 kN cell is 20,000,000 mN, and that times 120
     * is past int32. One expression and no ternary around it, which is the
     * 64-bit form flexcc compiles. */
    app_control_data.nvram.overloadForce = 0;
    if (machineProfile.loadCellCapacity > 0)
    {
        app_control_data.nvram.overloadForce =
            (int32_t)(((int64_t)machineProfile.loadCellCapacity * APP_CONTROL_OVERLOAD_PERCENT) / 100);
    }
    HAL_chargePump_init();
}

void app_control_run(void)
{
    app_control_private_processRequests();
    app_control_data.testRunning = app_testManagement_isRunning();
    const app_control_fault_E previousFault = app_control_data.faultedReason;
    app_control_data.faultedReason = app_control_private_processFaults();
    if (app_control_data.faultedReason != previousFault)
    {
        /* A fault is what silently disables motion, and a transient one (a
         * gauge or servo that misses a reply for one cycle) aborts a running
         * test with "motion disabled" and then clears before anyone polling
         * the state can see it. Record the edge. */
        DEBUG_INFO("CONTROL: fault %d -> %d\n", (int)previousFault, (int)app_control_data.faultedReason);
    }
    app_control_data.restrictedReason = app_control_private_processRestrictions();
    app_control_data.state = app_control_private_getDesiredState();
    app_control_private_setOutput();
    app_control_private_driveChargePump();
}

bool app_control_motionEnabled(void)
{
    APP_CONTROL_LOCK_REQ_BLOCK();
    const bool motionEnabled = app_control_data.out.motionEnabled;
    APP_CONTROL_LOCK_REL();
    return motionEnabled;
}

// Logging only
app_control_fault_E app_control_getFault(void)
{
    // This is not thread safe, might be fine cause setting is atomic
    APP_CONTROL_LOCK_REQ_BLOCK();
    const app_control_fault_E fault = app_control_data.faultedReason;
    APP_CONTROL_LOCK_REL();
    return fault;
}

app_control_restriction_E app_control_getRestriction(void)
{
    // This is not thread safe, might be fine cause setting is atomic
    APP_CONTROL_LOCK_REQ_BLOCK();
    const app_control_restriction_E condition = app_control_data.restrictedReason;
    APP_CONTROL_LOCK_REL();
    return condition;
}

// End of logging

bool app_control_speedLimited(void)
{
    APP_CONTROL_LOCK_REQ_BLOCK();
    const bool limitSpeed = app_control_data.out.limitSpeed;
    APP_CONTROL_LOCK_REL();
    return limitSpeed;
}

bool app_control_triggerMotionEnabled(void)
{
    bool motionReady = false;
    APP_CONTROL_LOCK_REQ_BLOCK();
    if (app_control_data.faultedReason == APP_CONTROL_FAULT_NONE)
    {
        app_control_data.request.triggerMotionEnabled = true;
        motionReady = true;
    }
    APP_CONTROL_LOCK_REL();
    return motionReady;
}

bool app_control_triggerMotionDisabled(void)
{
    APP_CONTROL_LOCK_REQ_BLOCK();
    app_control_data.request.triggerMotionDisabled = true;
    APP_CONTROL_LOCK_REL();
    return true;
}

/**********************************************************************
 * End of File
 **********************************************************************/
