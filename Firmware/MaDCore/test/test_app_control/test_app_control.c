/*
 * Unit tests for src/APP/app_control.c — the machine-level state machine that
 * fuses faults, restrictions, and the motion-enable request into one of:
 *   DISABLED → RESTRICTED → MANUAL → TEST  (see APP/app_control.h)
 *
 * app_control_run() is an INPUT-SNAPSHOT pipeline: each call reads every
 * collaborator once, recomputes faults/restrictions/state, then publishes the
 * outputs. So: set the double values BEFORE the run() that snapshots them, and
 * read the resulting state/outputs AFTER that same run().
 *
 * Coverage focus (meaningful behavior, no vacuous asserts):
 *   - init: maxMachineTension is loaded from the NVRAM machine profile; state
 *     starts DISABLED.
 *   - fault detection + first-fault-wins priority ordering, and the DISABLED
 *     override (a fault forces DISABLED regardless of motionEnabled).
 *   - restriction detection: machine-tension boundary is strictly '>', endstop
 *     / door GPIOs, sample force/displacement via app_monitor flags, and
 *     first-restriction-wins ordering. Restrictions are
 *     only reflected as RESTRICTED once motion is enabled and there's no fault.
 *   - desired-state precedence: fault > !motionEnabled > restriction >
 *     !testRunning(MANUAL) > TEST.
 *   - per-state outputs (motionEnabled / speedLimited).
 *   - request handling: triggerMotionEnabled is gated on no-fault and only
 *     takes effect on the next run(); triggerMotionDisabled always latches.
 *
 * Library/ (lib_*) is compiled for real. Every peer dependency below is a local
 * controllable double. HAL_lock is the native mock from test/mock_propeller2.c.
 */

#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#include "HAL_lock.h"
#include "HAL_GPIO.h"
#include "app_gauge.h"               // app_gauge_coord_E
#include "dev_forceGauge_config.h"   // dev_forceGauge_channel_E
#include "dev_nvram_config.h"        // dev_nvram_channel_t
#include "dev_nvram_machineProfile.h"// MachineProfile

/* The module under test. Bare header includes resolve via -I; only the .c
 * needs the relative path. */
#include "../../src/APP/app_control.c"

/**********************************************************************
 * Shared HAL mock (test/mock_propeller2.c)
 **********************************************************************/
extern void HAL_lock_mock_reset(void);
extern uint32_t global_timeus;
extern int _stdio_debug_lock; /* defined in mock_propeller2.c */

/**********************************************************************
 * Test doubles for peer dependencies (controllable via static globals)
 **********************************************************************/

/* --- app_gauge --- */
static int32_t d_machineForce; /* app_gauge_getForce(MACHINE) */
int32_t app_gauge_getForce(app_gauge_coord_E coord)
{
    /* Machine tension uses MACHINE frame; sample limits come from app_monitor. */
    TEST_ASSERT_EQUAL_INT(APP_GAUGE_COORD_MACHINE, coord);
    return d_machineForce;
}

/* --- app_monitor (sample restriction flags) --- */
static bool d_forceExceeded;
static bool d_displacementExceeded;
bool app_monitor_isForceExceeded(void) { return d_forceExceeded; }
bool app_monitor_isDisplacementExceeded(void) { return d_displacementExceeded; }

/* --- app_testManagement --- */
static bool d_testRunning; /* app_testManagement_isRunning() */
bool app_testManagement_isRunning(void) { return d_testRunning; }

/* --- dev_cogManager --- */
static bool d_cogAllRunning; /* dev_cogManager_isAllRunning() */
bool dev_cogManager_isAllRunning(void) { return d_cogAllRunning; }

/* --- watchdog --- */
static bool d_watchdogAlive; /* watchdog_isAllAlive() */
bool watchdog_isAllAlive(void) { return d_watchdogAlive; }

/* --- HAL_GPIO --- */
static bool d_gpio[HAL_GPIO_COUNT]; /* HAL_GPIO_getActive(channel) */
bool HAL_GPIO_getActive(HAL_GPIO_channel_E channel)
{
    TEST_ASSERT_TRUE(channel >= 0 && channel < HAL_GPIO_COUNT);
    return d_gpio[channel];
}

/* --- HAL_chargePump: what the last run() asked of the pump --- */
typedef enum
{
    PUMP_UNTOUCHED,
    PUMP_FED,
    PUMP_STOPPED,
} pump_E;
static pump_E d_pump;
static int d_pumpInits;
void HAL_chargePump_init(void) { d_pumpInits++; d_pump = PUMP_UNTOUCHED; }
void HAL_chargePump_feed(void) { d_pump = PUMP_FED; }
void HAL_chargePump_stop(void) { d_pump = PUMP_STOPPED; }

/* --- dev_servo (the MOTOR-cog driver app_control gates on) --- */
static bool d_actuatorReady;
static bool d_actuatorStalled;
bool dev_servo_isReady(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_actuatorReady;
}
bool dev_servo_isStalled(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_actuatorStalled;
}
static bool d_actuatorSettlingTimedOut;
bool dev_servo_isSettlingTimedOut(dev_servo_channel_E ch)
{
    TEST_ASSERT_EQUAL_INT(DEV_SERVO_CHANNEL_MAIN, ch);
    return d_actuatorSettlingTimedOut;
}

/* --- dev_forceGauge --- */
static bool d_forceGaugeReady; /* dev_forceGauge_isReady(MAIN) */
bool dev_forceGauge_isReady(dev_forceGauge_channel_E channel)
{
    TEST_ASSERT_EQUAL_INT(DEV_FORCEGAUGE_CHANNEL_MAIN, channel);
    return d_forceGaugeReady;
}

/* --- dev_nvram (init only reads the machine profile) --- */
static int32_t d_nvramMaxForceTensile;
static int32_t d_nvramLoadCellCapacity; /* mN; overload trips past 120% of it */
static int d_nvramServoReadyInput;      /* how the drive's ready output is wired */
static bool d_nvramGetReturn;
static int d_nvramGetCalls;
static dev_nvram_channel_t d_nvramLastChannel;
bool dev_nvram_getChannelData(dev_nvram_channel_t channel, void *data, size_t size)
{
    d_nvramGetCalls++;
    d_nvramLastChannel = channel;
    if (data != NULL && size >= sizeof(MachineProfile))
    {
        MachineProfile mp;
        memset(&mp, 0, sizeof(mp));
        mp.maxForceTensile = d_nvramMaxForceTensile;
        mp.loadCellCapacity = d_nvramLoadCellCapacity;
        mp.servoReadyInput = d_nvramServoReadyInput;
        memcpy(data, &mp, sizeof(MachineProfile));
    }
    return d_nvramGetReturn;
}

/**********************************************************************
 * Fixture helpers
 **********************************************************************/

/* "All clear" default inputs: no faults, no restrictions, motion not enabled. */
static void doubles_reset(void)
{
    d_machineForce = 0;
    d_testRunning = false;
    d_forceExceeded = false;
    d_displacementExceeded = false;

    /* No-fault baseline: cogs running, watchdog alive, ESD GPIOs inactive,
     * servo + force gauge ready. */
    d_cogAllRunning = true;
    d_watchdogAlive = true;
    d_actuatorReady = true;
    d_actuatorStalled = false;
    d_actuatorSettlingTimedOut = false;
    d_forceGaugeReady = true;

    memset(d_gpio, 0, sizeof(d_gpio));

    d_nvramMaxForceTensile = 5000;
    d_nvramLoadCellCapacity = 100000; /* a 100 N cell: overload past 120 N */
    d_nvramServoReadyInput = APP_CONTROL_SERVO_READY_NOT_WIRED;
    d_nvramGetReturn = true;
    d_nvramGetCalls = 0;
    d_nvramLastChannel = (dev_nvram_channel_t)0;

    d_pump = PUMP_UNTOUCHED;
    d_pumpInits = 0;
}

static void control_init(void)
{
    /* Matrix tests call control_init() many times in one RUN_TEST; reset the
     * lock pool so we never exhaust the mock's 8-slot table mid-test. */
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create();
    doubles_reset();
    /* app_control_data is a single file-static instance and app_control_init()
     * only assigns a few fields — the motionEnabled latch and pending request
     * flags persist across tests. Zero it for per-test isolation (legitimate
     * because we #include the module and own its storage in this binary). */
    memset(&app_control_data, 0, sizeof(app_control_data));
    app_control_init(HAL_lock_create());
}

/* control_init() for a machine whose load cell is rated `capacity_mN`. */
static void control_init_withCapacity(int32_t capacity_mN)
{
    control_init();
    d_nvramLoadCellCapacity = capacity_mN;
    app_control_init(app_control_data.lock);
}

/* Run() to a state where motion is enabled, no fault, no restriction → MANUAL,
 * which is the precondition for observing RESTRICTED/TEST transitions. */
static void enableMotion(void)
{
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    app_control_run(); /* processes the request, recomputes state */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
    TEST_ASSERT_TRUE(app_control_motionEnabled());
}


void setUp(void)
{
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create();
    global_timeus = 0;
}

void tearDown(void) {}

