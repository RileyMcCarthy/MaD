/*
 * Unit tests for app_messageSlave — the ProtoEmb protocol bridge. The generated
 * ProtoEmb runtime/codec is compiled in for real; every app/dev/io collaborator
 * is doubled. Tests call the bridge onRead/onWrite ProtoEmb callbacks directly
 * (the runtime would otherwise invoke them) and assert the app-state to
 * protocol-struct mapping. Wire encode/decode is covered by test_core/test_protoemb.
 *
 * The generated codec + runtime live in a SEPARATE TU (zz_protoemb_gen.c) so their
 * weak default callbacks are overridden at link by app_messageSlave's strong ones
 * (#including both in one TU is a redefinition error).
 */
#include <unity.h>
#include "vibes_behaviour.h"
#include <string.h>
#include <stdarg.h>
#include <stdio.h>
#include "../../src/APP/app_messageSlave.c"

extern void HAL_lock_mock_reset(void);
extern int HAL_system_mock_rebootCount;
extern uint32_t global_timeus;

/* ---- app_gauge ---- */
static int32_t d_force[APP_GAUGE_COORD_COUNT];
static int32_t d_pos[APP_GAUGE_COORD_COUNT];
static int d_setLenCount, d_setForceCount;
int32_t app_gauge_getForce(app_gauge_coord_E c) { return d_force[c]; }
int32_t app_gauge_getPosition(app_gauge_coord_E c) { return d_pos[c]; }
void app_gauge_setGaugeLength(void) { d_setLenCount++; }
void app_gauge_setGaugeForce(void) { d_setForceCount++; }

/* ---- app_motion ---- */
static int32_t d_setpoint;
int32_t app_motion_getSetpoint(void) { return d_setpoint; }
static int32_t d_commanded;
int32_t app_motion_getCommandedPosition(void) { return d_commanded; }
static bool d_profileUsable;
bool app_motion_isProfileUsable(void) { return d_profileUsable; }

/* ---- app_control ---- */
static app_control_fault_E d_fault;
static app_control_restriction_E d_restriction;
static bool d_motionEnabled, d_trigEnRet, d_trigDisRet;
app_control_fault_E app_control_getFault(void) { return d_fault; }
app_control_restriction_E app_control_getRestriction(void) { return d_restriction; }
bool app_control_motionEnabled(void) { return d_motionEnabled; }
bool app_control_triggerMotionEnabled(void) { return d_trigEnRet; }
static int d_trigDisCount;
bool app_control_triggerMotionDisabled(void) { d_trigDisCount++; return d_trigDisRet; }

/* ---- app_testManagement ---- */
static bool d_isRunning, d_isBusy, d_addMoveRet, d_startRet;
static app_motion_move_t d_lastManualMove;
static char d_lastGcodeId[16];
static int d_endCount;
static int d_startCount;
bool app_testManagement_isRunning(void) { return d_isRunning; }
bool app_testManagement_isBusy(void) { return d_isBusy; }
bool app_testManagement_triggerTestEnd(void) { d_endCount++; return true; }
bool app_testManagement_triggerTestStart(const char *id)
{
    d_startCount++;
    strncpy(d_lastGcodeId, id, sizeof(d_lastGcodeId) - 1);
    return d_startRet;
}
static int d_addMoveCount;
bool app_testManagement_addManualMove(const app_motion_move_t *m) { d_addMoveCount++; d_lastManualMove = *m; return d_addMoveRet; }
static app_testManagement_programCheck_S d_programCheck;
void app_testManagement_getProgramCheck(app_testManagement_programCheck_S *out) { *out = d_programCheck; }

/* ---- app_monitor ---- */
static app_monitor_sampleProfile_S d_getProfile, d_setProfile;
static bool d_setProfileRet;
static int d_setProfileCount;
static char d_testName[32];
void app_monitor_getSampleProfile(app_monitor_sampleProfile_S *p) { *p = d_getProfile; }
bool app_monitor_setSampleProfile(app_monitor_sampleProfile_S *p) { d_setProfile = *p; d_setProfileCount++; return d_setProfileRet; }
void app_monitor_setTestName(const char *n) { strncpy(d_testName, n, sizeof(d_testName) - 1); }

/* ---- app_notification ---- */
static int d_notifyCount;
static char d_notifyText[128];
static app_notification_type_E d_notifyType;
void app_notification_send(app_notification_type_E t, const char *f, ...)
{
    d_notifyType = t;
    va_list args;
    va_start(args, f);
    (void)vsnprintf(d_notifyText, sizeof(d_notifyText), f, args);
    va_end(args);
    d_notifyCount++;
}

/* ---- dev_nvram ---- */
static MachineProfile d_nvramProfile;
static int d_updateCount;
static bool d_nvramSaving;
bool dev_nvram_isSaving(void) { return d_nvramSaving; }
bool dev_nvram_getChannelData(dev_nvram_channel_t c, void *d, size_t s) { (void)c; memcpy(d, &d_nvramProfile, s < sizeof(d_nvramProfile) ? s : sizeof(d_nvramProfile)); return true; }
bool dev_nvram_updateChannelData(dev_nvram_channel_t c, void *d, size_t s) { (void)c; memcpy(&d_nvramProfile, d, s < sizeof(d_nvramProfile) ? s : sizeof(d_nvramProfile)); d_updateCount++; return true; }

/* ---- IO_fullDuplexSerial: bytes the host sent, and the bridge's replies ---- */
static uint8_t d_rx[64];
static uint32_t d_rxLen, d_rxPos;
static uint8_t d_tx[64];
static uint32_t d_txLen;
bool IO_fullDuplexSerial_send(IO_fullDuplexSerial_channel_E ch, const uint8_t *d, uint32_t l)
{
    (void)ch;
    for (uint32_t i = 0U; (i < l) && (d_txLen < sizeof(d_tx)); i++)
    {
        d_tx[d_txLen++] = d[i];
    }
    return true;
}
uint32_t IO_fullDuplexSerial_available(IO_fullDuplexSerial_channel_E ch) { (void)ch; return d_rxLen - d_rxPos; }
bool IO_fullDuplexSerial_receive(IO_fullDuplexSerial_channel_E ch, uint8_t *d, uint32_t l)
{
    (void)ch; (void)l;
    if (d_rxPos >= d_rxLen)
    {
        return false;
    }
    *d = d_rx[d_rxPos++];
    return true;
}

/* ---- IO_SDCard ---- */
static bool d_sdPushRet, d_sdOpenRet, d_sdLastOpenFailed, d_sdClosed;
static int d_sdOpenCount;
static IO_SDCard_readDirectStatus_E d_readStatus;
static app_motion_move_t d_lastSdPush;
/* Pushes the card's write queue takes before it is full, and what it took. */
#define D_SD_PUSHED_MAX (16U)
static uint32_t d_sdPushRoom;
static uint32_t d_sdPushCount;
static app_motion_move_t d_sdPushed[D_SD_PUSHED_MAX];
bool IO_SDCard_push(IO_SDCard_channel_E ch, void *d, uint32_t s)
{
    (void)ch;
    memcpy(&d_lastSdPush, d, s < sizeof(d_lastSdPush) ? s : sizeof(d_lastSdPush));
    if (!d_sdPushRet || (d_sdPushCount >= d_sdPushRoom))
    {
        return false;
    }
    if (d_sdPushCount < D_SD_PUSHED_MAX)
    {
        d_sdPushed[d_sdPushCount] = d_lastSdPush;
    }
    d_sdPushCount++;
    return true;
}
bool IO_SDCard_open(IO_SDCard_channel_E ch, const char *n, IO_SDCard_mode_E m) { (void)ch; (void)n; (void)m; d_sdOpenCount++; return d_sdOpenRet; }
bool IO_SDCard_lastOpenFailed(IO_SDCard_channel_E ch) { (void)ch; return d_sdLastOpenFailed; }
bool IO_SDCard_isClosed(IO_SDCard_channel_E ch) { (void)ch; return d_sdClosed; }
uint32_t IO_SDCard_readDirectEx(IO_SDCard_channel_E ch, const char *fileName, void *buffer, uint32_t index, uint32_t count, IO_SDCard_readDirectStatus_E *outStatus)
{
    (void)ch; (void)fileName; (void)buffer; (void)index; (void)count;
    *outStatus = d_readStatus;
    return 0;
}

/* The erase of the card's runs. */
static bool d_sdErasing, d_sdEraseRet;
static int d_sdEraseCount;
static IO_SDCard_eraseStatus_S d_eraseStatus;
bool IO_SDCard_erase(void) { d_sdEraseCount++; return d_sdEraseRet; }
bool IO_SDCard_isErasing(void) { return d_sdErasing; }
void IO_SDCard_getEraseStatus(IO_SDCard_eraseStatus_S *status) { *status = d_eraseStatus; }

