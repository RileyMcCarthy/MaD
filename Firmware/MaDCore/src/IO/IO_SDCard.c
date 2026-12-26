//
// Created by Riley McCarthy on 25/04/24.
// @brief Generic SD card binary struct channel system.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include "HAL_lock.h"
#include "HAL_time.h"
#include <string.h>
#include <errno.h>
#include "IO_Debug.h"

#include "IO_SDCard.h"
#include "lib_staticQueue.h"
#include <dirent.h> /* opendir, readdir, closedir: the erase walks the run folders */
#ifdef __FLEXC__
#include <propeller2.h>
#include <unistd.h> /* mkdir, rmdir — FlexC declares mkdir here, not in <sys/stat.h> */
#else
#include <sys/stat.h> /* mkdir */
#include <unistd.h>   /* rmdir */
#endif
/**********************************************************************
 * Constants
 **********************************************************************/
/* Upper bound on a single channel's binary item size (bytes). processWrite and
 * processRead stage one item in a fixed scratch buffer of this size rather than a
 * VLA sized from the (runtime-indexed) channel config — flexcc has no VLA support
 * and they are a MISRA C:2023 Rule 18.8 violation.
 *
 * It must cover the LARGEST configured item, which is `MachineProfile` (96
 * bytes). A ceiling equal to the profile's size exactly lets a profile one field
 * larger sit in the queue forever:
 * processWrite would not pop an item it could not stage, the queue never emptied,
 * so the write channel never left ACTIVE and profile.bin was opened (truncated)
 * and never written or closed. 128 leaves room for the profile to grow; an item
 * over the ceiling is reported and discarded (see processWrite) so a channel can
 * never wedge open on it. The LOGGER cog has a 4 KiB stack. */
#define IO_SDCARD_MAX_ITEM_SIZE 128U

/* Longest fully-expanded channel path (`<mount>/gcode/<id>.bin` and friends),
 * including the terminator. Sizes both the per-channel filename buffer and the
 * scratch buffer the directory walk below uses. */
#define IO_SDCARD_MAX_PATH_SIZE 255U

/*********************************************************************
 * Macros
 **********************************************************************/
#define IO_SDCARD_LOCK_REQ() HAL_lock_try(IO_SDCard_data.lock)
#define IO_SDCARD_LOCK_REQ_BLOCK() while (IO_SDCARD_LOCK_REQ() == false) {}
#define IO_SDCARD_LOCK_REL() HAL_lock_release(IO_SDCard_data.lock)
/**********************************************************************
 * Typedefs
 **********************************************************************/
/* One session: the file a channel is opened on and what it does with it. */
typedef struct
{
    char fileName[IO_SDCARD_MAX_PATH_SIZE];
    IO_SDCard_mode_E mode;
} IO_SDCard_session_S;

/* What one LOGGER cycle acts on, taken under the module lock at its start. */
typedef struct
{
    bool newSessionRequested;
    bool closeRequested;
    bool queueEmpty;
} IO_SDCard_snapshot_S;

/* The erase as the LOGGER cog works through it. Only the LOGGER cog touches
 * it, so no lock. One RUN channel's folder at a time: `folder` is the folder
 * being emptied, the channel's own or one inside it (its first `rootLength`
 * characters are the channel's folder). An empty `folder` is between channels. */
typedef struct
{
    IO_SDCard_channel_E channel;
    DIR *dir;                               /* `folder`, open for reading; NULL until it is opened */
    char folder[IO_SDCARD_MAX_PATH_SIZE];
    size_t rootLength;
    char entryPath[IO_SDCARD_MAX_PATH_SIZE]; /* the entry of `folder` being removed */
    bool active;                            /* every file closed, and the walk started */
} IO_SDCard_eraser_S;

/* Random-access read request, serviced ON the LOGGER cog (see IO_SDCard_run). The P2
 * binds SD smartpin ownership to the cog that set them up, so a caller on another cog
 * (e.g. file_download on the COMM cog) cannot fopen/fread the SD directly — it fills
 * this request and waits while the LOGGER cog performs the read. */
typedef struct
{
    volatile bool pending;   /* caller -> LOGGER: a read is requested */
    char fileName[64];       /* short id; the LOGGER expands it via the channel nameFormat */
    void *buffer;            /* caller's destination (HUB RAM; valid while it waits) */
    uint32_t itemIndex;
    uint32_t itemCount;
    volatile uint32_t itemsRead;                  /* LOGGER -> caller: result */
    volatile IO_SDCard_readDirectStatus_E status; /* LOGGER -> caller: result */
} IO_SDCard_directRead_S;

/* A channel serves one session at a time. Every open starts a new session: the
 * file it names, and the records given to the channel after it. A record never
 * reaches any other file -- not the session it replaced, and not the next one.
 *
 * The REQUEST half is the newest session as its owner asked for it, written by
 * any cog under the module lock. The SERVED half is the session the LOGGER cog
 * has taken up; only the LOGGER cog writes it, and other cogs read it under the
 * lock. `requestedSession != servedSession` means an open is waiting. */
typedef struct
{
    IO_SDCard_session_S requested;
    uint32_t requestedSession;
    IO_SDCard_session_S served;
    uint32_t servedSession;
    IO_SDCard_state_E state;
    FILE *file;

    IO_SDCard_directRead_S directRead;
    lib_staticQueue_S queue;

    bool closeRequested;   /* the newest session ends once its records are written */
    bool acceptingRecords; /* the newest session is a write session still taking records */
    bool lastOpenFailed;   /* the newest session's file could not be opened */
    bool eof;              /* LOGGER: the served read session reached the end of its file */
} IO_SDCard_channelData_S;

