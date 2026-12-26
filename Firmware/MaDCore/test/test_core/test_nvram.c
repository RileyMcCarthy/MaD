#include <unity.h>
#include "HAL_lock.h"
#include <string.h>
#include <stdint.h>
#include <stddef.h>
#include "dev_nvram.h"
#include "vibes_behaviour.h"

extern dev_nvram_config_t dev_nvram_config;
extern MachineProfile dev_nvram_machineProfileDefault;

static const MachineProfile dev_nvram_machineProfileTest1 = {
    "Test1",    // name
    1000,       // encoderStepsPerMM
    1000,       // servoStepsPerMM
    -500,       // forceGaugeNPerStep
    16000000,   // forceGaugeZeroOffset
    80,         // maxPosition
    15,         // maxVelocity
    40,         // maxAcceleration
    4000,       // maxForceTensile
    8,          // homingVelocity
    3,          // homingOffset
};

void test_dev_nvram_loadDefaultMachineProfile(void)
{
    VIBES_TEST("nvram.defaults",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "a machine with no stored profile on the SD card");
    VIBES_EXPECT_WHY("boots-on-default",
                     "the machine boots on the default profile",
                     "every machine must boot with a usable envelope even before a profile has been saved");
    VIBES_EXPECT("default-values",
                 "that profile is named Default, with homing speed 10 and homing offset 5");
    // Ensure default values are correct
    MachineProfile *defaultProfile = (MachineProfile *)dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault;
    TEST_ASSERT_EQUAL_CHAR_ARRAY(defaultProfile->name, "Default", strlen("Default"));
    TEST_ASSERT_EQUAL_INT(defaultProfile->homingVelocity, 10);
    TEST_ASSERT_EQUAL_INT(defaultProfile->homingOffset, 5);
    TEST_ASSERT_EQUAL_INT(dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].size, sizeof(MachineProfile));

    // Ensure that default profile is not yet loaded
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_INIT, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();

    // Check that loadOnboot is working
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_BOOT_LOAD, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();

    // Check that we copy the default data
    MachineProfile currentProfile;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile, dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault, sizeof(MachineProfile));
}

void test_dev_nvram_saveMachineProfile(void)
{
    VIBES_TEST("nvram.save-machine-profile",
               "src/DEV/dev_nvram.c#dev_nvram_updateChannelData",
               "a machine on the default profile, then updated to a new profile named Test1");
    VIBES_EXPECT("read-back-unchanged",
                 "the machine reads the new profile back unchanged");
    VIBES_EXPECT("written-to-card",
                 "the new profile is written to the SD card");
    MachineProfile currentProfile;

    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_INIT, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();
    dev_nvram_run();

    // Check that we are ready and loaded the default machine profile
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile, dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault, sizeof(MachineProfile));

    // request new data
    TEST_ASSERT_TRUE(dev_nvram_updateChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, (void *)&dev_nvram_machineProfileTest1, sizeof(dev_nvram_machineProfileTest1)));
    dev_nvram_run();

    // Check that we are writing the new data
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_WRITE, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();

    // Check that we are ready and loaded the new machine profile
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile, &dev_nvram_machineProfileTest1, sizeof(MachineProfile));

    // Check that the file was created and contains the new data
    FILE *file = fopen("./test/sd/profile.bin", "r");
    TEST_ASSERT_NOT_NULL(file);
    MachineProfile fileProfile;
    TEST_ASSERT_EQUAL_INT(fread(&fileProfile, sizeof(MachineProfile), 1, file), 1);
    fclose(file);
    TEST_ASSERT_EQUAL_MEMORY(&fileProfile, &dev_nvram_machineProfileTest1, sizeof(MachineProfile));
}

void test_dev_nvram_loadMachineProfile(void)
{
    VIBES_TEST("nvram.load-machine-profile",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card that already holds a saved machine profile");
    VIBES_EXPECT("boot-loads-saved",
                 "on boot the machine loads that profile and runs on it");
    // create a file with the test profile
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_INT(fwrite(&dev_nvram_machineProfileTest1, sizeof(MachineProfile), 1, file), 1);
    fclose(file);

    // Ensure that profile is not yet loaded
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_INIT, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();

    // Check that loadOnboot is working
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_BOOT_LOAD, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();

    // Check that we copy the default data
    MachineProfile currentProfile;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile, &dev_nvram_machineProfileTest1, sizeof(MachineProfile));
}