static int s_lock;
void setUp(void)
{
    HAL_lock_mock_reset();
    _stdio_debug_lock = HAL_lock_create();
    s_lock = HAL_lock_create();
    memset(d_force, 0, sizeof(d_force));
    memset(d_pos, 0, sizeof(d_pos));
    d_setLenCount = d_setForceCount = 0;
    d_setpoint = 0;
    d_profileUsable = true;
    d_fault = 0; d_restriction = 0; d_motionEnabled = false; d_trigEnRet = d_trigDisRet = false;
    d_trigDisCount = 0;
    d_isRunning = d_isBusy = d_addMoveRet = d_startRet = false;
    memset(&d_lastManualMove, 0, sizeof(d_lastManualMove));
    d_addMoveCount = 0;
    d_rxLen = d_rxPos = 0U;
    d_txLen = 0U;
    memset(d_lastGcodeId, 0, sizeof(d_lastGcodeId));
    d_endCount = 0;
    d_startCount = 0;
    memset(&d_getProfile, 0, sizeof(d_getProfile));
    memset(&d_setProfile, 0, sizeof(d_setProfile));
    d_setProfileRet = false; d_setProfileCount = 0;
    memset(d_testName, 0, sizeof(d_testName));
    d_notifyCount = 0;
    d_notifyText[0] = '\0';
    memset(&d_programCheck, 0, sizeof(d_programCheck));
    memset(&d_nvramProfile, 0, sizeof(d_nvramProfile));
    d_updateCount = 0;
    d_nvramSaving = false;
    d_sdPushRet = d_sdOpenRet = false;
    d_sdLastOpenFailed = false;
    d_sdClosed = false; /* a program upload is open */
    d_sdOpenCount = 0;
    d_readStatus = IO_SDCARD_READDIRECT_STATUS_OK;
    memset(&d_lastSdPush, 0, sizeof(d_lastSdPush));
    d_sdPushRoom = 0xFFFFFFFFU;
    d_sdPushCount = 0U;
    memset(d_sdPushed, 0, sizeof(d_sdPushed));
    d_sdErasing = false;
    d_sdEraseRet = true;
    d_sdEraseCount = 0;
    memset(&d_eraseStatus, 0, sizeof(d_eraseStatus));
    d_eraseStatus.state = IO_SDCARD_ERASE_IDLE;
    d_notifyType = APP_NOTIFICATION_TYPE_MESSAGE;
    memset(&app_message_slave_data, 0, sizeof(app_message_slave_data));
    app_messageSlave_init(s_lock);
}
void tearDown(void) {}

/* A machine configuration every field of which the machine accepts. */
static void valid_configuration(ProtoEmb_MachineConfiguration_t *in)
{
    memset(in, 0, sizeof(*in));
    strncpy(in->name, "RIG-A", sizeof(in->name) - 1);
    in->encoderStepsPerMM = 2400;
    in->servoStepsPerMM = 6400;
    in->loadCellCapacity = 100000;
    in->loadCellSensitivity = -4868009;
    in->maxPosition = 100;
    in->maxVelocity = 30;
    in->maxAcceleration = 200;
    in->maxForceTensile = 5000;
    in->homingVelocity = 10;
    in->homingOffset = 5;
    in->jawOffset = 25;
    in->restrictedVelocity = 2;
    in->servoKp = 10000;
    in->servoInPositionWindow = 1;
    in->servoSettlingTime = 1000;
}

/* A batch of program moves as the app uploads it: the program position of its
 * first move (little-endian uint32), then each move, a linear move to x um. */
static uint16_t program_batch(uint8_t *buf, uint32_t position, const int32_t *xs, uint32_t count)
{
    memcpy(buf, &position, sizeof(position));
    for (uint32_t i = 0U; i < count; i++)
    {
        ProtoEmb_Move_t move;
        memset(&move, 0, sizeof(move));
        move.g = PROTOEMB_GCODE_LINEAR_MOVE;
        move.x = xs[i];
        move.f = 1000;
        ProtoEmb_Move_encode(&buf[sizeof(position) + (i * PROTOEMB_MOVE_WIRE_SIZE)], &move);
    }
    return (uint16_t)(sizeof(position) + (count * PROTOEMB_MOVE_WIRE_SIZE));
}

/* A program waveform record as the app uploads it: its program position, then the waveform. */
static uint16_t program_waveform(uint8_t *buf, uint32_t position, uint32_t cycles)
{
    ProtoEmb_WaveformMove_t wave;
    memset(&wave, 0, sizeof(wave));
    wave.amplitude = 30000;
    wave.frequency = 1000000;
    wave.cycles = cycles;
    wave.skewPerMille = 500;
    memcpy(buf, &position, sizeof(position));
    ProtoEmb_WaveformMove_encode(&buf[sizeof(position)], &wave);
    return (uint16_t)(sizeof(position) + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE);
}

/* The host sends one WRITE frame; the bridge reads it on its next run. */
static void host_writes(uint8_t command, const uint8_t *payload, uint16_t size)
{
    uint8_t crc = 0U;
    for (uint16_t i = 0U; i < size; i++)
    {
        uint8_t in = payload[i];
        for (uint8_t b = 0U; b < 8U; b++)
        {
            const uint8_t mix = (uint8_t)((crc ^ in) & 0x01U);
            crc >>= 1U;
            if (mix != 0U)
            {
                crc ^= 0x8CU;
            }
            in >>= 1U;
        }
    }
    d_rxLen = d_rxPos = 0U;
    d_rx[d_rxLen++] = 0x55U;
    d_rx[d_rxLen++] = 0x01U;
    d_rx[d_rxLen++] = command;
    d_rx[d_rxLen++] = (uint8_t)(size & 0xFFU);
    d_rx[d_rxLen++] = (uint8_t)(size >> 8U);
    memcpy(&d_rx[d_rxLen], payload, size);
    d_rxLen += size;
    d_rx[d_rxLen++] = crc;
    d_txLen = 0U;
    app_messageSlave_run();
}

/* A linear move to 1 mm at 2 mm/s whose G-code field carries wire index `gWire`. */
static void move_with_gcode_index(uint8_t *buf, uint8_t gWire)
{
    ProtoEmb_Move_t move;
    memset(&move, 0, sizeof(move));
    move.g = PROTOEMB_GCODE_LINEAR_MOVE;
    move.x = 1000;
    move.f = 2000;
    ProtoEmb_Move_encode(buf, &move);
    buf[0] = (uint8_t)((buf[0] & 0xF0U) | (gWire & 0x0FU));
}

static void open_program(void)
{
    d_sdOpenRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0001", 6U));
}

void test_onRead_state_maps_app_control(void)
{
    VIBES_TEST("bridge.state-reports-fault-restriction-test-and-motion",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_state",
               "a known fault, a known restriction, a test running, and motion enabled");
    VIBES_EXPECT("all-four-returned", "reading the state back returns all four unchanged");
    d_fault = 3; d_restriction = 2; d_isRunning = true; d_isBusy = true; d_motionEnabled = true;
    ProtoEmb_MachineState_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_state(&out));
    TEST_ASSERT_EQUAL_INT(3, out.faultedReason);
    TEST_ASSERT_EQUAL_INT(2, out.restrictedReason);
    TEST_ASSERT_TRUE(out.testRunning);
    TEST_ASSERT_TRUE(out.motionEnabled);
}

void test_onRead_state_counts_a_waiting_start_as_running(void)
{
    VIBES_TEST("bridge.state-test-running-from-accepted-start",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_state",
               "a test start the machine has accepted, waiting for a jog to finish before its program is checked");
    VIBES_EXPECT_WHY("test-running",
                     "the machine reports a test running",
                     "the control app gives a started test a few seconds to show as running, and a start that waits for a jog can take longer");
    d_isRunning = false; d_isBusy = true;
    ProtoEmb_MachineState_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_state(&out));
    TEST_ASSERT_TRUE(out.testRunning);
}

void test_onRead_firmware_version_default(void)
{
    VIBES_TEST("bridge.unversioned-firmware-reports-zero",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_firmware_version",
               "firmware built without a version stamp");
    VIBES_EXPECT_WHY("version-zero",
                     "the machine reports its version as 0.0.0",
                     "a build without a stamp still answers, so the control app can tell the machine is there");
    ProtoEmb_FirmwareVersion_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_firmware_version(&out));
    TEST_ASSERT_EQUAL_STRING("0.0.0", out.version);
}

void test_onRead_device_info_reports_protocol(void)
{
    VIBES_TEST("bridge.device-info-reports-protocol",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_device_info",
               "the control app asks the machine which protocol it speaks");
    VIBES_EXPECT_WHY("protocol-number",
                     "the machine answers with the protocol version its message definitions were generated from",
                     "the control app drives only firmware whose protocol version equals its own, and offers a firmware update otherwise");
    ProtoEmb_DeviceInfo_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_device_info(&out));
    TEST_ASSERT_EQUAL_UINT32(PROTOEMB_PROTOCOL_VERSION, out.protocolVersion);
}

