//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdio.h>
#include <string.h>

#include "app_messageSlave.h"
#include "app_control.h"
#include "app_gauge.h"
#include "app_monitor.h"
#include "app_motion.h"
#include "app_notification.h"
#include "app_testManagement.h"

#include "dev_forceGauge.h"
#include "dev_nvram.h"

#include "HAL_lock.h"
#include "HAL_system.h"
#include "HAL_time.h"

#include "IO_Debug.h"
#include "IO_SDCard.h"
#include "IO_fullDuplexSerial.h"

#include "lib_utility.h"
#include "protoemb_runtime.h"

#ifdef FIRMWARE_VERSION
static const char *APP_MESSAGE_SLAVE_VERSION = FIRMWARE_VERSION;
#else
static const char *APP_MESSAGE_SLAVE_VERSION = "0.0.0";
#endif

#define APP_MESSAGESLAVE_LOCK_REQ() HAL_lock_try(app_message_slave_data.lock)
#define APP_MESSAGESLAVE_LOCK_REQ_BLOCK()        \
    while (APP_MESSAGESLAVE_LOCK_REQ() == false) \
    {                                            \
    }
#define APP_MESSAGESLAVE_LOCK_REL() HAL_lock_release(app_message_slave_data.lock)

/* How long a requested reboot waits at least, so its ACK leaves the wire first
 * (a few bytes at 2 Mbaud take well under 1 ms). It also waits for a machine
 * profile being saved to reach the card: the reboot is how a written profile
 * is applied. */
#define APP_MESSAGESLAVE_REBOOT_DELAY_MS (100U)

/* How long a program upload counts as under way after its last part arrived.
 * The app sends an upload's parts back to back, so a gap this long is an
 * upload it gave up on, which must not keep the machine from restarting. */
#define APP_MESSAGESLAVE_UPLOAD_IDLE_MS (1000U)

/* Every upload of program records starts with its program position: a
 * little-endian uint32, the index of its first record counted from the open. */
#define APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE (4U)

/* The range the firmware accepts for one field of a machine configuration
 * write (MaDProtocol.yaml, MachineConfiguration min/max). Shown to the
 * operator in the field's own units: stored units / scale. */
typedef struct
{
    const char *name;  /* as MaD Control labels the field */
    const char *unit;
    int32_t min;       /* stored units */
    int32_t max;
    int32_t scale;     /* stored units per shown unit: 1, 1000 or 1000000 */
} app_message_slave_profileRange_S;

typedef struct
{
    MachineProfile machineProfile;
    int lock;
    ProtoEmb_Runtime_t runtime;
    /* Records of the program being uploaded that the SD queue has taken since
     * the program was opened. Only the protocol handlers touch it, all on this
     * module's cog, so no lock. */
    uint32_t programRecords;
    /* When the program file was last opened or written for an upload. */
    uint32_t lastUploadMs;
    /* Set by the reboot request and read by app_messageSlave_run: both on this
     * module's cog (the runtime calls the handler from run), so no lock. */
    bool rebootPending;
    uint32_t rebootRequestedMs;
    /* An erase of the card's runs was started and its outcome is not told yet.
     * Set by the sd_card_erase handler, read by app_messageSlave_run: both on
     * this module's cog, so no lock. */
    bool eraseReportPending;
    app_monitor_sample_t sampleReadBuffer[APP_MESSAGE_SLAVE_TX_BUFFER_SIZE / sizeof(app_monitor_sample_t)];
} app_message_slave_data_S;

static app_message_slave_data_S app_message_slave_data;

/* Every machine configuration field a write is checked against, in the order
 * app_message_slave_profileFault lists their values. The bounds
 * keep each value where the firmware can use it: steps/mm, travel, speeds,
 * acceleration, homing speed and Kp above zero (the firmware cannot move, or
 * home, or hold a position without them), and every product the firmware
 * forms from them inside int32 counts (Acceleration Max x Encoder is at most
 * 10^9). The rest mirror the schema's own min/max. Load Cell Sensitivity is
 * also refused at 0 (app_message_slave_profileFault). */
