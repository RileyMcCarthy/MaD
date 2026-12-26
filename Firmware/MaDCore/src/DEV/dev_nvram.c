//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdlib.h>
#include <stdio.h>
#ifdef __FLEXC__
#include <errno.h>
#endif
#include <string.h>
#include "HAL_lock.h"
#include "dev_nvram.h"
#include "IO_Debug.h"
#include "HW_pins.h"
#include "IO_SDCard.h"

/* The `%s` of the PROFILE channel's name format — the file stays exactly
 * where the boot read expects it, `/sd/profile.bin`. */
#define DEV_NVRAM_PROFILE_FILE_NAME "profile"
#ifdef __FLEXC__
#include "propeller2.h"
#endif
/**********************************************************************
 * Constants
 **********************************************************************/
/*********************************************************************
 * Macros
 **********************************************************************/
#define SM_LOCK_REQ() HAL_lock_try(dev_nvram_data.lock)
#define SM_LOCK_REQ_BLOCK() while (SM_LOCK_REQ() == false) {}
#define SM_LOCK_REL() HAL_lock_release(dev_nvram_data.lock)

/* && , not || : with `||` this is true for every int (negatives satisfy the
 * second disjunct, non-negatives the first), so the six call sites below
 * guarded nothing and an out-of-range channel indexed straight past the end
 * of the channel array. Parenthesised too -- the macro takes an expression. */
#define DEV_NVRAM_CHANNEL_VALID(channel) (((channel) >= 0) && ((channel) < DEV_NVRAM_CHANNEL_COUNT))
#define DEV_NVRAM_CHANNEL_DATA(channel) dev_nvram_data.channels[channel]
#define DEV_NVRAM_CHANNEL_CONFIG(channel) dev_nvram_config.channels[channel]
/**********************************************************************
 * Typedefs
 **********************************************************************/

typedef struct
{
    void *data;
    bool dirty;
} dev_nvram_channelRequest_t;

typedef struct
{
    void *data;
    bool hasError;
    dev_nvram_state_t state;
} dev_nvram_channelOutput_t;

typedef struct
{
    dev_nvram_channelRequest_t request;
    dev_nvram_channelOutput_t output;
    void *data;
    FILE *file;
    dev_nvram_state_t state;
    char sd_path[256];  // Full path of the channel's file on the mounted card
    bool hasError;
    bool dirty;         /* `data` holds a record not yet handed to a write */
    bool writing;       /* WRITE: the record handed over is not on the card yet */
    bool saving;        /* under the lock: a save is in progress (dev_nvram_isSaving) */
    bool readComplete;
} dev_nvram_channelData_t;

typedef struct
{
    int lock;
    dev_nvram_channelData_t channels[DEV_NVRAM_CHANNEL_COUNT];
} dev_nvram_data_t;

/**********************************************************************
 * External Variables
 **********************************************************************/
extern dev_nvram_config_t dev_nvram_config;
/**********************************************************************
 * Variable Definitions
 **********************************************************************/
static dev_nvram_data_t dev_nvram_data;
/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/
void dev_nvram_private_stageRequest(dev_nvram_channel_t channel);
dev_nvram_state_t dev_nvram_private_getDesiredState(dev_nvram_channel_t channel);
/**********************************************************************
 * Private Function Definitions
 **********************************************************************/
void dev_nvram_private_stageRequest(dev_nvram_channel_t channel)
{
    if (DEV_NVRAM_CHANNEL_VALID(channel))
    {
        SM_LOCK_REQ_BLOCK();
        if (dev_nvram_data.channels[channel].request.dirty)
        {
            memcpy(dev_nvram_data.channels[channel].data, dev_nvram_data.channels[channel].request.data, DEV_NVRAM_CHANNEL_CONFIG(channel).size);
            dev_nvram_data.channels[channel].dirty = true;
            dev_nvram_data.channels[channel].request.dirty = false;
            /* Taken over from the request in the same breath, so a save is
             * never reported over while it is being handed along. */
            dev_nvram_data.channels[channel].saving = (dev_nvram_data.channels[channel].state != DEV_NVRAM_ERROR);
        }
        SM_LOCK_REL();
    }
}