/**********************************************************************
 * init
 **********************************************************************/

void test_init_loadsMaxMachineTensionAndDisabled(void)
{
    VIBES_TEST("control.starts-disabled-with-stored-max-tension",
               "src/APP/app_control.c#app_control_init",
               "the controller starting up");
    VIBES_EXPECT("max-tension-from-profile",
                 "the maximum tension comes from the stored machine profile");
    VIBES_EXPECT("starts-disabled", "the machine starts disabled with motion off");
    doubles_reset();
    d_nvramMaxForceTensile = 12345;
    app_control_init(HAL_lock_create());

    /* init pulls the machine profile from the MACHINE_PROFILE channel ... */
    TEST_ASSERT_EQUAL_INT(1, d_nvramGetCalls);
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, d_nvramLastChannel);
    TEST_ASSERT_EQUAL_INT32(12345, app_control_data.nvram.maxMachineTension);

    /* ... and starts DISABLED with motion off. */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

/**********************************************************************
 * Fault detection + priority
 **********************************************************************/

void test_run_noFaultWhenAllInputsHealthy(void)
{
    VIBES_TEST("control.no-fault-when-healthy",
               "src/APP/app_control.c#app_control_run",
               "a freshly started controller with nothing tripped, stalled or unresponsive");
    VIBES_EXPECT_WHY("no-fault",
                     "the machine reports no fault",
                     "a fault raised when nothing is wrong holds the machine disabled and no test can be started");
    control_init();
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
}

void test_run_cogFaultDetected(void)
{
    VIBES_TEST("control.stopped-core-is-a-fault",
               "src/APP/app_control.c#app_control_run",
               "one of the cores stops reporting that it is running");
    VIBES_EXPECT_WHY("core-fault-reported",
                     "the machine faults and names a processor core as the reason",
                     "the motion and monitoring loops run on separate cores; one dying silently would leave the machine moving unsupervised");
    control_init();
    d_cogAllRunning = false; /* set BEFORE the run() that snapshots it */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_COG, app_control_getFault());
}

void test_run_watchdogFaultDetected(void)
{
    VIBES_TEST("control.watchdog-stall-fault",
               "src/APP/app_control.c#app_control_run",
               "a loop the watchdog supervises stops checking in, with every processor core still running");
    VIBES_EXPECT_WHY("watchdog-fault-reported",
                     "the machine faults and names the watchdog as the reason",
                     "a core counts as running even when the loop on it has wedged, so the check-in is the only thing that catches a stalled loop");
    control_init();
    d_watchdogAlive = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_WATCHDOG, app_control_getFault());
}

void test_run_esdPowerFaultDetected(void)
{
    VIBES_TEST("control.esd-power-loss-faults",
               "src/APP/app_control.c#app_control_run",
               "the emergency-stop power line reporting lost power, with everything else healthy");
    VIBES_EXPECT_WHY("power-fault-reported",
                     "the machine faults, giving the emergency-stop power supply as the reason",
                     "each emergency-stop reason sends the operator to a different part of the wiring to clear and reset");
    control_init();
    d_gpio[HAL_GPIO_ESD_POWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_POWER, app_control_getFault());
}

void test_run_servoCommunicationFaultWhenNotReady(void)
{
    VIBES_TEST("control.motor-drive-communication-fault",
               "src/APP/app_control.c#app_control_run",
               "the drive that moves the gantry stops reporting that it is ready");
    VIBES_EXPECT_WHY("drive-fault-reported",
                     "the machine reports a drive communication fault immediately",
                     "the machine is built with one of two motor drives, and only the drive actually running reports its readiness, so the controller asks the active one");
    control_init();
    d_actuatorReady = false; /* the active actuator's isReady == false → fault */
    app_control_run();
    /* Deliberately no debounce arming, and deliberately the FIRST run: despite
     * its name this fault is not a link at all. `actuator_isReady()` is the
     * motor control loop's "I ticked" flag, so one false reading means the loop
     * has stopped, and waiting 100 ms to say so would leave a machine applying
     * force with no servo. If someone reintroduces a window here, this fails. */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_COMMUNICATION, app_control_getFault());
}

void test_a_stall_faults_the_machine_and_stops_it(void)
{
    VIBES_TEST("control.stall-is-a-fault",
               "src/APP/app_control.c#app_control_private_processFaults",
               "motion enabled, then the drive reporting that the carriage is not following what it is being commanded");
    VIBES_EXPECT_WHY("stall-faults",
                     "the machine faults and names the stall",
                     "the drive has detected this for as long as it has existed and nothing read it, so a jammed carriage was driven against its jam until somebody noticed by ear");
    VIBES_EXPECT("motion-stops", "the machine leaves the enabled state and refuses motion");

    control_init();
    enableMotion();

    d_actuatorStalled = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_STALL, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

void test_a_stall_stays_reported_after_the_drive_stops_reporting_it(void)
{
    VIBES_TEST("control.stall-latches",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a stall that has faulted the machine, after which the drive stops reporting the stall");
    VIBES_EXPECT_WHY("fault-persists",
                     "the machine stays faulted on the stall",
                     "stopping the drive is what makes the stall stop being reported, so a fault recomputed from the live flag would clear itself the instant it acted, re-enable the machine, and drive into the same jam again roughly five times a second");

    control_init();
    enableMotion();
    d_actuatorStalled = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_STALL, app_control_getFault());

    /* The driver clears its own flag once it stops commanding velocity. */
    d_actuatorStalled = false;
    app_control_run();
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_STALL, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
}

void test_disabling_motion_acknowledges_a_stall(void)
{
    VIBES_TEST("control.stall-cleared-by-operator",
               "src/APP/app_control.c#app_control_private_processRequests",
               "a latched stall, and an operator asking for motion off while the drive is still reporting the stall");
    VIBES_EXPECT_WHY("cleared-on-first-request",
                     "the fault clears on that request, even though the drive still reports the stall",
                     "the request is processed before the faults are recomputed and the latch only re-arms while motion is enabled, so the stall still being reported on that tick is the residue of the one that stopped the machine");
    VIBES_EXPECT_WHY("can-re-enable",
                     "motion can be enabled again afterwards",
                     "the operator clears the jam by hand, and a fault with no way back would leave the machine needing a power cycle to recover from a stopped carriage");

    control_init();
    enableMotion();
    d_actuatorStalled = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_STALL, app_control_getFault());

    /* Acknowledged while the drive is STILL reporting the stall -- one press. */
    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());

    /* Jam cleared by hand, drive stops reporting, machine comes back. */
    d_actuatorStalled = false;
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
}

void test_a_stall_reported_while_disabled_does_not_fault(void)
{
    VIBES_TEST("control.stall-does-not-arm-while-disabled",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a machine with motion disabled, and a drive reporting a stall");
    VIBES_EXPECT_WHY("no-fault",
                     "no stall fault is raised",
                     "a stall means the drive is commanding motion it is not getting, which cannot be true of a machine that is not being driven; arming from it would leave a stopped machine unable to be enabled at all");

    control_init();
    TEST_ASSERT_FALSE(app_control_motionEnabled());
    d_actuatorStalled = true;
    app_control_run();
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
}

void test_a_settling_timeout_faults_until_motion_is_disabled(void)
{
    VIBES_TEST("control.settling-timeout-is-a-latched-fault",
               "src/APP/app_control.c#app_control_private_processFaults",
               "motion enabled, then the drive reporting that the axis did not come into position within the settling time, then that report clearing");
    VIBES_EXPECT("faults", "the machine faults with a settling timeout and leaves the enabled state");
    VIBES_EXPECT_WHY("latched",
                     "the fault stays after the drive stops reporting it",
                     "disabling the drive is what clears its report, so a fault read from the live report would clear itself and re-enable the machine");
    VIBES_EXPECT("cleared-by-disable", "asking for motion off clears it, and motion can be enabled again");

    control_init();
    enableMotion();
    d_actuatorSettlingTimedOut = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());

    d_actuatorSettlingTimedOut = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT, app_control_getFault());

    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
}

void test_run_forceGaugeCommunicationFaultWhenNotReady(void)
{
    VIBES_TEST("control.unresponsive-load-cell-is-a-fault",
               "src/APP/app_control.c#app_control_run",
               "the load cell stops reporting that it is ready");
    VIBES_EXPECT_WHY("load-cell-fault-reported",
                     "the machine faults and names the load cell as the reason",
                     "both the frame and the sample force limits are judged from the load cell, so a gauge gone quiet would leave the gantry pulling against a stale reading");
    control_init();
    d_forceGaugeReady = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION, app_control_getFault());
}

/* Recovery tolerance is the DRIVER's job, not a window here.
 *
 * This used to be an APP-layer debounce: a 100 ms window that had to outlast
 * dev_forceGauge's own worst-case recovery (a 20 ms read plus four 10 ms
 * retries), which meant app_control had to know a duration the driver already
 * knew, and guess it right. It now asks a question the driver can answer
 * exactly -- `ready` means ALIVE, false only once the retry budget is spent --
 * so this layer is a straight read with no notion of time at all.
 *
 * The blip case that shipped broken (one missed ADC frame faulting the machine
 * and killing a running test) is covered where it belongs, in
 * test_dev_forceGauge: `a_single_missed_reply_keeps_the_load_cell_ready`. */