void test_onRead_sample_profile_maps_monitor(void)
{
    VIBES_TEST("bridge.sample-profile-read-matches-loaded",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_sample_profile",
               "a sample profile loaded into the machine");
    VIBES_EXPECT("limits-returned",
                 "reading it back returns the loaded force limit, extension limit and specimen thickness");
    d_getProfile.maxForce = 75; d_getProfile.maxVelocity = 30; d_getProfile.maxDisplacement = 150;
    d_getProfile.sampleWidth = 12; d_getProfile.sampleThickness = 3;
    ProtoEmb_SampleProfile_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sample_profile(&out));
    TEST_ASSERT_EQUAL_INT(75, out.maxForce);
    TEST_ASSERT_EQUAL_INT(150, out.maxDisplacement);
    TEST_ASSERT_EQUAL_INT(3, out.sampleThickness);
}

void test_onWrite_motion_enable_true_acks_on_trigger(void)
{
    VIBES_TEST("bridge.enable-motion-ack-follows-machine",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_motion_enable",
               "a request to enable motion, first on a healthy machine, then on a machine holding a fault");
    VIBES_EXPECT("ack-when-taken", "the request is acknowledged when the machine takes it");
    VIBES_EXPECT_WHY("refused-when-declined",
                     "the request is refused, and the refusal names the fault as the reason",
                     "the control app must not show motion as enabled until the machine has taken the request");
    d_trigEnRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_motion_enable(true));
    d_trigEnRet = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_FAULTED, ProtoEmb_onWrite_motion_enable(true));
}

void test_onWrite_motion_enable_false_uses_disable_trigger(void)
{
    VIBES_TEST("bridge.disable-motion-stops",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_motion_enable",
               "a request to disable motion, with the machine ready to stop");
    VIBES_EXPECT_WHY("stop-acknowledged",
                     "motion is stopped and the request is acknowledged",
                     "disable is the operator stop, a different request from enable");
    d_trigDisRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_motion_enable(false));
}

void test_onWrite_gauge_length_and_force(void)
{
    VIBES_TEST("bridge.zero-length-and-force-latch-and-ack",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_gauge_length",
               "a request to zero gauge length, then a request to zero force");
    VIBES_EXPECT("zero-points-latched", "each zero point is latched exactly once");
    VIBES_EXPECT("each-acknowledged", "each request is acknowledged");
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_gauge_length());
    TEST_ASSERT_EQUAL_INT(1, d_setLenCount);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_gauge_force());
    TEST_ASSERT_EQUAL_INT(1, d_setForceCount);
}

void test_onWrite_manual_move_fills_and_forwards(void)
{
    VIBES_TEST("bridge.jog-carries-target-speed-pause",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_manual_move",
               "a jog with a target, a speed and a pause, first accepted, then turned down with motion on and again with motion off");
    VIBES_EXPECT("values-carried", "the target, speed and pause reach the machine unchanged");
    VIBES_EXPECT("accepted-acknowledged", "the jog is acknowledged when the machine accepts it");
    VIBES_EXPECT("turned-down-refused", "a jog turned down with motion on is refused, naming the machine as busy");
    VIBES_EXPECT("motion-off-refused", "a jog turned down with motion off is refused, naming motion being off as the reason");
    ProtoEmb_Move_t in;
    memset(&in, 0, sizeof(in));
    in.g = (ProtoEmb_GCode_E)1; in.x = 1234; in.f = 56; in.p = 78;
    d_addMoveRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_manual_move(&in));
    TEST_ASSERT_EQUAL_UINT8(1, d_lastManualMove.g);
    TEST_ASSERT_EQUAL_INT32(1234, d_lastManualMove.x);
    TEST_ASSERT_EQUAL_INT32(56, d_lastManualMove.f);
    TEST_ASSERT_EQUAL_UINT32(78, d_lastManualMove.p);

    d_addMoveRet = false;
    d_motionEnabled = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_manual_move(&in));
    d_motionEnabled = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_MOTION_DISABLED, ProtoEmb_onWrite_manual_move(&in));
}

void test_unusable_profile_names_itself_when_a_jog_or_test_is_refused(void)
{
    VIBES_TEST("bridge.unusable-profile-named-as-the-refusal",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_manual_move",
               "motion on, and a machine whose profile cannot describe it turning down a jog and a test start");
    VIBES_EXPECT_WHY("profile-named",
                     "both are refused, naming the unusable machine profile as the reason",
                     "the operator can fix a profile only once told it is the reason; refused as busy, the machine looks merely slow to take the jog");
    ProtoEmb_Move_t in;
    memset(&in, 0, sizeof(in));
    in.g = (ProtoEmb_GCode_E)1; in.x = 1000; in.f = 1000;
    d_motionEnabled = true;
    d_profileUsable = false;
    d_addMoveRet = false;
    d_startRet = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_PROFILE_INVALID, ProtoEmb_onWrite_manual_move(&in));
    ProtoEmb_TestRun_t run;
    memset(&run, 0, sizeof(run));
    memcpy(run.gcodeId, "gc0001", 6);
    memcpy(run.testDataId, "td0001", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_PROFILE_INVALID, ProtoEmb_onWrite_test_run(&run));
}

void test_onWrite_test_move_pushes_to_sd(void)
{
    VIBES_TEST("bridge.test-move-stored-on-card",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "an opened program whose first move arrives with room on the card, then its second move with the card full");
    VIBES_EXPECT("move-stored", "the first move reaches the card with its target unchanged");
    VIBES_EXPECT("stored-acknowledged", "the stored move is acknowledged");
    VIBES_EXPECT("full-card-refused", "the move offered to the full card is refused, naming the card's full write queue as the reason");
    open_program();
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t first[1] = { 99 };
    d_sdPushRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, first, 1U)));
    TEST_ASSERT_EQUAL_INT32(99, d_lastSdPush.x);
    d_sdPushRet = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_QUEUE_FULL, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 1U, first, 1U)));
}

void test_program_upload_sent_twice_is_stored_once(void)
{
    VIBES_TEST("bridge.program-upload-sent-twice-stored-once",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "an opened program whose first batch of two moves arrives twice, as when its acknowledgement was lost and the app sent it again, then a batch with the third move");
    VIBES_EXPECT("repeat-acknowledged", "the repeated batch is acknowledged");
    VIBES_EXPECT_WHY("each-move-stored-once",
                     "the card holds the three moves once each, in program order",
                     "every upload names the program position of its first move, and the machine appends only the moves it does not hold yet");
    open_program();
    d_sdPushRet = true;
    uint8_t batch[4U + (2U * PROTOEMB_MOVE_WIRE_SIZE)];
    const int32_t firstTwo[2] = { 1000, 2000 };
    const int32_t third[1] = { 3000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, firstTwo, 2U)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, firstTwo, 2U)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 2U, third, 1U)));
    TEST_ASSERT_EQUAL_UINT32(3U, d_sdPushCount);
    TEST_ASSERT_EQUAL_INT32(1000, d_sdPushed[0].x);
    TEST_ASSERT_EQUAL_INT32(2000, d_sdPushed[1].x);
    TEST_ASSERT_EQUAL_INT32(3000, d_sdPushed[2].x);
}

void test_program_upload_resent_after_full_card_stores_only_the_rest(void)
{
    VIBES_TEST("bridge.program-upload-resumes-after-full-card",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "an opened program whose batch of three moves fills the card's write queue after the first, then is sent again once the card has caught up");
    VIBES_EXPECT("part-refused", "the first offer is refused, naming the card's full write queue as the reason");
    VIBES_EXPECT("each-move-stored-once", "after the second offer the card holds the three moves once each, in program order");
    open_program();
    d_sdPushRet = true;
    d_sdPushRoom = 1U;
    uint8_t batch[4U + (3U * PROTOEMB_MOVE_WIRE_SIZE)];
    const int32_t three[3] = { 1000, 2000, 3000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_QUEUE_FULL, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, three, 3U)));
    d_sdPushRoom = 0xFFFFFFFFU;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, three, 3U)));
    TEST_ASSERT_EQUAL_UINT32(3U, d_sdPushCount);
    TEST_ASSERT_EQUAL_INT32(1000, d_sdPushed[0].x);
    TEST_ASSERT_EQUAL_INT32(2000, d_sdPushed[1].x);
    TEST_ASSERT_EQUAL_INT32(3000, d_sdPushed[2].x);
}

void test_program_upload_past_the_end_is_refused(void)
{
    VIBES_TEST("bridge.program-upload-past-gap-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "an opened program holding no moves yet, sent a batch that starts at its third move");
    VIBES_EXPECT("gap-named", "the batch is refused, naming the gap in the program as the reason");
    VIBES_EXPECT("nothing-stored", "nothing reaches the card");
    open_program();
    d_sdPushRet = true;
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t one[1] = { 1000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_PROGRAM_GAP, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 2U, one, 1U)));
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdPushCount);
}

