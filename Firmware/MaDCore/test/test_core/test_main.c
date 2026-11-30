#include <unity.h>
#include "HAL_lock.h"
#include <string.h>
#include "watchdog.h"
#include "dev_nvram.h"

extern void test_dev_nvram_loadDefaultMachineProfile(void);
extern void test_dev_nvram_saveMachineProfile(void);
extern void test_dev_nvram_loadMachineProfile(void);
extern void test_dev_nvram_loadsAProfileSavedBeforeTheServoGains(void);
extern void test_dev_nvram_loadsAProfileSavedBeforeTheEnablePolarity(void);
extern void test_dev_nvram_loadsAProfileSavedBeforeTheInPositionSettings(void);
extern void test_dev_nvram_loadsAProfileSavedBeforeTheDriveReadyInput(void);
extern void test_dev_nvram_ignoresAnIncompatibleOlderProfile(void);
extern void test_watchdog(void);
extern void test_dev_nvram_refusesOutOfRangeChannel(void);
extern void test_dev_nvram_reportsASaveUntilItIsOnTheCard(void);
extern void test_dev_nvram_keepsAProfileSavedWhileAnotherIsBeingWritten(void);
extern void test_watchdog_toleratesOutOfRangeChannel(void);
extern void test_protoemb_stored_sample_roundtrip(void);
extern void test_protoemb_runtime_send_notification_frame(void);
extern void test_protoemb_sample_beyond_wire_range_is_held_to_it(void);
extern void test_protoemb_stored_sample_beyond_wire_range_is_held_to_it(void);
extern void test_protoemb_stored_sample_large_values_are_true(void);
extern void test_lib_utility_muldiv64_signed(void);
extern void test_lib_utility_elapsed_gt_boundaries(void);
extern void test_lib_utility_elapsed_gt_uint32_wrap(void);
extern void test_enum_compat_fault_codes(void);
extern void test_enum_compat_restriction_codes(void);
extern void test_enum_compat_notification_types(void);
extern void test_enum_compat_gcode_proto_path(void);
extern void test_app_testManagement_doubleStartRejected(void);
extern void test_app_testManagement_startNotDroppedWhenMotionLags(void);
extern void test_app_testManagement_manualMoveGatedWhileBusy(void);
extern void test_app_testManagement_manualMoveSlotsBounded(void);
extern void test_app_testManagement_jogWaitsForRoomInTheMotionQueue(void);
extern void test_app_testManagement_endingATestDropsWaitingJogs(void);
extern void test_app_testManagement_manualMoveRejectedWhenMotionDisabled(void);
extern void test_app_testManagement_manualMoveDiscardedWhenMotionDisabled(void);
extern void test_app_testManagement_happyPathLifecycle(void);
extern void test_app_testManagement_g122TerminatesFeed(void);
extern void test_app_testManagement_refusedWaveformWarnsInsteadOfCompleting(void);
extern void test_app_testManagement_acceptedWaveformStillCompletes(void);
extern void test_app_testManagement_earlierRefusalDoesNotTaintNextTest(void);
extern void test_app_testManagement_refusedMoveAbortsRun(void);
extern void test_app_testManagement_failedHomingAbortsRun(void);
extern void test_app_testManagement_unusableProfileRefusesStartAndJog(void);
extern void test_app_testManagement_userEndStopsRun(void);
extern void test_app_testManagement_motionDisabledAbortsRun(void);
extern void test_app_testManagement_sampleLimitAbortsRun(void);
extern void test_app_testManagement_sampleMaxVelocityCapsStraightMoves(void);
extern void test_app_testManagement_sampleMaxVelocityBoundsWaveforms(void);
extern void test_app_testManagement_noSampleMaxVelocityKeepsSpeeds(void);
extern void test_app_testManagement_unrecordedTestIsAborted(void);
extern void test_app_testManagement_travelLimitEndsRun(void);
extern void test_app_testManagement_limitStopBeforeATestDoesNotEndIt(void);
extern void test_app_testManagement_openFailureEndsStart(void);
extern void test_app_testManagement_runsOnlyOnceItsProgramIsOpen(void);
extern void test_app_testManagement_unstoredProgramIsNotRun(void);
extern void test_app_testManagement_startWaitsForThePreviousRecording(void);
extern void test_app_testManagement_invalidProgramRefusedBeforeMoving(void);
extern void test_app_testManagement_validProgramIsCheckedThenRun(void);
extern void test_app_testManagement_startWaitsForEarlierMoves(void);
extern void test_m5_lifecycle_start_manual_matrix(void);
extern void test_m5_restart_reaches_running_after_each_terminal(void);
extern void HAL_lock_mock_reset(void);
extern int _stdio_debug_lock; /* defined in shared test/mock_propeller2.c */
extern dev_nvram_config_t dev_nvram_config;

void setUp(void)
{
    HAL_lock_mock_reset();

    // Remove previous run files
    for (dev_nvram_channel_t channel = (dev_nvram_channel_t)0U; channel < DEV_NVRAM_CHANNEL_COUNT; channel++)
    {
        remove(dev_nvram_config.channels[channel].path);
    }

    // set stuff up here
    _stdio_debug_lock = HAL_lock_create();
    int lock = HAL_lock_create();
    dev_nvram_init(lock);
    watchdog_init(lock);
}

