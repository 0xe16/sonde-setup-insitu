// Hands-on instructions shared by the setup wizard and the Help page.
// Sources: Dragino RS485-LB manual (1.6 Button & LEDs, 1.7 BLE, 1.8 Pin Definitions, 3.5 +5V Output),
// In-Situ manuals (Flying Leads / Cable Wire Legend tables: identical colours on Aqua TROLL 100-800, Level TROLL, Rugged TROLL, RDO).
import { h } from './ui.js';

export const STRIP_VIDEO = 'https://www.youtube.com/watch?v=wZtWWHEKkGc';
export const DRAGINO_MANUAL = 'https://wiki.dragino.com/docs/LoRaWAN-End-Node/io-controllers-sensor-nodes/rs485-lb/';

const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const step = (title, ...body) => h('li', {}, h('strong', {}, title + ' '), ...body);

export function pinoutFigure() {
  return h('figure', { class: 'figure' },
    h('img', { src: 'img/sonde-connector-pinout.webp', alt: 'Aqua TROLL 500 connector pins (example; other In-Situ RuggedCable instruments use the same twist-lock connector). Sensor side and cable side, with VIN (red), GND (black), RS485 minus A (light blue), RS485 plus B (orange) and SDI-12 (dark blue) marked.', loading: 'lazy' }),
    h('figcaption', {}, 'Connector pins on the sonde (left) and on the cable (right). The circle colours mark which pin is which; they are not the wire colours.'));
}

export function wireColourTable() {
  const rows = [['Red', 'External power (+)', 'Booster OUT+'], ['Black', 'Ground', 'Booster OUT−'], ['Green', 'RS485 (−), labelled A', 'Node A'],
    ['Blue', 'RS485 (+), labelled B', 'Node B'], ['White', 'SDI-12', 'Not used: insulate'], ['Brown', 'Not used', 'Insulate']];
  return h('div', { class: 'tw' }, h('table', { class: 'conn' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Wire colour'), h('th', {}, 'Signal (In-Situ)'), h('th', {}, 'Goes to'))),
    h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c)))))));
}

// "Flying leads" = the cable end has bare wires instead of a plug.
export function cableGuide() {
  return h('div', {},
    h('p', {}, 'The node connects to bare wire ends ("flying leads"). If your sonde cable already ends in loose, bare wires (In-Situ sells it "stripped and tinned"), skip to the colour check at the bottom. If it has a round plug on both ends, follow these steps to turn one end into bare wires.'),
    h('div', { class: 'note warn' }, h('strong', {}, 'Cutting the cable is permanent. '),
      'Keep the plug that screws onto the sonde. Only cut the plug off the other end. Leave the cable long enough to reach the node with some slack.'),
    h('h3', {}, 'You need'),
    h('ul', {}, h('li', {}, 'Side cutters'), h('li', {}, 'A wire stripper (24 AWG / 0.5 mm notch; the In-Situ cable has six 24 AWG wires)'),
      h('li', {}, 'A multimeter with a continuity (beep) setting'), h('li', {}, 'Electrical tape and a marker, or small labels'),
      h('li', {}, 'Optional: bootlace ferrules and a crimper, or a soldering iron, to make the ends neat')),
    h('h3', {}, 'Steps'),
    h('ol', { class: 'howto' },
      step('Cut off the far plug.', 'Use side cutters to cut straight across the cable just behind the plug you are removing.'),
      step('Remove the outer jacket.', 'Score around the black outer jacket about 5 cm (2 in) from the end, without cutting through. Bend it until it splits, then slide it off. Do not nick the coloured wires inside.'),
      step('Fold back the shield.', 'Under the jacket there is a metal shield and filler. Trim the filler. Twist the shield together and either connect it to the node GND or tape it back so it cannot touch anything.'),
      step('Vented cable only:', 'there is a small clear tube. Do not cut it short, block it or squash it: it lets the pressure sensor breathe. Fit the In-Situ desiccant to it so moisture cannot get in.'),
      step('Strip each wire.', 'Strip about 7 mm (¼ in) of insulation from the red, black, green and blue wires. Twist the strands so none stick out. ',
        ext(STRIP_VIDEO, 'Watch: how to strip a wire (video)'), '.'),
      step('Finish the ends (recommended).', 'Crimp a ferrule on each, or lightly tin with solder. This stops strands breaking in the screw terminal.'),
      step('Check which wire is which.', 'Set the multimeter to beep. Touch one probe to a pin in the plug that is still on the cable (see the picture below) and the other to each bare wire until it beeps. Label each wire. Do this even if the colours look right.'),
      step('Insulate the spare wires.', 'The white (SDI-12) and brown (not used) wires are not needed. Cut them short and tape each one separately.')),
    pinoutFigure(),
    h('h3', {}, 'Colour check'),
    h('p', {}, 'The same colours are listed in every In-Situ manual in the archive (Aqua TROLL 100-800, Level TROLL, Rugged TROLL, RDO). Your multimeter check wins if it disagrees. On some models brown is the 4-20 mA analog wire: leave it unconnected either way.'),
    wireColourTable());
}