void test_program_waveform_sent_twice_is_stored_once(void)
{
    VIBES_TEST("bridge.program-waveform-sent-twice-stored-once",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_waveform",
               "an opened program whose first record, a waveform, arrives twice, then a move as its second record");
    VIBES_EXPECT("repeat-acknowledged", "the repeated waveform is acknowledged");
    VIBES_EXPECT("each-record-stored-once", "the card holds the waveform once, followed by the move");
    open_program();
    d_sdPushRet = true;
    uint8_t wave[4U + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE];
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 7U)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 7U)));
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t one[1] = { 1000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 1U, one, 1U)));
    TEST_ASSERT_EQUAL_UINT32(2U, d_sdPushCount);
    TEST_ASSERT_EQUAL_UINT8(G123_WAVEFORM, d_sdPushed[0].g);
    TEST_ASSERT_EQUAL_UINT32(7U, d_sdPushed[0].wave.cycles);
    TEST_ASSERT_EQUAL_INT32(1000, d_sdPushed[1].x);
}

void test_program_open_starts_the_positions_afresh(void)
{
    VIBES_TEST("bridge.program-open-starts-count-afresh",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "a program opened and given one move, then a new program opened and given its own first move");
    VIBES_EXPECT("new-first-move-stored", "the new program's first move reaches the card");
    open_program();
    d_sdPushRet = true;
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t first[1] = { 1000 };
    const int32_t next[1] = { 5000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, first, 1U)));
    open_program();
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, next, 1U)));
    TEST_ASSERT_EQUAL_UINT32(2U, d_sdPushCount);
    TEST_ASSERT_EQUAL_INT32(5000, d_sdPushed[1].x);
}

void test_onWrite_sample_profile_maps_and_forwards(void)
{
    VIBES_TEST("bridge.sample-profile-write-loads-limits",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sample_profile_write",
               "a sample profile written with force and extension limits");
    VIBES_EXPECT("limits-loaded", "the machine loads those limits exactly once");
    VIBES_EXPECT("write-acknowledged", "the write is acknowledged");
    ProtoEmb_SampleProfile_t in;
    memset(&in, 0, sizeof(in));
    in.maxForce = 80; in.maxVelocity = 25; in.maxDisplacement = 120; in.sampleWidth = 10; in.sampleThickness = 2;
    d_setProfileRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_sample_profile_write(&in));
    TEST_ASSERT_EQUAL_INT(1, d_setProfileCount);
    TEST_ASSERT_EQUAL_INT(80, d_setProfile.maxForce);
    TEST_ASSERT_EQUAL_INT(120, d_setProfile.maxDisplacement);
}

void test_onWrite_sample_profile_refused_during_test(void)
{
    VIBES_TEST("bridge.sample-profile-refused-during-test",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sample_profile_write",
               "a sample profile written while a test is starting, running or finishing");
    VIBES_EXPECT("named-busy", "the write is refused, naming the machine as busy");
    VIBES_EXPECT_WHY("limits-kept",
                     "the test under way keeps the limits it started with",
                     "the sample limits are what stop a test before the specimen or the machine is overloaded, so a test runs to the limits it was started with");
    ProtoEmb_SampleProfile_t in;
    memset(&in, 0, sizeof(in));
    in.maxForce = 80;
    d_setProfileRet = true;
    d_isBusy = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_sample_profile_write(&in));
    TEST_ASSERT_EQUAL_INT(0, d_setProfileCount);
}

void test_onWrite_test_run_idle_does_not_end(void)
{
    VIBES_TEST("bridge.start-test-while-idle-starts-only",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_run",
               "a request to start a named test while no test session is under way");
    VIBES_EXPECT_WHY("no-stop",
                     "no stop is issued",
                     "stopping a test is a request of its own, and a stop issued with a start would race it");
    VIBES_EXPECT("test-started", "the test starts once, under its program and run names");
    VIBES_EXPECT("request-acknowledged", "the request is acknowledged");
    d_isBusy = false;
    d_startRet = true;
    ProtoEmb_TestRun_t in;
    memset(&in, 0, sizeof(in));
    memcpy(in.gcodeId, "gc0001", 6);
    memcpy(in.testDataId, "td0001", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_run(&in));
    TEST_ASSERT_EQUAL_INT(0, d_endCount);
    TEST_ASSERT_EQUAL_INT(1, d_startCount);
    TEST_ASSERT_EQUAL_STRING("gc0001", d_lastGcodeId);
    TEST_ASSERT_EQUAL_STRING("td0001", d_testName);
}

void test_onWrite_test_run_while_busy_is_refused(void)
{
    VIBES_TEST("bridge.start-test-while-busy-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_run",
               "a request to start a named test while another test is starting, running or finishing");
    VIBES_EXPECT_WHY("answered-busy",
                     "the request is answered at once, refused with the machine named as busy",
                     "the link has to keep answering every request, a stop included, while a test is under way");
    VIBES_EXPECT_WHY("running-test-untouched",
                     "the test under way is neither stopped nor renamed, and no other test is started",
                     "one test runs at a time, and the one running keeps its own program and recording");
    d_isBusy = true;
    d_startRet = true;
    d_motionEnabled = true;
    app_monitor_setTestName("td0001");
    ProtoEmb_TestRun_t in;
    memset(&in, 0, sizeof(in));
    memcpy(in.gcodeId, "gc0002", 6);
    memcpy(in.testDataId, "td0002", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_test_run(&in));
    TEST_ASSERT_EQUAL_INT(0, d_endCount);
    TEST_ASSERT_EQUAL_INT(0, d_startCount);
    TEST_ASSERT_EQUAL_STRING("td0001", d_testName);
}

/* M5 bridge matrix: start NACK when triggerTestStart fails; END only when busy. */
void test_m5_onWrite_test_run_start_nack_when_rejected(void)
{
    VIBES_TEST("bridge.start-test-refused-when-machine-rejects",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_run",
               "a request to start a test while idle with motion on, with the machine turning the start down");
    VIBES_EXPECT_WHY("request-refused",
                     "the request is refused, naming the machine as busy",
                     "the control app has to see the refusal so a test is not shown as running");
    VIBES_EXPECT("no-stop", "no stop is issued");
    VIBES_EXPECT("start-offered-once", "the start is put to the machine once");
    d_isBusy = false;
    d_startRet = false; /* firmware rejects the start */
    d_motionEnabled = true;
    ProtoEmb_TestRun_t in;
    memset(&in, 0, sizeof(in));
    memcpy(in.gcodeId, "gc0003", 6);
    memcpy(in.testDataId, "td0003", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_test_run(&in));
    TEST_ASSERT_EQUAL_INT(0, d_endCount);
    TEST_ASSERT_EQUAL_INT(1, d_startCount);
}

void test_onWrite_test_run_refused_with_motion_off(void)
{
    VIBES_TEST("bridge.start-test-refused-with-motion-off",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_run",
               "a request to start a test while motion is off");
    VIBES_EXPECT_WHY("motion-off-named",
                     "the request is refused, naming motion being off as the reason",
                     "the operator can act on that reason: turn motion on and start again");
    d_isBusy = false;
    d_startRet = false;
    d_motionEnabled = false;
    ProtoEmb_TestRun_t in;
    memset(&in, 0, sizeof(in));
    memcpy(in.gcodeId, "gc0004", 6);
    memcpy(in.testDataId, "td0004", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_MOTION_DISABLED, ProtoEmb_onWrite_test_run(&in));
}

void test_onWriteRaw_wrong_size_payloads_name_the_size(void)
{
    VIBES_TEST("bridge.wrong-size-payload-refused-as-bad-size",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_waveform",
               "a waveform, a configuration, a jog, a sample profile and a test start, each sent with the wrong number of bytes, and a program upload with none");
    VIBES_EXPECT_WHY("each-named-bad-size",
                     "each is refused, naming the payload size as the reason",
                     "a control app built from a different protocol layout sends payloads of the wrong size, and the reason says so");
    const uint8_t bytes[3] = { 1U, 2U, 3U };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWrite_test_waveform(bytes, sizeof(bytes)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWriteRaw_machine_configuration_write(bytes, sizeof(bytes)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWriteRaw_manual_move(bytes, sizeof(bytes)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWriteRaw_sample_profile_write(bytes, sizeof(bytes)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWriteRaw_test_run(bytes, sizeof(bytes)));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onWrite_test_move(bytes, 0U));
}

void test_m5_onWrite_manual_move_nacks_when_busy(void)
{
    /* same as bridge.jog-carries-target-speed-pause: a jog the machine turns down is refused */
    d_addMoveRet = false; /* addManualMove rejects while busy */
    d_motionEnabled = true;
    ProtoEmb_Move_t in;
    memset(&in, 0, sizeof(in));
    in.g = (ProtoEmb_GCode_E)1;
    in.x = 10;
    in.f = 5;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_manual_move(&in));
}

void test_servo_gains_round_trip_through_bridge(void)
{
    VIBES_TEST("bridge.servo-gains-saved-and-read-back",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_machine_configuration_write",
               "a machine configuration written with a servo proportional gain of 12.5 per second and an integral gain of 40 per second squared");
    VIBES_EXPECT("gains-read-back", "reading the profile back returns both gains unchanged");
    VIBES_EXPECT("enable-polarity-read-back",
                 "a drive enable polarity of active low written with them reads back unchanged");
    VIBES_EXPECT("in-position-read-back",
                 "an in-position window of 0.005 mm and a settling time of 250 ms written with them read back unchanged");
    ProtoEmb_MachineConfiguration_t in;
    valid_configuration(&in);
    in.servoStepsPerMM = 200;
    in.servoKp = 12500;
    in.servoKi = 40000;
    in.servoEnableActiveLow = 1;
    in.servoInPositionWindow = 5;
    in.servoSettlingTime = 250;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_machine_configuration_write(&in));
    ProtoEmb_MachineConfiguration_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_machine_configuration(&out));
    TEST_ASSERT_EQUAL_INT32(12500, out.servoKp);
    TEST_ASSERT_EQUAL_INT32(40000, out.servoKi);
    TEST_ASSERT_EQUAL_INT32(1, out.servoEnableActiveLow);
    TEST_ASSERT_EQUAL_INT32(5, out.servoInPositionWindow);
    TEST_ASSERT_EQUAL_INT32(250, out.servoSettlingTime);
}

