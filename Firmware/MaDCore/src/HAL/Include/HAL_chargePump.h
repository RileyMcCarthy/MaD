#ifndef HAL_CHARGE_PUMP_H
#define HAL_CHARGE_PUMP_H
//
// Created by Riley McCarthy on 13/11/26.
// @brief The drive's charge pump: a square wave on one pin that holds the
//        safety contactor closed only while it keeps coming.
//
//        The pin is AC-coupled into the contactor's driver (EdgeBoardV2: C63
//        100 nF into a BAT54S doubler charging C64 100 nF, bled by R29 1 MOhm,
//        on the gate of Q1; the as-built MadEdge: an opto, 6N137, out to J10).
//        A pin held high or low passes nothing, so only a pin that keeps
//        toggling keeps the contactor in.
//
//        The square wave is a smart pin's (P_TRANSITION), so its timing owes
//        nothing to any loop; but each feed buys at most `holdMs` of it. A
//        caller that stops feeding -- a cog that hangs, a loop that stalls --
//        lets it run out, and the pin falls idle on its own.
//
//        Not thread safe: one cog owns the pin. Every call must come from that
//        cog, the init included, because the P2 enables a pin per cog.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdint.h>

#include "HW_pins.h"
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/

/**********************************************************************
 * Typedefs
 **********************************************************************/
typedef struct
{
    const HW_pin_E pin;
    /* Square-wave frequency, Hz. */
    const uint32_t frequencyHz;
    /* How long one feed keeps the pin toggling, ms: how long a caller that
     * stops feeding leaves the contactor pumped. */
    const uint32_t holdMs;
} HAL_chargePump_config_S;

/**********************************************************************
 * External Variables
 **********************************************************************/

/* Wiring/config. Lives in HAL/Config (data-only, compiled for every target)
 * so the SIL emulator can read the same pin truth the hardware runs. */
extern const HAL_chargePump_config_S HAL_chargePump_config;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/

/* Forget any earlier state. Touches no pin: the first feed or stop, on the
 * owning cog, claims it. */
void HAL_chargePump_init(void);
/* Keep the pump going for the next `holdMs`. Called on every tick motion is
 * allowed; it starts a fresh burst once the last one has run out. */
void HAL_chargePump_feed(void);
/* Stop the pump now, with the pin driven low. */
void HAL_chargePump_stop(void);
/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* HAL_CHARGE_PUMP_H */
