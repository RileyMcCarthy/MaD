#ifndef APP_TESTMANAGEMENT_H
#define APP_TESTMANAGEMENT_H
//
// Created by Riley McCarthy on 25/04/24.
// @brief Test session lifecycle: opens the gcode SD channel, feeds moves to
//        app_motion, ends the test on EOF / G122 / error / motion-disable.
//        Owns the testRunning bit.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdbool.h>
#include <stdint.h>

#include "app_motion.h"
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
    APP_TESTMANAGEMENT_STATE_IDLE,
    APP_TESTMANAGEMENT_STATE_STARTING,
    APP_TESTMANAGEMENT_STATE_RUNNING,
    APP_TESTMANAGEMENT_STATE_ENDING,
    APP_TESTMANAGEMENT_STATE_COUNT,
} app_testManagement_state_E;

/* The check a test start runs over its whole stored program before anything
 * moves (app_motion_checkMove on every record, in order, up to its G122). */
typedef struct
{
    app_motion_failure_E fault; /* the rule the first failing record breaks; NONE: passed, or none checked */
    uint32_t record;            /* that record's program position, counted from 0; 0 when fault is NONE */
} app_testManagement_programCheck_S;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
void app_testManagement_init(int lock);
void app_testManagement_run(void);

// True only while a test is actively executing moves. Read by app_control,
// app_monitor, app_messageSlave (telemetry).
bool app_testManagement_isRunning(void);

// True in any non-IDLE state (starting, running, ending), or while a start or
// end is waiting to be taken up. Gates test starts, program uploads and manual
// moves: one test at a time, and nothing else while it runs.
bool app_testManagement_isBusy(void);

// Requested by app_messageSlave (TestRun protocol message). Refused while busy.
bool app_testManagement_triggerTestStart(const char *gcodeId);
// Ends the test under way: its queued moves are aborted and its program closed.
bool app_testManagement_triggerTestEnd(void);

// The last program check (see app_testManagement_programCheck_S). A start
// whose program fails it ends before anything moves, with a warning naming
// the record.
void app_testManagement_getProgramCheck(app_testManagement_programCheck_S *out);

// Manual move gate. Rejects (returns false) while motion is disabled, or
// while a test is starting, running, or ending. Otherwise stages the move for
// the next CONTROL cycle to enqueue into app_motion.
bool app_testManagement_addManualMove(const app_motion_move_t *move);
/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* APP_TESTMANAGEMENT_H */