void test_run_forceGaugeReadyNeverFaultsHoweverLongItRuns(void)
{
    VIBES_TEST("control.force-gauge-ready-never-faults",
               "src/APP/app_control.c#app_control_run",
               "a ready load cell with motion enabled, observed across many control cycles as time passes");
    VIBES_EXPECT_WHY("no-fault",
                     "the machine reports no fault",
                     "readiness is the driver's verdict that the load cell is alive, so this layer has no window of its own that time could outrun");
    VIBES_EXPECT("motion-stays-enabled", "motion stays enabled");
    control_init();
    enableMotion();

    d_forceGaugeReady = true;
    for (unsigned i = 0U; i < 50U; i++)
    {
        global_timeus += 10000U; /* time passing must not matter */
        app_control_run();
    }
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_motionEnabled());
}

/* ...and an un-ready gauge faults on the very first run, with no window to
 * wait out. The driver has already decided it has given up by the time it says
 * this, so any delay here is time a machine spends applying force against a
 * load cell known to be gone. */
void test_run_forceGaugeUnreadyFaultsImmediately(void)
{
    VIBES_TEST("control.force-gauge-unready-faults-immediately",
               "src/APP/app_control.c#app_control_run",
               "a load cell reporting unready, with motion enabled");
    VIBES_EXPECT_WHY("load-cell-fault-on-first-run",
                     "the machine faults on the first control update and names the load cell as the reason",
                     "the driver has already spent its retry budget by the time it reports unready, so any delay here is time spent applying force against a load cell known to be gone");
    VIBES_EXPECT("motion-disabled", "motion is disabled");
    control_init();
    enableMotion();

    d_forceGaugeReady = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION, app_control_getFault());
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

/* First-fault-wins: COG precedes WATCHDOG in the enum, so with both tripped the
 * reported fault is the lower-index one (COG). */
void test_run_firstFaultWinsPriority(void)
{
    VIBES_TEST("control.first-fault-wins",
               "src/APP/app_control.c#app_control_run",
               "a stopped core, a stalled watchdog and an unresponsive load cell together");
    VIBES_EXPECT("stopped-core-reported", "the machine reports the stopped core as the fault");
    control_init();
    d_cogAllRunning = false;       /* APP_CONTROL_FAULT_COG (index 1) */
    d_watchdogAlive = false;       /* APP_CONTROL_FAULT_WATCHDOG (index 2) */
    d_forceGaugeReady = false;     /* a much later fault */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_COG, app_control_getFault());
}

/**********************************************************************
 * Restriction detection + priority
 **********************************************************************/

/* Machine-tension restriction uses a strict '>' against maxMachineTension.
 * At exactly the threshold it must NOT trip; one above it must. */
void test_run_machineTensionBoundaryStrictGreater(void)
{
    VIBES_TEST("control.machine-tension-strict-boundary",
               "src/APP/app_control.c#app_control_run",
               "machine force at the configured maximum, then one unit above");
    VIBES_EXPECT("at-maximum-unrestricted",
                 "the machine stays unrestricted at the maximum");
    VIBES_EXPECT("above-maximum-restricts",
                 "one unit above the maximum it restricts motion and names frame tension");
    control_init();
    enableMotion();
    /* maxMachineTension defaults to 5000 from the profile. */

    /* Exactly at threshold → not restricted. */
    d_machineForce = 5000;
    app_control_run();
    TEST_ASSERT_FALSE(app_control_data.restriction[APP_CONTROL_RESTRICTION_MACHINE_TENSION]);
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);

    /* One above threshold → restricted. */
    d_machineForce = 5001;
    app_control_run();
    TEST_ASSERT_TRUE(app_control_data.restriction[APP_CONTROL_RESTRICTION_MACHINE_TENSION]);
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_MACHINE_TENSION, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

void test_run_doorRestrictionDetected(void)
{
    VIBES_TEST("control.open-door-restricts",
               "src/APP/app_control.c#app_control_run",
               "the door endstop reporting open while motion is enabled");
    VIBES_EXPECT_WHY("door-named",
                     "the machine names the door as the reason",
                     "the door is the last limit the controller checks, so a check stopping one short would leave the machine at full speed with the guard open");
    VIBES_EXPECT("restricted", "the machine goes to the restricted state");
    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_DOOR, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

/* First-restriction-wins: UPPER_ENDSTOP (index 4) precedes DOOR (index 6). */
void test_run_firstRestrictionWinsPriority(void)
{
    VIBES_TEST("control.first-restriction-wins",
               "src/APP/app_control.c#app_control_run",
               "the upper endstop reached and the door open together, with motion enabled");
    VIBES_EXPECT("upper-endstop-named",
                 "the machine names the upper endstop as the restriction");
    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_UPPER] = true; /* RESTRICTION_UPPER_ENDSTOP */
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;  /* RESTRICTION_DOOR */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_UPPER_ENDSTOP, app_control_getRestriction());
}

/* Machine-tension precedes the endstops in the enum, so it wins over a door
 * restriction even though both are active. */
void test_run_machineTensionWinsOverDoor(void)
{
    control_init();
    enableMotion();
    d_machineForce = 99999;                /* RESTRICTION_MACHINE_TENSION (idx 3) */
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;  /* RESTRICTION_DOOR (idx 6) */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_MACHINE_TENSION, app_control_getRestriction());
}

/**********************************************************************
 * Desired-state precedence
 **********************************************************************/

/* A fault forces DISABLED even though motion is enabled AND a restriction is
 * present (fault outranks everything). */
void test_run_faultForcesDisabledOverEverything(void)
{
    VIBES_TEST("control.fault-outranks-restriction",
               "src/APP/app_control.c#app_control_run",
               "a stopped core and an open door together, after the operator has enabled motion");
    VIBES_EXPECT_WHY("stays-disabled",
                     "the machine stays disabled",
                     "the restricted state only caps speed, so a restriction outranking a fault would keep the gantry pulling while something was known to be broken");
    VIBES_EXPECT("core-named", "the stopped core is given as the reason");
    control_init();
    enableMotion();

    d_cogAllRunning = false;               /* fault */
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;  /* restriction too */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_COG, app_control_getFault());
}

/* No fault but motion not enabled → DISABLED, even though a restriction exists.
 * (motionEnabled is false at boot, so we never call enableMotion here.) */
void test_run_motionDisabledOutranksRestriction(void)
{
    VIBES_TEST("control.motion-off-outranks-restriction",
               "src/APP/app_control.c#app_control_run",
               "a just-started machine with no faults, motion never enabled, and the door open");
    VIBES_EXPECT_WHY("stays-disabled",
                     "the machine stays disabled",
                     "the restricted state still lets the gantry move, so a limit reached must never be what brings the machine out of disabled");
    control_init();
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true; /* restriction present */
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
}

/* Motion enabled, no fault, no restriction, test not running → MANUAL. */
void test_run_manualWhenEnabledAndIdle(void)
{
    VIBES_TEST("control.manual-holds-while-idle",
               "src/APP/app_control.c#app_control_run",
               "an operator enabling motion with no fault, no limit reached and no test running, then nothing changing");
    VIBES_EXPECT("manual-held", "the machine holds manual mode across the following update");
    control_init();
    enableMotion();
    app_control_run(); /* steady-state */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
}

/* Motion enabled, no fault, no restriction, test running → TEST. */
void test_run_testStateWhenRunning(void)
{
    VIBES_TEST("control.test-run-leaves-manual",
               "src/APP/app_control.c#app_control_run",
               "a machine settled in manual control, then a test run starts");
    VIBES_EXPECT("test-state", "the machine leaves manual control and enters the test state");
    control_init();
    enableMotion();
    d_testRunning = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_TEST, app_control_data.state);
}

/* A restriction outranks the test-running flag → RESTRICTED, not TEST. */
void test_run_restrictionOutranksTest(void)
{
    VIBES_TEST("control.restriction-outranks-running-test",
               "src/APP/app_control.c#app_control_run",
               "a test already running with motion enabled, then the lower endstop reached");
    VIBES_EXPECT_WHY("restricted",
                     "the machine enters the restricted state",
                     "a limit reached during a test caps speed straight away, whatever stage the test has got to");
    VIBES_EXPECT("lower-endstop-named", "the lower endstop is given as the reason");
    control_init();
    enableMotion();
    d_testRunning = true;
    d_gpio[HAL_GPIO_ENDSTOP_LOWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_LOWER_ENDSTOP, app_control_getRestriction());
}

/**********************************************************************
 * Per-state outputs (motionEnabled / speedLimited)
 **********************************************************************/

void test_outputs_disabledStateGatesMotion(void)
{
    VIBES_TEST("control.motion-stays-off-until-enabled",
               "src/APP/app_control.c#app_control_run",
               "a freshly started machine with every input healthy and nobody having asked for motion");
    VIBES_EXPECT_WHY("no-motion",
                     "the machine allows no motion at all",
                     "a gantry that armed itself the moment everything looked healthy could start pulling with an operator's hands in the frame");
    VIBES_EXPECT("stays-disabled", "the machine stays disabled");
    control_init();
    app_control_run(); /* DISABLED (motion never enabled) */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
    TEST_ASSERT_FALSE(app_control_speedLimited());
}