void test_dev_nvram_loadsAProfileSavedBeforeTheServoGains(void)
{
    VIBES_TEST("nvram.older-profile-keeps-its-values",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card holding a machine profile saved before the servo gains were added to it");
    VIBES_EXPECT_WHY("saved-fields-kept",
                     "on boot every field the card holds keeps its saved value",
                     "adding a field to the profile must not throw away a machine's existing configuration");
    VIBES_EXPECT("new-fields-default", "the servo gains take their default values");
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    const size_t oldSize = offsetof(MachineProfile, servoKp);
    TEST_ASSERT_EQUAL_size_t(oldSize, fwrite(&dev_nvram_machineProfileTest1, 1, oldSize, file));
    fclose(file);

    dev_nvram_run();
    dev_nvram_run();

    MachineProfile loaded;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &loaded, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&dev_nvram_machineProfileTest1, &loaded, oldSize);
    TEST_ASSERT_EQUAL_INT(8000, loaded.servoKp);
    TEST_ASSERT_EQUAL_INT(0, loaded.servoKi);
}

void test_dev_nvram_loadsAProfileSavedBeforeTheEnablePolarity(void)
{
    VIBES_TEST("nvram.profile-before-enable-polarity",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card holding a machine profile saved with the servo gains but before the drive's enable polarity was added");
    VIBES_EXPECT_WHY("gains-kept",
                     "on boot the saved servo gains and every earlier field keep their values",
                     "every profile layout since the gains only appended fields, so each older record is still a prefix");
    VIBES_EXPECT("polarity-default", "the enable polarity takes its default, high enables the drive");
    MachineProfile saved = dev_nvram_machineProfileTest1;
    saved.servoKp = 12000;
    saved.servoKi = 500;
    saved.servoEnableActiveLow = 1;
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    const size_t oldSize = offsetof(MachineProfile, servoEnableActiveLow);
    TEST_ASSERT_EQUAL_size_t(oldSize, fwrite(&saved, 1, oldSize, file));
    fclose(file);

    dev_nvram_run();
    dev_nvram_run();

    MachineProfile loaded;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &loaded, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&saved, &loaded, oldSize);
    TEST_ASSERT_EQUAL_INT(12000, loaded.servoKp);
    TEST_ASSERT_EQUAL_INT(0, loaded.servoEnableActiveLow);
}

void test_dev_nvram_loadsAProfileSavedBeforeTheInPositionSettings(void)
{
    VIBES_TEST("nvram.profile-before-in-position-settings",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card holding a machine profile saved with the drive's enable polarity but before the in-position window and settling time were added");
    VIBES_EXPECT("saved-fields-kept", "on boot the enable polarity and every earlier field keep their saved values");
    VIBES_EXPECT("in-position-defaults", "the in-position window takes its default of 0.001 mm and the settling time its default of 1 s");
    MachineProfile saved = dev_nvram_machineProfileTest1;
    saved.servoEnableActiveLow = 1;
    saved.servoInPositionWindow = 7;
    saved.servoSettlingTime = 900;
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    const size_t oldSize = offsetof(MachineProfile, servoInPositionWindow);
    TEST_ASSERT_EQUAL_size_t(oldSize, fwrite(&saved, 1, oldSize, file));
    fclose(file);

    dev_nvram_run();
    dev_nvram_run();

    MachineProfile loaded;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &loaded, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&saved, &loaded, oldSize);
    TEST_ASSERT_EQUAL_INT(1, loaded.servoInPositionWindow);
    TEST_ASSERT_EQUAL_INT(1000, loaded.servoSettlingTime);
}