void dev_nvram_private_stageOutput(dev_nvram_channel_t channel)
{
    if (DEV_NVRAM_CHANNEL_VALID(channel))
    {
        SM_LOCK_REQ_BLOCK();
        memcpy(dev_nvram_data.channels[channel].output.data, dev_nvram_data.channels[channel].data, DEV_NVRAM_CHANNEL_CONFIG(channel).size);
        dev_nvram_data.channels[channel].output.hasError = dev_nvram_data.channels[channel].hasError;
        dev_nvram_data.channels[channel].output.state = dev_nvram_data.channels[channel].state;
        /* A save is in progress while one is being written, or while a staged
         * record waits for one. In ERROR nothing more is written. */
        dev_nvram_data.channels[channel].saving =
            (dev_nvram_data.channels[channel].state == DEV_NVRAM_WRITE) ||
            (dev_nvram_data.channels[channel].dirty && (dev_nvram_data.channels[channel].state != DEV_NVRAM_ERROR));
        SM_LOCK_REL();
    }
}

dev_nvram_state_t dev_nvram_private_getDesiredState(dev_nvram_channel_t channel)
{
    dev_nvram_state_t desiredState = dev_nvram_data.channels[channel].state;
    switch (dev_nvram_data.channels[channel].state)
    {
    case DEV_NVRAM_INIT:
        if (dev_nvram_config.channels[channel].loadOnBoot)
        {
            desiredState = DEV_NVRAM_BOOT_LOAD;
        }
        else
        {
            desiredState = DEV_NVRAM_READY;
        }
        break;
    case DEV_NVRAM_BOOT_LOAD:
        if (dev_nvram_data.channels[channel].hasError)
        {
            desiredState = DEV_NVRAM_ERROR;
        }
        else if (dev_nvram_data.channels[channel].readComplete)
        {
            desiredState = DEV_NVRAM_READY;
        }
        break;
    case DEV_NVRAM_READ:
        if (dev_nvram_data.channels[channel].hasError)
        {
            desiredState = DEV_NVRAM_ERROR;
        }
        else if (dev_nvram_data.channels[channel].readComplete)
        {
            desiredState = DEV_NVRAM_READY;
        }
        break;
    case DEV_NVRAM_READY:
        if (dev_nvram_data.channels[channel].dirty)
        {
            desiredState = DEV_NVRAM_WRITE;
        }
        break;
    case DEV_NVRAM_WRITE:
        if (dev_nvram_data.channels[channel].hasError)
        {
            desiredState = DEV_NVRAM_ERROR;
        }
        else if (dev_nvram_data.channels[channel].writing == false)
        {
            /* Written. A record staged meanwhile is still dirty, so READY
             * hands it to the next write. */
            desiredState = DEV_NVRAM_READY;
        }
        break;
    case DEV_NVRAM_ERROR:
        if (dev_nvram_data.channels[channel].hasError == false)
        {
            desiredState = DEV_NVRAM_READY;
        }
        break;
    default:
        break;
    }
    return desiredState;
}

/* Defined below; used by the exit actions. */
static void dev_nvram_private_releaseSDPinsOnly(void);

#ifndef __FLEXC__
/* Written over in place, never emptied first: until the new record is on the
 * card the file holds the previous one in full, so a reset in the middle of a
 * save boots on one or the other. A card with no file yet gets one. */
static FILE *dev_nvram_private_openForRewrite(const char *path)
{
    FILE *file = fopen(path, "r+b");
    if (file == NULL)
    {
        file = fopen(path, "wb");
    }
    return file;
}
#endif

