import { h } from '../ui.js';
import { app, route, VERSION, RELEASED } from '../app.js';
import { supportedModels } from '../sonde.js';
import { startQuick } from './setup.js';
import { bleSupport } from '../transport.js';
import { explain } from '../diagnose.js';
import { listDevices } from '../store.js';

const icon = d => h('span', { class: 'ico', html: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>' });

route('home', (el, { onCleanup }) => {
  const draw = () => el.replaceChildren(build());
  const off = app.on(t => { if (t === 'state') draw(); });
  onCleanup(off); draw();
});

function build() {
  const sup = bleSupport();
  const saved = listDevices().length;
  const practice = h('input', { type: 'checkbox', checked: app.practice, onchange: e => app.setPractice(e.target.checked) });
  return h('div', {},
    h('div', { class: 'hero' },
      h('h1', {}, 'Set up your water-quality sonde'),
      h('p', { class: 'small muted', id: 'appVersion' }, 'Version ' + VERSION + ' · ' + new Date(RELEASED + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) +
        (document.querySelector('meta[name="build"]') ? ' · build ' + document.querySelector('meta[name="build"]').content : '')),
      h('p', { class: 'muted' }, 'This app walks you through connecting an In-Situ instrument (Aqua TROLL, Level TROLL, Rugged TROLL, BaroTROLL or RDO probe) to a Dragino RS485-LB LoRaWAN node, choosing what to measure, and checking that it works. No programming needed.')),
    !sup.ok && !app.practice ? h('div', { class: 'note warn' }, h('strong', {}, explain(sup.why).title + '. '), explain(sup.why).plain, ' You can still try everything in practice mode below.') : null,
    h('div', { class: 'grid three' },
      h('a', { href: '#/setup', class: 'card btn choice' }, icon('<path d="M12 5v14M5 12h14"/>'), h('h3', {}, 'Set up a new sonde'),
        h('p', {}, 'Start here with new hardware. Wiring, pairing, choosing readings and a test, step by step. About 15 minutes.')),
      h('a', { href: '#/systems', class: 'card btn choice' }, icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6"/>'), h('h3', {}, 'Manage a system'),
        h('p', {}, saved ? 'Reconnect to one of your ' + saved + ' saved system' + (saved > 1 ? 's' : '') + ' to check it, change readings or test it.' : 'For a node and sonde that are already wired and paired.')),
      h('a', { href: '#/console', class: 'card btn choice' }, icon('<path d="M4 17l6-5-6-5M12 19h8"/>'), h('h3', {}, 'AT console'),
        h('p', {}, 'For experienced users: type commands to the node directly, with a command reference and Modbus helper.'))),
    h('div', { class: 'card flat row', style: { justifyContent: 'space-between' } },
      h('div', {}, h('strong', {}, 'Experienced user? '), h('span', { class: 'muted' }, 'Quick setup skips the cable, wiring and power-on instructions and lets you jump to any step.')),
      h('button', { onclick: startQuick }, 'Quick setup')),
    h('div', { class: 'card flat' },
      h('label', { class: 'check' }, practice, h('span', {}, h('strong', {}, 'Practice mode'), h('br'),
        h('span', { class: 'muted small' }, 'Use a simulated node and sonde. Good for training or trying the app before the hardware arrives. Nothing is sent over Bluetooth.'))),
      app.practice ? h('label', { class: 'field', style: { maxWidth: '360px', marginTop: '8px' } }, h('span', {}, 'Simulated instrument'),
        h('select', { onchange: e => app.setPracticeModel(e.target.value) }, supportedModels().map(m => h('option', { value: m.id, selected: m.id === app.practiceModel }, m.name)))) : null),
    h('div', { class: 'card flat' }, h('h3', {}, 'You will need'),
      h('ul', {}, h('li', {}, 'Dragino RS485-LB node (US915) with its password sticker'), h('li', {}, 'An In-Situ instrument with Modbus (see Help → Supported instruments) and its cable (bare-wire end, or one you can cut: the app shows how)'),
        h('li', {}, 'An adjustable boost converter (5 V in, 12 V out)'),
        h('li', {}, 'Small flat screwdriver, multimeter, wire stripper, side cutters, electrical tape'),
        h('li', {}, 'Chrome or Edge on a laptop or Android phone/tablet (iPhone/iPad are not supported)'))));
}