void test_dev_nvram_loadsAProfileSavedBeforeTheDriveReadyInput(void)
{
    VIBES_TEST("nvram.profile-before-drive-ready-input",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card holding a machine profile saved with the settling time but before the drive-ready input was added");
    VIBES_EXPECT("saved-fields-kept", "on boot the settling time and every earlier field keep their saved values");
    VIBES_EXPECT_WHY("input-not-wired",
                     "the drive-ready input reads as not wired",
                     "a machine set up before the setting existed must never fault on an input nobody has said is connected");
    MachineProfile saved = dev_nvram_machineProfileTest1;
    saved.servoSettlingTime = 900;
    saved.servoReadyInput = 2;
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    const size_t oldSize = offsetof(MachineProfile, servoReadyInput);
    TEST_ASSERT_EQUAL_size_t(oldSize, fwrite(&saved, 1, oldSize, file));
    fclose(file);

    dev_nvram_run();
    dev_nvram_run();

    MachineProfile loaded;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &loaded, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&saved, &loaded, oldSize);
    TEST_ASSERT_EQUAL_INT(900, loaded.servoSettlingTime);
    TEST_ASSERT_EQUAL_INT(0, loaded.servoReadyInput);
}

void test_dev_nvram_ignoresAnIncompatibleOlderProfile(void)
{
    VIBES_TEST("nvram.incompatible-profile-ignored",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "an SD card holding a 64-byte machine profile from an older layout whose fields sit at different offsets");
    VIBES_EXPECT_WHY("defaults-used",
                     "on boot the machine runs on the default profile, with none of the card's values",
                     "values read at the wrong offsets would set limits nobody chose, like a 0.01 N force limit seen on the bench");
    FILE *file = fopen("./test/sd/profile.bin", "w");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_size_t(64U, fwrite(&dev_nvram_machineProfileTest1, 1, 64U, file));
    fclose(file);

    dev_nvram_run();
    dev_nvram_run();

    MachineProfile loaded;
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &loaded, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault, &loaded,
                             sizeof(MachineProfile));
}

static const MachineProfile dev_nvram_machineProfileTest2 = {
    "Test2",    // name
    2000,       // encoderStepsPerMM
    2000,       // servoStepsPerMM
    -400,       // forceGaugeNPerStep
    15000000,   // forceGaugeZeroOffset
    90,         // maxPosition
    20,         // maxVelocity
    50,         // maxAcceleration
    3000,       // maxForceTensile
    9,          // homingVelocity
    4,          // homingOffset
};

static void dev_nvram_runUntilReady(void)
{
    for (int i = 0; (i < 10) && (dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE) != DEV_NVRAM_READY); i++)
    {
        dev_nvram_run();
    }
}

void test_dev_nvram_reportsASaveUntilItIsOnTheCard(void)
{
    VIBES_TEST("nvram.save-reported-until-stored",
               "src/DEV/dev_nvram.c#dev_nvram_isSaving",
               "a machine profile handed to storage, from the moment it is handed over until it is on the SD card");
    VIBES_EXPECT_WHY("saving-until-stored",
                     "storage reports a save in progress from the hand-over until the profile is on the card",
                     "a reboot waits for this, so the machine restarts on the profile it was just given");
    VIBES_EXPECT("idle-after", "once it is on the card, storage reports no save in progress");
    dev_nvram_run();
    dev_nvram_run();
    TEST_ASSERT_FALSE(dev_nvram_isSaving());

    TEST_ASSERT_TRUE(dev_nvram_updateChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, (void *)&dev_nvram_machineProfileTest1, sizeof(MachineProfile)));
    TEST_ASSERT_TRUE(dev_nvram_isSaving());
    dev_nvram_run();
    TEST_ASSERT_TRUE(dev_nvram_isSaving());
    dev_nvram_runUntilReady();
    TEST_ASSERT_FALSE(dev_nvram_isSaving());

    MachineProfile onCard;
    FILE *file = fopen("./test/sd/profile.bin", "rb");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_INT(1, fread(&onCard, sizeof(MachineProfile), 1, file));
    fclose(file);
    TEST_ASSERT_EQUAL_MEMORY(&dev_nvram_machineProfileTest1, &onCard, sizeof(MachineProfile));
}