typedef struct
{
    IO_SDCard_channelData_S channelData[IO_SDCARD_CHANNEL_COUNT];
    IO_SDCard_eraseStatus_S erase; /* any cog, under the lock */
    IO_SDCard_eraser_S eraser;     /* LOGGER cog only */
    int32_t lock;
} IO_SDCard_data_S;

/**********************************************************************
 * External Variables
 **********************************************************************/
extern IO_SDCard_config_S IO_SDCard_config;
/**********************************************************************
 * Private Variable Definitions
 **********************************************************************/
static IO_SDCard_data_S IO_SDCard_data;
/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/
static void IO_SDCard_private_processDirectRead(IO_SDCard_channel_E channel);

/**********************************************************************
 * Private Function Definitions
 **********************************************************************/

/* WRITE and REWRITE both take records and write them to the card. */
static bool IO_SDCard_private_isWriteMode(IO_SDCard_mode_E mode)
{
    return mode != IO_SDCARD_MODE_READ;
}

/* The session the LOGGER cog is serving is still the newest one. Call with the
 * module lock held. */
static bool IO_SDCard_private_servingNewest(IO_SDCard_channel_E channel)
{
    return IO_SDCard_data.channelData[channel].servedSession == IO_SDCard_data.channelData[channel].requestedSession;
}

/* Records are handed out only from a read session: a write session's queue
 * holds records on their way to the card. Call with the module lock held. */
static bool IO_SDCard_private_readable(IO_SDCard_channel_E channel)
{
    return IO_SDCard_data.channelData[channel].requested.mode == IO_SDCARD_MODE_READ;
}

static void IO_SDCard_private_takeSnapshot(IO_SDCard_channel_E channel, IO_SDCard_snapshot_S *snapshot)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    snapshot->newSessionRequested = (IO_SDCard_private_servingNewest(channel) == false);
    snapshot->closeRequested = IO_SDCard_data.channelData[channel].closeRequested;
    snapshot->queueEmpty = lib_staticQueue_isempty(&IO_SDCard_data.channelData[channel].queue);
    IO_SDCARD_LOCK_REL();
}

static IO_SDCard_state_E IO_SDCard_getDesiredState(IO_SDCard_channel_E channel, const IO_SDCard_snapshot_S *snapshot)
{
    IO_SDCard_state_E desiredState = IO_SDCard_data.channelData[channel].state;
    switch (IO_SDCard_data.channelData[channel].state)
    {
    case IO_SDCARD_STATE_INIT:
        if (snapshot->newSessionRequested)
        {
            desiredState = IO_SDCARD_STATE_OPEN;
        }
        break;
    case IO_SDCARD_STATE_OPEN:
        if (IO_SDCard_data.channelData[channel].file != NULL)
        {
            desiredState = IO_SDCARD_STATE_ACTIVE;
            DEBUG_INFO("IO_SDCARD: Opened file %s\n", IO_SDCard_data.channelData[channel].served.fileName);
        }
        else
        {
            desiredState = IO_SDCARD_STATE_INIT;
            DEBUG_ERROR("IO_SDCARD: Failed to open file %s (errno %d)\n", IO_SDCard_data.channelData[channel].served.fileName, errno);
        }
        break;
    case IO_SDCARD_STATE_ACTIVE:
        if (snapshot->newSessionRequested)
        {
            /* Replaced by a newer session: this file ends here, and what is
             * queued now is the new session's. */
            desiredState = IO_SDCARD_STATE_CLOSE;
        }
        else if (snapshot->closeRequested &&
                 ((IO_SDCard_data.channelData[channel].served.mode == IO_SDCARD_MODE_READ) || snapshot->queueEmpty))
        {
            /* A write session closes once its records are written. */
            desiredState = IO_SDCARD_STATE_CLOSE;
        }
        break;
    case IO_SDCARD_STATE_CLOSE:
        desiredState = IO_SDCARD_STATE_INIT;
        break;
    default:
        break;
    }
    return desiredState;
}

/* Channel queues are cross-cog (COMM/MONITOR push, CONTROL pops, this LOGGER
 * cog pumps file I/O — roles change with the channel mode), which exceeds the
 * queue's lock-free SPSC contract. Every mutating queue op is wrapped in the
 * module lock — per op, never across fread/fwrite, so file I/O latency can't
 * stall the other cogs.
 *
 * The LOGGER cog moves records only while the session it serves is still the
 * newest: once an open has replaced it, the queue holds the new session's
 * records, which must not go to (or come from) this file. */
static bool IO_SDCard_private_popServed(IO_SDCard_channel_E channel, void *data)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    const bool ok = IO_SDCard_private_servingNewest(channel) &&
                    lib_staticQueue_pop(&IO_SDCard_data.channelData[channel].queue, data);
    IO_SDCARD_LOCK_REL();
    return ok;
}

static bool IO_SDCard_private_pushServed(IO_SDCard_channel_E channel, void *data)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    const bool ok = IO_SDCard_private_servingNewest(channel) &&
                    lib_staticQueue_push(&IO_SDCard_data.channelData[channel].queue, data);
    IO_SDCARD_LOCK_REL();
    return ok;
}