void test_outputs_restrictedLimitsSpeed(void)
{
    VIBES_TEST("control.restricted-caps-speed",
               "src/APP/app_control.c#app_control_run",
               "motion enabled with no fault, then the door reporting open");
    VIBES_EXPECT_WHY("motion-kept",
                     "the machine enters the restricted state and keeps driving the gantry",
                     "a limit is something the operator still has to drive back off, so motion stays available");
    VIBES_EXPECT("speed-capped", "the gantry speed is capped");
    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run(); /* RESTRICTED */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
    /* RESTRICTED keeps motion enabled but caps the speed. */
    TEST_ASSERT_TRUE(app_control_motionEnabled());
    TEST_ASSERT_TRUE(app_control_speedLimited());
}

void test_outputs_manualEnablesMotionFullSpeed(void)
{
    VIBES_TEST("control.manual-runs-at-full-speed",
               "src/APP/app_control.c#app_control_run",
               "an operator enabling motion on a clean machine with no test running");
    VIBES_EXPECT("motion-allowed", "the machine permits motion");
    VIBES_EXPECT("full-speed", "the gantry runs at full speed");
    control_init();
    enableMotion(); /* MANUAL */
    TEST_ASSERT_TRUE(app_control_motionEnabled());
    TEST_ASSERT_FALSE(app_control_speedLimited());
}

void test_outputs_testEnablesMotionFullSpeed(void)
{
    VIBES_TEST("control.running-test-not-speed-limited",
               "src/APP/app_control.c#app_control_run",
               "a healthy machine with motion enabled and a test reported as running");
    VIBES_EXPECT_WHY("full-speed",
                     "the gantry runs at full speed",
                     "a tensile test is only valid if the gantry travels at the programmed rate");
    VIBES_EXPECT("test-state", "the machine enters the test state");
    VIBES_EXPECT("motion-kept", "motion stays available");
    control_init();
    enableMotion();
    d_testRunning = true;
    app_control_run(); /* TEST */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_TEST, app_control_data.state);
    TEST_ASSERT_TRUE(app_control_motionEnabled());
    TEST_ASSERT_FALSE(app_control_speedLimited());
}

/**********************************************************************
 * Motion-enable request handling
 **********************************************************************/

/* The request only takes effect on the NEXT run(); reading state before the
 * run still shows DISABLED. */
void test_request_motionEnabledTakesEffectNextRun(void)
{
    VIBES_TEST("control.motion-enable-takes-effect-next-cycle",
               "src/APP/app_control.c#app_control_run",
               "a fault-free machine sitting disabled, an operator asking to enable motion, with motion checked before and after the next control update");
    VIBES_EXPECT("request-accepted", "the request is accepted at once");
    VIBES_EXPECT_WHY("off-until-update",
                     "motion stays off until that update",
                     "that same update re-reads the cores, the load cell, the endstops and the door, so an accepted request can never move the machine without a fresh safety check");
    VIBES_EXPECT("enabled-by-update",
                 "that update puts the machine under manual control with motion on");
    control_init();
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());

    /* Before any run, the latched output still reflects boot DISABLED. */
    TEST_ASSERT_FALSE(app_control_motionEnabled());

    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
    TEST_ASSERT_TRUE(app_control_motionEnabled());
}

/* triggerMotionEnabled is gated on no active fault. With a fault latched, the
 * request is refused (returns false) and motion never enables. */
void test_request_motionEnabledRefusedWhileFaulted(void)
{
    VIBES_TEST("control.refused-enable-not-queued",
               "src/APP/app_control.c#app_control_run",
               "a stopped core, a request to enable motion made while that fault stands, then the core healthy again");
    VIBES_EXPECT("enable-refused", "the request is turned down while the fault stands");
    VIBES_EXPECT_WHY("stays-disabled",
                     "the machine stays disabled with motion off, and enabling it takes a fresh request",
                     "the gantry moves only when an operator asks for it with the machine already healthy");
    control_init();
    d_cogAllRunning = false;
    app_control_run(); /* latch the COG fault into faultedReason */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_COG, app_control_getFault());

    TEST_ASSERT_FALSE(app_control_triggerMotionEnabled());

    /* Even after the fault clears, motion stays disabled because the request
     * was refused (never latched). */
    d_cogAllRunning = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

