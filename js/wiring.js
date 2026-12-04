// Wiring diagram and connection table.
// Node terminal order: Dragino RS485-LB manual 1.8.1. Wire colours: In-Situ cable wire legends (same on every Modbus model).
// Sonde RS485(-) is labelled A and RS485(+) is labelled B, so the data pair goes A->A and B->B.
import { h } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };

// Real wire colours (sonde cable) and drawing colours for the short hook-up wires to the booster.
export const WIRE = { red: '#d33a2c', black: '#111', green: '#2e9a4e', blue: '#2f6fd6', white: '#c9c9c9', brown: '#8a5a3b', hook: '#e08a1e' };

export const TERMINALS = ['VBAT_OUT', '+5V', 'A', 'B', 'BOARD_RX', 'BOARD_TX', 'GPIO_EXTI', 'SCL', 'SDA', 'ONE_WIRE', 'GND'];

export const CONNECTIONS = [
  { n: 1, color: WIRE.hook, from: 'Node terminal +5V (2nd from top)', to: 'Booster IN+', note: 'Short hook-up wire. The node switches this 5 V on only while taking a reading (AT+5VT).' },
  { n: 2, color: WIRE.black, from: 'Node terminal GND (bottom)', to: 'Booster IN-', note: 'Short hook-up wire. Ground.' },
  { n: 3, color: WIRE.red, from: 'Booster OUT+', to: 'Sonde RED wire (power)', note: 'About 12 V. Connect only after the booster has been set to 12 V.' },
  { n: 4, color: WIRE.black, from: 'Booster OUT-', to: 'Sonde BLACK wire (ground)', note: 'Node, booster and sonde must share this ground or RS485 will not work.' },
  { n: 5, color: WIRE.green, from: 'Node terminal A (3rd from top)', to: 'Sonde GREEN wire (RS485 - / A)', note: 'Data. If the sonde never answers, swap 5 and 6. Swapping cannot damage anything.' },
  { n: 6, color: WIRE.blue, from: 'Node terminal B (4th from top)', to: 'Sonde BLUE wire (RS485 + / B)', note: 'Data.' },
  { n: '–', color: WIRE.white, from: 'Sonde WHITE (SDI-12) and BROWN (not used)', to: 'Nothing', note: 'Insulate each bare end separately (tape or a wire nut). They must not touch anything.' },
];