/* Empty the queue, unless a newer session has been requested: what is in it
 * is then that session's. */
static void IO_SDCard_private_discardServedRecords(IO_SDCard_channel_E channel)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    if (IO_SDCard_private_servingNewest(channel))
    {
        lib_staticQueue_empty(&IO_SDCard_data.channelData[channel].queue);
    }
    IO_SDCARD_LOCK_REL();
}

static void IO_SDCard_private_processWrite(IO_SDCard_channel_E channel)
{
    // Write all queued items to file as raw binary structs
    const uint32_t itemSize = IO_SDCard_config.channelConfig[channel].queueBufferItemSize;
    if (itemSize > IO_SDCARD_MAX_ITEM_SIZE)
    {
        /* Cannot stage the item, so it can never be written. Discard what is
         * queued rather than leave it: a queue that never empties holds the
         * channel in ACTIVE, and the file is never closed. */
        DEBUG_ERROR("IO_SDCARD: item of %u bytes exceeds the %u-byte ceiling; discarding it\n",
                    (unsigned int)itemSize, (unsigned int)IO_SDCARD_MAX_ITEM_SIZE);
        IO_SDCard_private_discardServedRecords(channel);
        return;
    }
    uint8_t itemBuffer[IO_SDCARD_MAX_ITEM_SIZE];
    while (IO_SDCard_private_popServed(channel, itemBuffer))
    {
        fwrite(itemBuffer, itemSize, 1, IO_SDCard_data.channelData[channel].file);
    }
    fflush(IO_SDCard_data.channelData[channel].file);
}

static void IO_SDCard_private_processRead(IO_SDCard_channel_E channel)
{
    // Fill queue from file as raw binary structs
    if (IO_SDCard_data.channelData[channel].eof)
    {
        return;
    }

    const uint32_t itemSize = IO_SDCard_config.channelConfig[channel].queueBufferItemSize;
    if (itemSize > IO_SDCARD_MAX_ITEM_SIZE)
    {
        DEBUG_ERROR("IO_SDCARD: item of %u bytes exceeds the %u-byte ceiling; nothing read\n",
                    (unsigned int)itemSize, (unsigned int)IO_SDCARD_MAX_ITEM_SIZE);
        IO_SDCard_data.channelData[channel].eof = true;
        return;
    }
    uint8_t itemBuffer[IO_SDCARD_MAX_ITEM_SIZE];
    /* This cog is a read session's only producer, so a queue with room still
     * has it when the push comes. */
    while (lib_staticQueue_isfull(&IO_SDCard_data.channelData[channel].queue) == false)
    {
        size_t bytesRead = fread(itemBuffer, itemSize,
                                 1, IO_SDCard_data.channelData[channel].file);
        if (bytesRead == 0)
        {
            // EOF or error
            IO_SDCard_data.channelData[channel].eof = true;
            DEBUG_INFO("%s", "IO_SDCARD: reached EOF on read channel\n");
            break;
        }
        if (IO_SDCard_private_pushServed(channel, itemBuffer) == false)
        {
            break; /* replaced by a newer session */
        }
    }
}

/* `fopen(path, "wb")` creates the file but never the directories above it, and
 * every channel path template nests one level under the mount point
 * (`<mount>/gcode/%s.bin`, `<mount>/test/%s.bin` — see IO_SDCard_config.c). On a
 * card that has never held a test — a freshly formatted SD, or the emulator's
 * SD root in a clean checkout — the open therefore fails with ENOENT, the
 * G-code is silently never stored, and the test that was uploaded runs zero
 * moves. Provision the path instead: walk it and mkdir each component, so the
 * first write to a virgin card is the one that creates its layout.
 *
 * EEXIST is the overwhelmingly common outcome and is not an error, so the
 * result is deliberately discarded — a genuine failure (a full or read-only
 * card) is reported by the fopen that follows, with the errno that describes
 * what actually went wrong.
 *
 * This runs from IO_SDCard_run, i.e. on the LOGGER cog, which is the cog that
 * mounts and owns the SD bus — the P2 binds smartpin ownership to the cog that
 * set the pins up, so a mkdir from anywhere else would corrupt the transfer.
 * On FlexC/FatFs mkdir has been seen to fail while reporting a misleading errno;
 * discarding the result means a card where it cannot work behaves exactly as it
 * did before (subdirectories must pre-exist), while the native/emulator path —
 * where it does work — no longer needs a hand-provisioned SD root. */
static void IO_SDCard_private_ensureDirectories(const char *filePath)
{
    char dirPath[IO_SDCARD_MAX_PATH_SIZE];
    const size_t length = strlen(filePath);
    if (length < sizeof(dirPath))
    {
        (void)memcpy(dirPath, filePath, length + 1U);
        /* From 1, not 0: a leading '/' is the filesystem root, which always
         * exists and whose prefix here would be the empty string. */
        for (size_t i = 1U; i < length; i++)
        {
            if (dirPath[i] == '/')
            {
                dirPath[i] = '\0';
                (void)mkdir(dirPath, 0777);
                dirPath[i] = '/';
            }
        }
    }
}

/* READ opens the file as it is and WRITE starts it empty. REWRITE writes over
 * it from its start without emptying it first, so until the new records are
 * on the card it keeps its previous contents; one not there yet is created,
 * as WRITE would. */
