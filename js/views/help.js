import { h } from '../ui.js';
import { route } from '../app.js';
import { wiringDiagram, connectionTable } from '../wiring.js';
import { RULES } from '../diagnose.js';
import { MODELS, KNOWN_ISSUES, REGISTRY_VERSION } from '../sonde.js';
import { cableGuide, wiringChecklist, exampleSetupFigure, boosterExplainer, powerOnGuide, liabilityText, DRAGINO_MANUAL } from '../guide.js';

const section = (id, title, ...body) => h('div', { class: 'card', id }, h('h2', {}, title), ...body);

route('help', () => h('div', {},
  h('h1', {}, 'Help & wiring'),
  h('p', {}, h('a', { href: '#/guide' }, 'Printable field guide'), h('span', { class: 'muted' }, ': wiring, power-on, the app steps, status codes and troubleshooting on a few pages.')),
  h('nav', { class: 'row small', 'aria-label': 'On this page', style: { marginBottom: '16px' } },
    [['models', 'Supported instruments'], ['cable', 'Cable'], ['wiring', 'Wiring'], ['booster', 'Booster'], ['power', 'Power & Bluetooth'], ['how', 'How it decides'], ['trouble', 'Troubleshooting'], ['legal', 'Disclaimer']]
      .map(([id, t]) => h('a', { href: '#/help', onclick: e => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); } }, t))),
  section('models', 'Supported instruments', modelsTable()),
  section('cable', 'Prepare the sonde cable', cableGuide()),
  section('wiring', 'Wiring', wiringDiagram(), h('div', { style: { marginTop: '12px' } }, connectionTable()),
    exampleSetupFigure(),
    h('h3', { style: { marginTop: '16px' } }, 'Step by step'), wiringChecklist(),
    h('ul', { class: 'small muted' },
      h('li', {}, 'For a USB-TTL cable to the node console: connect GND, TX and RX only, never VCC. If you see FE FF garbage, swap TX and RX.'),
      h('li', {}, 'Terminal order and buttons: ', h('a', { href: DRAGINO_MANUAL, target: '_blank', rel: 'noopener' }, 'Dragino RS485-LB manual'), ' (1.6 Button & LEDs, 1.8 Pin Definitions). Wire colours: Aqua TROLL 500 manual, "Flying Leads Wire Diagram".'))),
  h('div', { id: 'booster' }, boosterExplainer()),
  section('power', 'Power on & Bluetooth', powerOnGuide()),
  section('how', 'How the app decides what to do',
    h('p', {}, 'Setup is driven by fixed rules, not guesswork, so the same situation always produces the same steps:'),
    h('ul', {},
      h('li', {}, h('strong', {}, 'Plan: '), 'from your chosen readings the app computes the exact node settings (one wake-up read + one slot per reading, the byte position of each value, and the slowest LoRaWAN data rate the message fits in). It reads the node’s current settings and only changes what differs.'),
      h('li', {}, h('strong', {}, 'Verify: '), 'every change is read back. A full test reading is then taken exactly as in the field and decoded with the same decoder you download.'),
      h('li', {}, h('strong', {}, 'Recover: '), 'each detectable failure has one safe automatic fix that is tried once (for example re-applying the serial settings when replies are garbled, logging in again if the console locked, or a longer warm-up when the test reading is incomplete), then a checklist for the person on site.'),
      h('li', {}, h('strong', {}, 'Power estimate: '), 'battery life uses Dragino’s figures (8500 mAh, 5 µA sleep, 125 mA transmit) and In-Situ’s (16 mA typical, 45 mA max at 8-36 V), with the assumptions listed under each estimate.'))),
  section('trouble', 'Troubleshooting',
    Object.entries(RULES).filter(([k]) => !['CANCELLED', 'UNKNOWN'].includes(k)).map(([k, r]) => h('details', { style: { marginBottom: '6px' } },
      h('summary', {}, h('strong', {}, r.title), ' ', h('span', { class: 'muted small mono' }, k)),
      h('p', { style: { marginTop: '6px' } }, r.plain), r.checks.length ? h('ol', {}, r.checks.map(c => h('li', {}, c))) : null))),
  section('legal', 'Disclaimer', liabilityText())));

// Every model in the In-Situ register database, with how much of its register table is printed in its manual.
const SCHEME = { 'plc-interface': 'PLC interface', 'native-fixed': 'Fixed table', 'native-sensor-map': 'Sensor map', none: 'No Modbus' };
const clash = m => { const o = MODELS.filter(x => x !== m && x.deviceIds.some(i => m.deviceIds.includes(i))); return o.length ? 'Device ID also printed for ' + o.map(x => x.name).join(', ') + '; the app tells them apart by their registers. ' : ''; };
function modelsTable() {
  const conf = m => { const c = { documented: 0, corrected: 0, inferred: 0 }; m.readings.forEach(r => c[r.confidence]++); return c; };
  return h('div', {},
    h('p', {}, 'The app identifies the instrument from its device ID and uses that model\u2019s register table. Register data: In-Situ Modbus register database, version ' + REGISTRY_VERSION + '. "Inferred" registers are not printed for that model in its manual; "corrected" ones fix a misprint. The scan checks each one before offering it.'),
    h('div', { class: 'tw' }, h('table', { class: 'conn' },
      h('thead', {}, h('tr', {}, ['Instrument', 'Registers', 'Device ID', 'Readings', 'Power while measuring', 'Notes'].map(t => h('th', {}, t)))),
      h('tbody', {}, MODELS.map(m => { const c = conf(m); return h('tr', {},
        h('td', {}, h('strong', {}, m.name)),
        h('td', {}, SCHEME[m.protocol] || m.protocol),
        h('td', {}, m.deviceIds.length ? m.deviceIds.join(' / ') : m.supported ? 'not published (identified from registers)' : '–'),
        h('td', {}, m.supported ? m.readings.length + (c.inferred || c.corrected ? ' (' + [c.inferred && c.inferred + ' inferred', c.corrected && c.corrected + ' corrected'].filter(Boolean).join(', ') + ')' : '') : '–'),
        h('td', { class: 'small' }, m.power ? (m.power.typW * 1000).toFixed(0) + ' mW typical' + (m.power.maxW != null ? ', ' + (m.power.maxW * 1000).toFixed(0) + ' mW max' : '') + (m.power.estimate ? ' (estimate)' : '') : '–'),
        h('td', { class: 'small muted' }, m.supported ? (m.status === 'compatible-unverified' ? 'Registers not yet confirmed on hardware. ' : '') + clash(m) + (m.deviceIdSource || '') : m.note)); })))),
    h('details', { style: { marginTop: '10px' } }, h('summary', {}, 'Known issues in In-Situ\u2019s documents (' + KNOWN_ISSUES.length + ')'),
      h('ul', { class: 'small' }, KNOWN_ISSUES.map(k => h('li', {}, k.text)))));
}