#define APP_MESSAGESLAVE_PROFILE_RANGE_COUNT (18U)
static const app_message_slave_profileRange_S app_message_slave_profileRanges[APP_MESSAGESLAVE_PROFILE_RANGE_COUNT] = {
    {"Encoder", "step/mm", 1, 100000, 1},
    {"Servo", "step/mm", 1, 100000, 1},
    {"Load Cell Capacity", "N", 0, 1000000000, 1000},
    {"Load Cell Sensitivity", "mV/V", -100000000, 100000000, 1000000},
    {"Load Cell Zero Balance", "mV/V", -100000000, 100000000, 1000000},
    {"Position Max", "mm", 1, 1000, 1},
    {"Velocity Max", "mm/s", 1, 1000, 1},
    {"Acceleration Max", "mm/s2", 1, 10000, 1},
    {"Tensile Force Max", "N", 1, 1000000000, 1000},
    {"Homing Velocity", "mm/s", 1, 1000, 1},
    {"Homing Offset", "mm", 0, 1000, 1},
    {"Jaw Offset", "mm", 0, 1000, 1},
    {"Restricted Velocity", "mm/s", 0, 1000, 1},
    {"Servo Kp", "1/s", 1, 1000000, 1000},
    {"Servo Ki", "1/s2", 0, 1000000, 1000},
    {"Drive enable", "", 0, 1, 1},
    {"In-Position Window", "um", 1, 1000, 1},
    {"Settling Time", "ms", 10, 5000, 1},
};

/* ProtoEmb runtime transport/time hooks — direct linkage (the runtime calls
 * these by name; FlexC mis-dispatches indirect function pointers from inside
 * the generated runtime, so no callback registration). */
bool ProtoEmb_sendBytes(const uint8_t *data, uint16_t size)
{
    return IO_fullDuplexSerial_send(IO_FULLDUPLEXSERIAL_CHANNEL_MAIN, data, size);
}

uint32_t ProtoEmb_getTimeMs(void)
{
    return HAL_time_getMs();
}

static void app_message_slave_copyMachineProfile(MachineProfile *dst)
{
    APP_MESSAGESLAVE_LOCK_REQ_BLOCK();
    memcpy(dst, &app_message_slave_data.machineProfile, sizeof(MachineProfile));
    APP_MESSAGESLAVE_LOCK_REL();
}

static void app_message_slave_setMachineProfile(const MachineProfile *src)
{
    APP_MESSAGESLAVE_LOCK_REQ_BLOCK();
    memcpy(&app_message_slave_data.machineProfile, src, sizeof(MachineProfile));
    APP_MESSAGESLAVE_LOCK_REL();
}

static void app_message_slave_fillMove(app_motion_move_t *dst, const ProtoEmb_Move_t *src)
{
    dst->g = (uint8_t)src->g;
    dst->x = src->x;
    dst->f = src->f;
    dst->p = src->p;
}

bool ProtoEmb_onRead_sample(ProtoEmb_Sample_t *out)
{
    (void)memset(out, 0, sizeof(*out));

    ProtoEmb_Sample_setMachineForce_raw(out, app_gauge_getForce(APP_GAUGE_COORD_MACHINE));
    ProtoEmb_Sample_setMachinePosition_raw(out, app_gauge_getPosition(APP_GAUGE_COORD_MACHINE));
    ProtoEmb_Sample_setMachineSetpoint_raw(out, app_motion_getSetpoint());
    ProtoEmb_Sample_setSampleForce_raw(out, app_gauge_getForce(APP_GAUGE_COORD_SAMPLE));
    ProtoEmb_Sample_setSamplePosition_raw(out, app_gauge_getPosition(APP_GAUGE_COORD_SAMPLE));
    ProtoEmb_Sample_setMachineCommanded_raw(out, app_motion_getCommandedPosition());

    return true;
}

bool ProtoEmb_onRead_state(ProtoEmb_MachineState_t *out)
{
    out->faultedReason = (ProtoEmb_FaultedReason_E)app_control_getFault();
    out->restrictedReason = (ProtoEmb_RestrictedReason_E)app_control_getRestriction();
    /* A test counts from its accepted start to its end: a start waits for a
     * jog to finish before its program is checked, and that wait is part of
     * the test. */
    out->testRunning = app_testManagement_isBusy();
    out->motionEnabled = app_control_motionEnabled();
    return true;
}