static FILE *IO_SDCard_private_openFile(const IO_SDCard_session_S *session)
{
    FILE *file = NULL;
    if (session->mode == IO_SDCARD_MODE_READ)
    {
        file = fopen(session->fileName, "rb");
    }
    else
    {
        if (session->mode == IO_SDCARD_MODE_REWRITE)
        {
            file = fopen(session->fileName, "r+b");
        }
        if (file == NULL)
        {
            IO_SDCard_private_ensureDirectories(session->fileName);
            file = fopen(session->fileName, "wb");
        }
    }
    return file;
}

static void IO_SDCard_private_entryAction(IO_SDCard_channel_E channel)
{
    IO_SDCard_channelData_S *const data = &IO_SDCard_data.channelData[channel];
    switch (data->state)
    {
    case IO_SDCARD_STATE_INIT:
        DEBUG_INFO("%s", "IO_SDCARD: Initializing\n");
        break;
    case IO_SDCARD_STATE_OPEN:
    {
        /* Take up the newest session. */
        IO_SDCARD_LOCK_REQ_BLOCK();
        (void)memcpy(&data->served, &data->requested, sizeof(data->served));
        data->servedSession = data->requestedSession;
        IO_SDCARD_LOCK_REL();

        DEBUG_INFO("IO_SDCARD: Opening file %s (mode %d)\n", data->served.fileName, (int)data->served.mode);
        data->file = IO_SDCard_private_openFile(&data->served);
        data->eof = false;
        break;
    }
    case IO_SDCARD_STATE_ACTIVE:
        break;
    case IO_SDCARD_STATE_CLOSE:
        DEBUG_INFO("IO_SDCARD: Closing file %s\n", data->served.fileName);
        if (IO_SDCard_private_isWriteMode(data->served.mode))
        {
            // Flush any remaining queued data before closing
            IO_SDCard_private_processWrite(channel);
        }
        fclose(data->file);
        data->file = NULL;
        data->eof = false;
        IO_SDCARD_LOCK_REQ_BLOCK();
        if (IO_SDCard_private_servingNewest(channel))
        {
            /* The session is over: its close is done, and nothing of it is left
             * to hand out. */
            data->closeRequested = false;
            lib_staticQueue_empty(&data->queue);
        }
        IO_SDCARD_LOCK_REL();
        break;
    default:
        break;
    }
}

static void IO_SDCard_private_exitAction(IO_SDCard_channel_E channel)
{
    IO_SDCard_channelData_S *const data = &IO_SDCard_data.channelData[channel];
    if ((data->state == IO_SDCARD_STATE_OPEN) && (data->file == NULL))
    {
        /* The session never had a file, so it is over: what was given to it
         * is discarded and nothing more is taken. */
        IO_SDCARD_LOCK_REQ_BLOCK();
        if (IO_SDCard_private_servingNewest(channel))
        {
            data->lastOpenFailed = true;
            data->acceptingRecords = false;
            data->closeRequested = false;
            lib_staticQueue_empty(&data->queue);
        }
        IO_SDCARD_LOCK_REL();
    }
}

static void IO_SDCard_private_processActive(IO_SDCard_channel_E channel, const IO_SDCard_snapshot_S *snapshot)
{
    if (IO_SDCard_data.channelData[channel].state != IO_SDCARD_STATE_ACTIVE)
    {
        return;
    }

    if (IO_SDCard_private_isWriteMode(IO_SDCard_data.channelData[channel].served.mode))
    {
        if (snapshot->queueEmpty == false)
        {
            IO_SDCard_private_processWrite(channel);
        }
    }
    else
    {
        IO_SDCard_private_processRead(channel);
    }
}

/* An erase is under way. Call with the module lock held. */
static bool IO_SDCard_private_erasing(void)
{
    return IO_SDCard_data.erase.state == IO_SDCARD_ERASE_ERASING;
}

/* Every channel's file is closed and no open is waiting: nothing on the card
 * is open, so files can be removed from under no one. */
static bool IO_SDCard_private_allClosed(void)
{
    bool closed = true;
    for (IO_SDCard_channel_E channel = (IO_SDCard_channel_E)0U; channel < IO_SDCARD_CHANNEL_COUNT; channel++)
    {
        closed = closed && IO_SDCard_isClosed(channel);
    }
    return closed;
}

/* End the erase. A FAILED erase names `path`, the file or folder it stopped at. */
static void IO_SDCard_private_eraseEnd(IO_SDCard_eraseState_E state, const char *path)
{
    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    if (eraser->dir != NULL)
    {
        (void)closedir(eraser->dir);
        eraser->dir = NULL;
    }
    eraser->active = false;
    IO_SDCARD_LOCK_REQ_BLOCK();
    IO_SDCard_data.erase.state = state;
    (void)snprintf(IO_SDCard_data.erase.failedPath, sizeof(IO_SDCard_data.erase.failedPath), "%s", path);
    IO_SDCARD_LOCK_REL();
    if (state == IO_SDCARD_ERASE_FAILED)
    {
        DEBUG_ERROR("IO_SDCARD: erase stopped at %s (errno %d)\n", path, errno);
    }
    else
    {
        DEBUG_INFO("%s", "IO_SDCARD: erase done\n");
    }
}

/* The channel's folder: its name format up to the last '/'. False when the
 * format names no folder or it does not fit. */
