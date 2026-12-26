/*
 * Native stand-in for FlexC's propeller2.h, for this suite only: the smart-pin
 * calls HAL_encoder makes. test_HAL_encoder.c defines them over a fake
 * quadrature counter.
 */
#ifndef PROPELLER2_H
#define PROPELLER2_H

#include <stdint.h>
#include <string.h>

uint32_t _rdpin(int pin);
void _pinstart(int pin, uint32_t mode, uint32_t xval, uint32_t yval);
void _pinclear(int pin);

#endif /* PROPELLER2_H */