bool ProtoEmb_onRead_machine_configuration(ProtoEmb_MachineConfiguration_t *out)
{
    MachineProfile profile;
    app_message_slave_copyMachineProfile(&profile);

    (void)memset(out, 0, sizeof(*out));
    out->encoderStepsPerMM = profile.encoderStepsPerMM;
    out->servoStepsPerMM = profile.servoStepsPerMM;
    out->loadCellCapacity = profile.loadCellCapacity;
    out->loadCellSensitivity = profile.loadCellSensitivity;
    out->loadCellZeroBalance = profile.loadCellZeroBalance;
    out->maxPosition = profile.maxPosition;
    out->maxVelocity = profile.maxVelocity;
    out->maxAcceleration = profile.maxAcceleration;
    out->maxForceTensile = profile.maxForceTensile;
    out->homingVelocity = profile.homingVelocity;
    out->homingOffset = profile.homingOffset;
    out->jawOffset = profile.jawOffset;
    out->restrictedVelocity = profile.restrictedVelocity;
    out->servoKp = profile.servoKp;
    out->servoKi = profile.servoKi;
    out->servoEnableActiveLow = profile.servoEnableActiveLow;
    out->servoInPositionWindow = profile.servoInPositionWindow;
    out->servoSettlingTime = profile.servoSettlingTime;
    out->servoReadyInput = PROTOEMB_DRIVEREADYINPUT_NOT_WIRED;
    if ((profile.servoReadyInput > 0) && (profile.servoReadyInput < (int)PROTOEMB_DRIVEREADYINPUT_COUNT))
    {
        out->servoReadyInput = (ProtoEmb_DriveReadyInput_E)profile.servoReadyInput;
    }
    memcpy(out->name, profile.name, DEV_NVRAM_MAX_MACHINE_PROFILE_NAME);
    DEBUG_INFO("%s", "responding with machine profile\n");
    return true;
}

bool ProtoEmb_onRead_firmware_version(ProtoEmb_FirmwareVersion_t *out)
{
    (void)memset(out, 0, sizeof(*out));
    strncpy(out->version, APP_MESSAGE_SLAVE_VERSION, sizeof(out->version) - 1U);
    return true;
}

/* The compatibility handshake: the protocol_version this image was generated
 * from. MaD Control drives only firmware whose number equals its own. */
bool ProtoEmb_onRead_device_info(ProtoEmb_DeviceInfo_t *out)
{
    (void)memset(out, 0, sizeof(*out));
    out->protocolVersion = (uint32_t)PROTOEMB_PROTOCOL_VERSION;
    return true;
}

bool ProtoEmb_onRead_sample_profile(ProtoEmb_SampleProfile_t *out)
{
    app_monitor_sampleProfile_S sampleProfile;
    app_monitor_getSampleProfile(&sampleProfile);

    out->maxForce = sampleProfile.maxForce;
    out->maxVelocity = sampleProfile.maxVelocity;
    out->maxDisplacement = sampleProfile.maxDisplacement;
    out->sampleWidth = sampleProfile.sampleWidth;
    out->sampleThickness = sampleProfile.sampleThickness;
    return true;
}

/* `value` (stored units) in the units the operator reads: whole, or with as
 * many decimals as the scale has. The table's bounds are well inside int32, so
 * so is their magnitude. */
static void app_message_slave_formatScaled(char *buf, uint32_t size, int32_t value, int32_t scale)
{
    const int32_t magnitude = (value < 0) ? -value : value;
    const char *sign = (value < 0) ? "-" : "";
    if ((magnitude % scale) == 0)
    {
        (void)snprintf(buf, size, "%s%ld", sign, (long)(magnitude / scale));
    }
    else if (scale == 1000000)
    {
        (void)snprintf(buf, size, "%s%ld.%06ld", sign, (long)(magnitude / scale), (long)(magnitude % scale));
    }
    else
    {
        (void)snprintf(buf, size, "%s%ld.%03ld", sign, (long)(magnitude / scale), (long)(magnitude % scale));
    }
}

/* The first field of `profile` outside the range the firmware accepts, told to
 * the operator with its range. False when every field is in range. */
static bool app_message_slave_profileFault(const MachineProfile *profile)
{
    /* In the order of app_message_slave_profileRanges. */
    const int32_t values[APP_MESSAGESLAVE_PROFILE_RANGE_COUNT] = {
        profile->encoderStepsPerMM,   profile->servoStepsPerMM,       profile->loadCellCapacity,
        profile->loadCellSensitivity, profile->loadCellZeroBalance,   profile->maxPosition,
        profile->maxVelocity,         profile->maxAcceleration,       profile->maxForceTensile,
        profile->homingVelocity,      profile->homingOffset,          profile->jawOffset,
        profile->restrictedVelocity,  profile->servoKp,               profile->servoKi,
        profile->servoEnableActiveLow, profile->servoInPositionWindow, profile->servoSettlingTime,
    };
    bool fault = false;
    for (uint32_t i = 0U; (i < APP_MESSAGESLAVE_PROFILE_RANGE_COUNT) && (fault == false); i++)
    {
        const app_message_slave_profileRange_S *const range = &app_message_slave_profileRanges[i];
        if ((values[i] < range->min) || (values[i] > range->max))
        {
            char low[16];
            char high[16];
            app_message_slave_formatScaled(low, sizeof(low), range->min, range->scale);
            app_message_slave_formatScaled(high, sizeof(high), range->max, range->scale);
            app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "Machine configuration refused: %s must be %s to %s %s",
                                  range->name, low, high, range->unit);
            fault = true;
        }
    }
    if ((fault == false) && (profile->loadCellSensitivity == 0))
    {
        /* Force is the bridge signal times capacity over sensitivity. */
        app_notification_send(APP_NOTIFICATION_TYPE_WARNING, "%s",
                              "Machine configuration refused: Load Cell Sensitivity must not be 0");
        fault = true;
    }
    return fault;
}

