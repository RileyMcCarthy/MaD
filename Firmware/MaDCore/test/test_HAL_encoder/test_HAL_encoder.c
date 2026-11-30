/*
 * Unit tests for src/HAL/P2/HAL_encoder.c -- the quadrature encoder the servo
 * closes its position loop on.
 *
 * The smart pin is replaced by a fake counter (the propeller2.h / smartpins.h
 * next to this file stand in for FlexC's): a free-running signed count that a
 * pin restart zeroes, as the P2's quadrature mode keeps it. The real channel
 * table from HAL/Config is used.
 */
#include <unity.h>
#include "vibes_behaviour.h"
#include <stdint.h>
#include <stdbool.h>

extern void HAL_lock_mock_reset(void);

/* ---- The quadrature smart pin ---- */
static int32_t d_count;
static int d_runningPin = -1;

uint32_t _rdpin(int pin)
{
    TEST_ASSERT_EQUAL_INT(d_runningPin, pin);
    return (uint32_t)d_count;
}

void _pinstart(int pin, uint32_t mode, uint32_t xval, uint32_t yval)
{
    (void)mode;
    (void)xval;
    (void)yval;
    d_runningPin = pin;
    d_count = 0;
}

void _pinclear(int pin)
{
    if (pin == d_runningPin)
    {
        d_runningPin = -1;
    }
}

/* Turn the shaft by `counts` (negative turns it back). */
static void turn(int32_t counts)
{
    d_count = (int32_t)((uint32_t)d_count + (uint32_t)counts);
}

#include "../../src/HAL/Config/HAL_encoder_config.c"
#include "../../src/HAL/P2/HAL_encoder.c"

void setUp(void)
{
    HAL_lock_mock_reset();
    d_count = 0;
    d_runningPin = -1;
    HAL_encoder_start(HAL_ENCODER_CHANNEL_SERVO);
}

void tearDown(void) {}

void test_HAL_encoder_readsTheCountAtAnyDistance(void)
{
    VIBES_TEST("encoder.reading-follows-the-shaft-at-any-distance",
               "src/HAL/P2/HAL_encoder.c#HAL_encoder_value",
               "the gantry encoder started at zero, turned a million and fifty thousand counts forward, then seventy thousand counts back");
    VIBES_EXPECT("far-end-true", "the reading at the far end is every count turned");
    VIBES_EXPECT_WHY("back-reads-true",
                     "after turning back the reading is the true position",
                     "the servo closes its position loop on this reading, so it has to follow the gantry wherever it travels");
    turn(1050000);
    TEST_ASSERT_EQUAL_INT32(1050000, HAL_encoder_value(HAL_ENCODER_CHANNEL_SERVO));

    turn(-70000);
    TEST_ASSERT_EQUAL_INT32(980000, HAL_encoder_value(HAL_ENCODER_CHANNEL_SERVO));
}

void test_HAL_encoder_setDefinesThePosition(void)
{
    VIBES_TEST("encoder.set-position-is-the-new-origin",
               "src/HAL/P2/HAL_encoder.c#HAL_encoder_set",
               "the gantry encoder turned 4000 counts, set to read 5000, then turned 300 counts back");
    VIBES_EXPECT("set-value-read", "the encoder reads 5000 straight after it is set");
    VIBES_EXPECT("counts-on-from-it", "turning it then moves the reading from 5000 by the counts turned");
    turn(4000);
    HAL_encoder_set(HAL_ENCODER_CHANNEL_SERVO, 5000);
    TEST_ASSERT_EQUAL_INT32(5000, HAL_encoder_value(HAL_ENCODER_CHANNEL_SERVO));

    turn(-300);
    TEST_ASSERT_EQUAL_INT32(4700, HAL_encoder_value(HAL_ENCODER_CHANNEL_SERVO));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_HAL_encoder_readsTheCountAtAnyDistance);
    RUN_TEST(test_HAL_encoder_setDefinesThePosition);
    return UNITY_END();
}