void test_dev_nvram_keepsAProfileSavedWhileAnotherIsBeingWritten(void)
{
    VIBES_TEST("nvram.newer-save-kept",
               "src/DEV/dev_nvram.c#dev_nvram_run",
               "a machine profile saved, then a second one handed over while the first is still being written");
    VIBES_EXPECT_WHY("newest-on-card",
                     "the card ends up holding the second profile in full, as exactly one profile",
                     "the machine boots on the profile it was last given");
    VIBES_EXPECT("idle-after", "storage then reports no save in progress");
    dev_nvram_run();
    dev_nvram_run();
    TEST_ASSERT_TRUE(dev_nvram_updateChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, (void *)&dev_nvram_machineProfileTest1, sizeof(MachineProfile)));
    dev_nvram_run();
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_WRITE, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_TRUE(dev_nvram_updateChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, (void *)&dev_nvram_machineProfileTest2, sizeof(MachineProfile)));
    for (int i = 0; i < 6; i++)
    {
        dev_nvram_run();
    }
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_FALSE(dev_nvram_isSaving());

    FILE *file = fopen("./test/sd/profile.bin", "rb");
    TEST_ASSERT_NOT_NULL(file);
    (void)fseek(file, 0, SEEK_END);
    TEST_ASSERT_EQUAL_INT32((long)sizeof(MachineProfile), ftell(file));
    (void)fseek(file, 0, SEEK_SET);
    MachineProfile onCard;
    TEST_ASSERT_EQUAL_INT(1, fread(&onCard, sizeof(MachineProfile), 1, file));
    fclose(file);
    TEST_ASSERT_EQUAL_MEMORY(&dev_nvram_machineProfileTest2, &onCard, sizeof(MachineProfile));
}

void test_dev_nvram_refusesOutOfRangeChannel(void)
{
    VIBES_TEST("nvram.unknown-channel-refused",
               "src/DEV/dev_nvram.c#dev_nvram_updateChannelData",
               "a write and a read on a storage channel at the channel count, and on a negative channel index");
    VIBES_EXPECT_WHY("update-refused",
                     "each write is refused",
                     "the channel array is indexed by this value, so only an in-range channel may be written");
    VIBES_EXPECT("get-refused", "each read is refused");
    VIBES_EXPECT("profile-unchanged", "the machine still holds its previous profile");
    VIBES_EXPECT("caller-buffer-untouched", "nothing is written into the space given for the read");

    MachineProfile currentProfile;
    MachineProfile sentinel;
    const dev_nvram_channel_t pastEnd = (dev_nvram_channel_t)DEV_NVRAM_CHANNEL_COUNT;
    const dev_nvram_channel_t negative = (dev_nvram_channel_t)-1;

    /* Bring the machine profile channel to READY on the default. */
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_INIT, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    dev_nvram_run();
    dev_nvram_run();
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile,
                             dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault,
                             sizeof(MachineProfile));

    /* Out-of-range writes must refuse and leave the in-range channel alone. */
    TEST_ASSERT_FALSE(dev_nvram_updateChannelData(pastEnd,
                                                  (void *)&dev_nvram_machineProfileTest1,
                                                  sizeof(dev_nvram_machineProfileTest1)));
    TEST_ASSERT_FALSE(dev_nvram_updateChannelData(negative,
                                                  (void *)&dev_nvram_machineProfileTest1,
                                                  sizeof(dev_nvram_machineProfileTest1)));
    TEST_ASSERT_EQUAL_INT(DEV_NVRAM_READY, dev_nvram_getState(DEV_NVRAM_CHANNEL_MACHINE_PROFILE));
    TEST_ASSERT_TRUE(dev_nvram_getChannelData(DEV_NVRAM_CHANNEL_MACHINE_PROFILE, &currentProfile, sizeof(MachineProfile)));
    TEST_ASSERT_EQUAL_MEMORY(&currentProfile,
                             dev_nvram_config.channels[DEV_NVRAM_CHANNEL_MACHINE_PROFILE].dataDefault,
                             sizeof(MachineProfile));

    /* Out-of-range reads must refuse and not touch the caller's buffer. */
    memset(&sentinel, 0xA5, sizeof(sentinel));
    TEST_ASSERT_FALSE(dev_nvram_getChannelData(pastEnd, &sentinel, sizeof(sentinel)));
    TEST_ASSERT_EACH_EQUAL_UINT8(0xA5, (uint8_t *)&sentinel, sizeof(sentinel));
    memset(&sentinel, 0x5A, sizeof(sentinel));
    TEST_ASSERT_FALSE(dev_nvram_getChannelData(negative, &sentinel, sizeof(sentinel)));
    TEST_ASSERT_EACH_EQUAL_UINT8(0x5A, (uint8_t *)&sentinel, sizeof(sentinel));
}