bool ProtoEmb_onRead_program_check(ProtoEmb_ProgramCheck_t *out)
{
    app_testManagement_programCheck_S check;
    app_testManagement_getProgramCheck(&check);
    (void)memset(out, 0, sizeof(*out));
    switch (check.fault)
    {
    case APP_MOTION_FAILURE_NO_SPEED:
        out->fault = PROTOEMB_PROGRAMFAULT_NO_SPEED;
        break;
    case APP_MOTION_FAILURE_OUTSIDE_TRAVEL:
        out->fault = PROTOEMB_PROGRAMFAULT_OUTSIDE_TRAVEL;
        break;
    case APP_MOTION_FAILURE_WAVEFORM:
        out->fault = PROTOEMB_PROGRAMFAULT_WAVEFORM;
        break;
    case APP_MOTION_FAILURE_WAVEFORM_SHAPE:
        out->fault = PROTOEMB_PROGRAMFAULT_WAVEFORM_SHAPE;
        break;
    case APP_MOTION_FAILURE_NONE:
    case APP_MOTION_FAILURE_TRAVEL_LIMIT:
    case APP_MOTION_FAILURE_HOMING_FAILED:
    case APP_MOTION_FAILURE_COUNT:
    default:
        out->fault = PROTOEMB_PROGRAMFAULT_NONE;
        break;
    }
    out->record = (out->fault == PROTOEMB_PROGRAMFAULT_NONE) ? 0U : check.record;
    return true;
}

/* Refused while a test starts, runs or ends: a save that fails mid-test
 * leaves the SD card's profile channel in error for the rest of the boot.
 * Refused while the card is being erased, which holds the card. Refused whole,
 * nothing saved, when any value is out of range. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_machine_configuration_write(const ProtoEmb_MachineConfiguration_t *in)
{
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    if (app_testManagement_isBusy())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }
    MachineProfile newProfile;
    memset(&newProfile, 0, sizeof(newProfile));
    memcpy(newProfile.name, in->name, DEV_NVRAM_MAX_MACHINE_PROFILE_NAME);
    newProfile.encoderStepsPerMM = in->encoderStepsPerMM;
    newProfile.servoStepsPerMM = in->servoStepsPerMM;
    newProfile.loadCellCapacity = in->loadCellCapacity;
    newProfile.loadCellSensitivity = in->loadCellSensitivity;
    newProfile.loadCellZeroBalance = in->loadCellZeroBalance;
    newProfile.maxPosition = in->maxPosition;
    newProfile.maxVelocity = in->maxVelocity;
    newProfile.maxAcceleration = in->maxAcceleration;
    newProfile.maxForceTensile = in->maxForceTensile;
    newProfile.homingVelocity = in->homingVelocity;
    newProfile.homingOffset = in->homingOffset;
    newProfile.jawOffset = in->jawOffset;
    newProfile.restrictedVelocity = in->restrictedVelocity;
    newProfile.servoKp = in->servoKp;
    newProfile.servoKi = in->servoKi;
    newProfile.servoEnableActiveLow = in->servoEnableActiveLow;
    newProfile.servoInPositionWindow = in->servoInPositionWindow;
    newProfile.servoSettlingTime = in->servoSettlingTime;
    newProfile.servoReadyInput = (int)in->servoReadyInput;

    if (app_message_slave_profileFault(&newProfile))
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_CONFIG_OUT_OF_RANGE;
    }

    dev_nvram_updateChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &newProfile, sizeof(MachineProfile));
    app_message_slave_setMachineProfile(&newProfile);
    app_notification_send(APP_NOTIFICATION_TYPE_SUCCESS, "Machine profile saved to SD Card, please reboot\n");
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_motion_enable(bool in)
{
    if (in)
    {
        /* Enabling is refused only while a fault is latched. */
        return app_control_triggerMotionEnabled() ? PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK : PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_FAULTED;
    }
    return app_control_triggerMotionDisabled() ? PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK : PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK;
}

/* Test start and manual moves refuse for one of three reasons, which the
 * module reports as one bool: the machine profile is unusable, motion is off,
 * or the test machinery is busy. The state is read after the refusal, so the
 * reason names the state that refused it; the profile comes first, because
 * turning motion on does not fix it. */