void dev_nvram_private_exitAction(dev_nvram_channel_t channel)
{
    switch (dev_nvram_data.channels[channel].state)
    {
    case DEV_NVRAM_INIT:
        break;
    case DEV_NVRAM_BOOT_LOAD:
        if (dev_nvram_data.channels[channel].file != NULL)
        {
            fclose(dev_nvram_data.channels[channel].file);
        }
        /* Hand the pins back after every session, not only after the boot
         * load: a profile save drives the SD from this cog (and does so even
         * when it fails), and leaving the pins claimed is what pins CS high
         * for the LOGGER cog. Pins only — never the mount. */
        dev_nvram_private_releaseSDPinsOnly();
        break;
    case DEV_NVRAM_READY:
        break;
    case DEV_NVRAM_WRITE:
        /* On the P2 the save ran on the LOGGER cog, so there is no file here
         * and no pins to hand back. Both are still needed on the native
         * build, where this cog did open the file itself. */
        if (dev_nvram_data.channels[channel].file != NULL)
        {
            fclose(dev_nvram_data.channels[channel].file);
            dev_nvram_data.channels[channel].file = NULL;
        }
        break;
    case DEV_NVRAM_ERROR:
        break;
    default:
        break;
    }
}

void dev_nvram_private_entryAction(dev_nvram_channel_t channel)
{
    switch (dev_nvram_data.channels[channel].state)
    {
    case DEV_NVRAM_INIT:
        break;
    case DEV_NVRAM_BOOT_LOAD:
        dev_nvram_data.channels[channel].readComplete = false;
#ifdef __FLEXC__
        // FlexC VFS mount
        if (mount(SD_CARD_MOUNT_PATH, _vfs_open_sdcard()) == 0)
        {
            dev_nvram_data.channels[channel].file = fopen(dev_nvram_data.channels[channel].sd_path, "r");
        }
        else
        {
            dev_nvram_data.channels[channel].file = NULL;
            dev_nvram_data.channels[channel].hasError = true;
            // FlexC errno is non-standard (toolchain errno.h): 4=ENOENT,
            // 5=EBADF, 6=EACCES, 7=ENOMEM, 11=EMFILE, 12=EIO. EBUSY means the
            // SD pins were already claimed by an earlier open.
            DEBUG_ERROR("failed to mount sd card: %s (errno %d)\n", SD_CARD_MOUNT_PATH, errno);
        }
#elif defined(__EMULATION__)
        // Native/emulation build: just open the file directly (no SD mount needed)
        dev_nvram_data.channels[channel].file = fopen(dev_nvram_data.channels[channel].sd_path, "r");
        if (dev_nvram_data.channels[channel].file == NULL)
        {
            DEBUG_INFO("file not found, using defaults: %s\n", dev_nvram_data.channels[channel].sd_path);
        }
#endif
        break;
    case DEV_NVRAM_READY:
        // Open file
        break;
    case DEV_NVRAM_WRITE:
        /* The staged record is the one written; one staged after this point
         * leaves the channel dirty again for the next write. */
        dev_nvram_data.channels[channel].dirty = false;
        dev_nvram_data.channels[channel].writing = true;
#ifdef __FLEXC__
        /* Hand the save to the LOGGER cog instead of opening the file here.
         * The SD is that cog's: it mounted the card and owns the SPI pins, and
         * the P2 ORs pin DIR/OUT across all 8 cogs, so a save issued from MAIN
         * drives those same pins and leaves CS high for the rest of the boot
         * (every later LOGGER open then fails errno 12). open+push+close is
         * the same sequence the G-code upload uses; the LOGGER cog opens the
         * file, drains the queue into it and closes it, on its own cog.
         * Pushing BEFORE the close request matters: the channel only leaves
         * ACTIVE when the queue is empty, so the data is always in hand
         * before the close can take effect. REWRITE writes over the file in
         * place, so a reset before the new record is on the card boots on the
         * old one in full. */
        dev_nvram_data.channels[channel].file = NULL;
        bool staged = IO_SDCard_open(IO_SDCARD_CHANNEL_PROFILE, DEV_NVRAM_PROFILE_FILE_NAME,
                                     IO_SDCARD_MODE_REWRITE);
        if (staged)
        {
            staged = IO_SDCard_push(IO_SDCARD_CHANNEL_PROFILE,
                                    dev_nvram_data.channels[channel].data,
                                    dev_nvram_config.channels[channel].size);
            /* Close unconditionally once the channel is open — short-circuiting
             * past this on a failed push would leave the channel open forever
             * and the next save could never reopen it. */
            staged = IO_SDCard_close(IO_SDCARD_CHANNEL_PROFILE) && staged;
        }
        if (!staged)
        {
            DEBUG_ERROR("%s", "profile save: the LOGGER channel refused the request\n");
            dev_nvram_data.channels[channel].hasError = true;
        }
#else
        dev_nvram_data.channels[channel].file = dev_nvram_private_openForRewrite(dev_nvram_data.channels[channel].sd_path);
#endif
        break;
    case DEV_NVRAM_ERROR:
        break;
    default:
        break;
    }
}

