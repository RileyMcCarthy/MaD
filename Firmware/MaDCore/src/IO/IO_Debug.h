#ifndef DEBUG_H
#define DEBUG_H
/**********************************************************************
 * @brief The debug log: DEBUG_INFO / DEBUG_WARNING / DEBUG_ERROR.
 *
 * Built with MAD_DEBUG_LOG (pio env MaD_debug, and the host unit tests),
 * each call prints synchronously with printf on stdout: P62, the debug
 * header J1, at the env's monitor_speed. Every cog prints through one
 * spin lock, _stdio_debug_lock, so a call holds its cog for as long as the
 * line takes to leave the pin.
 *
 * Without it (pio env MaD, the shipped image) every call compiles to
 * nothing: no formatting, no lock, no stdout and nothing on P62, which is
 * then the ROM loader's alone. The arguments are still type-checked
 * against the format in a branch the compiler removes.
 **********************************************************************/
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdio.h>
#if defined(MAD_DEBUG_LOG)
#include "HAL_lock.h"
#include "HAL_time.h"
#endif
/*********************************************************************
 * Macros
 **********************************************************************/
#if defined(MAD_DEBUG_LOG)

#define ANSI_COLOR_RED "\x1b[31m"
#define ANSI_COLOR_GREEN "\x1b[32m"
#define ANSI_COLOR_YELLOW "\x1b[33m"
#define ANSI_COLOR_RESET "\x1b[0m"

extern int _stdio_debug_lock;

#define DEBUG_MESSAGE(color, fmt, ...)                                                                      \
    do                                                                                                      \
    {                                                                                                       \
        while (!HAL_lock_try(_stdio_debug_lock))                                                            \
        {                                                                                                   \
        }                                                                                                   \
        (void)printf(color "%0.3f - %s:%d: " fmt ANSI_COLOR_RESET, HAL_time_getUs() / 1000000.0f, __FILE__, \
                     __LINE__, __VA_ARGS__);                                                                \
        HAL_lock_release(_stdio_debug_lock);                                                                \
    } while (0)

#else

#define DEBUG_MESSAGE(color, fmt, ...)       \
    do                                       \
    {                                        \
        if (0)                               \
        {                                    \
            (void)printf(fmt, __VA_ARGS__);  \
        }                                    \
    } while (0)

#endif

#define DEBUG_WARNING(fmt, ...) DEBUG_MESSAGE(ANSI_COLOR_YELLOW, fmt, __VA_ARGS__)
#define DEBUG_INFO(fmt, ...) DEBUG_MESSAGE(ANSI_COLOR_GREEN, fmt, __VA_ARGS__)
#define DEBUG_ERROR(fmt, ...) DEBUG_MESSAGE(ANSI_COLOR_RED, fmt, __VA_ARGS__)

/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* DEBUG_H */