static bool IO_SDCard_private_channelFolder(IO_SDCard_channel_E channel, char *folder, size_t size)
{
    const char *const format = IO_SDCard_config.channelConfig[channel].nameFormat;
    const char *const lastSlash = strrchr(format, '/');
    bool found = false;
    if (lastSlash != NULL)
    {
        const size_t length = (size_t)(lastSlash - format);
        if ((length > 0U) && (length < size))
        {
            (void)memcpy(folder, format, length);
            folder[length] = '\0';
            found = true;
        }
    }
    return found;
}

/* The folder being emptied has been read to the end, so it is empty. One
 * inside the channel's folder is removed, and the walk goes back up to its
 * parent. The channel's own folder is removed and made again: FatFs marks a
 * removed file's entry free but keeps the folder as long as it was, and every
 * lookup of a name the folder does not hold (each new run's file) reads it to
 * its end, so only a new folder is as quick as an empty one. */
static void IO_SDCard_private_eraseFolderDone(void)
{
    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    const size_t length = strlen(eraser->folder);
    if (rmdir(eraser->folder) != 0)
    {
        IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, eraser->folder);
    }
    else if (length > eraser->rootLength)
    {
        char *const lastSlash = strrchr(eraser->folder, '/');
        *lastSlash = '\0';
    }
    else if (mkdir(eraser->folder, 0777) != 0)
    {
        IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, eraser->folder);
    }
    else
    {
        eraser->folder[0] = '\0';
        eraser->channel++;
    }
}

/* One entry of the folder being emptied: a file is removed and counted, a
 * folder is walked into (it is emptied, then removed, before its parent is
 * read further). */
static void IO_SDCard_private_eraseEntry(const struct dirent *entry)
{
    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    const bool self = (strcmp(entry->d_name, ".") == 0) || (strcmp(entry->d_name, "..") == 0);
    if (self == false)
    {
        const int length = snprintf(eraser->entryPath, sizeof(eraser->entryPath), "%s/%s", eraser->folder, entry->d_name);
        if ((length < 0) || ((size_t)length >= sizeof(eraser->entryPath)))
        {
            IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, eraser->folder);
        }
        else if (entry->d_type == DT_DIR)
        {
            /* Read from its start again once it is empty and removed. */
            (void)closedir(eraser->dir);
            eraser->dir = NULL;
            (void)memcpy(eraser->folder, eraser->entryPath, (size_t)length + 1U);
        }
        else if (remove(eraser->entryPath) != 0)
        {
            IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, eraser->entryPath);
        }
        else
        {
            IO_SDCARD_LOCK_REQ_BLOCK();
            IO_SDCard_data.erase.filesRemoved++;
            IO_SDCARD_LOCK_REL();
        }
    }
}

/* Open the folder being emptied. A channel folder the card does not have yet
 * holds no runs: it is made, as the channel's first file would make it. */
static void IO_SDCard_private_eraseOpenFolder(void)
{
    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    eraser->dir = opendir(eraser->folder);
    if (eraser->dir == NULL)
    {
        if ((strlen(eraser->folder) == eraser->rootLength) && (mkdir(eraser->folder, 0777) == 0))
        {
            eraser->folder[0] = '\0';
            eraser->channel++;
        }
        else
        {
            IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, eraser->folder);
        }
    }
}

/* One card operation of the erase, so the LOGGER cog keeps its pace and the
 * other cogs' requests are answered between steps. */
static void IO_SDCard_private_eraseStep(void)
{
    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    if (eraser->dir != NULL)
    {
        const struct dirent *const entry = readdir(eraser->dir);
        if (entry == NULL)
        {
            (void)closedir(eraser->dir);
            eraser->dir = NULL;
            IO_SDCard_private_eraseFolderDone();
        }
        else
        {
            IO_SDCard_private_eraseEntry(entry);
        }
    }
    else if (eraser->folder[0] != '\0')
    {
        IO_SDCard_private_eraseOpenFolder();
    }
    else if (eraser->channel >= IO_SDCARD_CHANNEL_COUNT)
    {
        IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_DONE, "");
    }
    else if (IO_SDCard_config.channelConfig[eraser->channel].content != IO_SDCARD_CONTENT_RUN)
    {
        eraser->channel++;
    }
    else if (IO_SDCard_private_channelFolder(eraser->channel, eraser->folder, sizeof(eraser->folder)))
    {
        eraser->rootLength = strlen(eraser->folder);
    }
    else
    {
        IO_SDCard_private_eraseEnd(IO_SDCARD_ERASE_FAILED, IO_SDCard_config.channelConfig[eraser->channel].nameFormat);
    }
}

/* LOGGER cog: an erase starts once every file is closed, then takes one step
 * per cycle. */