void dev_nvram_private_runAction(dev_nvram_channel_t channel)
{
    switch (dev_nvram_data.channels[channel].state)
    {
    case DEV_NVRAM_INIT:
        break;
    case DEV_NVRAM_BOOT_LOAD:
        if (dev_nvram_data.channels[channel].file == NULL)
        {
            // Load default data (file doesn't exist yet, which is OK on first boot)
            memcpy(dev_nvram_data.channels[channel].data, dev_nvram_config.channels[channel].dataDefault, dev_nvram_config.channels[channel].size);
            dev_nvram_data.channels[channel].readComplete = true;
        }
        else
        {
            /* Defaults first, then whatever the file holds over them. A file of
             * the channel's legacy length is the record before the latest
             * fields were appended -- a PREFIX of today's -- so its fields keep
             * their saved values and only the newer ones come from the
             * defaults. Any other length is a layout this build cannot read,
             * and the defaults stand. */
            (void)memcpy(dev_nvram_data.channels[channel].data, dev_nvram_config.channels[channel].dataDefault,
                         dev_nvram_config.channels[channel].size);
            const size_t n = fread(dev_nvram_data.channels[channel].data, 1U, dev_nvram_config.channels[channel].size,
                                   dev_nvram_data.channels[channel].file);
            const uint32_t legacy = dev_nvram_config.channels[channel].legacySize;
            if (n == dev_nvram_config.channels[channel].size)
            {
                /* the current layout */
            }
            else if ((legacy != 0U) && (n >= legacy) && (n < dev_nvram_config.channels[channel].size) &&
                     (((n - legacy) % sizeof(int)) == 0U))
            {
                DEBUG_WARNING("legacy record: %zu of %u bytes, the newer fields from defaults\n", n,
                              (unsigned int)dev_nvram_config.channels[channel].size);
            }
            else
            {
                DEBUG_ERROR("unreadable record: %u bytes (expected %u, or an older prefix from %u) -- using defaults\n",
                            (unsigned int)n, (unsigned int)dev_nvram_config.channels[channel].size,
                            (unsigned int)legacy);
                (void)memcpy(dev_nvram_data.channels[channel].data, dev_nvram_config.channels[channel].dataDefault,
                             dev_nvram_config.channels[channel].size);
            }
            dev_nvram_data.channels[channel].hasError = false;
            dev_nvram_data.channels[channel].readComplete = true;
        }
        break;
    case DEV_NVRAM_READY:
        break;
    case DEV_NVRAM_WRITE:
#ifdef __FLEXC__
        /* The LOGGER cog is doing the work; watch its channel. `isClosed`
         * means the file was opened, the queue drained into it and the file
         * closed — the save is durable at that point. */
        if (IO_SDCard_lastOpenFailed(IO_SDCARD_CHANNEL_PROFILE))
        {
            DEBUG_ERROR("%s", "profile save: LOGGER could not open the file\n");
            dev_nvram_data.channels[channel].hasError = true;
        }
        else if (IO_SDCard_isClosed(IO_SDCARD_CHANNEL_PROFILE))
        {
            dev_nvram_data.channels[channel].writing = false;
        }
#else
        if (dev_nvram_data.channels[channel].file == NULL)
        {
            DEBUG_ERROR("failed to open file to write: %s\n", dev_nvram_data.channels[channel].sd_path);
            dev_nvram_data.channels[channel].hasError = true;
        }
        else if (dev_nvram_data.channels[channel].writing)
        {
            size_t n = fwrite(dev_nvram_data.channels[channel].data, dev_nvram_config.channels[channel].size, 1, dev_nvram_data.channels[channel].file);
            if (n != 1)
            {
                DEBUG_ERROR("incorrect number of bytes written: %zu\n", n);
                dev_nvram_data.channels[channel].hasError = true;
            }
            else
            {
                dev_nvram_data.channels[channel].writing = false;
            }
        }
#endif
        break;
    case DEV_NVRAM_ERROR:
        break;
    default:
        break;
    }
}

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/

