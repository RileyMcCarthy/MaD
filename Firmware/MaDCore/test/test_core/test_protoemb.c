#include <unity.h>
#include <string.h>

#include "protoemb.h"
#include "protoemb_runtime.h"
#include "vibes_behaviour.h"

static uint8_t test_tx_buffer[512];
static uint16_t test_tx_size = 0;

/* Direct-linkage runtime hooks (no function-pointer registration). */
bool ProtoEmb_sendBytes(const uint8_t *data, uint16_t size)
{
    if ((test_tx_size + size) > sizeof(test_tx_buffer))
    {
        return false;
    }
    memcpy(&test_tx_buffer[test_tx_size], data, size);
    test_tx_size = (uint16_t)(test_tx_size + size);
    return true;
}

uint32_t ProtoEmb_getTimeMs(void)
{
    return 0U;
}

void test_protoemb_stored_sample_roundtrip(void)
{
    VIBES_TEST("protoemb.stored-sample-roundtrip",
               "src/Generated/protoemb.c#ProtoEmb_StoredSample_encode",
               "a stored sample with force -12345, position 54321, time 123456 and setpoint 1000");
    VIBES_EXPECT_WHY("roundtrip-intact",
                     "encoding it and decoding those bytes again returns the same force, position, time and setpoint",
                     "a recorded sample is what was measured; a field-order slip would plot the wrong curve");
    VIBES_EXPECT_WHY("wire-size",
                     "the sample takes sixteen bytes on the wire",
                     "the byte count is part of the protocol both ends agree on, so a change here must be deliberate");
    ProtoEmb_StoredSample_t in;
    ProtoEmb_StoredSample_t out;
    uint8_t wire[PROTOEMB_STOREDSAMPLE_WIRE_SIZE];

    memset(&in, 0, sizeof(in));
    memset(&out, 0, sizeof(out));
    memset(wire, 0, sizeof(wire));

    ProtoEmb_StoredSample_setForce_raw(&in, -12345);
    ProtoEmb_StoredSample_setPosition_raw(&in, 54321);
    in.time = 123456U;
    ProtoEmb_StoredSample_setSetpoint_raw(&in, 1000);

    ProtoEmb_StoredSample_encode(wire, &in);
    ProtoEmb_StoredSample_decode(wire, &out);

    TEST_ASSERT_EQUAL_UINT32(16U, PROTOEMB_STOREDSAMPLE_WIRE_SIZE);
    TEST_ASSERT_EQUAL_INT32(ProtoEmb_StoredSample_getForce_raw(&in), ProtoEmb_StoredSample_getForce_raw(&out));
    TEST_ASSERT_EQUAL_INT32(ProtoEmb_StoredSample_getPosition_raw(&in), ProtoEmb_StoredSample_getPosition_raw(&out));
    TEST_ASSERT_EQUAL_INT32(ProtoEmb_StoredSample_getSetpoint_raw(&in), ProtoEmb_StoredSample_getSetpoint_raw(&out));
    TEST_ASSERT_EQUAL_UINT32(in.time, out.time);
}

void test_protoemb_sample_beyond_wire_range_is_held_to_it(void)
{
    VIBES_TEST("protoemb.sample-beyond-range-held",
               "src/Generated/protoemb.c#ProtoEmb_Sample_encode",
               "a live sample with the machine at -1,005 mm and 1,200 mm past its wire range, and forces of -1,001 kN and +1,200 kN past theirs");
    VIBES_EXPECT_WHY("held-at-limit",
                     "each reads back as the end of its range it passed: -1,000 mm, 1,147.483647 mm, -1,000 kN and 1,147.483647 kN",
                     "a value packed past its range would otherwise reach the app as a reading from the far end of the scale");
    ProtoEmb_Sample_t in;
    ProtoEmb_Sample_t out;
    uint8_t wire[PROTOEMB_SAMPLE_WIRE_SIZE];
    memset(&in, 0, sizeof(in));
    memset(wire, 0, sizeof(wire));

    ProtoEmb_Sample_setMachinePosition_raw(&in, -1005000000);
    ProtoEmb_Sample_setSamplePosition_raw(&in, 1200000000);
    ProtoEmb_Sample_setMachineForce_raw(&in, -1001000000);
    ProtoEmb_Sample_setSampleForce_raw(&in, 1200000000);
    ProtoEmb_Sample_encode(wire, &in);
    TEST_ASSERT_TRUE(ProtoEmb_Sample_decode(wire, &out));

    TEST_ASSERT_EQUAL_INT32(-1000000000, ProtoEmb_Sample_getMachinePosition_raw(&out));
    TEST_ASSERT_EQUAL_INT32(1147483647, ProtoEmb_Sample_getSamplePosition_raw(&out));
    TEST_ASSERT_EQUAL_INT32(-1000000000, ProtoEmb_Sample_getMachineForce_raw(&out));
    TEST_ASSERT_EQUAL_INT32(1147483647, ProtoEmb_Sample_getSampleForce_raw(&out));
}