/* triggerMotionDisabled always latches and disables motion on the next run. */
void test_request_motionDisabledAlwaysLatches(void)
{
    VIBES_TEST("control.stop-request-never-refused",
               "src/APP/app_control.c#app_control_run",
               "a machine under manual control with motion enabled, and an operator request to stop motion");
    VIBES_EXPECT_WHY("request-accepted",
                     "the request is accepted",
                     "a request to enable motion can be turned down by an active fault, but the stop path has no such gate");
    VIBES_EXPECT("disabled-next-update",
                 "the next update leaves the machine disabled with motion off");
    control_init();
    enableMotion(); /* MANUAL, motion enabled */

    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

/**********************************************************************
 * M4 — fault × restriction matrices (parameterized tables)
 **********************************************************************/

/* Trip exactly one fault source, leave all others healthy. */
static void trip_fault_only(app_control_fault_E fault)
{
    doubles_reset();
    d_cogAllRunning = true;
    d_watchdogAlive = true;
    d_actuatorReady = true;
    d_forceGaugeReady = true;
    memset(d_gpio, 0, sizeof(d_gpio));
    switch (fault)
    {
    case APP_CONTROL_FAULT_COG:
        d_cogAllRunning = false;
        break;
    case APP_CONTROL_FAULT_WATCHDOG:
        d_watchdogAlive = false;
        break;
    case APP_CONTROL_FAULT_ESD_POWER:
        d_gpio[HAL_GPIO_ESD_POWER] = true;
        break;
    case APP_CONTROL_FAULT_ESD_SWITCH:
        d_gpio[HAL_GPIO_ESD_SWITCH] = true;
        break;
    case APP_CONTROL_FAULT_ESD_UPPER:
        d_gpio[HAL_GPIO_ESD_UPPER] = true;
        break;
    case APP_CONTROL_FAULT_ESD_LOWER:
        d_gpio[HAL_GPIO_ESD_LOWER] = true;
        break;
    case APP_CONTROL_FAULT_SERVO_COMMUNICATION:
        d_actuatorReady = false;
        break;
    case APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION:
        d_forceGaugeReady = false;
        break;
    case APP_CONTROL_FAULT_FORCE_OVERLOAD:
        d_machineForce = 120001; /* one millinewton past 120% of the 100 N cell */
        break;
    case APP_CONTROL_FAULT_NONE:
    case APP_CONTROL_FAULT_COUNT:
    default:
        break;
    }
}

/* Trip one more fault source on top of whatever is already tripped. */
static void trip_fault_also(app_control_fault_E fault)
{
    switch (fault)
    {
    case APP_CONTROL_FAULT_COG:
        d_cogAllRunning = false;
        break;
    case APP_CONTROL_FAULT_WATCHDOG:
        d_watchdogAlive = false;
        break;
    case APP_CONTROL_FAULT_ESD_POWER:
        d_gpio[HAL_GPIO_ESD_POWER] = true;
        break;
    case APP_CONTROL_FAULT_ESD_SWITCH:
        d_gpio[HAL_GPIO_ESD_SWITCH] = true;
        break;
    case APP_CONTROL_FAULT_ESD_UPPER:
        d_gpio[HAL_GPIO_ESD_UPPER] = true;
        break;
    case APP_CONTROL_FAULT_ESD_LOWER:
        d_gpio[HAL_GPIO_ESD_LOWER] = true;
        break;
    case APP_CONTROL_FAULT_SERVO_COMMUNICATION:
        d_actuatorReady = false;
        break;
    case APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION:
        d_forceGaugeReady = false;
        break;
    case APP_CONTROL_FAULT_FORCE_OVERLOAD:
        d_machineForce = 120001;
        break;
    case APP_CONTROL_FAULT_SERVO_STALL:
        d_actuatorStalled = true;
        break;
    case APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT:
        d_actuatorSettlingTimedOut = true;
        break;
    case APP_CONTROL_FAULT_SERVO_NOT_READY:
        /* A drive whose ready output reads low when ready, reading high, past
         * its start-up time. */
        app_control_data.nvram.servoReadyInput = APP_CONTROL_SERVO_READY_WHEN_LOW;
        d_gpio[HAL_GPIO_SERVO_RDY] = true;
        global_timeus += (APP_CONTROL_SERVO_READY_TIME_MS + 1U) * 1000U;
        break;
    case APP_CONTROL_FAULT_NONE:
    case APP_CONTROL_FAULT_COUNT:
    default:
        break;
    }
}

/* Every non-NONE fault alone → getFault() == that fault, state DISABLED. */
void test_m4_each_fault_alone_reported_and_disables(void)
{
    VIBES_TEST("control.every-fault-alone-disables",
               "src/APP/app_control.c#app_control_run",
               "each fault source that can trip with motion off tripped in turn, with every other input healthy");
    VIBES_EXPECT_WHY("fault-named",
                     "the machine names that fault as the reason",
                     "the reported reason is what the operator reads to diagnose a machine that will not move, and each one points at a different part of the machine");
    VIBES_EXPECT("stays-disabled", "the machine stays disabled");
    VIBES_EXPECT("no-motion", "no motion is allowed");
    static const app_control_fault_E faults[] = {
        APP_CONTROL_FAULT_COG,
        APP_CONTROL_FAULT_WATCHDOG,
        APP_CONTROL_FAULT_ESD_POWER,
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
        APP_CONTROL_FAULT_SERVO_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_OVERLOAD,
    };
    for (size_t i = 0; i < sizeof(faults) / sizeof(faults[0]); i++)
    {
        control_init();
        trip_fault_only(faults[i]);
        app_control_run();
        TEST_ASSERT_EQUAL_INT(faults[i], app_control_getFault());
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
        TEST_ASSERT_FALSE(app_control_motionEnabled());
    }
}

/* Enable is refused while each fault is latched. */
void test_m4_enable_refused_for_each_fault(void)
{
    VIBES_TEST("control.no-enable-while-any-fault",
               "src/APP/app_control.c#app_control_run",
               "each fault source tripped on its own, with the operator then asking to enable motion");
    VIBES_EXPECT("enable-refused", "the request is turned down");
    VIBES_EXPECT("stays-disabled", "the machine stays disabled with motion off");
    static const app_control_fault_E faults[] = {
        APP_CONTROL_FAULT_COG,
        APP_CONTROL_FAULT_WATCHDOG,
        APP_CONTROL_FAULT_ESD_POWER,
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
        APP_CONTROL_FAULT_SERVO_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_OVERLOAD,
    };
    for (size_t i = 0; i < sizeof(faults) / sizeof(faults[0]); i++)
    {
        control_init();
        trip_fault_only(faults[i]);
        app_control_run();
        TEST_ASSERT_FALSE(app_control_triggerMotionEnabled());
        app_control_run();
        TEST_ASSERT_FALSE(app_control_motionEnabled());
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    }
}

/* The reporting order, pair by pair: with both of a neighbouring pair tripped,
 * the one earlier in the order is the reason given. The order is the
 * module's own, not the enum's: the emergency-stop inputs come before the
 * emergency-stop power they cut. */
void test_m4_first_fault_wins_adjacent_pairs(void)
{
    VIBES_TEST("control.fault-priority-order",
               "src/APP/app_control.c#app_control_run",
               "each neighbouring pair of fault causes tripped at the same time, in turn");
    VIBES_EXPECT_WHY("earlier-cause-reported",
                     "the earlier one is reported, in this order: core, watchdog, emergency stop, upper then lower end-of-travel emergency switch, emergency-stop power, drive, load cell link, overload",
                     "causes near the front produce the ones behind them, since a dead core also stops the drive answering and a pressed emergency stop is what cuts the emergency-stop power, so this order names the root cause");
    static const app_control_fault_E order[] = {
        APP_CONTROL_FAULT_COG,
        APP_CONTROL_FAULT_WATCHDOG,
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
        APP_CONTROL_FAULT_ESD_POWER,
        APP_CONTROL_FAULT_SERVO_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_OVERLOAD,
    };
    for (size_t i = 0; (i + 1U) < (sizeof(order) / sizeof(order[0])); i++)
    {
        control_init();
        trip_fault_only(order[i]);
        trip_fault_also(order[i + 1U]);
        app_control_run();
        TEST_ASSERT_EQUAL_INT(order[i], app_control_getFault());
    }
}

/* Every cause healthy again, without resetting the rest of the doubles. */
static void clear_every_cause(void)
{
    d_cogAllRunning = true;
    d_watchdogAlive = true;
    d_actuatorReady = true;
    d_actuatorStalled = false;
    d_actuatorSettlingTimedOut = false;
    d_forceGaugeReady = true;
    d_machineForce = 0;
    memset(d_gpio, 0, sizeof(d_gpio));
}

void test_every_fault_latches_until_motion_is_disabled(void)
{
    VIBES_TEST("control.every-fault-latches",
               "src/APP/app_control.c#app_control_private_processFaults",
               "motion enabled, each fault's cause appearing and then going away in turn, and the operator then asking for motion off");
    VIBES_EXPECT_WHY("fault-persists",
                     "with the cause gone the machine still names that fault and stays disabled",
                     "the request for motion outlives a fault, so a fault that cleared by itself would switch the drive back on with nobody asking, and a stall, a settling timeout or an overload goes away because the drive stopped");
    VIBES_EXPECT("cleared-by-operator", "the fault clears when the operator asks for motion off");
    VIBES_EXPECT("needs-fresh-enable", "motion stays off until the operator asks for it again, and that request is accepted");
    static const app_control_fault_E faults[] = {
        APP_CONTROL_FAULT_COG,
        APP_CONTROL_FAULT_WATCHDOG,
        APP_CONTROL_FAULT_ESD_POWER,
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
        APP_CONTROL_FAULT_SERVO_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_OVERLOAD,
        APP_CONTROL_FAULT_SERVO_STALL,
        APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT,
        APP_CONTROL_FAULT_SERVO_NOT_READY,
    };
    TEST_ASSERT_EQUAL_UINT((uint32_t)APP_CONTROL_FAULT_COUNT - 1U, sizeof(faults) / sizeof(faults[0]));
    for (size_t i = 0; i < sizeof(faults) / sizeof(faults[0]); i++)
    {
        control_init();
        trip_fault_only(APP_CONTROL_FAULT_NONE);
        enableMotion();
        trip_fault_also(faults[i]);
        app_control_run();
        clear_every_cause();
        app_control_run();
        app_control_run();
        TEST_ASSERT_EQUAL_INT(faults[i], app_control_getFault());
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
        TEST_ASSERT_FALSE(app_control_motionEnabled());

        TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
        app_control_run();
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
        app_control_run();
        TEST_ASSERT_FALSE(app_control_motionEnabled());

        TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
        app_control_run();
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
    }
}

void test_every_fault_with_motion_off_follows_its_cause(void)
{
    VIBES_TEST("control.every-fault-follows-cause-while-motion-off",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a machine with motion off, each fault's cause appearing and then going away in turn");
    VIBES_EXPECT("faults-while-present", "the machine names the fault while its cause is present");
    VIBES_EXPECT_WHY("clears-when-gone",
                     "the fault clears once the cause has gone, with nothing to acknowledge, and motion can be enabled",
                     "the emergency-stop circuit has no power and the load cell has not answered at start-up, and nothing was moving for them to stop");
    static const app_control_fault_E faults[] = {
        APP_CONTROL_FAULT_COG,
        APP_CONTROL_FAULT_WATCHDOG,
        APP_CONTROL_FAULT_ESD_POWER,
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
        APP_CONTROL_FAULT_SERVO_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
        APP_CONTROL_FAULT_FORCE_OVERLOAD,
    };
    for (size_t i = 0; i < sizeof(faults) / sizeof(faults[0]); i++)
    {
        control_init();
        trip_fault_only(faults[i]);
        app_control_run();
        TEST_ASSERT_EQUAL_INT(faults[i], app_control_getFault());

        clear_every_cause();
        app_control_run();
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
        TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    }
}

/**********************************************************************
 * Emergency-stop faults: the cause before the lost power, and the latch
 **********************************************************************/

void test_a_pressed_emergency_stop_is_named_over_the_power_it_cuts(void)
{
    VIBES_TEST("control.esd-cause-named-over-lost-power",
               "src/APP/app_control.c#app_control_private_processFaults",
               "the emergency-stop circuit without power together with, in turn, the emergency stop pressed, the upper end-of-travel emergency switch tripped, and the lower one tripped");
    VIBES_EXPECT_WHY("input-named",
                     "the machine names the input that was operated as the reason",
                     "any of the three opens the relay chain and takes the circuit's power with it, so the lost power is true every time and says nothing about which one to go and look at");
    static const app_control_fault_E inputs[] = {
        APP_CONTROL_FAULT_ESD_SWITCH,
        APP_CONTROL_FAULT_ESD_UPPER,
        APP_CONTROL_FAULT_ESD_LOWER,
    };
    for (size_t i = 0; i < sizeof(inputs) / sizeof(inputs[0]); i++)
    {
        control_init();
        trip_fault_only(APP_CONTROL_FAULT_ESD_POWER);
        trip_fault_also(inputs[i]);
        app_control_run();
        TEST_ASSERT_EQUAL_INT(inputs[i], app_control_getFault());
    }
}

void test_the_emergency_stop_is_named_even_when_the_lost_power_is_seen_first(void)
{
    VIBES_TEST("control.esd-cause-named-when-power-drops-first",
               "src/APP/app_control.c#app_control_private_processFaults",
               "motion enabled, the emergency-stop circuit losing power, and the pressed emergency stop itself read one update later");
    VIBES_EXPECT_WHY("stop-named",
                     "from that update on the machine names the emergency stop as the reason",
                     "the two contacts of one button do not change on the same update, and the reason is chosen afresh each update from everything seen so far");
    control_init();
    enableMotion();

    d_gpio[HAL_GPIO_ESD_POWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_POWER, app_control_getFault());

    d_gpio[HAL_GPIO_ESD_SWITCH] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_SWITCH, app_control_getFault());
}

void test_an_emergency_stop_stays_reported_after_it_is_released(void)
{
    VIBES_TEST("control.esd-latches",
               "src/APP/app_control.c#app_control_private_latching",
               "motion enabled, then the emergency stop pressed and released again, its circuit back in power");
    VIBES_EXPECT_WHY("fault-persists",
                     "the machine still names the emergency stop as its fault",
                     "the host reads the state once a second, and a press shorter than that would stop a test and leave no reason behind");
    VIBES_EXPECT_WHY("stays-disabled",
                     "the machine stays disabled with motion off",
                     "the request for motion outlives a fault, so without the latch releasing the emergency stop would switch the drive back on with nobody asking for it");

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ESD_SWITCH] = true;
    d_gpio[HAL_GPIO_ESD_POWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_SWITCH, app_control_getFault());

    d_gpio[HAL_GPIO_ESD_SWITCH] = false;
    d_gpio[HAL_GPIO_ESD_POWER] = false;
    app_control_run();
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_SWITCH, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

void test_disabling_motion_acknowledges_a_released_emergency_stop(void)
{
    VIBES_TEST("control.esd-cleared-by-operator",
               "src/APP/app_control.c#app_control_private_processRequests",
               "an emergency stop that stopped the machine and has since been released, and an operator asking for motion off");
    VIBES_EXPECT("fault-clears", "the fault clears on that request");
    VIBES_EXPECT_WHY("needs-fresh-enable",
                     "motion stays off until the operator asks for it again, and that request is then accepted",
                     "asking for motion off is the acknowledgement, and it withdraws the earlier request for motion with it");

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ESD_SWITCH] = true;
    app_control_run();
    d_gpio[HAL_GPIO_ESD_SWITCH] = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_SWITCH, app_control_getFault());

    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    app_control_run();
    TEST_ASSERT_FALSE(app_control_motionEnabled());

    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
}