static void IO_SDCard_private_processErase(void)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    const bool erasing = IO_SDCard_private_erasing();
    IO_SDCARD_LOCK_REL();

    IO_SDCard_eraser_S *const eraser = &IO_SDCard_data.eraser;
    if (erasing && (eraser->active == false) && IO_SDCard_private_allClosed())
    {
        eraser->active = true;
        eraser->channel = (IO_SDCard_channel_E)0U;
        eraser->dir = NULL;
        eraser->folder[0] = '\0';
        eraser->rootLength = 0U;
        DEBUG_INFO("%s", "IO_SDCARD: erasing the runs\n");
    }
    if (eraser->active)
    {
        IO_SDCard_private_eraseStep();
    }
}

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
void IO_SDCard_init(int lock)
{
    /* IMPORTANT: dev_cogManager calls cogFunctionInit on the MAIN cog (before it
     * launches the worker cog), so this runs on the MAIN cog — NOT the LOGGER cog.
     * Do NOT mount or touch the SD hardware here: the P2 ORs pin DIR + smartpin
     * ownership per cog, so the cog that sets up the SD SPI smartpins must be the
     * same one that drives them. The mount is deferred to IO_SDCard_run (LOGGER). */
    IO_SDCard_data.lock = lock;
    for (IO_SDCard_channel_E channel = (IO_SDCard_channel_E)0U; channel < IO_SDCARD_CHANNEL_COUNT; channel++)
    {
        IO_SDCard_channelData_S *const data = &IO_SDCard_data.channelData[channel];
        (void)memset(data, 0, sizeof(*data));
        data->state = IO_SDCARD_STATE_INIT;
        data->file = NULL;
        lib_staticQueue_init(&data->queue,
                             IO_SDCard_config.channelConfig[channel].queueBuffer,
                             IO_SDCard_config.channelConfig[channel].queueBufferSize,
                             IO_SDCard_config.channelConfig[channel].queueBufferItemSize);
    }
    (void)memset(&IO_SDCard_data.erase, 0, sizeof(IO_SDCard_data.erase));
    IO_SDCard_data.erase.state = IO_SDCARD_ERASE_IDLE;
    (void)memset(&IO_SDCard_data.eraser, 0, sizeof(IO_SDCard_data.eraser));
    IO_SDCard_data.eraser.dir = NULL;
}

void IO_SDCard_run(void)
{
#ifdef __FLEXC__
    /* Mount on the FIRST run — i.e. on the LOGGER cog itself, NOT in IO_SDCard_init
     * (which dev_cogManager runs on the MAIN cog). The cog that sets up the SD SPI
     * smartpins must also drive them, or the P2 per-cog pin/smartpin ownership
     * corrupts every transfer (writes fail errno 12 even though the MAIN-cog boot
     * read + an init-time write looked fine). */
    static bool sdMounted = false;
    if (!sdMounted)
    {
        sdMounted = true;
        const int mountResult = mount(SD_CARD_MOUNT_PATH, _vfs_open_sdcard());
        DEBUG_INFO("IO_SDCARD: LOGGER-cog mount result=%d\n", mountResult);
        (void)mountResult;
    }
#endif
    for (IO_SDCard_channel_E channel = (IO_SDCard_channel_E)0U; channel < IO_SDCARD_CHANNEL_COUNT; channel++)
    {
        IO_SDCard_private_processDirectRead(channel);
        IO_SDCard_snapshot_S snapshot;
        IO_SDCard_private_takeSnapshot(channel, &snapshot);

        // Process active channel data (read/write)
        IO_SDCard_private_processActive(channel, &snapshot);

        // State machine transitions
        const IO_SDCard_state_E desiredState = IO_SDCard_getDesiredState(channel, &snapshot);
        if (IO_SDCard_data.channelData[channel].state != desiredState)
        {
            IO_SDCard_private_exitAction(channel);
            IO_SDCARD_LOCK_REQ_BLOCK();
            IO_SDCard_data.channelData[channel].state = desiredState;
            IO_SDCARD_LOCK_REL();
            IO_SDCard_private_entryAction(channel);
        }
    }
    IO_SDCard_private_processErase();
}

bool IO_SDCard_open(IO_SDCard_channel_E channel, const char *fileName, IO_SDCard_mode_E mode)
{
    bool success = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        IO_SDCard_channelData_S *const data = &IO_SDCard_data.channelData[channel];
        IO_SDCARD_LOCK_REQ_BLOCK();
        /* Refused while the card is being erased: the file could be one the
         * erase removes. */
        if (IO_SDCard_private_erasing() == false)
        {
            data->requestedSession++;
            data->requested.mode = mode;
            (void)snprintf(data->requested.fileName, sizeof(data->requested.fileName),
                           IO_SDCard_config.channelConfig[channel].nameFormat, fileName);
            data->closeRequested = false;
            data->lastOpenFailed = false;
            data->acceptingRecords = IO_SDCard_private_isWriteMode(mode);
            /* Whatever the session this one replaces had not yet written is
             * dropped with it: from here on, the queue is this session's. */
            lib_staticQueue_empty(&data->queue);
            DEBUG_INFO("IO_SDCARD: Opening channel %d with file %s (mode %d)\n", channel,
                       data->requested.fileName, mode);
            success = true;
        }
        IO_SDCARD_LOCK_REL();
    }
    return success;
}

bool IO_SDCard_close(IO_SDCard_channel_E channel)
{
    bool success = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        /* Applies to the newest session, whether the LOGGER cog has taken it up
         * yet or not: open+push+close issued back to back (the profile save)
         * writes the record and then closes the file. On an idle channel it
         * has nothing to end, and the next open starts without it. */
        IO_SDCARD_LOCK_REQ_BLOCK();
        IO_SDCard_data.channelData[channel].closeRequested = true;
        IO_SDCard_data.channelData[channel].acceptingRecords = false;
        IO_SDCARD_LOCK_REL();
        success = true;
    }
    return success;
}

