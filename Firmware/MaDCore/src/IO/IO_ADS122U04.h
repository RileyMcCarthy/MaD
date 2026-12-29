#ifndef IO_ADS122U04_H
#define IO_ADS122U04_H
//
// Created by Riley McCarthy on 25/04/24.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include <stdint.h>
#include <stdbool.h>
/**********************************************************************
 * Constants
 **********************************************************************/

/*********************************************************************
 * Macros
 **********************************************************************/

/**********************************************************************
 * Typedefs
 **********************************************************************/
typedef enum
{
    IO_ADS122U04_CHANNEL_FORCE_GAUGE,
    IO_ADS122U04_CHANNEL_COUNT,
} IO_ADS122U04_channel_E;

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/

bool IO_ADS122U04_start(IO_ADS122U04_channel_E channel);
void IO_ADS122U04_stop(IO_ADS122U04_channel_E channel);
/* Receives one conversion and returns the input-referred bridge signal in nV/V
 * (normalized to the excitation rail). The channel is configured ratiometric
 * (VREF = AVDD = bridge excitation), so gain, resolution, and reference are
 * fully abstracted from callers — swapping the ADC or its gain changes nothing
 * upstream. */
/* Reads one conversion. False when the reply did not arrive whole within the
 * timeout; *signal_nVV is then left as it was. */
bool IO_ADS122U04_receiveConversion(IO_ADS122U04_channel_E channel, int32_t *signal_nVV, uint32_t timeout_ms);

/**********************************************************************
 * End of File
 **********************************************************************/
#endif /* IO_ADS122U04_H */