void test_an_emergency_stop_still_pressed_keeps_its_fault_through_an_acknowledgement(void)
{
    VIBES_TEST("control.esd-still-pressed-keeps-fault",
               "src/APP/app_control.c#app_control_private_latching",
               "an emergency stop that stopped the machine and is still pressed, an operator asking for motion off, and the stop released afterwards");
    VIBES_EXPECT("fault-stays-while-pressed",
                 "the fault stays and a request to enable motion is refused for as long as the stop is pressed");
    VIBES_EXPECT_WHY("clears-on-release",
                     "the fault clears when the stop is released, with no second acknowledgement",
                     "the operator has already acknowledged it, and with motion off nothing is waiting to come back");

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ESD_SWITCH] = true;
    app_control_run();

    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_SWITCH, app_control_getFault());
    TEST_ASSERT_FALSE(app_control_triggerMotionEnabled());

    d_gpio[HAL_GPIO_ESD_SWITCH] = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
}

void test_an_emergency_stop_fault_with_motion_off_follows_its_input(void)
{
    VIBES_TEST("control.esd-follows-input-while-motion-off",
               "src/APP/app_control.c#app_control_private_latching",
               "a machine with motion off whose emergency-stop circuit has no power, and then has power");
    VIBES_EXPECT("faults-while-unpowered", "the machine reports the lost power as a fault while it lasts");
    VIBES_EXPECT_WHY("clears-when-powered",
                     "the fault clears once the circuit has power, with nothing to acknowledge",
                     "the circuit has no power at start-up until its reset button is pressed, and nothing was moving for it to stop");

    control_init();
    d_gpio[HAL_GPIO_ESD_POWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_ESD_POWER, app_control_getFault());

    d_gpio[HAL_GPIO_ESD_POWER] = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
}

/**********************************************************************
 * Load-cell overload
 **********************************************************************/

void test_a_force_past_the_overload_margin_faults_the_machine(void)
{
    VIBES_TEST("control.overload-faults-in-tension",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a 20 newton load cell, motion enabled under manual control, and the force rising in tension to exactly 120 percent of the cell's capacity and then one millinewton past it");
    VIBES_EXPECT("at-margin-no-fault", "at exactly 120 percent the machine carries on with no fault");
    VIBES_EXPECT_WHY("past-margin-faults",
                     "one millinewton past it the machine faults, names the overload and turns motion off",
                     "the drive can push about twice what a small cell survives, and a jog has no force limit of its own");

    control_init_withCapacity(20000);
    enableMotion();

    d_machineForce = 24000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_motionEnabled());

    d_machineForce = 24001;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_OVERLOAD, app_control_getFault());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_DISABLED, app_control_data.state);
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

void test_an_overload_in_compression_faults_the_machine(void)
{
    VIBES_TEST("control.overload-faults-in-compression",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a 20 newton load cell, motion enabled, and the force going one millinewton past 120 percent of the cell's capacity in compression");
    VIBES_EXPECT_WHY("faults",
                     "the machine faults, names the overload and turns motion off",
                     "driving the jaws together overloads the cell as surely as pulling them apart");

    control_init_withCapacity(20000);
    enableMotion();

    d_machineForce = -24000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());

    d_machineForce = -24001;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_OVERLOAD, app_control_getFault());
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

void test_an_overload_stops_a_running_test(void)
{
    VIBES_TEST("control.overload-faults-during-test",
               "src/APP/app_control.c#app_control_private_processFaults",
               "a 20 newton load cell and a test running, with the force going past 120 percent of the cell's capacity");
    VIBES_EXPECT_WHY("faults",
                     "the machine faults on the overload and turns motion off",
                     "a test's own force limit belongs to the sample and may be set above what the cell can take");

    control_init_withCapacity(20000);
    enableMotion();
    d_testRunning = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_TEST, app_control_data.state);

    d_machineForce = 25000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_OVERLOAD, app_control_getFault());
    TEST_ASSERT_FALSE(app_control_motionEnabled());
}

void test_an_overload_stays_reported_after_the_load_relaxes(void)
{
    VIBES_TEST("control.overload-latches",
               "src/APP/app_control.c#app_control_private_latching",
               "an overload that stopped the machine, the force then falling back to zero, and later an operator asking for motion off");
    VIBES_EXPECT_WHY("fault-persists",
                     "the machine stays faulted on the overload, with motion off, while the force is back at zero",
                     "stopping the drive is what lets the load relax, so a fault taken from the live reading would clear itself and switch the drive back on against the same load");
    VIBES_EXPECT("cleared-by-operator", "the fault clears when the operator asks for motion off, and motion can then be enabled again");

    control_init_withCapacity(20000);
    enableMotion();
    d_machineForce = 30000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_OVERLOAD, app_control_getFault());

    d_machineForce = 0;
    app_control_run();
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_FORCE_OVERLOAD, app_control_getFault());
    TEST_ASSERT_FALSE(app_control_motionEnabled());

    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_triggerMotionEnabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_MANUAL, app_control_data.state);
}

void test_a_profile_without_a_cell_capacity_has_no_overload_check(void)
{
    VIBES_TEST("control.overload-needs-a-capacity",
               "src/APP/app_control.c#app_control_init",
               "a machine profile that gives no load cell capacity, and a very large force reading");
    VIBES_EXPECT_WHY("no-fault",
                     "no overload fault is raised",
                     "the limit is a share of the capacity, and with none given every reading would be over it and the machine could never be enabled to set one");

    control_init_withCapacity(0);
    enableMotion();
    d_machineForce = 2000000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_motionEnabled());
}

/* Active (non-commented) restrictions each alone → RESTRICTED when motion on. */
void test_m4_each_active_restriction_alone(void)
{
    VIBES_TEST("control.every-physical-limit-restricts-alone",
               "src/APP/app_control.c#app_control_run",
               "motion enabled with no faults, then one limit tripped from a fresh start: frame tension, either travel endstop, or the door open");
    VIBES_EXPECT_WHY("limit-named",
                     "the machine names that limit as the reason",
                     "each limit is wired into the state machine separately, so one never connected would let the gantry run at full speed into the frame with nothing reported");
    VIBES_EXPECT("restricted", "the machine goes to the restricted state");
    /* MACHINE_TENSION */
    control_init();
    enableMotion();
    d_machineForce = 5001;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_MACHINE_TENSION, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
    TEST_ASSERT_TRUE(app_control_speedLimited());

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_UPPER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_UPPER_ENDSTOP, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_LOWER] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_LOWER_ENDSTOP, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_DOOR, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

/* The sample profile on the machine is the active one from the moment it is
 * written: its limits restrict in manual motion as well as in a test. */
