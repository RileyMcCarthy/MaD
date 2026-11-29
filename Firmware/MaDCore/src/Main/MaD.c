#include <stdint.h>
#include "HAL_lock.h"
#include "HAL_time.h"
#include "HAL_system.h"
#include "MaD.h"
#include "app_motion.h"
#include "app_notification.h"
#include "IO_Debug.h"
#include "dev_nvram.h"
#include "watchdog.h"
#include "dev_cogManager.h"

#if defined(MAD_DEBUG_LOG)
int _stdio_debug_lock;
#endif

void mad_startupNVRAM(int dev_nvram_lock)
{
  if (dev_nvram_lock == -1)
  {
    DEBUG_ERROR("%s", "WARNING NO LOCKS AVAILABLE!!!, EXITING PROGRAM\n");
    HAL_time_waitMs(1000);
    HAL_system_reboot();
  }

  dev_nvram_init(dev_nvram_lock);
  if (dev_nvram_nosync_runUntilReady() == false)
  {
    DEBUG_ERROR("%s", "WARNING NVRAM INIT FAILED!!!, Using failsafe records\n");
    dev_nvram_forceSave(DEV_NVRAM_CHANNEL_MACHINE_PROFILE);
  }
}

void mad_begin()
{
#if defined(MAD_DEBUG_LOG)
  // The debug log's lock: every cog prints through it (IO_Debug.h).
  _stdio_debug_lock = HAL_lock_create();
  if (_stdio_debug_lock == -1)
  {
    (void)printf("WARNING NO LOCKS AVAILABLE!!!, EXITING PROGRAM\n");
    HAL_time_waitMs(1000);
    HAL_system_reboot();
  }
#endif

  DEBUG_INFO("%s", "Starting MaD\n");

  // Start up nvram before everything else
  int criticalLock = HAL_lock_create();
  if (criticalLock == -1)
  {
    DEBUG_ERROR("%s", "WARNING NO LOCKS AVAILABLE!!!, EXITING PROGRAM\n");
    HAL_time_waitMs(1000);
    HAL_system_reboot();
  }

  mad_startupNVRAM(criticalLock); // start the non-volatile memory system
  // SD was mounted + read on THIS (main) cog; release its DIR on the SD pins so the
  // LOGGER cog (IO_SDCard) can drive them — the P2 ORs pin state across all cogs, so
  // otherwise the LOGGER's SD writes get corrupted (CS stuck high -> EIO).
  dev_nvram_releaseSDPins();
  watchdog_init(criticalLock);
  dev_cogManager_init(criticalLock);

  while (true)
  {
    dev_nvram_run();
    dev_cogManager_run();
    watchdog_run();
    HAL_time_waitMs(100);
  }
}