bool IO_SDCard_isClosed(IO_SDCard_channel_E channel)
{
    bool closed = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        /* Closed means no session is open or waiting to be: an open the LOGGER
         * cog has not taken up yet is a session that has not started. */
        IO_SDCARD_LOCK_REQ_BLOCK();
        closed = (IO_SDCard_data.channelData[channel].state == IO_SDCARD_STATE_INIT) &&
                 IO_SDCard_private_servingNewest(channel);
        IO_SDCARD_LOCK_REL();
    }
    return closed;
}

bool IO_SDCard_isOpen(IO_SDCard_channel_E channel)
{
    bool open = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        IO_SDCARD_LOCK_REQ_BLOCK();
        open = (IO_SDCard_data.channelData[channel].state == IO_SDCARD_STATE_ACTIVE) &&
               IO_SDCard_private_servingNewest(channel);
        IO_SDCARD_LOCK_REL();
    }
    return open;
}

bool IO_SDCard_lastOpenFailed(IO_SDCard_channel_E channel)
{
    bool failed = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        IO_SDCARD_LOCK_REQ_BLOCK();
        failed = IO_SDCard_data.channelData[channel].lastOpenFailed;
        IO_SDCARD_LOCK_REL();
    }
    return failed;
}

bool IO_SDCard_push(IO_SDCard_channel_E channel, void *data, uint32_t size)
{
    bool success = false;
    if ((channel < IO_SDCARD_CHANNEL_COUNT) && (size == IO_SDCard_config.channelConfig[channel].queueBufferItemSize))
    {
        IO_SDCARD_LOCK_REQ_BLOCK();
        success = IO_SDCard_data.channelData[channel].acceptingRecords &&
                  lib_staticQueue_push(&IO_SDCard_data.channelData[channel].queue, data);
        IO_SDCARD_LOCK_REL();
    }
    return success;
}

uint32_t IO_SDCard_popMultiple(IO_SDCard_channel_E channel, void *buffer, uint32_t maxCount)
{
    uint32_t count = 0U;
    if ((channel < IO_SDCARD_CHANNEL_COUNT) && (buffer != NULL) && (maxCount > 0U))
    {
        const uint32_t itemSize = IO_SDCard_config.channelConfig[channel].queueBufferItemSize;
        uint8_t *dst = (uint8_t *)buffer;
        // One lock for the whole batch: memory-to-memory, bounded by maxCount.
        IO_SDCARD_LOCK_REQ_BLOCK();
        if (IO_SDCard_private_readable(channel))
        {
            while (count < maxCount)
            {
                if (!lib_staticQueue_pop(&IO_SDCard_data.channelData[channel].queue, &dst[count * itemSize]))
                {
                    break;
                }
                count++;
            }
        }
        IO_SDCARD_LOCK_REL();
    }
    return count;
}

#define IO_SDCARD_DIRECT_READ_TIMEOUT_US 2000000U /* caller's max wait for the LOGGER cog */

/* The actual SD random-access read. MUST run on the LOGGER cog (it drives the SD
 * smartpins): called from IO_SDCard_private_processDirectRead on FlexC, or directly on
 * native/SIL where stdio is thread-safe. */
static uint32_t IO_SDCard_private_doDirectRead(IO_SDCard_channel_E channel, const char *fileName,
                                               void *buffer, uint32_t itemIndex, uint32_t itemCount,
                                               IO_SDCard_readDirectStatus_E *outStatus)
{
    uint32_t itemsRead = 0U;
    const uint32_t itemSize = IO_SDCard_config.channelConfig[channel].queueBufferItemSize;

    char filePath[255];
    snprintf(filePath, sizeof(filePath), IO_SDCard_config.channelConfig[channel].nameFormat, fileName);

    FILE *file = fopen(filePath, "rb");
    if (file != NULL)
    {
        const long seekOffset = (long)(itemIndex * itemSize);
        if (fseek(file, seekOffset, SEEK_SET) == 0)
        {
            itemsRead = (uint32_t)fread(buffer, itemSize, itemCount, file);
            if (outStatus != NULL)
            {
                *outStatus = IO_SDCARD_READDIRECT_STATUS_OK;
            }
        }
        else if (outStatus != NULL)
        {
            *outStatus = IO_SDCARD_READDIRECT_STATUS_SEEK_ERROR;
        }
        fclose(file);
    }
    else
    {
        DEBUG_ERROR("IO_SDCard_readDirect: failed to open %s (errno %d)\n", filePath, errno);
        if (outStatus != NULL)
        {
            *outStatus = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
        }
    }

    return itemsRead;
}

/* LOGGER cog: service a pending random-access read (set by a caller on another cog via
 * IO_SDCard_readDirectEx). One request in flight per channel — the caller blocks until
 * `pending` clears, so the request fields are stable while we read them here. */
static void IO_SDCard_private_processDirectRead(IO_SDCard_channel_E channel)
{
    IO_SDCard_directRead_S *const dr = &IO_SDCard_data.channelData[channel].directRead;
    if (!dr->pending)
    {
        return;
    }
    IO_SDCard_readDirectStatus_E status = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
    const uint32_t itemsRead = IO_SDCard_private_doDirectRead(channel, dr->fileName, dr->buffer,
                                                             dr->itemIndex, dr->itemCount, &status);
    dr->itemsRead = itemsRead;
    dr->status = status;
    dr->pending = false; /* result fields written above; clear last to release the caller */
}

