// Printable field guide: the app's own wording on paper (or PDF via the browser's Print), for the bench and the field.
// It is built from the same pieces as the app, so it always matches this version.
import { h } from '../ui.js';
import { route, VERSION, RELEASED } from '../app.js';
import { wiringDiagram, connectionTable } from '../wiring.js';
import { RULES } from '../diagnose.js';
import { qualityText } from '../sonde.js';
import { cableGuide, wiringChecklist, boosterExplainer, powerOnGuide } from '../guide.js';

const STEPS = [
  ['Get ready', 'Read what you need; about 15 minutes.'],
  ['Prepare the cable', 'Only if the sonde cable has no bare wires yet.'],
  ['Wire it up', 'Booster set to 12 V before the sonde is connected. Tick each check.'],
  ['Power on & pair', 'Hold the node button 5 s (5 quick green flashes). Bluetooth is on for 60 s.'],
  ['Connect to the node', 'Type the node ID (or its last 4 characters) and the password from the sticker, or scan the sticker. Press Connect and pick the node in the list.'],
  ['Check the node', 'The app reads the node and sets the serial link to the sonde.'],
  ['Check the sonde', 'The app identifies the instrument. Check the model and serial number against its label.'],
  ['Choose readings', 'Tick what to send and how often. Status codes are on by default.'],
  ['Program & test', 'The app changes only what differs, then takes a full test reading.'],
  ['Finished', 'Write the node ID and Config ID below. Download the decoder files if needed.'],
];
const PROBLEMS = ['WRONG_PIN', 'LOGIN_DROPPED', 'CHOOSER_CANCELLED', 'WRONG_NODE', 'NO_REPLY', 'LINE_NOISE', 'LOW_SUPPLY', 'TEST_READ_FAILED', 'SENSOR_OFFLINE', 'DISCONNECTED'];
const section = (title, ...body) => h('section', { class: 'card print-section' + (title.startsWith('Record') ? ' print-record' : '') }, h('h2', {}, title), ...body);
const blank = label => h('tr', {}, h('th', { scope: 'row' }, label), h('td', { class: 'write-in' }, ''));

route('guide', () => h('div', { class: 'print-guide' },
  h('div', { class: 'row no-print', style: { justifyContent: 'space-between', marginBottom: '12px' } },
    h('a', { href: '#/help' }, '← Help'), h('button', { class: 'primary', onclick: () => window.print() }, 'Print or save as PDF')),
  h('h1', {}, 'Sonde Setup field guide'),
  h('p', { class: 'muted' }, 'In-Situ instrument + Dragino RS485-LB node. App version ' + VERSION + ' (' + RELEASED + '). Use with the app: it does the programming; this sheet is for wiring and for when something goes wrong.'),
  section('You will need', h('ul', {},
    h('li', {}, 'Dragino RS485-LB node (US915) with its password sticker'), h('li', {}, 'In-Situ instrument with Modbus, and its cable'),
    h('li', {}, 'Adjustable boost converter (5 V in, 12 V out)'), h('li', {}, 'Small flat screwdriver, multimeter, wire stripper, side cutters, electrical tape'),
    h('li', {}, 'Chrome or Edge on a laptop or Android phone/tablet (iPhone and iPad cannot use Web Bluetooth)'))),
  section('The app, step by step', h('ol', {}, STEPS.map(([t, d]) => h('li', {}, h('strong', {}, t + ': '), d)))),
  section('Prepare the sonde cable', cableGuide()),
  section('Wiring', wiringDiagram(), h('div', { style: { marginTop: '12px' } }, connectionTable()), h('h3', {}, 'Checks'), wiringChecklist()),
  h('div', { class: 'print-section' }, boosterExplainer()),
  section('Power on & Bluetooth', powerOnGuide()),
  section('Sensor status codes', h('p', { class: 'small' }, 'Shown on each sensor during "Check the sonde", and sent with each reading when status codes are on.'),
    h('table', { class: 'conn' }, h('thead', {}, h('tr', {}, h('th', {}, 'Code'), h('th', {}, 'Meaning'))),
      h('tbody', {}, [0, 1, 2, 3, 4, 5, 6, 7].map(q => h('tr', {}, h('td', { class: 'mono' }, String(q)), h('td', {}, qualityText(q).text))),
        h('tr', {}, h('td', {}, 'other'), h('td', {}, 'Unknown status: no reading. Note the number and ask In-Situ support.'))))),
  section('If something goes wrong', PROBLEMS.filter(k => RULES[k]).map(k => h('div', { class: 'print-problem' },
    h('h3', {}, RULES[k].title), h('p', {}, RULES[k].plain), RULES[k].checks.length ? h('ul', {}, RULES[k].checks.map(c => h('li', {}, c))) : null)),
    h('p', { class: 'small muted' }, 'More in the app: Help & wiring → Troubleshooting, and the AT console log.')),
  section('Record for this site', h('table', { class: 'conn write' }, h('tbody', {},
    blank('Site / name'), blank('Date'), blank('Node ID'), blank('Sonde model and serial'), blank('Config ID'), blank('Readings sent'), blank('Interval'), blank('Set up by'), blank('Notes'))))));
