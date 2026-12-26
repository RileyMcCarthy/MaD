#ifndef IO_SDCARD_H
#define IO_SDCARD_H
//
// Created by Riley McCarthy on 25/04/24.
// @brief Generic SD card binary struct channel system.
// @details Each channel reads or writes raw packed C structs to/from files.
//          No CSV, no text encoding — just binary fwrite/fread of structs.
//          Channels support WRITE mode (push structs → queue → fwrite to file)
//          or READ mode (fread from file → queue → pop structs).
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>

#include "IO_SDCard_config.h"
#include "lib_staticQueue.h"
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/

/**
 * @brief Declare a channel's static buffer and path format.
 *        Used in IO_SDCard_config.c to define per-channel storage.
 */
#define IO_SDCARD_CHANNEL_DATA_DEFINE(channel, type, bufferSize, nameformat) \
    static type IO_SDCard_##channel##_dataBuffer[bufferSize];                \
    static const char IO_SDCard_##channel##_nameFormat[] = nameformat

#define IO_SDCARD_CHANNEL_CREATE(channel, content)                                                \
    {                                                                                             \
        IO_SDCard_##channel##_dataBuffer,                                                         \
        sizeof(IO_SDCard_##channel##_dataBuffer) / sizeof(IO_SDCard_##channel##_dataBuffer[0]),    \
        sizeof(IO_SDCard_##channel##_dataBuffer[0]),                                              \
        IO_SDCard_##channel##_nameFormat,                                                         \
        content,                                                                                  \
    }

/* Longest path in an erase report (IO_SDCard_eraseStatus_S.failedPath),
 * including the terminator. A longer path is cut short. */
#define IO_SDCARD_ERASE_PATH_SIZE (64U)

/**********************************************************************
 * Typedefs
 **********************************************************************/

typedef enum
{
    IO_SDCARD_MODE_WRITE,  // Push structs → queue → fwrite to file
    IO_SDCARD_MODE_READ,   // fread from file → queue → pop structs
    /* Push structs → queue → fwrite over the file from its start. The file is
     * not emptied first, so until the new structs are on the card it keeps its
     * previous contents in full; a file not there yet is created. For a record
     * that must survive a reset in the middle of being saved. */
    IO_SDCARD_MODE_REWRITE,
} IO_SDCard_mode_E;

typedef enum
{
    IO_SDCARD_STATE_INIT,     // No file opened
    IO_SDCARD_STATE_OPEN,     // Opening file
    IO_SDCARD_STATE_ACTIVE,   // File open, processing data (read or write)
    IO_SDCARD_STATE_CLOSE,    // Closing file
} IO_SDCard_state_E;

/* What a channel's files are. RUN files are a test run's own (its recording,
 * its program) and IO_SDCard_erase removes them, with every file and folder in
 * the channel's folder (the folder its name format puts files in). MACHINE
 * files are the machine's own and are never erased. */
typedef enum
{
    IO_SDCARD_CONTENT_RUN,
    IO_SDCARD_CONTENT_MACHINE,
} IO_SDCard_content_E;

typedef struct
{
    void *const queueBuffer;
    const uint32_t queueBufferSize;
    const uint32_t queueBufferItemSize;
    const char *nameFormat;
    const IO_SDCard_content_E content;
} IO_SDCard_channelConfig_S;

typedef struct
{
    IO_SDCard_channelConfig_S channelConfig[IO_SDCARD_CHANNEL_COUNT];
} IO_SDCard_config_S;

typedef enum
{
    IO_SDCARD_READDIRECT_STATUS_OK = 0,
    IO_SDCARD_READDIRECT_STATUS_BUSY,
    IO_SDCARD_READDIRECT_STATUS_FILE_ERROR,
    IO_SDCARD_READDIRECT_STATUS_SEEK_ERROR,
} IO_SDCard_readDirectStatus_E;

typedef enum
{
    IO_SDCARD_ERASE_IDLE,    // No erase since start-up
    IO_SDCARD_ERASE_ERASING, // Requested: closing the channels' files, then removing run files
    IO_SDCARD_ERASE_DONE,    // Every run file removed
    IO_SDCARD_ERASE_FAILED,  // Stopped at a file or folder the card would not remove or make
} IO_SDCard_eraseState_E;

typedef struct
{
    IO_SDCard_eraseState_E state;
    uint32_t filesRemoved; /* files removed by the latest erase */
    char failedPath[IO_SDCARD_ERASE_PATH_SIZE]; /* FAILED: the file or folder it stopped at */
} IO_SDCard_eraseStatus_S;
/**********************************************************************
 * Public Function Definitions
 **********************************************************************/
void IO_SDCard_init(int lock);
void IO_SDCard_run(void);

/**
 * @brief Start a new session on a channel: open a file for writing or reading.
 * @details Every open starts a new session. A session the channel still has is
 *          ended by it: its file is closed, and any of its records not yet
 *          written are dropped. Records given after the open belong to the new
 *          session only. The file itself is opened by the LOGGER cog; whether
 *          that worked shows in IO_SDCard_isOpen / IO_SDCard_lastOpenFailed.
 * @param channel The channel to open.
 * @param fileName Base name (inserted into the channel's path format).
 * @param mode WRITE to push structs to file, READ to read structs from file.
 * @return true if the open request was accepted; false while the card is being
 *         erased (IO_SDCard_isErasing).
 */
bool IO_SDCard_open(IO_SDCard_channel_E channel, const char *fileName, IO_SDCard_mode_E mode);

/**
 * @brief End the channel's session. A write session takes no more records and
 *        closes once those it holds are written.
 */
bool IO_SDCard_close(IO_SDCard_channel_E channel);

/**
 * @brief True when the channel has no session: none open, and none waiting to open.
 */
bool IO_SDCard_isClosed(IO_SDCard_channel_E channel);

/**
 * @brief True when the newest session's file is open on the card.
 */
bool IO_SDCard_isOpen(IO_SDCard_channel_E channel);

/**
 * @brief True if the newest session's file could not be opened (fopen returned NULL).
 * @details Such a session is over: its records are dropped and it takes no more.
 *          Cleared by the next IO_SDCard_open.
 */
bool IO_SDCard_lastOpenFailed(IO_SDCard_channel_E channel);

/**
 * @brief Give a record to the channel's write session.
 * @details Refused unless the newest session is a write session that is still
 *          taking records (not closed, its open not failed), or when it is full.
 * @param data Pointer to the struct to push.
 * @param size Must equal the channel's queueBufferItemSize.
 */
bool IO_SDCard_push(IO_SDCard_channel_E channel, void *data, uint32_t size);

/**
 * @brief Take up to maxCount records of the channel's read session into a contiguous buffer.
 * @param buffer Destination buffer (must hold at least maxCount * itemSize bytes).
 * @param maxCount Maximum number of items to pop.
 * @return Number of items actually popped (0 unless the newest session is a read session).
 */
uint32_t IO_SDCard_popMultiple(IO_SDCard_channel_E channel, void *buffer, uint32_t maxCount);

/**
 * @brief Direct synchronous read from a channel's file, bypassing the queue.
 * @details Opens the file, seeks to itemIndex * itemSize, reads up to itemCount items
 *          into the buffer, then closes the file. Does NOT use the queue or state machine.
 *          Caller provides the file name (inserted into the channel's path format).
 * @param channel The channel (used only for item size and path format).
 * @param fileName Base name inserted into the channel's path format.
 * @param buffer Destination buffer (must hold at least itemCount * itemSize bytes).
 * @param itemIndex Zero-based index of the first item to read.
 * @param itemCount Maximum number of items to read.
 * @return Number of items actually read (0 on error or EOF).
 */
uint32_t IO_SDCard_readDirect(IO_SDCard_channel_E channel, const char *fileName,
                              void *buffer, uint32_t itemIndex, uint32_t itemCount);

/**
 * @brief IO_SDCard_readDirect, reporting why nothing was read: BUSY while the
 *        channel's file is open for writing or the card is being erased.
 */
uint32_t IO_SDCard_readDirectEx(IO_SDCard_channel_E channel, const char *fileName,
                                void *buffer, uint32_t itemIndex, uint32_t itemCount,
                                IO_SDCard_readDirectStatus_E *outStatus);

/**
 * @brief True once the channel's read session has read its file to the end and
 *        every record has been taken.
 */
bool IO_SDCard_isReadDone(IO_SDCard_channel_E channel);

/**
 * @brief Erase every test run on the card: each RUN channel's folder is emptied
 *        of its files and the folders inside it, then made again empty.
 * @details The LOGGER cog does the work, one card operation per cycle. Every
 *          channel's session is ended first, as IO_SDCard_close ends it (a write
 *          session writes what it holds, then closes); the erase starts once
 *          every file is closed. From the request until the erase ends, every
 *          open is refused and a direct read reports BUSY. MACHINE channels'
 *          files are never touched. The erase stops at the first file or folder
 *          the card will not remove (or a folder it will not make again), and
 *          reports it; everything not removed by then stays as it was.
 * @return true if the erase was started; false while one is under way.
 */
bool IO_SDCard_erase(void);

/**
 * @brief True from an accepted IO_SDCard_erase until that erase has ended.
 */
bool IO_SDCard_isErasing(void);

/**
 * @brief Where the latest erase stands, and how many files it has removed.
 */
void IO_SDCard_getEraseStatus(IO_SDCard_eraseStatus_S *status);

/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* IO_SDCARD_H */