void test_m4_sample_limits_restrict_outside_a_test(void)
{
    VIBES_TEST("control.sample-limits-restrict-outside-a-test",
               "src/APP/app_control.c#app_control_private_processRestrictions",
               "motion enabled with no test running, and the sample past its force limit, then past its extension limit instead");
    VIBES_EXPECT_WHY("force-restricts",
                     "past the force limit the machine is restricted, naming the sample's force",
                     "the sample profile on the machine is the one in force from the moment it is written, so it protects a specimen while it is jogged as well as during a test");
    VIBES_EXPECT("extension-restricts", "past the extension limit the machine is restricted, naming the sample's length");
    control_init();
    enableMotion();
    d_testRunning = false;
    d_forceExceeded = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_SAMPLE_TENSION, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);

    d_forceExceeded = false;
    d_displacementExceeded = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_SAMPLE_LENGTH, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

void test_compression_past_tensile_force_max_restricts(void)
{
    VIBES_TEST("control.compression-past-max-restricts",
               "src/APP/app_control.c#app_control_private_processRestrictions",
               "motion enabled on a machine whose Tensile Force Max is 5 N, with the frame in compression at 5 N exactly, then at 5.001 N");
    VIBES_EXPECT_WHY("at-max-free",
                     "at 5 N of compression the machine is not restricted",
                     "the limit is passed only beyond it, as in tension");
    VIBES_EXPECT_WHY("past-max-restricts",
                     "past it the machine is restricted with the machine tension reason",
                     "Tensile Force Max bounds the force either way: a compression overload, or a load cell wired the other way round, loads the frame as surely as tension");
    control_init();
    enableMotion();
    d_machineForce = -5000;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_NONE, app_control_getRestriction());
    d_machineForce = -5001;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_MACHINE_TENSION, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

/* control_init() for a machine whose drive-ready input is wired `input`. */
static void control_init_withServoReady(app_control_servoReadyInput_E input)
{
    control_init();
    d_nvramServoReadyInput = (int)input;
    app_control_init(app_control_data.lock);
}

void test_servo_not_ready_faults_for_each_polarity(void)
{
    VIBES_TEST("control.servo-not-ready-faults",
               "src/APP/app_control.c#app_control_private_servoNotReady",
               "motion enabled for longer than the drive's start-up time, with the drive-ready input wired ready-when-high and then ready-when-low, each reading in turn the level that means ready and the one that does not");
    VIBES_EXPECT("ready-no-fault", "the level that means ready raises no fault");
    VIBES_EXPECT_WHY("not-ready-faults",
                     "the other level faults the machine, naming the drive as not ready, and motion stops",
                     "a drive that is off or in alarm reports itself before the first move stalls on it");
    static const struct { app_control_servoReadyInput_E input; bool readyLevel; } cases[] = {
        { APP_CONTROL_SERVO_READY_WHEN_HIGH, true },
        { APP_CONTROL_SERVO_READY_WHEN_LOW, false },
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++)
    {
        control_init_withServoReady(cases[i].input);
        d_gpio[HAL_GPIO_SERVO_RDY] = cases[i].readyLevel;
        enableMotion();
        global_timeus += (APP_CONTROL_SERVO_READY_TIME_MS + 1U) * 1000U;
        app_control_run();
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());

        d_gpio[HAL_GPIO_SERVO_RDY] = (cases[i].readyLevel == false);
        app_control_run();
        TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_NOT_READY, app_control_getFault());
        TEST_ASSERT_FALSE(app_control_motionEnabled());
    }
}

void test_servo_not_ready_waits_for_the_drive_to_start(void)
{
    VIBES_TEST("control.servo-not-ready-start-up-grace",
               "src/APP/app_control.c#app_control_private_servoNotReady",
               "a drive-ready input wired ready-when-high reading not ready, with motion off, then for the drive's start-up time after motion is enabled, then past it");
    VIBES_EXPECT_WHY("motion-off-no-fault",
                     "with motion off it raises no fault, and motion can be enabled",
                     "the drive is powered through the charge pump's contactor, which holds only while motion is allowed");
    VIBES_EXPECT("start-up-no-fault", "for the start-up time after motion is enabled it raises no fault");
    VIBES_EXPECT("then-faults", "past the start-up time it faults the machine");
    control_init_withServoReady(APP_CONTROL_SERVO_READY_WHEN_HIGH);
    d_gpio[HAL_GPIO_SERVO_RDY] = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    enableMotion();
    global_timeus += (APP_CONTROL_SERVO_READY_TIME_MS - 1U) * 1000U;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    global_timeus += 2000U;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_SERVO_NOT_READY, app_control_getFault());
}

void test_unwired_servo_ready_input_is_ignored(void)
{
    VIBES_TEST("control.servo-ready-input-not-wired-ignored",
               "src/APP/app_control.c#app_control_private_servoNotReady",
               "a machine profile that leaves the drive-ready input not wired, motion enabled for longer than the drive's start-up time, and the input reading low and then high");
    VIBES_EXPECT_WHY("never-faults",
                     "neither level raises a fault",
                     "not wired is the default, so a profile from before the setting existed, or a board whose input floats, never faults on it");
    control_init_withServoReady(APP_CONTROL_SERVO_READY_NOT_WIRED);
    enableMotion();
    global_timeus += (APP_CONTROL_SERVO_READY_TIME_MS + 1U) * 1000U;
    d_gpio[HAL_GPIO_SERVO_RDY] = false;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    d_gpio[HAL_GPIO_SERVO_RDY] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
    TEST_ASSERT_TRUE(app_control_motionEnabled());
}

void test_m4_sample_tension_restricts_while_test_running(void)
{
    VIBES_TEST("control.sample-force-limit-restricts-during-test",
               "src/APP/app_control.c#app_control_run",
               "a test under way, the sample over its own force limit, and frame tension near zero");
    VIBES_EXPECT_WHY("force-limit-named",
                     "the machine names the sample force limit as the reason",
                     "the operator's configured force limit is what protects the specimen for the whole of a test");
    VIBES_EXPECT("restricted", "the machine enters the restricted state");
    VIBES_EXPECT("speed-capped", "the gantry speed is capped");
    control_init();
    enableMotion();
    d_testRunning = true;
    d_machineForce = 0;
    d_forceExceeded = true;
    app_control_run();
    TEST_ASSERT_TRUE(app_control_data.restriction[APP_CONTROL_RESTRICTION_SAMPLE_TENSION]);
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_SAMPLE_TENSION, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
    TEST_ASSERT_TRUE(app_control_speedLimited());
}

void test_m4_sample_length_restricts_while_test_running(void)
{
    VIBES_TEST("control.sample-extension-limit-restricts-during-test",
               "src/APP/app_control.c#app_control_run",
               "a test running with motion enabled, the sample past its extension limit, and frame tension low");
    VIBES_EXPECT_WHY("extension-limit-named",
                     "the machine names the sample extension limit as the reason",
                     "the operator's configured extension limit holds for the whole of a test");
    VIBES_EXPECT("restricted", "the machine enters the restricted state");
    control_init();
    enableMotion();
    d_testRunning = true;
    d_machineForce = 0;
    d_displacementExceeded = true;
    app_control_run();
    TEST_ASSERT_TRUE(app_control_data.restriction[APP_CONTROL_RESTRICTION_SAMPLE_LENGTH]);
    /* SAMPLE_LENGTH has lower enum index than SAMPLE_TENSION → wins alone. */
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_SAMPLE_LENGTH, app_control_getRestriction());
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
}

void test_m4_sample_length_wins_over_sample_tension(void)
{
    VIBES_TEST("control.sample-extension-limit-reported-over-force-limit",
               "src/APP/app_control.c#app_control_run",
               "a test under way with the sample past both its force and its extension limit at once");
    VIBES_EXPECT_WHY("extension-limit-named",
                     "the machine names the extension limit as the reason for the restriction",
                     "the two trip together as a specimen yields, so the reason shown to the operator is a fixed choice");
    control_init();
    enableMotion();
    d_testRunning = true;
    d_forceExceeded = true;
    d_displacementExceeded = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_SAMPLE_LENGTH, app_control_getRestriction());
}

/* Restriction priority chain: MACHINE_TENSION < UPPER < LOWER < DOOR indices. */
void test_m4_restriction_priority_chain(void)
{
    VIBES_TEST("control.restriction-priority-order",
               "src/APP/app_control.c#app_control_run",
               "tension above the frame maximum with both endstops and the door open; then tension back in range; then only the lower endstop and the door");
    VIBES_EXPECT_WHY("fixed-order",
                     "the machine names just one, in a fixed order: frame tension, the upper endstop, the lower endstop, then the door",
                     "only one reason is reported at a time, and when the top condition clears the next one down takes over");
    control_init();
    enableMotion();
    d_machineForce = 99999; /* idx MACHINE_TENSION */
    d_gpio[HAL_GPIO_ENDSTOP_UPPER] = true;
    d_gpio[HAL_GPIO_ENDSTOP_LOWER] = true;
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_MACHINE_TENSION, app_control_getRestriction());

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_UPPER] = true;
    d_gpio[HAL_GPIO_ENDSTOP_LOWER] = true;
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_UPPER_ENDSTOP, app_control_getRestriction());

    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_LOWER] = true;
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_RESTRICTION_LOWER_ENDSTOP, app_control_getRestriction());
}

