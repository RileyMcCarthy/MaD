/**
 * Which granted port is the control port, the one the app connects through.
 *
 * The machine has two serial ports with different jobs. The control port
 * (P53/P55: header J4 on the Edge carrier, through its isolator, or an FTDI
 * adapter on a P2-EVAL) carries the protocol, and opening it never resets the
 * machine. The
 * programming port (a Prop Plug on header J1, or the P2-EVAL's own USB) only
 * flashes firmware, and opening it resets the machine through the adapter's
 * DTR line. Web Serial identifies a port only by its USB vendor/product id, so
 * the two can look alike; the app must never open the programming port by
 * mistake on its own.
 */

/** A USB identity remembered for a port. */
export interface UsbId {
  vendorId?: number;
  productId?: number;
}

/** The USB identity remembered for the control port. */
export type ControlPortId = UsbId;

/**
 * Whether `port` reports the remembered USB vendor and product ids. A
 * remembered id without a vendor matches nothing: an adapter that reports no
 * id cannot be told apart.
 */
export function portMatchesUsbId(port: SerialPort, id: UsbId | null): boolean {
  if (id?.vendorId === undefined) return false;
  const info = port.getInfo();
  return info.usbVendorId === id.vendorId && info.usbProductId === id.productId;
}

/**
 * The granted port to reconnect to on its own, or null to leave the choice to
 * the user. A remembered USB id picks the one port that has it; two or more
 * with that id are never guessed between. With no id remembered (an adapter
 * that reports none), only a sole granted port is taken.
 */
export function matchControlPort(ports: readonly SerialPort[], pref: ControlPortId | null): SerialPort | null {
  if (ports.length === 0) return null;
  if (pref?.vendorId === undefined) return ports.length === 1 ? ports[0] : null;
  const byId = ports.filter((p) => portMatchesUsbId(p, pref));
  return byId.length === 1 ? byId[0] : null;
}

const CONTROL_PORT_KEY = 'mad.controlPort';

/**
 * Remember `port` as the control port: the machine answered this app's
 * protocol on it. Kept across disconnects, so the Firmware page never offers
 * it for programming. Best effort: with no storage nothing is remembered.
 */
export function rememberControlPort(port: SerialPort): void {
  try {
    const info = port.getInfo();
    const id: ControlPortId = { vendorId: info.usbVendorId, productId: info.usbProductId };
    localStorage.setItem(CONTROL_PORT_KEY, JSON.stringify(id));
  } catch {
    /* storage unavailable */
  }
}

/** The USB id of the port the machine last answered on as its control port, or null. */
export function readControlPortId(): ControlPortId | null {
  try {
    return JSON.parse(localStorage.getItem(CONTROL_PORT_KEY) ?? 'null') as ControlPortId | null;
  } catch {
    return null;
  }
}

/** What the Connect screen asks for. */
export const CONTROL_PORT_HINT =
  'Connect through the control port: the USB-serial adapter on P53/P55 (header J4 on the Edge carrier). ' +
  "Opening it never restarts the machine. The Prop Plug on header J1 (or the P2-EVAL's own USB) is the " +
  'programming port: it is for the Firmware page only, and opening it restarts the machine.';

/** What the Firmware screen asks for. */
export const PROGRAMMING_PORT_HINT =
  "Flash through the programming port: the Prop Plug on header J1, or the P2-EVAL's own USB. Its DTR line resets " +
  'the board into the loader. The control port (P53/P55, J4) cannot program the board.';
