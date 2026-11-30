/*
 * Unit tests for src/HAL/P2/HAL_chargePump.c -- the square wave that holds the
 * drive's safety contactor closed.
 *
 * The smart pin is replaced by a fake transition output (the propeller2.h /
 * smartpins.h next to this file stand in for FlexC's): it toggles the pin once
 * per base period while it owes transitions, as the P2's P_TRANSITION mode
 * does, against a fake system counter the test advances. The real config from
 * HAL/Config is used.
 */
#include <unity.h>
#include "vibes_behaviour.h"
#include <stdint.h>
#include <stdbool.h>

extern void HAL_lock_mock_reset(void);

#define CLOCK_HZ 200000000U

/* ---- The fake pin ---- */
static uint32_t d_cnt;
static int d_pin = -1;          /* pin the mode is on, -1 none */
static uint32_t d_mode;
static uint32_t d_halfPeriod;   /* X: clocks between transitions */
static uint32_t d_owed;         /* transitions still to output */
static uint32_t d_sinceToggle;  /* clocks since the last transition */
static bool d_level;            /* the pin's output */
static uint32_t d_toggles;      /* transitions output so far */

uint32_t _cnt(void) { return d_cnt; }
uint32_t _clockfreq(void) { return CLOCK_HZ; }

void _pinstart(int pin, uint32_t mode, uint32_t xval, uint32_t yval)
{
    d_pin = pin;
    d_mode = mode;
    d_halfPeriod = xval;
    d_owed = yval;
    d_sinceToggle = 0U;
    d_level = false;
}

void _pinclear(int pin)
{
    if (pin == d_pin)
    {
        d_pin = -1;
        d_owed = 0U;
    }
    d_level = false;
}

void _wypin(int pin, uint32_t yval)
{
    TEST_ASSERT_EQUAL_INT(d_pin, pin);
    d_owed = yval;
    d_sinceToggle = 0U;
}

void _pinl(int pin)
{
    (void)pin;
    d_level = false;
}

/* Let `clocks` of time pass. */
static void advance(uint32_t clocks)
{
    for (uint32_t i = 0U; i < clocks; i += 1000U)
    {
        const uint32_t step = (clocks - i) < 1000U ? (clocks - i) : 1000U;
        d_cnt += step;
        if (d_pin >= 0 && d_owed > 0U)
        {
            d_sinceToggle += step;
            while (d_owed > 0U && d_sinceToggle >= d_halfPeriod)
            {
                d_sinceToggle -= d_halfPeriod;
                d_level = !d_level;
                d_owed--;
                d_toggles++;
            }
        }
    }
}

static const uint32_t MS = CLOCK_HZ / 1000U;

#include "../../src/HAL/Config/HAL_chargePump_config.c"
#include "../../src/HAL/P2/HAL_chargePump.c"

void setUp(void)
{
    HAL_lock_mock_reset();
    d_cnt = 12345U;
    d_pin = -1;
    d_owed = 0U;
    d_level = false;
    d_toggles = 0U;
    HAL_chargePump_init();
}

void tearDown(void) {}

void test_chargePump_square_wave_while_fed(void)
{
    VIBES_TEST("charge-pump.square-wave-while-fed",
               "src/HAL/P2/HAL_chargePump.c#HAL_chargePump_feed",
               "the charge pump fed every millisecond for one second");
    VIBES_EXPECT_WHY("on-its-pin",
                     "the square wave is on the charge-pump pin, P28, as a smart-pin transition output",
                     "a smart pin keeps the wave's timing in hardware, whatever the loop feeding it is doing");
    VIBES_EXPECT("frequency", "the pin toggles at 10 kHz: 20,000 transitions a second, give or take one per burst");
    TEST_ASSERT_EQUAL_INT(28, HAL_chargePump_config.pin);
    for (int ms = 0; ms < 1000; ms++)
    {
        HAL_chargePump_feed();
        advance(MS);
    }
    TEST_ASSERT_EQUAL_INT(28, d_pin);
    TEST_ASSERT_EQUAL_HEX32(P_TRANSITION | P_OE, d_mode);
    TEST_ASSERT_EQUAL_UINT32(CLOCK_HZ / 20000U, d_halfPeriod);
    /* A burst restarts on the first tick after it ends, so each 50 ms burst
     * can leave a gap of under a tick: at most 20 of them in a second. */
    TEST_ASSERT_UINT32_WITHIN(20U * 20U, 20000U, d_toggles);
    TEST_ASSERT_GREATER_OR_EQUAL_UINT32(19000U, d_toggles);
}

void test_chargePump_runs_out_when_not_fed(void)
{
    VIBES_TEST("charge-pump.runs-out-unfed",
               "src/HAL/P2/HAL_chargePump.c#HAL_chargePump_feed",
               "a charge pump that was being fed every millisecond, after which nothing feeds it, as when the cog feeding it hangs");
    VIBES_EXPECT_WHY("stops-within-hold",
                     "the pin stops toggling within 50 ms of the last feed",
                     "the contactor must drop when the firmware stops running, without the firmware having to notice");
    VIBES_EXPECT("ends-low", "the pin comes to rest low");
    for (int ms = 0; ms < 120; ms++)
    {
        HAL_chargePump_feed();
        advance(MS);
    }
    advance(50U * MS);
    const uint32_t settled = d_toggles;
    advance(500U * MS);
    TEST_ASSERT_EQUAL_UINT32(settled, d_toggles);
    TEST_ASSERT_FALSE(d_level);
}

void test_chargePump_stop_drives_low(void)
{
    VIBES_TEST("charge-pump.stop-drives-low",
               "src/HAL/P2/HAL_chargePump.c#HAL_chargePump_stop",
               "a running charge pump that is stopped part way through a burst");
    VIBES_EXPECT("stops-at-once", "the pin toggles no more");
    VIBES_EXPECT("low", "the pin is driven low");
    for (int ms = 0; ms < 10; ms++)
    {
        HAL_chargePump_feed();
        advance(MS);
    }
    advance(MS / 3U);
    HAL_chargePump_stop();
    const uint32_t settled = d_toggles;
    advance(100U * MS);
    TEST_ASSERT_EQUAL_UINT32(settled, d_toggles);
    TEST_ASSERT_FALSE(d_level);
}

void test_chargePump_first_stop_claims_pin_low(void)
{
    VIBES_TEST("charge-pump.first-stop-claims-low",
               "src/HAL/P2/HAL_chargePump.c#HAL_chargePump_stop",
               "a charge pump just initialised, then stopped, then fed again");
    VIBES_EXPECT_WHY("init-touches-nothing",
                     "starting up leaves the pin alone",
                     "the P2 enables a pin per core, so only the core that owns the pump may claim it, and start-up runs on another");
    VIBES_EXPECT("restarts", "a feed after the stop starts the square wave again");
    TEST_ASSERT_EQUAL_INT(-1, d_pin);
    HAL_chargePump_stop();
    TEST_ASSERT_FALSE(d_level);
    HAL_chargePump_feed();
    advance(MS);
    TEST_ASSERT_EQUAL_INT(28, d_pin);
    TEST_ASSERT_GREATER_THAN_UINT32(10U, d_toggles);
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_chargePump_square_wave_while_fed);
    RUN_TEST(test_chargePump_runs_out_when_not_fed);
    RUN_TEST(test_chargePump_stop_drives_low);
    RUN_TEST(test_chargePump_first_stop_claims_pin_low);
    return UNITY_END();
}