void test_sample_carries_the_commanded_position(void)
{
    VIBES_TEST("bridge.sample-carries-commanded-position",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_sample",
               "a move whose trajectory is at 1.5 mm on its way to a 4 mm target");
    VIBES_EXPECT_WHY("commanded-sent",
                     "the live sample carries the 1.5 mm the trajectory is at, beside the 4 mm target",
                     "the gap between where the machine is told to be and where it is, is the servo's following error");
    d_setpoint = 4000000;
    d_commanded = 1500000;
    ProtoEmb_Sample_t s;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sample(&s));
    TEST_ASSERT_EQUAL_INT32(1500000, s.machineCommanded);
    TEST_ASSERT_EQUAL_INT32(4000000, s.machineSetpoint);
}

void test_machine_configuration_round_trips_through_bridge(void)
{
    VIBES_TEST("bridge.machine-config-saved-and-read-back",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_machine_configuration_write",
               "a machine configuration written with steps per millimetre, travel, load-cell sensitivity and a name");
    VIBES_EXPECT_WHY("config-stored",
                     "the configuration is stored once",
                     "the saved profile is what the next boot will use");
    VIBES_EXPECT("operator-notified", "the operator is notified");
    VIBES_EXPECT("read-back-matches",
                 "reading the profile back returns the same steps per millimetre, travel, sensitivity and name");
    VIBES_EXPECT("write-acknowledged", "the write is acknowledged");
    ProtoEmb_MachineConfiguration_t in;
    valid_configuration(&in);
    in.servoStepsPerMM = 200; in.maxPosition = 150;
    in.loadCellSensitivity = -2000000;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_machine_configuration_write(&in));
    TEST_ASSERT_EQUAL_INT(1, d_updateCount);   /* persisted to nvram */
    TEST_ASSERT_TRUE(d_notifyCount >= 1);       /* user notified */

    ProtoEmb_MachineConfiguration_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_machine_configuration(&out));
    TEST_ASSERT_EQUAL_INT32(200, out.servoStepsPerMM);
    TEST_ASSERT_EQUAL_INT32(150, out.maxPosition);
    TEST_ASSERT_EQUAL_INT32(-2000000, out.loadCellSensitivity);
    TEST_ASSERT_EQUAL_STRING("RIG-A", out.name);
}

void test_machine_configuration_out_of_range_is_refused(void)
{
    VIBES_TEST("bridge.machine-config-out-of-range-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_machine_configuration_write",
               "machine configuration writes each with one value the machine cannot use: Velocity Max of -5 and of 0, an encoder of 0 steps per millimetre, a Servo Kp of 0, a Position Max of -1, an In-Position Window of 2000 um, a load cell sensitivity of 0");
    VIBES_EXPECT_WHY("refused-out-of-range",
                     "each write is refused as a value out of range",
                     "the machine reads its configuration only at boot, so a value it cannot use, once saved, leaves it unable to move, home or hold position until someone notices and rewrites it");
    VIBES_EXPECT("nothing-saved", "nothing is saved for any of them");
    VIBES_EXPECT_WHY("field-and-range-named",
                     "the operator is warned with the field's name and the range it accepts, in the units the app shows it in",
                     "a refusal that does not say which value is wrong leaves the operator guessing across eighteen fields");
    static const struct { uint32_t offset; int32_t value; const char *text; } cases[] = {
        { offsetof(ProtoEmb_MachineConfiguration_t, maxVelocity), -5, "Velocity Max must be 1 to 1000 mm/s" },
        { offsetof(ProtoEmb_MachineConfiguration_t, maxVelocity), 0, "Velocity Max must be 1 to 1000 mm/s" },
        { offsetof(ProtoEmb_MachineConfiguration_t, encoderStepsPerMM), 0, "Encoder must be 1 to 100000 step/mm" },
        { offsetof(ProtoEmb_MachineConfiguration_t, servoKp), 0, "Servo Kp must be 0.001 to 1000 1/s" },
        { offsetof(ProtoEmb_MachineConfiguration_t, maxPosition), -1, "Position Max must be 1 to 1000 mm" },
        { offsetof(ProtoEmb_MachineConfiguration_t, servoInPositionWindow), 2000, "In-Position Window must be 1 to 1000 um" },
        { offsetof(ProtoEmb_MachineConfiguration_t, loadCellSensitivity), 0, "Load Cell Sensitivity must not be 0" },
    };
    for (uint32_t i = 0U; i < (sizeof(cases) / sizeof(cases[0])); i++)
    {
        ProtoEmb_MachineConfiguration_t in;
        valid_configuration(&in);
        memcpy(&((uint8_t *)&in)[cases[i].offset], &cases[i].value, sizeof(int32_t));
        d_notifyText[0] = '\0';
        TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_CONFIG_OUT_OF_RANGE,
                              ProtoEmb_onWrite_machine_configuration_write(&in));
        TEST_ASSERT_NOT_NULL_MESSAGE(strstr(d_notifyText, cases[i].text), d_notifyText);
    }
    TEST_ASSERT_EQUAL_INT(0, d_updateCount);
}

void test_machine_configuration_at_its_bounds_is_saved(void)
{
    VIBES_TEST("bridge.machine-config-bounds-accepted",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_machine_configuration_write",
               "a machine configuration with every field at the bottom of its range, then one with every field at the top");
    VIBES_EXPECT_WHY("both-saved",
                     "both are saved",
                     "the ranges are inclusive: a Restricted Velocity of 0 holds the machine still while it is restricted, and a Load Cell Capacity of 0 switches the overload check off");
    ProtoEmb_MachineConfiguration_t in;
    valid_configuration(&in);
    in.encoderStepsPerMM = 1; in.servoStepsPerMM = 1; in.loadCellCapacity = 0; in.loadCellSensitivity = -100000000;
    in.loadCellZeroBalance = -100000000; in.maxPosition = 1; in.maxVelocity = 1; in.maxAcceleration = 1;
    in.maxForceTensile = 1; in.homingVelocity = 1; in.homingOffset = 0; in.jawOffset = 0; in.restrictedVelocity = 0;
    in.servoKp = 1; in.servoKi = 0; in.servoEnableActiveLow = 0; in.servoInPositionWindow = 1; in.servoSettlingTime = 10;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_machine_configuration_write(&in));
    in.encoderStepsPerMM = 100000; in.servoStepsPerMM = 100000; in.loadCellCapacity = 1000000000;
    in.loadCellSensitivity = 100000000; in.loadCellZeroBalance = 100000000; in.maxPosition = 1000;
    in.maxVelocity = 1000; in.maxAcceleration = 10000; in.maxForceTensile = 1000000000; in.homingVelocity = 1000;
    in.homingOffset = 1000; in.jawOffset = 1000; in.restrictedVelocity = 1000; in.servoKp = 1000000;
    in.servoKi = 1000000; in.servoEnableActiveLow = 1; in.servoInPositionWindow = 1000; in.servoSettlingTime = 5000;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_machine_configuration_write(&in));
    TEST_ASSERT_EQUAL_INT(2, d_updateCount);
}

void test_machine_configuration_refused_while_a_test_is_busy(void)
{
    VIBES_TEST("bridge.machine-config-refused-during-test",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_machine_configuration_write",
               "a valid machine configuration written while a test is starting, running or ending");
    VIBES_EXPECT_WHY("refused-busy",
                     "the write is refused as busy and nothing is saved",
                     "a save that fails part-way leaves the card's profile channel in error for the rest of the boot, and a test is the worst time to find out");
    d_isBusy = true;
    ProtoEmb_MachineConfiguration_t in;
    valid_configuration(&in);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_machine_configuration_write(&in));
    TEST_ASSERT_EQUAL_INT(0, d_updateCount);
}

void test_drive_ready_input_round_trips_through_bridge(void)
{
    VIBES_TEST("bridge.drive-ready-input-saved-and-read-back",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_machine_configuration",
               "a machine configuration written with the drive-ready input set to ready when low");
    VIBES_EXPECT("read-back", "reading the profile back returns ready when low");
    ProtoEmb_MachineConfiguration_t in;
    valid_configuration(&in);
    in.servoReadyInput = PROTOEMB_DRIVEREADYINPUT_READY_WHEN_LOW;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_machine_configuration_write(&in));
    ProtoEmb_MachineConfiguration_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_machine_configuration(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_DRIVEREADYINPUT_READY_WHEN_LOW, out.servoReadyInput);
}