void dev_nvram_init(int lock)
{
    dev_nvram_data.lock = lock;
    for (dev_nvram_channel_t channel = (dev_nvram_channel_t)0U; channel < DEV_NVRAM_CHANNEL_COUNT; channel++)
    {
        dev_nvram_data.channels[channel].data = dev_nvram_config.channels[channel].data;
        dev_nvram_data.channels[channel].hasError = false;
        dev_nvram_data.channels[channel].dirty = false;
        dev_nvram_data.channels[channel].writing = false;
        dev_nvram_data.channels[channel].saving = false;
        dev_nvram_data.channels[channel].readComplete = false;
        dev_nvram_data.channels[channel].file = NULL;
        dev_nvram_data.channels[channel].state = DEV_NVRAM_INIT;

        // The configured path is used as-is
        strncpy(dev_nvram_data.channels[channel].sd_path, dev_nvram_config.channels[channel].path, sizeof(dev_nvram_data.channels[channel].sd_path) - 1);
        dev_nvram_data.channels[channel].sd_path[sizeof(dev_nvram_data.channels[channel].sd_path) - 1] = '\0';

        dev_nvram_data.channels[channel].request.data = dev_nvram_config.channels[channel].dataExternal;
        dev_nvram_data.channels[channel].output.data = dev_nvram_config.channels[channel].dataExternal;
        dev_nvram_private_stageRequest(channel);
        dev_nvram_private_stageOutput(channel);
    }
}

void dev_nvram_run()
{
    for (dev_nvram_channel_t channel = (dev_nvram_channel_t)0U; channel < DEV_NVRAM_CHANNEL_COUNT; channel++)
    {
        dev_nvram_private_stageRequest(channel);

        dev_nvram_state_t desiredState = dev_nvram_private_getDesiredState(channel);
        if (desiredState != dev_nvram_data.channels[channel].state)
        {
            DEBUG_INFO("dev_nvram_run: %d -> %d\n", dev_nvram_data.channels[channel].state, desiredState);
            dev_nvram_private_exitAction(channel);
            dev_nvram_data.channels[channel].state = desiredState;
            dev_nvram_private_entryAction(channel);
        }

        dev_nvram_private_runAction(channel);

        dev_nvram_private_stageOutput(channel);
    }
}

bool dev_nvram_updateChannelData(dev_nvram_channel_t channel, void *data, size_t size)
{
    bool requestValid = false;
    if (DEV_NVRAM_CHANNEL_VALID(channel) && (data != NULL))
    {
        if (size == dev_nvram_config.channels[channel].size)
        {
            SM_LOCK_REQ_BLOCK();
            memcpy(DEV_NVRAM_CHANNEL_DATA(channel).request.data, data, DEV_NVRAM_CHANNEL_CONFIG(channel).size);
            DEV_NVRAM_CHANNEL_DATA(channel).request.dirty = true;
            requestValid = true;
            SM_LOCK_REL();
        }
    }
    return requestValid;
}

bool dev_nvram_getChannelData(dev_nvram_channel_t channel, void *data, size_t size)
{
    bool requestValid = false;
    if (DEV_NVRAM_CHANNEL_VALID(channel) && (data != NULL))
    {
        if (size == dev_nvram_config.channels[channel].size)
        {
            SM_LOCK_REQ_BLOCK();
            memcpy(data, DEV_NVRAM_CHANNEL_DATA(channel).data, DEV_NVRAM_CHANNEL_CONFIG(channel).size);
            requestValid = true;
            SM_LOCK_REL();
        }
    }
    return requestValid;
}