void tearDown(void)
{
    // clean stuff up here
}

void process()
{
    UNITY_BEGIN();
    RUN_TEST(test_dev_nvram_loadDefaultMachineProfile);
    RUN_TEST(test_dev_nvram_saveMachineProfile);
    RUN_TEST(test_dev_nvram_loadMachineProfile);
    RUN_TEST(test_dev_nvram_loadsAProfileSavedBeforeTheServoGains);
    RUN_TEST(test_dev_nvram_loadsAProfileSavedBeforeTheEnablePolarity);
    RUN_TEST(test_dev_nvram_loadsAProfileSavedBeforeTheInPositionSettings);
    RUN_TEST(test_dev_nvram_loadsAProfileSavedBeforeTheDriveReadyInput);
    RUN_TEST(test_dev_nvram_ignoresAnIncompatibleOlderProfile);
    RUN_TEST(test_dev_nvram_refusesOutOfRangeChannel);
    RUN_TEST(test_dev_nvram_reportsASaveUntilItIsOnTheCard);
    RUN_TEST(test_dev_nvram_keepsAProfileSavedWhileAnotherIsBeingWritten);
    RUN_TEST(test_watchdog);
    RUN_TEST(test_watchdog_toleratesOutOfRangeChannel);
    RUN_TEST(test_protoemb_stored_sample_roundtrip);
    RUN_TEST(test_protoemb_runtime_send_notification_frame);
    RUN_TEST(test_protoemb_sample_beyond_wire_range_is_held_to_it);
    RUN_TEST(test_protoemb_stored_sample_beyond_wire_range_is_held_to_it);
    RUN_TEST(test_protoemb_stored_sample_large_values_are_true);
    RUN_TEST(test_lib_utility_muldiv64_signed);
    RUN_TEST(test_lib_utility_elapsed_gt_boundaries);
    RUN_TEST(test_lib_utility_elapsed_gt_uint32_wrap);
    RUN_TEST(test_enum_compat_fault_codes);
    RUN_TEST(test_enum_compat_restriction_codes);
    RUN_TEST(test_enum_compat_notification_types);
    RUN_TEST(test_enum_compat_gcode_proto_path);
    RUN_TEST(test_app_testManagement_doubleStartRejected);
    RUN_TEST(test_app_testManagement_startNotDroppedWhenMotionLags);
    RUN_TEST(test_app_testManagement_manualMoveGatedWhileBusy);
    RUN_TEST(test_app_testManagement_manualMoveSlotsBounded);
    RUN_TEST(test_app_testManagement_jogWaitsForRoomInTheMotionQueue);
    RUN_TEST(test_app_testManagement_endingATestDropsWaitingJogs);
    RUN_TEST(test_app_testManagement_manualMoveRejectedWhenMotionDisabled);
    RUN_TEST(test_app_testManagement_manualMoveDiscardedWhenMotionDisabled);
    RUN_TEST(test_app_testManagement_happyPathLifecycle);
    RUN_TEST(test_app_testManagement_g122TerminatesFeed);
    RUN_TEST(test_app_testManagement_refusedWaveformWarnsInsteadOfCompleting);
    RUN_TEST(test_app_testManagement_acceptedWaveformStillCompletes);
    RUN_TEST(test_app_testManagement_earlierRefusalDoesNotTaintNextTest);
    RUN_TEST(test_app_testManagement_refusedMoveAbortsRun);
    RUN_TEST(test_app_testManagement_failedHomingAbortsRun);
    RUN_TEST(test_app_testManagement_unusableProfileRefusesStartAndJog);
    RUN_TEST(test_app_testManagement_userEndStopsRun);
    RUN_TEST(test_app_testManagement_motionDisabledAbortsRun);
    RUN_TEST(test_app_testManagement_sampleLimitAbortsRun);
    RUN_TEST(test_app_testManagement_sampleMaxVelocityCapsStraightMoves);
    RUN_TEST(test_app_testManagement_sampleMaxVelocityBoundsWaveforms);
    RUN_TEST(test_app_testManagement_noSampleMaxVelocityKeepsSpeeds);
    RUN_TEST(test_app_testManagement_unrecordedTestIsAborted);
    RUN_TEST(test_app_testManagement_travelLimitEndsRun);
    RUN_TEST(test_app_testManagement_limitStopBeforeATestDoesNotEndIt);
    RUN_TEST(test_app_testManagement_openFailureEndsStart);
    RUN_TEST(test_app_testManagement_runsOnlyOnceItsProgramIsOpen);
    RUN_TEST(test_app_testManagement_unstoredProgramIsNotRun);
    RUN_TEST(test_app_testManagement_startWaitsForThePreviousRecording);
    RUN_TEST(test_app_testManagement_invalidProgramRefusedBeforeMoving);
    RUN_TEST(test_app_testManagement_validProgramIsCheckedThenRun);
    RUN_TEST(test_app_testManagement_startWaitsForEarlierMoves);
    RUN_TEST(test_m5_lifecycle_start_manual_matrix);
    RUN_TEST(test_m5_restart_reaches_running_after_each_terminal);
    UNITY_END();
}

int main(int argc, char **argv)
{
    process();
    return 0;
}