void test_program_check_reads_back_the_refused_record(void)
{
    VIBES_TEST("bridge.program-check-read",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_program_check",
               "a test start refused because record 12 of its program was a waveform of a shape the firmware does not know, then a program that passed");
    VIBES_EXPECT("refusal-read", "the program check reads record 12 and an unknown waveform shape");
    VIBES_EXPECT("pass-read", "after the program that passed it reads no fault, at record 0");
    d_programCheck.fault = APP_MOTION_FAILURE_WAVEFORM_SHAPE;
    d_programCheck.record = 12U;
    ProtoEmb_ProgramCheck_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_program_check(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_PROGRAMFAULT_WAVEFORM_SHAPE, out.fault);
    TEST_ASSERT_EQUAL_UINT32(12U, out.record);

    d_programCheck.fault = APP_MOTION_FAILURE_NONE;
    d_programCheck.record = 0U;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_program_check(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_PROGRAMFAULT_NONE, out.fault);
    TEST_ASSERT_EQUAL_UINT32(0U, out.record);
}

/* A download request: a 16-byte test name, then the first sample and how many. */
static uint16_t download_request(uint8_t *req)
{
    memset(req, 0, 24U);
    memcpy(req, "td0001", 6U);
    const uint32_t index = 0U;
    const uint32_t count = 4U;
    memcpy(&req[16], &index, sizeof(index));
    memcpy(&req[20], &count, sizeof(count));
    return 24U;
}

void test_onQuery_file_download_short_request_is_bad_size(void)
{
    VIBES_TEST("bridge.download-short-request-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onQuery_file_download",
               "a request for a test's samples that stops before saying how many samples it wants");
    VIBES_EXPECT("named-bad-size", "the request is refused, naming the payload size as the reason");
    uint8_t req[24];
    uint8_t out[64];
    uint16_t outSize = 0U;
    (void)download_request(req);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_BAD_SIZE, ProtoEmb_onQuery_file_download(req, 20U, out, &outSize));
    TEST_ASSERT_EQUAL_UINT16(0U, outSize);
}

void test_onQuery_file_download_while_file_still_written_is_sd_busy(void)
{
    VIBES_TEST("bridge.download-while-saving-refused-as-busy",
               "src/APP/app_messageSlave.c#ProtoEmb_onQuery_file_download",
               "a request for a test's samples while the test is still writing its data file");
    VIBES_EXPECT_WHY("named-sd-busy",
                     "the request is refused, naming the data file as still being written",
                     "the condition passes on its own, and the control app asks again for exactly this reason");
    uint8_t req[24];
    uint8_t out[64];
    uint16_t outSize = 0U;
    d_readStatus = IO_SDCARD_READDIRECT_STATUS_BUSY;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_BUSY, ProtoEmb_onQuery_file_download(req, download_request(req), out, &outSize));
}

void test_onQuery_file_download_on_card_error_is_sd_read_failed(void)
{
    VIBES_TEST("bridge.download-card-error-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onQuery_file_download",
               "a request for a test's samples whose data file cannot be opened, and one whose file cannot be read at the asked sample");
    VIBES_EXPECT("named-read-failed", "each request is refused, naming the failed read of the data file as the reason");
    uint8_t req[24];
    uint8_t out[64];
    uint16_t outSize = 0U;
    d_readStatus = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_READ_FAILED, ProtoEmb_onQuery_file_download(req, download_request(req), out, &outSize));
    d_readStatus = IO_SDCARD_READDIRECT_STATUS_SEEK_ERROR;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_READ_FAILED, ProtoEmb_onQuery_file_download(req, download_request(req), out, &outSize));
}

void test_onWrite_test_move_open_refused_is_sd_open_failed(void)
{
    VIBES_TEST("bridge.program-open-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "the start of a program upload, naming the program file, with the card refusing to open it");
    VIBES_EXPECT_WHY("named-open-failed",
                     "the upload is refused, naming the program file that could not be opened as the reason",
                     "opening the file is the first step of every upload, so this reason tells a failed upload apart from a refused move");
    d_sdOpenRet = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_OPEN_FAILED, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0001", 6U));
    d_sdOpenRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0001", 6U));
}

void test_program_records_to_full_card_are_sd_queue_full(void)
{
    VIBES_TEST("bridge.program-records-refused-on-full-card",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_waveform",
               "an opened program whose first record, a waveform, then a batch of two moves, are offered to the card while its write queue is full");
    VIBES_EXPECT("waveform-named-queue-full", "the waveform is refused, naming the card's full write queue as the reason");
    VIBES_EXPECT("batch-named-queue-full", "the batch is refused, naming the card's full write queue as the reason");
    open_program();
    d_sdPushRet = false;
    uint8_t wave[4U + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE];
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_QUEUE_FULL, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 1U)));
    uint8_t batch[4U + (2U * PROTOEMB_MOVE_WIRE_SIZE)];
    const int32_t two[2] = { 1000, 2000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_QUEUE_FULL, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, two, 2U)));
}

void test_jog_naming_no_gcode_is_refused(void)
{
    VIBES_TEST("bridge.jog-with-undefined-gcode-refused",
               "src/APP/app_messageSlave.c#app_messageSlave_run",
               "a jog arriving, with motion on, whose G-code field holds a number the protocol defines no G-code for");
    VIBES_EXPECT_WHY("refused-bad-value",
                     "the jog is refused, naming a value the message does not define as the reason",
                     "the machine must not guess at a command it cannot read");
    VIBES_EXPECT("nothing-queued", "no move is queued");
    d_motionEnabled = true;
    d_addMoveRet = true;
    uint8_t move[PROTOEMB_MOVE_WIRE_SIZE];
    move_with_gcode_index(move, 12U);
    host_writes(PROTOEMB_MSG_WRITE_MANUAL_MOVE, move, (uint16_t)sizeof(move));
    const uint8_t nack[4] = { 0x55U, 0x00U, (uint8_t)PROTOEMB_MSG_WRITE_MANUAL_MOVE, (uint8_t)PROTOEMB_NACK_REASON_BAD_VALUE };
    TEST_ASSERT_EQUAL_UINT32(4U, d_txLen);
    TEST_ASSERT_EQUAL_UINT8_ARRAY(nack, d_tx, 4U);
    TEST_ASSERT_EQUAL_INT(0, d_addMoveCount);
}

void test_jog_naming_a_defined_gcode_is_queued(void)
{
    VIBES_TEST("bridge.jog-with-defined-gcode-queued",
               "src/APP/app_messageSlave.c#app_messageSlave_run",
               "a linear-move jog arriving with motion on");
    VIBES_EXPECT("acknowledged", "the jog is acknowledged");
    VIBES_EXPECT("queued-as-linear", "one move is queued, as a linear move");
    d_motionEnabled = true;
    d_addMoveRet = true;
    uint8_t move[PROTOEMB_MOVE_WIRE_SIZE];
    move_with_gcode_index(move, 1U);
    host_writes(PROTOEMB_MSG_WRITE_MANUAL_MOVE, move, (uint16_t)sizeof(move));
    const uint8_t ack[3] = { 0x55U, 0x01U, (uint8_t)PROTOEMB_MSG_WRITE_MANUAL_MOVE };
    TEST_ASSERT_EQUAL_UINT32(3U, d_txLen);
    TEST_ASSERT_EQUAL_UINT8_ARRAY(ack, d_tx, 3U);
    TEST_ASSERT_EQUAL_INT(1, d_addMoveCount);
    TEST_ASSERT_EQUAL_UINT8(1U, d_lastManualMove.g);
}

void test_program_batch_naming_no_gcode_is_refused_whole(void)
{
    VIBES_TEST("bridge.program-batch-with-undefined-gcode-refused",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "an opened program sent a batch of two moves, the second with a G-code field holding a number the protocol defines no G-code for");
    VIBES_EXPECT("refused-bad-value", "the batch is refused, naming a value the message does not define as the reason");
    VIBES_EXPECT("nothing-stored", "neither move reaches the card");
    open_program();
    d_sdPushRet = true;
    uint8_t batch[4U + (2U * PROTOEMB_MOVE_WIRE_SIZE)];
    const uint32_t position = 0U;
    memcpy(batch, &position, sizeof(position));
    move_with_gcode_index(&batch[4U], 1U);
    move_with_gcode_index(&batch[4U + PROTOEMB_MOVE_WIRE_SIZE], 13U);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_VALUE, ProtoEmb_onWrite_test_move(batch, (uint16_t)sizeof(batch)));
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdPushCount);
}

