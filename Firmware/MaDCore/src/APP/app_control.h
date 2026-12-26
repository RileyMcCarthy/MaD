#ifndef APP_CONTROL_H
#define APP_CONTROL_H
//
// Created by Riley McCarthy on 22/09/24.
// @brief this file will contain the information of the machine state based on UI + machine inputs
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdint.h>
#include <stdbool.h>
#include "dev_nvram_machineProfile.h"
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
    APP_CONTROL_STATE_DISABLED,
    APP_CONTROL_STATE_RESTRICTED,
    APP_CONTROL_STATE_MANUAL,
    APP_CONTROL_STATE_TEST,
    APP_CONTROL_STATE_COUNT,
} app_control_state_E;

typedef enum
{
    APP_CONTROL_FAULT_NONE,
    APP_CONTROL_FAULT_COG,
    APP_CONTROL_FAULT_WATCHDOG,
    APP_CONTROL_FAULT_ESD_POWER,
    APP_CONTROL_FAULT_ESD_SWITCH,
    APP_CONTROL_FAULT_ESD_UPPER,
    APP_CONTROL_FAULT_ESD_LOWER,
    APP_CONTROL_FAULT_SERVO_COMMUNICATION,
    APP_CONTROL_FAULT_FORCE_GAUGE_COMMUNICATION,
    /* The carriage is being driven and is not following. */
    APP_CONTROL_FAULT_SERVO_STALL,
    /* The load cell reads past its rated capacity by more than the overload
     * margin, in tension or compression (see APP_CONTROL_OVERLOAD_PERCENT). */
    APP_CONTROL_FAULT_FORCE_OVERLOAD,
    /* A move's trajectory reached its target and the axis was not in position
     * (inside the In-Position Window) within the Settling Time. */
    APP_CONTROL_FAULT_SERVO_SETTLING_TIMEOUT,
    /* The drive's ready output (SERVO_RDY) reads not ready while the drive is
     * powered, past the time it is given to come up. Only when the machine
     * profile says the input is wired (servoReadyInput). */
    APP_CONTROL_FAULT_SERVO_NOT_READY,
    APP_CONTROL_FAULT_COUNT,
} app_control_fault_E;

/* The values above are the wire's (MaDProtocol.yaml, FaultedReason), so their
 * ORDER is frozen: a variant is only ever appended. The order in which
 * simultaneous faults are REPORTED is separate, and lives in app_control.c
 * (app_control_faultPriority).
 *
 * Every fault latches. One that occurs while motion is enabled stays reported
 * after its cause has gone, and the machine stays disabled, until the operator
 * asks for motion off: nothing brings the machine back by itself once it has
 * been stopped. With motion already off a fault follows its cause, so an
 * emergency-stop circuit that has no power yet at start-up, or a gauge that
 * has not answered yet, needs no acknowledgement once it has. SERVO_STALL and
 * SERVO_SETTLING_TIMEOUT describe the axis being driven, so with motion off
 * they are never raised; nor is SERVO_NOT_READY, because the drive is only
 * powered (through the charge pump's contactor) while motion is allowed. */

/* The first active one, in this order, is the reason given. MACHINE_TENSION is
 * the machine's Tensile Force Max passed in either direction: tension past
 * +max or compression past -max. SAMPLE_LENGTH and SAMPLE_TENSION are the
 * sample profile's limits (app_monitor), from the moment one is written, in
 * and out of a test. */
typedef enum
{
    APP_CONTROL_RESTRICTION_NONE,
    APP_CONTROL_RESTRICTION_SAMPLE_LENGTH,
    APP_CONTROL_RESTRICTION_SAMPLE_TENSION,
    APP_CONTROL_RESTRICTION_MACHINE_TENSION,
    APP_CONTROL_RESTRICTION_UPPER_ENDSTOP,
    APP_CONTROL_RESTRICTION_LOWER_ENDSTOP,
    APP_CONTROL_RESTRICTION_DOOR,
    APP_CONTROL_RESTRICTION_COUNT,
} app_control_restriction_E;

/* How the drive's ready output (SERVO_RDY) is wired, from the machine profile
 * (servoReadyInput). The values are the wire's (MaDProtocol.yaml,
 * DriveReadyInput). */
typedef enum
{
    APP_CONTROL_SERVO_READY_NOT_WIRED,   /* ignored: never a fault */
    APP_CONTROL_SERVO_READY_WHEN_HIGH,
    APP_CONTROL_SERVO_READY_WHEN_LOW,
    APP_CONTROL_SERVO_READY_COUNT,
} app_control_servoReadyInput_E;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
void app_control_init(int lock);
void app_control_run(void);

app_control_fault_E app_control_getFault(void);
app_control_restriction_E app_control_getRestriction(void);

bool app_control_motionEnabled(void);
bool app_control_speedLimited(void);

bool app_control_triggerMotionEnabled(void);
bool app_control_triggerMotionDisabled(void);
/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* APP_CONTROL_H */
