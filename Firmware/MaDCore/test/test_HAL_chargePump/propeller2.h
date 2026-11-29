/*
 * Native stand-in for FlexC's propeller2.h, for this suite only: the pin and
 * clock calls HAL_chargePump makes. test_HAL_chargePump.c defines them over a
 * fake transition-output smart pin.
 */
#ifndef PROPELLER2_H
#define PROPELLER2_H

#include <stdint.h>

uint32_t _cnt(void);
uint32_t _clockfreq(void);
void _pinstart(int pin, uint32_t mode, uint32_t xval, uint32_t yval);
void _pinclear(int pin);
void _wypin(int pin, uint32_t yval);
void _pinl(int pin);

#endif /* PROPELLER2_H */