void test_program_records_after_a_failed_open_are_sd_open_failed(void)
{
    VIBES_TEST("bridge.program-records-after-failed-open",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "a batch of moves and a waveform sent for a program whose file the card could not open");
    VIBES_EXPECT_WHY("named-open-failed",
                     "each is refused, naming the program file that could not be opened as the reason",
                     "the card opens the file after the upload has started, so the records that follow are where the failure can be told");
    open_program();
    d_sdPushRet = false;
    d_sdLastOpenFailed = true;
    d_sdClosed = true;
    uint8_t batch[4U + (2U * PROTOEMB_MOVE_WIRE_SIZE)];
    const int32_t two[2] = { 1000, 2000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_OPEN_FAILED, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, two, 2U)));
    uint8_t wave[4U + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE];
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_OPEN_FAILED, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 1U)));
}

void test_program_records_with_no_program_open_are_refused(void)
{
    VIBES_TEST("bridge.program-records-need-an-open-program",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "a move sent for a program when no program file has been opened");
    VIBES_EXPECT_WHY("refused",
                     "the move is refused",
                     "a move with no program file to go to would otherwise land in the next program opened");
    d_sdPushRet = false;
    d_sdClosed = true;
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t one[1] = { 1000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, one, 1U)));
}

void test_program_upload_refused_while_a_test_is_busy(void)
{
    VIBES_TEST("bridge.upload-refused-during-test",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_move",
               "a program upload -- its opening, a batch of moves and a waveform -- sent while a test is starting, running or finishing");
    VIBES_EXPECT_WHY("named-busy",
                     "each is refused, naming the machine as busy",
                     "the program file is the one the test reads its moves from, so an upload would replace the running test's program");
    VIBES_EXPECT("card-untouched", "nothing is opened or written on the card");
    d_isBusy = true;
    d_sdOpenRet = true;
    d_sdPushRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0002", 6U));
    uint8_t batch[4U + (2U * PROTOEMB_MOVE_WIRE_SIZE)];
    const int32_t two[2] = { 1000, 2000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, two, 2U)));
    uint8_t wave[4U + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE];
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 1U)));
    TEST_ASSERT_EQUAL_INT(0, d_sdOpenCount);
    TEST_ASSERT_EQUAL_UINT32(0U, d_sdPushCount);
}

void test_onWrite_reboot_acks_then_reboots(void)
{
    VIBES_TEST("bridge.reboot-acknowledged-then-restarts",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_reboot",
               "the control app asks an idle machine to reboot");
    VIBES_EXPECT("acknowledged", "the request is acknowledged");
    VIBES_EXPECT("motion-off", "motion is turned off");
    VIBES_EXPECT_WHY("restarts-after-reply",
                     "the machine restarts only once 100 ms have passed since the request",
                     "the acknowledgement has to leave on the wire before the restart cuts it off");
    global_timeus = 5000000U;
    d_trigDisRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_reboot());
    TEST_ASSERT_EQUAL_INT(1, d_trigDisCount);
    app_messageSlave_run();
    global_timeus += 99000U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(0, HAL_system_mock_rebootCount);
    global_timeus += 1000U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(1, HAL_system_mock_rebootCount);
}

void test_reboot_waits_for_a_profile_save(void)
{
    VIBES_TEST("bridge.reboot-waits-for-profile-save",
               "src/APP/app_messageSlave.c#app_messageSlave_run",
               "the control app asks for a reboot while a machine profile it just wrote is still being saved to the SD card");
    VIBES_EXPECT("acknowledged", "the request is acknowledged");
    VIBES_EXPECT_WHY("waits-for-save",
                     "the machine restarts only once the profile is on the card",
                     "the reboot is how a written profile is applied, so it must boot on that profile");
    global_timeus = 5000000U;
    d_trigDisRet = true;
    d_nvramSaving = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_reboot());
    global_timeus += 500000U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(0, HAL_system_mock_rebootCount);

    d_nvramSaving = false;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(1, HAL_system_mock_rebootCount);
}

void test_onWrite_reboot_refused_during_test(void)
{
    VIBES_TEST("bridge.reboot-refused-during-test",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_reboot",
               "the control app asks the machine to reboot while a test is running");
    VIBES_EXPECT("refused", "the request is refused, naming the machine as busy");
    VIBES_EXPECT("keeps-running", "the machine keeps running");
    d_isRunning = true;
    d_isBusy = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_reboot());
    global_timeus += 1000000U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(0, HAL_system_mock_rebootCount);
}

void test_reboot_refused_while_a_test_starts_or_its_program_uploads(void)
{
    VIBES_TEST("bridge.reboot-refused-during-upload",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_reboot",
               "the control app asks the machine to reboot while a test is starting, then while a program is being uploaded, then once that upload has sent nothing for a second");
    VIBES_EXPECT_WHY("starting-refused",
                     "while the test is starting the request is refused, naming the machine as busy",
                     "a restart part-way through a start leaves the operator with a failed upload and no word that the machine restarted");
    VIBES_EXPECT("upload-refused", "while the program is uploading the request is refused the same way");
    VIBES_EXPECT_WHY("stalled-upload-allowed",
                     "once the upload has gone quiet for a second the reboot is accepted",
                     "an upload the app gave up on must never keep the machine from restarting");
    global_timeus = 5000000U;
    d_trigDisRet = true;
    d_isBusy = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_reboot());

    d_isBusy = false;
    d_sdOpenRet = true;
    d_sdPushRet = true;
    d_sdPushRoom = 4U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0003", 6U));
    d_sdClosed = false;
    global_timeus += 400000U;
    uint8_t batch[4U + PROTOEMB_MOVE_WIRE_SIZE];
    const int32_t one[1] = { 1000 };
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move(batch, program_batch(batch, 0U, one, 1U)));
    global_timeus += 900000U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_reboot());
    TEST_ASSERT_EQUAL_INT(0, d_trigDisCount);

    global_timeus += 100000U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_reboot());
}

/* ---- Erasing the card's runs ---- */

void test_erase_refused_with_motion_on(void)
{
    VIBES_TEST("bridge.erase-refused-with-motion-on",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sd_card_erase",
               "a request to erase the SD card while motion is on");
    VIBES_EXPECT("motion-on-named", "the request is refused, naming motion being on as the reason");
    VIBES_EXPECT("card-untouched", "no erase is started");
    d_motionEnabled = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_MOTION_ENABLED, ProtoEmb_onWrite_sd_card_erase());
    TEST_ASSERT_EQUAL_INT(0, d_sdEraseCount);
}

void test_erase_refused_while_a_test_is_busy(void)
{
    VIBES_TEST("bridge.erase-refused-during-test",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sd_card_erase",
               "a request to erase the SD card while a test is starting, running or ending");
    VIBES_EXPECT_WHY("busy-named", "the request is refused, naming the machine as busy",
                     "the test is recording to the card");
    VIBES_EXPECT("card-untouched", "no erase is started");
    d_isBusy = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_sd_card_erase());
    TEST_ASSERT_EQUAL_INT(0, d_sdEraseCount);
}

void test_erase_refused_while_a_program_uploads(void)
{
    VIBES_TEST("bridge.erase-refused-during-upload",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sd_card_erase",
               "a request to erase the SD card while a program is being uploaded, then once that upload has sent nothing for a second");
    VIBES_EXPECT("upload-refused", "while the program is uploading the request is refused, naming the machine as busy");
    VIBES_EXPECT_WHY("stalled-upload-allowed", "once the upload has gone quiet for a second the erase is started",
                     "an upload the app gave up on must never keep the card from being erased");
    global_timeus = 5000000U;
    d_sdOpenRet = true;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0003", 6U));
    d_sdClosed = false;
    global_timeus += 500000U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY, ProtoEmb_onWrite_sd_card_erase());
    TEST_ASSERT_EQUAL_INT(0, d_sdEraseCount);

    global_timeus += 600000U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_sd_card_erase());
    TEST_ASSERT_EQUAL_INT(1, d_sdEraseCount);
}

void test_erase_started_on_an_idle_machine(void)
{
    VIBES_TEST("bridge.erase-started",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_sd_card_erase",
               "a request to erase the SD card with motion off, no test and no upload, then a second request while that erase is under way");
    VIBES_EXPECT("accepted", "the first request is accepted and starts the erase");
    VIBES_EXPECT("second-refused", "the second is refused, naming the erase under way as the reason");
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_sd_card_erase());
    TEST_ASSERT_EQUAL_INT(1, d_sdEraseCount);
    d_sdEraseRet = false;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_sd_card_erase());
}

