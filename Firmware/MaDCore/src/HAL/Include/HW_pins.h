#ifndef HW_PINS_H
#define HW_PINS_H
typedef enum
{
    HW_PIN_FORCE_GAUGE_RX = 0,
    HW_PIN_FORCE_GAUGE_TX = 2,

    HW_PIN_SERVO_ENA = 6,
    HW_PIN_SERVO_PUL = 8,
    HW_PIN_SERVO_DIR = 7,
    HW_PIN_SERVO_RDY = 5,

    HW_PIN_SERVO_ENCODER_A = 9,
    HW_PIN_SERVO_ENCODER_B = 10,
    HW_PIN_SERVO_ENCODER_Z = 11,
    HW_PIN_SERVO_ENCODER_ZI = 12,

    HW_PIN_NAVKEY_INT = 13,
    HW_PIN_NAVKEY_SCL = 14,
    HW_PIN_NAVKEY_SDA = 15,

    HW_PIN_ESD_UPPER = 16,
    HW_PIN_ESD_LOWER = 17,
    HW_PIN_ESD_SWITCH = 18,
    HW_PIN_ENDSTOP_UPPER = 19,
    HW_PIN_ENDSTOP_LOWER = 20,
    HW_PIN_ENDSTOP_DOOR = 21,
    HW_PIN_ESD_POWER = 22,
    // The drive's charge pump (HAL_chargePump): a 10 kHz square wave while
    // motion is allowed, low otherwise. AC-coupled into the safety contactor's
    // driver, so the contactor holds only while the pin keeps toggling.
    HW_PIN_CHARGE_PUMP = 28,

    // The MAIN channel, the protocol: the control port. On the MadEdge
    // carrier it is the isolated link to J4 through IC2 (IC2 OUTC, pin 5,
    // drives P53; P55 drives IC2 INA, pin 3); on a P2-EVAL bench, an FTDI
    // adapter's TX on P53 and RX on P55. It needs a plain P2-EC module: the
    // P2-EC32MB's PSRAM takes P40-P57.
    HW_PIN_MAIN_RX = 53,
    HW_PIN_MAIN_TX = 55,

    // J1 / the P2's own USB: programming (the ROM's serial loader, reset by
    // the adapter's DTR) and the debug log (stdout). Not the protocol.
    HW_PIN_DEBUG_RX = 63,
    HW_PIN_DEBUG_TX = 62,
    
    // The microSD socket on the P2 Edge module: the P2's boot pins. FlexC's
    // _vfs_open_sdcard() and the ROM boot from them with these assignments
    // (P2-EC schematic: P61 SCLK, P60 /CS, P59 MOSI, P58 MISO).
    HW_PIN_SD_CLK = 61,
    HW_PIN_SD_CS = 60,
    HW_PIN_SD_MOSI = 59,
    HW_PIN_SD_MISO = 58,
} HW_pin_E;
#endif /* HW_PINS_H */