void test_protoemb_stored_sample_beyond_wire_range_is_held_to_it(void)
{
    VIBES_TEST("protoemb.stored-sample-beyond-range-held",
               "src/Generated/protoemb.c#ProtoEmb_StoredSample_encode",
               "a recorded sample with a force of -1,000,235 N and a position of -1,001 mm, both past their wire range");
    VIBES_EXPECT("held-at-limit", "they are downloaded as -1,000,000 N and -1,000 mm, the ends of the range they passed");
    ProtoEmb_StoredSample_t in;
    ProtoEmb_StoredSample_t out;
    uint8_t wire[PROTOEMB_STOREDSAMPLE_WIRE_SIZE];
    memset(&in, 0, sizeof(in));
    memset(wire, 0, sizeof(wire));

    ProtoEmb_StoredSample_setForce_raw(&in, -1000235000);
    ProtoEmb_StoredSample_setPosition_raw(&in, -1001000000);
    ProtoEmb_StoredSample_encode(wire, &in);
    TEST_ASSERT_TRUE(ProtoEmb_StoredSample_decode(wire, &out));

    TEST_ASSERT_EQUAL_INT32(-1000000000, ProtoEmb_StoredSample_getForce_raw(&out));
    TEST_ASSERT_EQUAL_INT32(-1000000000, ProtoEmb_StoredSample_getPosition_raw(&out));
}

void test_protoemb_stored_sample_large_values_are_true(void)
{
    VIBES_TEST("protoemb.stored-sample-large-values",
               "src/Generated/protoemb.c#ProtoEmb_StoredSample_encode",
               "a recorded sample at 5,000 N and 750 mm, with its setpoint at -400 mm");
    VIBES_EXPECT_WHY("downloaded-true",
                     "it is downloaded at its true force to the millinewton, and position and setpoint to the nanometre",
                     "a load cell well past 100 N, or a gantry with long travel, records what it measured");
    ProtoEmb_StoredSample_t in;
    ProtoEmb_StoredSample_t out;
    uint8_t wire[PROTOEMB_STOREDSAMPLE_WIRE_SIZE];
    memset(&in, 0, sizeof(in));
    memset(wire, 0, sizeof(wire));

    ProtoEmb_StoredSample_setForce_raw(&in, 5000000);
    ProtoEmb_StoredSample_setPosition_raw(&in, 750000001);
    ProtoEmb_StoredSample_setSetpoint_raw(&in, -400000123);
    ProtoEmb_StoredSample_encode(wire, &in);
    TEST_ASSERT_TRUE(ProtoEmb_StoredSample_decode(wire, &out));

    TEST_ASSERT_EQUAL_INT32(5000000, ProtoEmb_StoredSample_getForce_raw(&out));
    TEST_ASSERT_EQUAL_INT32(750000001, ProtoEmb_StoredSample_getPosition_raw(&out));
    TEST_ASSERT_EQUAL_INT32(-400000123, ProtoEmb_StoredSample_getSetpoint_raw(&out));
}

void test_protoemb_runtime_send_notification_frame(void)
{
    VIBES_TEST("protoemb.notification-frame",
               "src/Generated/protoemb_runtime.c#ProtoEmb_Runtime_sendNotification",
               "an info notification with the text runtime-test");
    VIBES_EXPECT_WHY("sync-marker",
                     "the serial frame begins with the sync marker",
                     "the UI finds the start of a notification by that marker and type; a wrong header drops the message");
    VIBES_EXPECT("typed-notification",
                 "the frame is typed as a notification");
    VIBES_EXPECT("payload-length",
                 "the frame carries the payload length");
    ProtoEmb_Runtime_t runtime;
    ProtoEmb_Notification_t notification;

    memset(&runtime, 0, sizeof(runtime));
    memset(&notification, 0, sizeof(notification));
    memset(test_tx_buffer, 0, sizeof(test_tx_buffer));
    test_tx_size = 0;

    notification.type = PROTOEMB_NOTIFICATIONTYPE_INFO;
    strncpy(notification.message, "runtime-test", sizeof(notification.message) - 1U);

    ProtoEmb_Runtime_init(&runtime);
    TEST_ASSERT_TRUE(ProtoEmb_Runtime_sendNotification(&runtime, &notification));

    TEST_ASSERT_GREATER_THAN_UINT16(6U, test_tx_size);
    TEST_ASSERT_EQUAL_HEX8(0x55U, test_tx_buffer[0]);
    TEST_ASSERT_EQUAL_HEX8(0x03U, test_tx_buffer[1]);
    TEST_ASSERT_EQUAL_HEX8(0x00U, test_tx_buffer[2]);
    TEST_ASSERT_EQUAL_HEX8((uint8_t)(PROTOEMB_NOTIFICATION_WIRE_SIZE & 0xFFU), test_tx_buffer[3]);
    TEST_ASSERT_EQUAL_HEX8((uint8_t)((PROTOEMB_NOTIFICATION_WIRE_SIZE >> 8U) & 0xFFU), test_tx_buffer[4]);
}

#include "../../src/Generated/protoemb.c"
#include "../../src/Generated/protoemb_runtime.c"