void test_card_requests_refused_while_erasing(void)
{
    VIBES_TEST("bridge.card-held-while-erasing",
               "src/APP/app_messageSlave.c#ProtoEmb_onWrite_test_run",
               "the SD card being erased, and a test start, a program upload, a waveform, a sample download, a machine configuration save and a reboot asked for");
    VIBES_EXPECT("each-named-erasing", "each is refused, naming the erase under way as the reason");
    VIBES_EXPECT("nothing-done", "no test starts, no file is opened and nothing is saved");
    VIBES_EXPECT("no-reboot", "the machine does not restart");
    d_sdErasing = true;
    d_startRet = true;
    d_sdOpenRet = true;
    d_trigDisRet = true;
    ProtoEmb_TestRun_t run;
    memset(&run, 0, sizeof(run));
    memcpy(run.gcodeId, "gc0009", 6);
    memcpy(run.testDataId, "td0009", 6);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_test_run(&run));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_test_move((const uint8_t *)"gc0009", 6U));
    uint8_t wave[4U + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE];
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_test_waveform(wave, program_waveform(wave, 0U, 1U)));
    uint8_t req[24];
    uint8_t out[64];
    uint16_t outSize = 0U;
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onQuery_file_download(req, download_request(req), out, &outSize));
    ProtoEmb_MachineConfiguration_t config;
    valid_configuration(&config);
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_machine_configuration_write(&config));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING, ProtoEmb_onWrite_reboot());

    TEST_ASSERT_EQUAL_INT(0, d_startCount);
    TEST_ASSERT_EQUAL_INT(0, d_sdOpenCount);
    TEST_ASSERT_EQUAL_INT(0, d_sdPushCount);
    TEST_ASSERT_EQUAL_INT(0, d_updateCount);
    global_timeus += 1000000U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(0, HAL_system_mock_rebootCount);
}

void test_erase_outcome_notified_once(void)
{
    VIBES_TEST("bridge.erase-done-notified",
               "src/APP/app_messageSlave.c#app_messageSlave_run",
               "an erase of the SD card started from the control app, while it runs and once it has removed 7 files");
    VIBES_EXPECT("quiet-while-erasing", "nothing is said while it runs");
    VIBES_EXPECT("count-told", "once done, an information notification gives the number of files removed");
    VIBES_EXPECT("told-once", "the outcome is told once");
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_sd_card_erase());
    d_eraseStatus.state = IO_SDCARD_ERASE_ERASING;
    d_eraseStatus.filesRemoved = 3U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(0, d_notifyCount);

    d_eraseStatus.state = IO_SDCARD_ERASE_DONE;
    d_eraseStatus.filesRemoved = 7U;
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(1, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_INFO, d_notifyType);
    TEST_ASSERT_EQUAL_STRING("SD card erased: 7 files removed", d_notifyText);
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(1, d_notifyCount);
}

void test_erase_failure_notified(void)
{
    VIBES_TEST("bridge.erase-failure-notified",
               "src/APP/app_messageSlave.c#app_messageSlave_run",
               "an erase of the SD card that stopped at a program the card would not remove, after removing 4 files");
    VIBES_EXPECT("error-names-file", "an error notification names the program it stopped at and the number of files removed");
    VIBES_EXPECT("card-still-works", "it says the card still works");
    TEST_ASSERT_EQUAL_INT(PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK, ProtoEmb_onWrite_sd_card_erase());
    d_eraseStatus.state = IO_SDCARD_ERASE_FAILED;
    d_eraseStatus.filesRemoved = 4U;
    strncpy(d_eraseStatus.failedPath, "/sd/gcode/001202.BIN", sizeof(d_eraseStatus.failedPath) - 1U);
    app_messageSlave_run();
    TEST_ASSERT_EQUAL_INT(1, d_notifyCount);
    TEST_ASSERT_EQUAL_INT(APP_NOTIFICATION_TYPE_ERROR, d_notifyType);
    TEST_ASSERT_NOT_NULL(strstr(d_notifyText, "/sd/gcode/001202.BIN"));
    TEST_ASSERT_NOT_NULL(strstr(d_notifyText, "4 files"));
    TEST_ASSERT_NOT_NULL(strstr(d_notifyText, "the card still works"));
}

void test_erase_status_read(void)
{
    VIBES_TEST("bridge.erase-status-read",
               "src/APP/app_messageSlave.c#ProtoEmb_onRead_sd_card_erase_status",
               "the control app reading where the erase of the SD card stands: before any erase, while one has removed 12 files, once it is done, and once one has stopped");
    VIBES_EXPECT("each-state-reported", "the reply gives each of those states with the count of files removed");
    ProtoEmb_SdCardEraseStatus_t out;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sd_card_erase_status(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_SDCARDERASESTATE_IDLE, out.state);
    TEST_ASSERT_EQUAL_UINT32(0U, out.filesRemoved);
    d_eraseStatus.state = IO_SDCARD_ERASE_ERASING;
    d_eraseStatus.filesRemoved = 12U;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sd_card_erase_status(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_SDCARDERASESTATE_ERASING, out.state);
    TEST_ASSERT_EQUAL_UINT32(12U, out.filesRemoved);
    d_eraseStatus.state = IO_SDCARD_ERASE_DONE;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sd_card_erase_status(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_SDCARDERASESTATE_DONE, out.state);
    d_eraseStatus.state = IO_SDCARD_ERASE_FAILED;
    TEST_ASSERT_TRUE(ProtoEmb_onRead_sd_card_erase_status(&out));
    TEST_ASSERT_EQUAL_INT(PROTOEMB_SDCARDERASESTATE_FAILED, out.state);
    TEST_ASSERT_EQUAL_UINT32(12U, out.filesRemoved);
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_onRead_state_maps_app_control);
    RUN_TEST(test_onRead_state_counts_a_waiting_start_as_running);
    RUN_TEST(test_onRead_firmware_version_default);
    RUN_TEST(test_onRead_device_info_reports_protocol);
    RUN_TEST(test_onRead_sample_profile_maps_monitor);
    RUN_TEST(test_onWrite_motion_enable_true_acks_on_trigger);
    RUN_TEST(test_onWrite_motion_enable_false_uses_disable_trigger);
    RUN_TEST(test_onWrite_gauge_length_and_force);
    RUN_TEST(test_onWrite_manual_move_fills_and_forwards);
    RUN_TEST(test_unusable_profile_names_itself_when_a_jog_or_test_is_refused);
    RUN_TEST(test_onWrite_test_move_pushes_to_sd);
    RUN_TEST(test_jog_naming_no_gcode_is_refused);
    RUN_TEST(test_jog_naming_a_defined_gcode_is_queued);
    RUN_TEST(test_program_batch_naming_no_gcode_is_refused_whole);
    RUN_TEST(test_program_upload_sent_twice_is_stored_once);
    RUN_TEST(test_program_upload_resent_after_full_card_stores_only_the_rest);
    RUN_TEST(test_program_upload_past_the_end_is_refused);
    RUN_TEST(test_program_waveform_sent_twice_is_stored_once);
    RUN_TEST(test_program_open_starts_the_positions_afresh);
    RUN_TEST(test_onWrite_sample_profile_maps_and_forwards);
    RUN_TEST(test_onWrite_sample_profile_refused_during_test);
    RUN_TEST(test_onWrite_test_run_idle_does_not_end);
    RUN_TEST(test_onWrite_test_run_while_busy_is_refused);
    RUN_TEST(test_m5_onWrite_test_run_start_nack_when_rejected);
    RUN_TEST(test_onWrite_test_run_refused_with_motion_off);
    RUN_TEST(test_onWriteRaw_wrong_size_payloads_name_the_size);
    RUN_TEST(test_onQuery_file_download_short_request_is_bad_size);
    RUN_TEST(test_onQuery_file_download_while_file_still_written_is_sd_busy);
    RUN_TEST(test_onQuery_file_download_on_card_error_is_sd_read_failed);
    RUN_TEST(test_onWrite_test_move_open_refused_is_sd_open_failed);
    RUN_TEST(test_program_records_to_full_card_are_sd_queue_full);
    RUN_TEST(test_program_records_after_a_failed_open_are_sd_open_failed);
    RUN_TEST(test_program_records_with_no_program_open_are_refused);
    RUN_TEST(test_program_upload_refused_while_a_test_is_busy);
    RUN_TEST(test_m5_onWrite_manual_move_nacks_when_busy);
    RUN_TEST(test_machine_configuration_round_trips_through_bridge);
    RUN_TEST(test_machine_configuration_out_of_range_is_refused);
    RUN_TEST(test_machine_configuration_at_its_bounds_is_saved);
    RUN_TEST(test_machine_configuration_refused_while_a_test_is_busy);
    RUN_TEST(test_drive_ready_input_round_trips_through_bridge);
    RUN_TEST(test_program_check_reads_back_the_refused_record);
    RUN_TEST(test_servo_gains_round_trip_through_bridge);
    RUN_TEST(test_sample_carries_the_commanded_position);
    RUN_TEST(test_onWrite_reboot_acks_then_reboots);
    RUN_TEST(test_onWrite_reboot_refused_during_test);
    RUN_TEST(test_reboot_waits_for_a_profile_save);
    RUN_TEST(test_reboot_refused_while_a_test_starts_or_its_program_uploads);
    RUN_TEST(test_erase_refused_with_motion_on);
    RUN_TEST(test_erase_refused_while_a_test_is_busy);
    RUN_TEST(test_erase_refused_while_a_program_uploads);
    RUN_TEST(test_erase_started_on_an_idle_machine);
    RUN_TEST(test_card_requests_refused_while_erasing);
    RUN_TEST(test_erase_outcome_notified_once);
    RUN_TEST(test_erase_failure_notified);
    RUN_TEST(test_erase_status_read);
    return UNITY_END();
}