export function boosterExplainer() {
  return h('div', { class: 'card flat' },
    h('h3', {}, 'Why a booster is needed'),
    h('p', {}, 'The node runs on a 3.6 V battery and its sensor power output gives 5 V. In-Situ instruments need ', h('strong', {}, '8 to 36 V'), ' of external power (true for every Modbus model in the register database)',
      '. A boost converter ("booster") raises the 5 V to a higher voltage. Set it to ', h('strong', {}, '12 V'),
      ': well above the 8 V minimum (the sonde shows a low-power warning near 8 V), within In-Situ’s 12-36 V Modbus wiring range, and low enough to keep current and heat small.'),
    h('ul', { class: 'small' },
      h('li', {}, 'Pick a booster that accepts 5 V in and can be adjusted to 12 V out (common adjustable modules cover roughly 5-28 V out).'),
      h('li', {}, 'While measuring, an Aqua TROLL 500-800 draws about 16 mA typical (45 mA maximum); level loggers and RDO probes draw less (about 6-15 mA). At 12 V the largest sondes need up to roughly 190 mA from the node battery. Dragino rates the battery at 130 mA continuous (2 A for 1 s), so short readings are fine but very long warm-up times are not. The app shows the figure for your model.'),
      h('li', {}, 'Keep the booster inside the node case or another dry box.'),
      h('li', {}, 'Dragino also sells an RS485W-LB model with a built-in 12 V output. With that model no booster is needed: wire the sonde red/black to its +12V terminal.')));
}

// Wiring checklist: each item is one action to tick off, with the detail for it one click away.
const S_ = (...k) => h('strong', {}, ...k);
export const WIRING_ITEMS = [
  { title: 'Switch off the node', detail: () => [
    h('p', {}, 'Undo the 4 lid screws and open the case. Pull out the small ', S_('yellow power jumper'), ' at the top of the board, or unplug the battery connector. With the jumper out, nothing on the board is powered.')] },
  { title: 'Check the RUN/ISP switch is on RUN', detail: () => [
    h('p', {}, 'The small slide switch near the top-left of the board must be on RUN (FLASH), not ISP. On ISP the node will not start normally.')] },
  { title: 'Fit the booster inside the enclosure', detail: () => [
    h('p', {}, 'Place the boost converter in the node case next to the board, where it stays dry. Fix it with double-sided foam tape or a small standoff, so its pins cannot touch the node board or the battery.'),
    h('p', { class: 'small muted' }, 'If you can, set the booster to 12 V now (see "Why a booster is needed"). Otherwise the app helps you set it in "Check the node".')] },
  { title: 'Feed the sonde cable through the cable gland', detail: () => [
    h('p', {}, 'Loosen the cable gland nut on the side of the case, push the bare-wire end of the sonde cable through, and leave about 10 cm inside. Leave the nut loose for now.')] },
  { title: 'Connect the booster input (wires 1 and 2)', detail: () => [
    h('p', {}, 'With two short pieces of hook-up wire: node ', S_('+5V'), ' (2nd terminal from the top) → booster ', S_('IN+'), '; node ', S_('GND'), ' (bottom terminal) → booster ', S_('IN−'), '.'),
    h('p', {}, S_('Using a screw terminal: '), 'turn the screw anticlockwise 2-3 turns with a small flat screwdriver, push the bare end fully into the hole, turn the screw clockwise until firm, then tug gently. No bare metal should show outside the terminal.'),
    h('p', { class: 'small muted' }, 'Terminal order from the top: VBAT_OUT, +5V, A, B, BOARD_RX, BOARD_TX, GPIO_EXTI, SCL, SDA, ONE_WIRE, GND. Only +5V, A, B and GND are used.')] },
  { title: 'Connect the data pair: GREEN → A, BLUE → B (wires 5 and 6)', detail: () => [
    h('p', {}, 'Sonde ', S_('green'), ' (RS485 −, labelled A) → node ', S_('A'), ' (3rd terminal from the top). Sonde ', S_('blue'), ' (RS485 +, labelled B) → node ', S_('B'), ' (4th from the top).'),
    h('p', { class: 'small muted' }, 'If the sonde never answers later, swapping these two is the first thing to try. It cannot damage anything.')] },
  { title: 'Connect sonde BLACK → booster OUT− (wire 4)', detail: () => [
    h('p', {}, 'This is the sonde\u2019s ground. Node, booster and sonde must share ground or the RS485 link will not work.')] },
  { title: 'Connect sonde RED → booster OUT+ (wire 3), or tape it off for now', detail: () => [
    h('p', {}, 'Only connect the red (power) wire once the booster output reads about 12 V. If it has not been set yet, tape the red end; the app switches the booster on in "Check the node" so you can measure and adjust it.')] },
  { title: 'Insulate the WHITE and BROWN wires', detail: () => [
    h('p', {}, 'White is SDI-12 and brown is not used. Tape each bare end separately so they cannot touch anything.')] },
  { title: 'Tug-test every wire and tighten the cable gland', detail: () => [
    h('p', {}, 'Pull each wire gently: none should come out of its terminal. Then tighten the gland nut so the cable cannot move. Do not refit the yellow jumper yet: that happens in the next step.')] },
];