static ProtoEmb_RuntimeWriteDisposition_E app_message_slave_motionDisposition(bool accepted)
{
    ProtoEmb_RuntimeWriteDisposition_E disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
    if (accepted == false)
    {
        if (app_motion_isProfileUsable() == false)
        {
            disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_PROFILE_INVALID;
        }
        else if (app_control_motionEnabled())
        {
            disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
        }
        else
        {
            disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_MOTION_DISABLED;
        }
    }
    return disposition;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_test_run(const ProtoEmb_TestRun_t *in)
{
    /* One test at a time: a start that arrives while a test is starting,
     * running or ending is refused, and that test carries on untouched. Only
     * this cog starts a test, so a machine found idle here is still idle when
     * the start below is put to it. A test records to the card, so none
     * starts while the card is being erased. */
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    if (app_testManagement_isBusy())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }

    char gcodeId[sizeof(in->gcodeId) + 1U];
    char testDataId[sizeof(in->testDataId) + 1U];
    memset(gcodeId, 0, sizeof(gcodeId));
    memset(testDataId, 0, sizeof(testDataId));
    memcpy(gcodeId, in->gcodeId, sizeof(in->gcodeId));
    memcpy(testDataId, in->testDataId, sizeof(in->testDataId));

    /* Named before the start, so the recording opens under this name. */
    app_monitor_setTestName(testDataId);
    return app_message_slave_motionDisposition(app_testManagement_triggerTestStart(gcodeId));
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_manual_move(const ProtoEmb_Move_t *in)
{
    app_motion_move_t move;
    app_message_slave_fillMove(&move, in);
    return app_message_slave_motionDisposition(app_testManagement_addManualMove(&move));
}

/* A program is uploaded into the file a test reads its moves from, so every
 * part of an upload is refused while a test is starting, running or ending:
 * opening that file would replace the program the test is running. Only this
 * cog starts a test, so none can start between that check and the upload.
 * Every part is refused too while the card is being erased. */

/* Why the card did not take a program record: the program file could not be
 * opened, no program file is open, or the write queue is full. */
static ProtoEmb_RuntimeWriteDisposition_E app_message_slave_refusedRecordDisposition(void)
{
    ProtoEmb_RuntimeWriteDisposition_E disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_QUEUE_FULL;
    if (IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_GCODE))
    {
        disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_OPEN_FAILED;
    }
    else if (IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE))
    {
        disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK;
    }
    return disposition;
}

/* Append one record at `position` in the program being uploaded. A record the
 * program already holds is skipped, so an upload sent again (its ACK was lost,
 * or the SD queue filled part-way through it) adds nothing twice. A record past
 * the end would leave a gap, so it is refused. */
static ProtoEmb_RuntimeWriteDisposition_E app_message_slave_appendProgramRecord(uint32_t position, app_motion_move_t *record)
{
    if (position < app_message_slave_data.programRecords)
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
    }
    if (position > app_message_slave_data.programRecords)
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_PROGRAM_GAP;
    }
    if (!IO_SDCard_push(IO_SDCARD_CHANNEL_GCODE, record, sizeof(app_motion_move_t)))
    {
        return app_message_slave_refusedRecordDisposition();
    }
    app_message_slave_data.programRecords++;
    app_message_slave_data.lastUploadMs = HAL_time_getMs();
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

static uint32_t app_message_slave_programPosition(const uint8_t *payload)
{
    uint32_t position = 0U;
    memcpy(&position, payload, APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE);
    return position;
}