uint32_t IO_SDCard_readDirectEx(IO_SDCard_channel_E channel, const char *fileName,
                                void *buffer, uint32_t itemIndex, uint32_t itemCount,
                                IO_SDCard_readDirectStatus_E *outStatus)
{
    if (outStatus != NULL)
    {
        *outStatus = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
    }

    if ((channel >= IO_SDCARD_CHANNEL_COUNT) || (buffer == NULL) || (itemCount == 0U) || (fileName == NULL))
    {
        return 0U;
    }

    IO_SDCard_state_E channelState;
    IO_SDCard_mode_E channelMode;
    bool erasing;
    IO_SDCARD_LOCK_REQ_BLOCK();
    channelState = IO_SDCard_data.channelData[channel].state;
    channelMode = IO_SDCard_data.channelData[channel].served.mode;
    erasing = IO_SDCard_private_erasing();
    IO_SDCARD_LOCK_REL();

    if (erasing || ((channelState != IO_SDCARD_STATE_INIT) && IO_SDCard_private_isWriteMode(channelMode)))
    {
        if (outStatus != NULL)
        {
            *outStatus = IO_SDCARD_READDIRECT_STATUS_BUSY;
        }
        return 0U;
    }

#ifdef __FLEXC__
    /* On the P2 the SD smartpins belong to the LOGGER cog, so we cannot fopen/fread the
     * SD from this (caller's) cog. Hand the read to the LOGGER cog and block until it
     * finishes (file_download is a one-shot, so a short stall on the caller is fine). */
    IO_SDCard_directRead_S *const dr = &IO_SDCard_data.channelData[channel].directRead;
    strncpy(dr->fileName, fileName, sizeof(dr->fileName) - 1U);
    dr->fileName[sizeof(dr->fileName) - 1U] = '\0';
    dr->buffer = buffer;
    dr->itemIndex = itemIndex;
    dr->itemCount = itemCount;
    dr->itemsRead = 0U;
    dr->status = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
    dr->pending = true; /* request fields set above; arm last */

    const uint32_t startUs = (uint32_t)HAL_time_getUs();
    while (dr->pending)
    {
        if (((uint32_t)HAL_time_getUs() - startUs) > IO_SDCARD_DIRECT_READ_TIMEOUT_US)
        {
            dr->pending = false;
            if (outStatus != NULL)
            {
                *outStatus = IO_SDCARD_READDIRECT_STATUS_FILE_ERROR;
            }
            return 0U;
        }
        HAL_time_waitUs(50U);
    }

    if (outStatus != NULL)
    {
        *outStatus = dr->status;
    }
    return dr->itemsRead;
#else
    /* Native/SIL: stdio is thread-safe, read directly on the caller's thread. */
    return IO_SDCard_private_doDirectRead(channel, fileName, buffer, itemIndex, itemCount, outStatus);
#endif
}

uint32_t IO_SDCard_readDirect(IO_SDCard_channel_E channel, const char *fileName,
                              void *buffer, uint32_t itemIndex, uint32_t itemCount)
{
    return IO_SDCard_readDirectEx(channel, fileName, buffer, itemIndex, itemCount, NULL);
}

bool IO_SDCard_isReadDone(IO_SDCard_channel_E channel)
{
    bool done = false;
    if (channel < IO_SDCARD_CHANNEL_COUNT)
    {
        /* Done means the session being read is still the newest, its file is
         * read to the end, and every record of it has been taken. */
        IO_SDCARD_LOCK_REQ_BLOCK();
        done = (IO_SDCard_data.channelData[channel].state == IO_SDCARD_STATE_ACTIVE) &&
               IO_SDCard_private_servingNewest(channel) &&
               IO_SDCard_data.channelData[channel].eof &&
               lib_staticQueue_isempty(&IO_SDCard_data.channelData[channel].queue);
        IO_SDCARD_LOCK_REL();
    }
    return done;
}

bool IO_SDCard_erase(void)
{
    bool started = false;
    IO_SDCARD_LOCK_REQ_BLOCK();
    if (IO_SDCard_private_erasing() == false)
    {
        IO_SDCard_data.erase.state = IO_SDCARD_ERASE_ERASING;
        IO_SDCard_data.erase.filesRemoved = 0U;
        IO_SDCard_data.erase.failedPath[0] = '\0';
        /* Every session ends, as IO_SDCard_close ends it: a write session
         * writes what it holds, then its file closes. */
        for (IO_SDCard_channel_E channel = (IO_SDCard_channel_E)0U; channel < IO_SDCARD_CHANNEL_COUNT; channel++)
        {
            IO_SDCard_data.channelData[channel].closeRequested = true;
            IO_SDCard_data.channelData[channel].acceptingRecords = false;
        }
        started = true;
    }
    IO_SDCARD_LOCK_REL();
    return started;
}

bool IO_SDCard_isErasing(void)
{
    IO_SDCARD_LOCK_REQ_BLOCK();
    const bool erasing = IO_SDCard_private_erasing();
    IO_SDCARD_LOCK_REL();
    return erasing;
}

void IO_SDCard_getEraseStatus(IO_SDCard_eraseStatus_S *status)
{
    if (status != NULL)
    {
        IO_SDCARD_LOCK_REQ_BLOCK();
        (void)memcpy(status, &IO_SDCard_data.erase, sizeof(*status));
        IO_SDCARD_LOCK_REL();
    }
}

/**********************************************************************
 * End of File
 **********************************************************************/
