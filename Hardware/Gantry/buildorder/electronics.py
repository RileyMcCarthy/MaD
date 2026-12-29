"""Chapters 9 and 10: the electronics in the two rear bays, and the controls in the front bevels.

The rear-left bay holds the Edge board, the DC-DC on its carrier and the host-port block; the rear-right bay the
TB6600, the DIN rail with K1 and the two fuses, the Wago holder (junction X1) and the jack block. Each
sub-assembly is made up on the bench at the head of the chapter that fits it.
"""

from __future__ import annotations

from buildorder.model import Chapter, Pick, Step

FUSES = ("f1_fuse", "f2_fuse")
SOLDER = ("soldering-iron", "heat-gun")

BAY_LEFT = Chapter(
    "bay-left", "Electronics: the rear-left bay",
    "", (
        Step("dcdc-meter",
             "Feed the DC-DC from the brick through the loose jack, + to pin 2 and 0 V to pin 1, and meter pin 6 "
             "against pin 7.",
             on=("dcdc_5v",), shows=("dcdc_5v",),
             uses=("brick_24v", "mains_cord"), tools=("multimeter", "clip-leads"),
             warn=("Meter the jack's lugs first: the centre pin's is +.",),
             checks=("dcdc_5v: output on the bench",),
             done="4.75 to 5.25 V.",
             see="The drive side"),
        Step("dcdc-on-carrier",
             "Solder W11e and W11g to the DC-DC, mark the +Vin core's far end and tie the DC-DC into the carrier's "
             "rear pocket, marked face outward.",
             fits=("dcdc_5v",), on=("rl_carrier",),
             make=("W11e", "W11g"),
             uses=("heat_shrink_white", "heat_shrink_kit", "tie_100"), tools=("wire-strippers", *SOLDER),
             warn=("W11e: −Vin pin 1, +Vin pin 2. W11g: red and green on +Vout pin 6, black and white on −Vout "
                   "pin 7.",)),
        Step("socket-plate",
             "Solder W12b to the CTRL adapter's pads, slide it and the Prop Plug into the host-port block, component "
             "face down and USB socket last, and screw the socket plate on.",
             fits=("ctrl_adapter", "prop_plug", "usb_plate"), on=("usb_block",),
             hw=(Pick("nuts", ("usb_plate",)), Pick("nuts", ("usb_block",)), Pick("screws", ("usb_plate",))),
             make=("W12b",),
             uses=("heat_shrink_kit",), tools=("wire-strippers", *SOLDER),
             warn=("From the adapter's bare face: red to 3V, green to RX, white to TX, black to GND.",
                   "Leave the 5 V pad bare."),
             see="The two USB ports"),
        Step("prog-ribbon",
             "Plug the jumper ribbon W12d into the Prop Plug's 4-way socket and mark the way in the hole marked VSS.",
             on=("usb_block",), shows=("prop_plug",),
             uses=("jumper_ribbon",),
             checks=("prop_plug: Rev E",),
             done="The ribbon leaves the block at the end away from the socket plate."),
        Step("edge-board",
             "Push a nut into each Edge boss and each of the carrier's wall pads, slide the Edge board home under "
             "the PROG post's arm and screw it down.",
             fits=("edge_board",),
             hw=(Pick("nuts", ("edge_board",)), Pick("nuts", ("rl_carrier",)), Pick("screws", ("edge_board",)))),
        Step("p2-module",
             "Plug the P2 module into the Edge and fit shunts on JP1's pads 2–3, JP2, JP3 and JP6.",
             fits=("p2_module",), uses=("shunt_254",),
             see="The drive side"),
        Step("rl-carrier",
             "Screw the carrier to its wall pads, driving across the bay over the Edge board.",
             fits=("rl_carrier",),
             hw=(Pick("screws", ("rl_carrier",)),)),
        Step("host-block",
             "Hang the host-port block on the rear wall by its arm and screw it on from the rear face.",
             fits=("usb_block",),
             hw=(Pick("screws", ("usb_block",)),),
             see="The two USB ports"),
    ))

BAY_RIGHT = Chapter(
    "bay-right", "Electronics: the rear-right bay and the controls",
    "", (
        Step("driver",
             "Set the TB6600's current switches to the 0.5 A row and strap it down on its ribs with two 290 mm "
             "ties, each under two floor arches.",
             fits=("driver",),
             uses=("tie_290",),
             checks=("driver_tb6600: terminals facing you",),
             warn=("Never above the 1.0 A row.",),
             see="TB6600 current"),
        Step("din-rail",
             "Screw the DIN rail down through its slots, a plain washer on a large one under each head.",
             fits=("din_rail", "din_washers"),
             hw=(Pick("screws", ("din_washers",)),)),
        Step("relay",
             "Clip K1 onto the rail and the fuse holders to its right, the T3.15 A fuse in F1 next to K1 and the "
             "T2 A fuse in F2.",
             fits=("k1_relay", *FUSES),
             checks=("fuse_f1: end cap", "fuse_f2: end cap"),
             see="Power"),
        Step("resistor",
             "Tie the resistor down in its saddles.",
             fits=("r_inrush",), uses=("tie_100",),
             checks=("r_inrush: body length", "r_inrush: body diameter")),
        Step("wago-holder",
             "Slide the Wago holder back 4 mm under the rear lid screws' pads, screw it down and press the Wagos in.",
             fits=("wago_holder", "wagos"),
             hw=(Pick("screws", ("wago_holder",)),)),
        Step("x1-links",
             "Cut W11c's cores and links, ferrule each fuse and K1 end but the long link's A1 end, and fit the "
             "three X1 links joining its SW and 0 V cells.",
             make=("W11c",), lay=("W11c",), ends=("W11c",), tools=("wire-strippers", "crimper-ferrule"),
             warn=("Cells count from the left, front row first: SW, 0 V, SW, N1, 0 V, N3, N2, 0 V.",),
             see="The harness"),
        Step("jack",
             "Fit the jack in the jack block and solder W11a's + core and a W8 core to its + lug, W11a's 0 V cores "
             "to its 0 V lug.",
             fits=("dc_inlet",), on=("jack_block",),
             hw=(Pick("nuts", ("jack_block",)),),
             make=("W11a", "W8"), ends=("W11a", "W8"),
             uses=("heat_shrink_kit",),
             tools=("spanner", "wire-strippers", "crimper-terminals", "crimper-ferrule", *SOLDER),
             warn=("The centre pin's lug is +, the sleeve's is 0 V and the break lug stays unwired.",),
             see="Power"),
        Step("jack-block",
             "Set the jack block over the Wago holder, jack facing right, and screw it on from the rear face.",
             fits=("jack_block",),
             hw=(Pick("screws", ("jack_block",)),)),
        Step("estop",
             "Fit the E-stop through the front-right bevel over its yellow legend, a lug in the hole's bottom notch, "
             "and clip its two contact blocks on from inside the tray.",
             fits=("estop_legend", "estop", "estop_block")),
        Step("reset",
             "Press the rocker into the front-left bevel and fit RESET beside it, its lug down the slant and its "
             "contact block clipped on from inside the tray.",
             fits=("rocker", "reset_button", "reset_block")),
    ))

CHAPTERS = (BAY_LEFT, BAY_RIGHT)