/**********************************************************************
 * main
 **********************************************************************/

/**********************************************************************
 * Charge pump
 **********************************************************************/

void test_chargePump_runsWhileMotionAllowed(void)
{
    VIBES_TEST("control.charge-pump-while-motion-allowed",
               "src/APP/app_control.c#app_control_run",
               "a healthy machine, before and after motion is enabled, idle and running a test");
    VIBES_EXPECT("idle-before-enable", "the charge pump is stopped until motion is enabled");
    VIBES_EXPECT_WHY("pumps-when-enabled",
                     "the charge pump is fed on every control tick while motion is enabled, in manual and in a test",
                     "the safety contactor holds only while the pump keeps coming, so a tick that skips it lets the drive drop out");
    control_init();
    TEST_ASSERT_EQUAL_INT(1, d_pumpInits);
    app_control_run();
    TEST_ASSERT_EQUAL_INT(PUMP_STOPPED, d_pump);

    enableMotion();
    TEST_ASSERT_EQUAL_INT(PUMP_FED, d_pump);
    d_pump = PUMP_UNTOUCHED;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(PUMP_FED, d_pump);

    d_testRunning = true;
    d_pump = PUMP_UNTOUCHED;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_TEST, app_control_data.state);
    TEST_ASSERT_EQUAL_INT(PUMP_FED, d_pump);
}

void test_chargePump_runsWhileRestricted(void)
{
    VIBES_TEST("control.charge-pump-while-restricted",
               "src/APP/app_control.c#app_control_run",
               "motion enabled with the door open");
    VIBES_EXPECT_WHY("pumps-restricted",
                     "the charge pump keeps running",
                     "a restriction slows the machine but leaves it able to move, so the drive stays powered");
    control_init();
    enableMotion();
    d_gpio[HAL_GPIO_ENDSTOP_DOOR] = true;
    d_pump = PUMP_UNTOUCHED;
    app_control_run();
    TEST_ASSERT_EQUAL_INT(APP_CONTROL_STATE_RESTRICTED, app_control_data.state);
    TEST_ASSERT_EQUAL_INT(PUMP_FED, d_pump);
}

void test_chargePump_stopsOnMotionOff(void)
{
    VIBES_TEST("control.charge-pump-stops-on-motion-off",
               "src/APP/app_control.c#app_control_run",
               "a machine with motion enabled whose operator turns motion off");
    VIBES_EXPECT("stopped", "the charge pump stops on the next control tick");
    control_init();
    enableMotion();
    TEST_ASSERT_TRUE(app_control_triggerMotionDisabled());
    app_control_run();
    TEST_ASSERT_EQUAL_INT(PUMP_STOPPED, d_pump);
}

void test_chargePump_stopsOnEveryFault(void)
{
    VIBES_TEST("control.charge-pump-stops-on-fault",
               "src/APP/app_control.c#app_control_run",
               "a machine with motion enabled that meets each of its faults in turn");
    VIBES_EXPECT_WHY("stopped-each",
                     "each fault stops the charge pump on the tick it is seen",
                     "the contactor is the stop that does not depend on the firmware still being right, so every reason the machine disables itself opens it too");
    for (int fault = 0; fault < 9; fault++)
    {
        control_init();
        enableMotion();
        switch (fault)
        {
        case 0: d_cogAllRunning = false; break;
        case 1: d_watchdogAlive = false; break;
        case 2: d_gpio[HAL_GPIO_ESD_POWER] = true; break;
        case 3: d_gpio[HAL_GPIO_ESD_SWITCH] = true; break;
        case 4: d_gpio[HAL_GPIO_ESD_UPPER] = true; break;
        case 5: d_gpio[HAL_GPIO_ESD_LOWER] = true; break;
        case 6: d_actuatorReady = false; break;
        case 7: d_forceGaugeReady = false; break;
        default: d_actuatorStalled = true; break;
        }
        d_pump = PUMP_UNTOUCHED;
        app_control_run();
        TEST_ASSERT_NOT_EQUAL_INT(APP_CONTROL_FAULT_NONE, app_control_getFault());
        TEST_ASSERT_EQUAL_INT_MESSAGE(PUMP_STOPPED, d_pump, "a fault left the pump running");
    }
}

int main(void)
{
    UNITY_BEGIN();

    RUN_TEST(test_init_loadsMaxMachineTensionAndDisabled);

    RUN_TEST(test_run_noFaultWhenAllInputsHealthy);
    RUN_TEST(test_run_cogFaultDetected);
    RUN_TEST(test_run_watchdogFaultDetected);
    RUN_TEST(test_run_esdPowerFaultDetected);
    RUN_TEST(test_run_servoCommunicationFaultWhenNotReady);
    RUN_TEST(test_a_stall_faults_the_machine_and_stops_it);
    RUN_TEST(test_a_stall_stays_reported_after_the_drive_stops_reporting_it);
    RUN_TEST(test_disabling_motion_acknowledges_a_stall);
    RUN_TEST(test_a_stall_reported_while_disabled_does_not_fault);
    RUN_TEST(test_a_settling_timeout_faults_until_motion_is_disabled);
    RUN_TEST(test_run_forceGaugeCommunicationFaultWhenNotReady);
    RUN_TEST(test_every_fault_latches_until_motion_is_disabled);
    RUN_TEST(test_every_fault_with_motion_off_follows_its_cause);
    RUN_TEST(test_run_forceGaugeReadyNeverFaultsHoweverLongItRuns);
    RUN_TEST(test_run_forceGaugeUnreadyFaultsImmediately);
    RUN_TEST(test_run_firstFaultWinsPriority);

    RUN_TEST(test_run_machineTensionBoundaryStrictGreater);
    RUN_TEST(test_run_doorRestrictionDetected);
    RUN_TEST(test_run_firstRestrictionWinsPriority);
    RUN_TEST(test_run_machineTensionWinsOverDoor);

    RUN_TEST(test_run_faultForcesDisabledOverEverything);
    RUN_TEST(test_run_motionDisabledOutranksRestriction);
    RUN_TEST(test_run_manualWhenEnabledAndIdle);
    RUN_TEST(test_run_testStateWhenRunning);
    RUN_TEST(test_run_restrictionOutranksTest);

    RUN_TEST(test_outputs_disabledStateGatesMotion);
    RUN_TEST(test_outputs_restrictedLimitsSpeed);
    RUN_TEST(test_outputs_manualEnablesMotionFullSpeed);
    RUN_TEST(test_outputs_testEnablesMotionFullSpeed);

    RUN_TEST(test_request_motionEnabledTakesEffectNextRun);
    RUN_TEST(test_request_motionEnabledRefusedWhileFaulted);
    RUN_TEST(test_request_motionDisabledAlwaysLatches);

    RUN_TEST(test_m4_each_fault_alone_reported_and_disables);
    RUN_TEST(test_m4_enable_refused_for_each_fault);
    RUN_TEST(test_m4_first_fault_wins_adjacent_pairs);
    RUN_TEST(test_a_pressed_emergency_stop_is_named_over_the_power_it_cuts);
    RUN_TEST(test_the_emergency_stop_is_named_even_when_the_lost_power_is_seen_first);
    RUN_TEST(test_an_emergency_stop_stays_reported_after_it_is_released);
    RUN_TEST(test_disabling_motion_acknowledges_a_released_emergency_stop);
    RUN_TEST(test_an_emergency_stop_still_pressed_keeps_its_fault_through_an_acknowledgement);
    RUN_TEST(test_an_emergency_stop_fault_with_motion_off_follows_its_input);
    RUN_TEST(test_a_force_past_the_overload_margin_faults_the_machine);
    RUN_TEST(test_an_overload_in_compression_faults_the_machine);
    RUN_TEST(test_an_overload_stops_a_running_test);
    RUN_TEST(test_an_overload_stays_reported_after_the_load_relaxes);
    RUN_TEST(test_a_profile_without_a_cell_capacity_has_no_overload_check);
    RUN_TEST(test_m4_each_active_restriction_alone);
    RUN_TEST(test_m4_sample_limits_restrict_outside_a_test);
    RUN_TEST(test_compression_past_tensile_force_max_restricts);
    RUN_TEST(test_servo_not_ready_faults_for_each_polarity);
    RUN_TEST(test_servo_not_ready_waits_for_the_drive_to_start);
    RUN_TEST(test_unwired_servo_ready_input_is_ignored);
    RUN_TEST(test_m4_sample_tension_restricts_while_test_running);
    RUN_TEST(test_m4_sample_length_restricts_while_test_running);
    RUN_TEST(test_m4_sample_length_wins_over_sample_tension);
    RUN_TEST(test_m4_restriction_priority_chain);
    RUN_TEST(test_chargePump_runsWhileMotionAllowed);
    RUN_TEST(test_chargePump_runsWhileRestricted);
    RUN_TEST(test_chargePump_stopsOnMotionOff);
    RUN_TEST(test_chargePump_stopsOnEveryFault);

    return UNITY_END();
}
