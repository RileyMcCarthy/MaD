//
// Created by Riley McCarthy on 11/07/26.
// @brief Serial channel wiring/config table — data only, compiled for every
//        target so the SIL emulator reads the same pin/baud truth the hardware
//        runs (firmware<->emulator contract; see docs/dev/sil-board-simulation-design.md).
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include "HAL_serial.h"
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
HAL_CONFIG_USED const HAL_serial_channelConfig_S HAL_serial_channelConfig[HAL_SERIAL_CHANNEL_COUNT] = {
    {HW_PIN_FORCE_GAUGE_RX, HW_PIN_FORCE_GAUGE_TX, 115200, HAL_SERIAL_TYPE_HARDWARE, false}, // FORCE_GAUGE
    // The protocol, on the control port (P53/P55, J4 through IC2): no reset
    // line, so opening it never reboots the chip. P62/P63 (J1, the
    // programming port) carry the debug log.
    {HW_PIN_MAIN_RX, HW_PIN_MAIN_TX, 2000000, HAL_SERIAL_TYPE_HARDWARE, false}, // MAIN
};
/**********************************************************************
 * End of File
 **********************************************************************/
