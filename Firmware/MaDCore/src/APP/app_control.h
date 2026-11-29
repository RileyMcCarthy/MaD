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
 * they are never raised. */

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