// checks: array of booleans (wizard) or null (Help page: no tick boxes).
export function wiringChecklist(checks = null, onToggle = () => {}) {
  return h('ol', { class: 'checklist' }, WIRING_ITEMS.map((it, i) => h('li', { class: checks?.[i] ? 'done' : '' },
    h('div', { class: 'cl-head' },
      checks ? h('input', { type: 'checkbox', id: 'wck' + i, checked: !!checks[i], onchange: e => onToggle(i, e.target.checked) }) : h('span', { class: 'cl-n' }, i + 1),
      h(checks ? 'label' : 'span', checks ? { for: 'wck' + i } : {}, it.title)),
    h('details', {}, h('summary', {}, 'How to do this'), h('div', { class: 'cl-body' }, it.detail())))));
}

// Example photo of a finished set-up. Set this to its file (e.g. 'img/example-setup.jpg') once the photo is added.
export const EXAMPLE_SETUP_PHOTO = '';
export function exampleSetupFigure() {
  if (!EXAMPLE_SETUP_PHOTO) return null;
  const fig = h('figure', { class: 'figure' },
    h('img', { src: EXAMPLE_SETUP_PHOTO, alt: 'Example of a finished set-up: node board and booster inside the node enclosure, sonde cable through the cable gland.', loading: 'lazy', onerror: () => fig.remove() }),
    h('figcaption', {}, 'Example set-up: the booster sits inside the node enclosure next to the board.'));
  return fig;
}

export function powerOnGuide() {
  return h('div', {},
    h('ol', { class: 'howto' },
      step('Fit the yellow power jumper.', 'Push it back onto its two pins at the top of the board. The node now has battery power.'),
      step('Hold the button for about 5 seconds', 'until the LED ', h('strong', {}, 'flashes green quickly 5 times'),
        '. Then let go. The node starts up and tries to join the LoRaWAN network. If it joins, the green LED stays on for 5 seconds; if you have not registered it yet, that is fine.'),
      step('Bluetooth is now on for 60 seconds.', 'Connect within a minute (next steps). If you miss it, ', h('strong', {}, 'press the button briefly (1-3 s)'),
        ': the LED blinks blue once and Bluetooth is back on for another 60 seconds.'),
      step('Stay close.', 'Keep this computer or phone within a few metres of the node.')),
    h('div', { class: 'note warn' }, h('strong', {}, 'Do not press the button 5 times quickly. '), 'That switches the node off (red LED for 5 seconds). If that happens, hold it for 5 seconds again.'),
    dontPair());
}

export const dontPair = () => h('div', { class: 'callout', role: 'note' },
  h('div', { class: 'callout-ico', 'aria-hidden': 'true' }, '!'),
  h('div', {}, h('strong', {}, 'Do not pair the node in your phone or computer’s Bluetooth settings.'),
    h('p', {}, 'Leave the Bluetooth settings alone. This page finds the node and connects to it for you when you press "Connect". If you already paired it in Settings, choose "Forget this device" there first.')));

export const LIABILITY_TITLE = 'Use at your own risk';
export function liabilityText() {
  return h('div', { class: 'legal' },
    h('p', {}, 'Sonde Setup is provided "as is", free of charge, without warranty of any kind, express or implied, including fitness for a particular purpose. It is not made, endorsed or supported by In-Situ Inc. or Dragino Technology.'),
    h('p', {}, 'The authors and their institution accept no responsibility for any loss or damage arising from its use, including damage to sondes, sensors, nodes, batteries or other equipment, wiring mistakes, incorrect configuration, crashes or freezes of the app or browser, lost or incorrect measurements, missed data, or decisions made from that data.'),
    h('p', {}, 'You are responsible for checking the wiring, voltages and settings against the manufacturers’ manuals before connecting power, for calibrating the sensors, and for verifying the data before relying on it. Instructions and estimates (for example battery life) are guidance only.'));
}