/* A batch of moves is the program position of its first move followed by one
 * or more packed moves. A batch with a move the protocol cannot read (a G-code
 * field naming no G-code) is refused whole, before any of it is stored. Any
 * other non-empty payload opens a new program named by its bytes (the app
 * sends the 6-character id); opening a program starts a new file, so a program
 * file still open from an upload that was given up is closed, and none of its
 * moves reach the new one. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_test_move(const uint8_t *payload, uint16_t payloadSize)
{
    if (payloadSize == 0U)
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
    }
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    if (app_testManagement_isBusy())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }

    if ((payloadSize > APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE) &&
        (((payloadSize - APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE) % PROTOEMB_MOVE_WIRE_SIZE) == 0U))
    {
        const uint32_t firstPosition = app_message_slave_programPosition(payload);
        const uint32_t moveCount = (payloadSize - APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE) / PROTOEMB_MOVE_WIRE_SIZE;
        const uint8_t *moves = &payload[APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE];
        for (uint32_t i = 0U; i < moveCount; i++)
        {
            ProtoEmb_Move_t protoMove;
            if (!ProtoEmb_Move_decode(&moves[i * PROTOEMB_MOVE_WIRE_SIZE], &protoMove))
            {
                return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_VALUE;
            }
        }
        ProtoEmb_RuntimeWriteDisposition_E disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
        for (uint32_t i = 0U; (i < moveCount) && (disposition == PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK); i++)
        {
            ProtoEmb_Move_t protoMove;
            app_motion_move_t move;
            (void)ProtoEmb_Move_decode(&moves[i * PROTOEMB_MOVE_WIRE_SIZE], &protoMove);
            app_message_slave_fillMove(&move, &protoMove);
            disposition = app_message_slave_appendProgramRecord(firstPosition + i, &move);
        }
        return disposition;
    }

    char gcodeId[7];
    memset(gcodeId, 0, sizeof(gcodeId));
    memcpy(gcodeId, payload, payloadSize < (sizeof(gcodeId) - 1U) ? payloadSize : (sizeof(gcodeId) - 1U));
    if (!IO_SDCard_open(IO_SDCARD_CHANNEL_GCODE, gcodeId, IO_SDCARD_MODE_WRITE))
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_OPEN_FAILED;
    }
    app_message_slave_data.programRecords = 0U;
    app_message_slave_data.lastUploadMs = HAL_time_getMs();
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

/* A waveform is one G123 record on the GCODE channel, carrying its own fields
 * rather than borrowing a move's, at its program position among the moves. The
 * test stays self-contained on SD and runs unattended. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_test_waveform(const uint8_t *payload, uint16_t payloadSize)
{
    if (payloadSize != (APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE + PROTOEMB_WAVEFORMMOVE_WIRE_SIZE))
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
    }
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    if (app_testManagement_isBusy())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }
    ProtoEmb_WaveformMove_t in;
    if (!ProtoEmb_WaveformMove_decode(&payload[APP_MESSAGESLAVE_PROGRAM_POSITION_SIZE], &in))
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_VALUE;
    }
    app_motion_move_t move;
    memset(&move, 0, sizeof(move));
    move.g = (uint8_t)G123_WAVEFORM;
    move.wave.amplitudeTenthUm = in.amplitude;
    move.wave.freqMicroHz = (uint32_t)in.frequency;
    move.wave.cycles = in.cycles;
    move.wave.dwellHighMs = in.dwellHigh;
    move.wave.dwellLowMs = in.dwellLow;
    move.wave.skewPerMille = (uint16_t)in.skewPerMille;
    move.wave.endFreqMicroHz = (uint32_t)in.endFrequency;
    move.wave.shape = in.shape;
    return app_message_slave_appendProgramRecord(app_message_slave_programPosition(payload), &move);
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_sample_profile_write(const ProtoEmb_SampleProfile_t *in)
{
    /* The sample limits stop a test before the specimen or the machine is
     * overloaded, so a test runs to the limits it started with: a new sample
     * profile is refused while a test is starting, running or ending. */
    if (app_testManagement_isBusy())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }
    app_monitor_sampleProfile_S sampleProfile;
    sampleProfile.maxForce = in->maxForce;
    sampleProfile.maxVelocity = in->maxVelocity;
    sampleProfile.maxDisplacement = in->maxDisplacement;
    sampleProfile.sampleWidth = in->sampleWidth;
    sampleProfile.sampleThickness = in->sampleThickness;
    return app_monitor_setSampleProfile(&sampleProfile) ? PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK : PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_gauge_length(void)
{
    app_gauge_setGaugeLength();
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_gauge_force(void)
{
    app_gauge_setGaugeForce();
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

/* A program is being uploaded: its file is open and a part of it arrived
 * within APP_MESSAGESLAVE_UPLOAD_IDLE_MS. */
static bool app_message_slave_uploading(void)
{
    return (IO_SDCard_isClosed(IO_SDCARD_CHANNEL_GCODE) == false) &&
           ((HAL_time_getMs() - app_message_slave_data.lastUploadMs) < APP_MESSAGESLAVE_UPLOAD_IDLE_MS);
}

/* Refused while a test is starting, running or ending, or its program is
 * uploading: a restart then loses the test, and the operator would see only
 * the start fail. Refused while the card is being erased: a restart would cut
 * the erase short without telling its outcome. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_reboot(void)
{
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    if (app_testManagement_isBusy() || app_message_slave_uploading())
    {
        return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }
    (void)app_control_triggerMotionDisabled();
    app_message_slave_data.rebootRequestedMs = HAL_time_getMs();
    app_message_slave_data.rebootPending = true;
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
}

/* Erase every test run on the card. Refused while motion is on, and while a
 * test starts, runs or ends or a program is uploading: each writes to the
 * card. The card's own cog erases it in steps (IO_SDCard_erase), and
 * app_messageSlave_run tells the outcome once it has ended. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWrite_sd_card_erase(void)
{
    ProtoEmb_RuntimeWriteDisposition_E disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_ACK;
    if (app_control_motionEnabled())
    {
        disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_MOTION_ENABLED;
    }
    else if (app_testManagement_isBusy() || app_message_slave_uploading())
    {
        disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BUSY;
    }
    else if (IO_SDCard_erase() == false)
    {
        disposition = PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_SD_ERASING;
    }
    else
    {
        app_message_slave_data.eraseReportPending = true;
    }
    return disposition;
}

bool ProtoEmb_onRead_sd_card_erase_status(ProtoEmb_SdCardEraseStatus_t *out)
{
    IO_SDCard_eraseStatus_S erase;
    IO_SDCard_getEraseStatus(&erase);
    (void)memset(out, 0, sizeof(*out));
    switch (erase.state)
    {
    case IO_SDCARD_ERASE_ERASING:
        out->state = PROTOEMB_SDCARDERASESTATE_ERASING;
        break;
    case IO_SDCARD_ERASE_DONE:
        out->state = PROTOEMB_SDCARDERASESTATE_DONE;
        break;
    case IO_SDCARD_ERASE_FAILED:
        out->state = PROTOEMB_SDCARDERASESTATE_FAILED;
        break;
    case IO_SDCARD_ERASE_IDLE:
    default:
        out->state = PROTOEMB_SDCARDERASESTATE_IDLE;
        break;
    }
    out->filesRemoved = erase.filesRemoved;
    return true;
}

/* Tell the outcome of the erase this module started, once it has ended. */
static void app_message_slave_reportErase(void)
{
    if (app_message_slave_data.eraseReportPending)
    {
        IO_SDCard_eraseStatus_S erase;
        IO_SDCard_getEraseStatus(&erase);
        if (erase.state == IO_SDCARD_ERASE_DONE)
        {
            app_notification_send(APP_NOTIFICATION_TYPE_INFO, "SD card erased: %lu files removed",
                                  (unsigned long)erase.filesRemoved);
            app_message_slave_data.eraseReportPending = false;
        }
        else if (erase.state == IO_SDCARD_ERASE_FAILED)
        {
            app_notification_send(APP_NOTIFICATION_TYPE_ERROR,
                                  "SD card erase stopped at %s after %lu files removed; the card still works",
                                  erase.failedPath, (unsigned long)erase.filesRemoved);
            app_message_slave_data.eraseReportPending = false;
        }
        else
        {
            /* Still erasing. */
        }
    }
}

ProtoEmb_RuntimeQueryDisposition_E ProtoEmb_onQuery_file_download(const uint8_t *payload,
                                                                  uint16_t payloadSize,
                                                                  uint8_t *outPayload,
                                                                  uint16_t *outSize)
{
    const uint32_t headerSize = 16U + sizeof(uint32_t) + sizeof(uint32_t);
    *outSize = 0U;

    if (payloadSize < headerSize)
    {
        return PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_BAD_SIZE;
    }
    if (IO_SDCard_isErasing())
    {
        return PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_ERASING;
    }

    char testName[17];
    uint32_t sampleIndex = 0U;
    uint32_t sampleCount = 0U;
    memcpy(testName, payload, 16U);
    testName[16] = '\0';
    for (int i = 15; i >= 0; i--)
    {
        if ((testName[i] == '\0') || (testName[i] == ' '))
        {
            testName[i] = '\0';
        }
        else
        {
            break;
        }
    }
    memcpy(&sampleIndex, &payload[16], sizeof(uint32_t));
    memcpy(&sampleCount, &payload[20], sizeof(uint32_t));

    const uint32_t maxEncodedSamples = APP_MESSAGE_SLAVE_TX_BUFFER_SIZE / PROTOEMB_STOREDSAMPLE_WIRE_SIZE;
    const uint32_t maxBufferedSamples = sizeof(app_message_slave_data.sampleReadBuffer) / sizeof(app_message_slave_data.sampleReadBuffer[0]);
    const uint32_t readCount = LIB_UTILITY_MIN(sampleCount, LIB_UTILITY_MIN(maxEncodedSamples, maxBufferedSamples));

    IO_SDCard_readDirectStatus_E readStatus = IO_SDCARD_READDIRECT_STATUS_OK;
    const uint32_t itemsRead = IO_SDCard_readDirectEx(IO_SDCARD_CHANNEL_SAMPLE_DATA,
                                                      testName,
                                                      app_message_slave_data.sampleReadBuffer,
                                                      sampleIndex,
                                                      readCount,
                                                      &readStatus);

    if (readStatus == IO_SDCARD_READDIRECT_STATUS_BUSY)
    {
        /* Still open for writing: the test is logging or flushing. Transient;
         * the app retries this one. */
        return PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_BUSY;
    }
    if (readStatus != IO_SDCARD_READDIRECT_STATUS_OK)
    {
        return PROTOEMB_RUNTIME_QUERY_DISPOSITION_NACK_SD_READ_FAILED;
    }

    for (uint32_t i = 0U; i < itemsRead; i++)
    {
        ProtoEmb_StoredSample_t sample;
        (void)memset(&sample, 0, sizeof(sample));
        ProtoEmb_StoredSample_setForce_raw(&sample, app_message_slave_data.sampleReadBuffer[i].force);
        ProtoEmb_StoredSample_setPosition_raw(&sample, app_message_slave_data.sampleReadBuffer[i].position);
        sample.time = app_message_slave_data.sampleReadBuffer[i].time;
        ProtoEmb_StoredSample_setSetpoint_raw(&sample, app_message_slave_data.sampleReadBuffer[i].setpoint);
        ProtoEmb_StoredSample_encode(&outPayload[i * PROTOEMB_STOREDSAMPLE_WIRE_SIZE], &sample);
    }

    *outSize = (uint16_t)(itemsRead * PROTOEMB_STOREDSAMPLE_WIRE_SIZE);
    return PROTOEMB_RUNTIME_QUERY_DISPOSITION_DATA;
}

/* Raw write fallbacks. The runtime dispatch only invokes onWriteRaw_* when an
 * incoming payload is NOT the message's fixed wire size. These commands have
 * no other form, so a wrong-size payload is malformed: NACK BAD_SIZE. The
 * runtime emits no default handlers, so a missing one is a link error rather
 * than a silent NACK. */
ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWriteRaw_machine_configuration_write(const uint8_t *payload,
                                                                                   uint16_t payloadSize)
{
    (void)payload;
    (void)payloadSize;
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWriteRaw_manual_move(const uint8_t *payload,
                                                                   uint16_t payloadSize)
{
    (void)payload;
    (void)payloadSize;
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWriteRaw_sample_profile_write(const uint8_t *payload,
                                                                           uint16_t payloadSize)
{
    (void)payload;
    (void)payloadSize;
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
}

ProtoEmb_RuntimeWriteDisposition_E ProtoEmb_onWriteRaw_test_run(const uint8_t *payload,
                                                               uint16_t payloadSize)
{
    (void)payload;
    (void)payloadSize;
    return PROTOEMB_RUNTIME_WRITE_DISPOSITION_NACK_BAD_SIZE;
}

/* Pull-style notification fill is unused: the firmware pushes notifications
 * eagerly through app_messageSlave_sendNotification (ProtoEmb_Runtime_sendNotification).
 * Required to satisfy the runtime's handler contract. */
bool ProtoEmb_fill_notification(ProtoEmb_Notification_t *out)
{
    (void)out;
    return false;
}

void app_messageSlave_init(int lock)
{
    app_message_slave_data.lock = lock;
    dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &app_message_slave_data.machineProfile, sizeof(MachineProfile));
    app_message_slave_data.rebootPending = false;
    app_message_slave_data.rebootRequestedMs = 0U;
    app_message_slave_data.programRecords = 0U;
    app_message_slave_data.lastUploadMs = 0U;
    app_message_slave_data.eraseReportPending = false;
    ProtoEmb_Runtime_init(&app_message_slave_data.runtime);
}

void app_messageSlave_run(void)
{
    uint8_t byte = 0U;
    while (IO_fullDuplexSerial_available(IO_FULLDUPLEXSERIAL_CHANNEL_MAIN) > 0U)
    {
        if (IO_fullDuplexSerial_receive(IO_FULLDUPLEXSERIAL_CHANNEL_MAIN, &byte, 1U))
        {
            ProtoEmb_Runtime_feedByte(&app_message_slave_data.runtime, byte);
        }
    }
    ProtoEmb_Runtime_tick(&app_message_slave_data.runtime);
    app_message_slave_reportErase();
    if (app_message_slave_data.rebootPending &&
        ((HAL_time_getMs() - app_message_slave_data.rebootRequestedMs) >= APP_MESSAGESLAVE_REBOOT_DELAY_MS) &&
        (dev_nvram_isSaving() == false))
    {
        HAL_system_reboot();
    }
}

bool app_messageSlave_sendNotification(const ProtoEmb_Notification_t *notification)
{
    return ProtoEmb_Runtime_sendNotification(&app_message_slave_data.runtime, notification);
}
