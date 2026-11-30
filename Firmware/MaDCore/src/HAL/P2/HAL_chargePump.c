//
// Created by Riley McCarthy on 13/11/26.
//
/**********************************************************************
 * Includes
 **********************************************************************/
#include "HAL_chargePump.h"

#include <propeller2.h>
#include <smartpins.h>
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
    /* Not touched yet on the owning cog. */
    HAL_CHARGE_PUMP_STATE_UNCLAIMED,
    /* Driven low, not toggling. */
    HAL_CHARGE_PUMP_STATE_IDLE,
    /* A burst was started at `burstStart`. */
    HAL_CHARGE_PUMP_STATE_PUMPING,
} HAL_chargePump_state_E;

typedef struct
{
    HAL_chargePump_state_E state;
    uint32_t burstStart;  /* _cnt() when the running burst began */
    uint32_t burstClocks; /* how long a burst lasts, clocks */
} HAL_chargePump_data_S;

/**********************************************************************
 * External Variables
 **********************************************************************/

/**********************************************************************
 * Private Variable Definitions
 **********************************************************************/
static HAL_chargePump_data_S HAL_chargePump_data;

/**********************************************************************
 * Private Function Prototypes
 **********************************************************************/

/**********************************************************************
 * Private Function Definitions
 **********************************************************************/

/**********************************************************************
 * Public Function Definitions
 **********************************************************************/

void HAL_chargePump_init(void)
{
    HAL_chargePump_data.state = HAL_CHARGE_PUMP_STATE_UNCLAIMED;
    HAL_chargePump_data.burstStart = 0U;
    HAL_chargePump_data.burstClocks = 0U;
}

void HAL_chargePump_feed(void)
{
    const int pin = (int)HAL_chargePump_config.pin;
    const uint32_t now = _cnt();
    if ((HAL_chargePump_data.state == HAL_CHARGE_PUMP_STATE_PUMPING) &&
        ((now - HAL_chargePump_data.burstStart) < HAL_chargePump_data.burstClocks))
    {
        /* The burst is still running. It is only ever restarted once it has
         * run out, so a feed never lengthens one: however the pin treats a
         * count written mid-burst, a caller that stops feeding is left at
         * most `holdMs` of pumping. */
        return;
    }

    /* A transition every half period; an even count ends the burst low,
     * where it started. */
    const uint32_t halfPeriodClocks = _clockfreq() / (2U * HAL_chargePump_config.frequencyHz);
    const uint32_t transitions = (2U * HAL_chargePump_config.frequencyHz * HAL_chargePump_config.holdMs) / 1000U;
    if (HAL_chargePump_data.state != HAL_CHARGE_PUMP_STATE_PUMPING)
    {
        /* Transition output, X = clocks between transitions. Started with no
         * transitions owed; the count below sets it going. */
        _pinclear(pin);
        _pinstart(pin, P_TRANSITION | P_OE, halfPeriodClocks, 0U);
    }
    _wypin(pin, transitions);
    HAL_chargePump_data.burstStart = now;
    HAL_chargePump_data.burstClocks = halfPeriodClocks * transitions;
    HAL_chargePump_data.state = HAL_CHARGE_PUMP_STATE_PUMPING;
}

void HAL_chargePump_stop(void)
{
    if (HAL_chargePump_data.state == HAL_CHARGE_PUMP_STATE_IDLE)
    {
        return;
    }
    const int pin = (int)HAL_chargePump_config.pin;
    _pinclear(pin);
    _pinl(pin);
    HAL_chargePump_data.state = HAL_CHARGE_PUMP_STATE_IDLE;
}

/**********************************************************************
 * End of File
 **********************************************************************/
