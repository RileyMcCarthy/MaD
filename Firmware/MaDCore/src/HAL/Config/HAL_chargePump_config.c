//
// Created by Riley McCarthy on 13/11/26.
// @brief Charge-pump wiring/config — data only, compiled for every target so
//        the SIL emulator reads the same pin truth the hardware runs.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include "HAL_chargePump.h"
/**********************************************************************
 * Constants
 **********************************************************************/
#if defined(__FLEXC__)
#define HAL_CONFIG_USED
#else
#define HAL_CONFIG_USED __attribute__((used))
#endif
/**********************************************************************
 * Public Variable Definitions
 **********************************************************************/
/* 10 kHz. On EdgeBoardV2 each cycle tops C64 up through C63 (both 100 nF)
 * against R29's 1 MOhm bleed: C63 looks like 1/(f*C) = 1 kOhm at 10 kHz,
 * a thousandth of the bleed, so the gate sits within 0.1% of the doubler's
 * full ~2.7 V and charges in a few cycles, while the gate still drops below
 * the AO3400A's threshold about 65 ms (C64*R29 = 100 ms time constant) after
 * the pump stops. Far below the frequencies where the BAT54S's 5 ns recovery
 * or the pin's edges matter, and well inside the as-built board's 6N137 opto
 * (10 Mbit/s). It also suits the smart pin: a 50 us half period is 10,000
 * clocks at 200 MHz, inside its 16-bit base period at any P2 clock.
 *
 * 50 ms a feed: the CONTROL cog feeds every 1 ms tick, so the burst never
 * runs dry in service, and a hung cog leaves the contactor pumped for at most
 * 50 ms, then the ~65 ms gate decay. */
HAL_CONFIG_USED const HAL_chargePump_config_S HAL_chargePump_config = {
    HW_PIN_CHARGE_PUMP, // pin
    10000U,             // frequencyHz
    50U,                // holdMs
};
/**********************************************************************
 * End of File
 **********************************************************************/