bool dev_nvram_isSaving(void)
{
    bool saving = false;
    SM_LOCK_REQ_BLOCK();
    for (dev_nvram_channel_t channel = (dev_nvram_channel_t)0U; channel < DEV_NVRAM_CHANNEL_COUNT; channel++)
    {
        saving = saving || dev_nvram_data.channels[channel].request.dirty || dev_nvram_data.channels[channel].saving;
    }
    SM_LOCK_REL();
    return saving;
}

void dev_nvram_forceSave(dev_nvram_channel_t channel)
{
    if (DEV_NVRAM_CHANNEL_VALID(channel))
    {
        dev_nvram_data.channels[channel].request.dirty = true;
        dev_nvram_data.channels[channel].hasError = false;
    }
}

/**********************************************************************
 * Non Thread-Safe Function Definitions
 **********************************************************************/

dev_nvram_state_t dev_nvram_getState(dev_nvram_channel_t channel)
{
    dev_nvram_state_t state = DEV_NVRAM_ERROR;
    if (DEV_NVRAM_CHANNEL_VALID(channel))
    {
        state = dev_nvram_data.channels[channel].state;
    }
    return state;
}

bool dev_nvram_nosync_runUntilReady()
{
    bool isReady = false;
    while (isReady == false)
    {
        dev_nvram_run();

        isReady = true;
        for (dev_nvram_channel_t channel = (dev_nvram_channel_t)0U; channel < DEV_NVRAM_CHANNEL_COUNT; channel++)
        {
            isReady &= (dev_nvram_data.channels[channel].state == DEV_NVRAM_READY);
            if (dev_nvram_data.channels[channel].state == DEV_NVRAM_ERROR)
            {
                return false;
            }
        }
    }
    return isReady;
}

/* Drop this cog's claim on the SD pins WITHOUT touching the mount.
 *
 * The pad state is the OR of DIR and OUT across all 8 cogs, and every SD
 * sequence — even a failed one, which still runs `disk_initialize` — ends
 * with `deselect()` driving CS high. Leaving that OUT bit set pins CS high
 * for every other cog. `_fltl` clears DIR and OUT; unmounting here would
 * instead tear down the LOGGER cog's volume, which is a different and much
 * worse bug (its next open then fails EBUSY).
 */
static void dev_nvram_private_releaseSDPinsOnly(void)
{
#ifdef __FLEXC__
    _fltl(HW_PIN_SD_CS);
    _fltl(HW_PIN_SD_CLK);
    _fltl(HW_PIN_SD_MOSI);
    _fltl(HW_PIN_SD_MISO);
#endif
}

void dev_nvram_releaseSDPins(void)
{
#ifdef __FLEXC__
    /* The boot mount + read drove the SD SPI pins (P58-61) from THIS (main) cog.
     * The P2 ORs pin DIR/OUT across all 8 cogs, so unless we drop our DIR here the
     * LOGGER cog's later SD writes get OR-corrupted (e.g. CS can't be pulled low)
     * -> fopen("wb") fails errno 12 (EIO). Hand the SD off to the LOGGER cog: unmount
     * here (deinit FatFs + free the VFS slot so LOGGER can re-mount) and drop our DIR
     * on the SD pins. LOGGER (IO_SDCard_init) re-mounts, setting the SPI up on its own
     * cog. Call once after the boot NVRAM load, before the workers start. (A later
     * profile save would need to route through the LOGGER cog too.) */
    umount(SD_CARD_MOUNT_PATH);
    /* `_fltl`, not `_dirl`: DIR alone is half the hand-off. The OR is over
     * DIR *and* OUT, and every SD sequence ends in `deselect()` -> CS_H, which
     * leaves this cog's OUT bit for CS set. Clearing only DIR leaves that bit
     * in the OR forever, so the LOGGER cog's CS_L can never pull CS low again
     * and every one of its opens fails errno 12 -- the exact symptom this
     * function exists to prevent. FLTL clears both. */
    _fltl(HW_PIN_SD_CS);
    _fltl(HW_PIN_SD_CLK);
    _fltl(HW_PIN_SD_MOSI);
    _fltl(HW_PIN_SD_MISO);
#endif
}

/**********************************************************************
 * End of File
 **********************************************************************/