export function wiringDiagram() {
  const svg = s('svg', { viewBox: '0 0 1000 570', class: 'diagram', role: 'img', 'aria-labelledby': 'wdTitle wdDesc' });
  svg.append(s('title', { id: 'wdTitle' }, 'Wiring: node and boost converter inside the node enclosure, sonde cable entering through the cable gland'),
    s('desc', { id: 'wdDesc' }, CONNECTIONS.map(c => c.n + ': ' + c.from + ' to ' + c.to).join('. ')));
  const box = (x, y, w, hh, title, sub) => svg.append(s('rect', { x, y, width: w, height: hh, rx: 14, class: 'box' }),
    s('text', { x: x + 16, y: y + 28, class: 'ttl' }, title), s('text', { x: x + 16, y: y + 46, class: 'sub' }, sub));
  // Black wires get a thin light outline so they stay visible (and stay "black") on a dark background.
  const wire = (d, color) => { if (color === WIRE.black) svg.append(s('path', { d, class: 'wire', stroke: '#9aa29e', style: 'stroke-width:7px' })); svg.append(s('path', { d, class: 'wire', stroke: color })); };
  const tag = (x, y, n, color) => { svg.append(s('circle', { cx: x, cy: y, r: 12, fill: color })); svg.append(s('text', { x, y: y + 5, 'text-anchor': 'middle', style: 'font-size:13px;font-weight:700;fill:#fff' }, String(n))); };
  const pin = (x, y, label, anchor = 'start', used = true, block = false) => {
    svg.append(s('rect', { x: x - 8, y: y - 8, width: 16, height: 16, rx: 3, class: used ? 'tm used' : 'tm' }));
    svg.append(s('text', { x: anchor === 'end' ? x - (block ? 26 : 14) : x + 14, y: y + 5, class: used ? 'lbl strong' : 'lbl dim', 'text-anchor': anchor }, label));
  };

  // The node enclosure holds both the node board and the booster.
  svg.append(s('rect', { x: 10, y: 12, width: 650, height: 520, rx: 18, class: 'encl' }),
    s('text', { x: 28, y: 36, class: 'encl-lbl' }, 'Node enclosure (lid off): node board + booster'));

  box(30, 50, 250, 462, 'Dragino RS485-LB', 'green screw terminal, top to bottom');
  svg.append(s('rect', { x: 196, y: 100, width: 36, height: 390, rx: 6, class: 'block' }));
  const ty = i => 116 + i * 36;
  TERMINALS.forEach((t, i) => pin(214, ty(i), t, 'end', ['+5V', 'A', 'B', 'GND'].includes(t), true));
  svg.append(s('rect', { x: 46, y: 489, width: 14, height: 8, rx: 2, fill: '#f2c94c' }),
    s('text', { x: 66, y: 497, class: 'sub' }, 'Yellow power jumper: out = OFF, in = ON'));

  box(400, 60, 220, 170, 'Boost converter', '5 V in → 12 V out (sonde: 8-36 V)');
  pin(410, 130, 'IN+'); pin(410, 180, 'IN-');
  pin(610, 130, 'OUT+', 'end'); pin(610, 180, 'OUT-', 'end');
  svg.append(s('circle', { cx: 510, cy: 207, r: 11, class: 'tm' }), s('path', { d: 'M504 213 L516 201', style: 'stroke:var(--muted);stroke-width:2' }));

  // Cable gland in the enclosure wall: every sonde wire passes through it.
  svg.append(s('rect', { x: 652, y: 116, width: 16, height: 252, rx: 5, class: 'gland' }),
    s('text', { x: 660, y: 104, class: 'sub', 'text-anchor': 'middle' }, 'cable gland'));

  box(770, 40, 210, 470, 'In-Situ instrument', 'cable wires (bare ends)');
  const lead = (y, color, label, sub) => {
    if (color === WIRE.black || color === WIRE.white) svg.append(s('line', { x1: 790, y1: y, x2: 830, y2: y, stroke: '#9aa29e', 'stroke-width': 11, 'stroke-linecap': 'round' }));
    svg.append(s('line', { x1: 790, y1: y, x2: 830, y2: y, stroke: color, 'stroke-width': 8, 'stroke-linecap': 'round' }));
    svg.append(s('text', { x: 840, y, class: 'lbl strong' }, label), s('text', { x: 840, y: y + 16, class: 'sub' }, sub));
  };
  lead(130, WIRE.red, 'RED', 'power (+)'); lead(180, WIRE.black, 'BLACK', 'ground'); lead(300, WIRE.green, 'GREEN', 'RS485 − (A)');
  lead(350, WIRE.blue, 'BLUE', 'RS485 + (B)'); lead(420, WIRE.white, 'WHITE', 'SDI-12: insulate'); lead(465, WIRE.brown, 'BROWN', 'not used: insulate');

  wire('M222 ' + ty(1) + ' H330 V130 H402', WIRE.hook);                 // 1 +5V -> IN+
  wire('M222 ' + ty(10) + ' H360 V180 H402', WIRE.black);               // 2 GND -> IN-
  wire('M618 130 H790', WIRE.red);                                       // 3 OUT+ -> red
  wire('M618 180 H790', WIRE.black);                                     // 4 OUT- -> black
  wire('M222 ' + ty(2) + ' H290 V300 H790', WIRE.green);                // 5 A -> green
  wire('M222 ' + ty(3) + ' H260 V350 H790', WIRE.blue);                 // 6 B -> blue
  tag(300, ty(1), 1, WIRE.hook); tag(360, 400, 2, '#555'); tag(720, 130, 3, WIRE.red); tag(720, 180, 4, '#555');
  tag(520, 300, 5, WIRE.green); tag(520, 350, 6, WIRE.blue);
  svg.append(s('text', { x: 520, y: 285, class: 'sub', 'text-anchor': 'middle' }, 'RS485 data pair: A to A, B to B'));
  svg.append(s('text', { x: 500, y: 556, class: 'sub', 'text-anchor': 'middle' }, 'Sonde wire colours from the In-Situ manual. Hook-up wire colours (1, 2) are your choice.'));
  return h('div', { class: 'diagram-wrap' }, svg);
}

export function connectionTable() {
  return h('div', { class: 'tw' }, h('table', { class: 'conn' },
    h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'From'), h('th', {}, 'To'), h('th', {}, 'Notes'))),
    h('tbody', {}, CONNECTIONS.map(c => h('tr', {},
      h('td', {}, h('span', { class: 'badge', style: { background: c.color, color: c.color === WIRE.white ? '#222' : '#fff' } }, c.n)),
      h('td', {}, c.from), h('td', {}, c.to), h('td', { class: 'muted' }, c.note))))));
}
