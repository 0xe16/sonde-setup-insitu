// Onboarding wizard. The same wizard runs in "manage" mode for systems that are already wired and paired:
// it then starts at "Check the node" and skips the hands-on steps before it.
import { h, clear, problem, download, fmt, toast, confirmBox } from '../ui.js';
import { app, route, connect, disconnect, runBusy, connectPanel, PRACTICE_EUI, PRACTICE_PIN, rerender, startOverButton, syncHeldButtons, heldLive } from '../app.js';
import { wiringDiagram, connectionTable } from '../wiring.js';
import { parseSticker, isDevEui, isEuiFilter, EUI_MASK, decodeQr, readText } from '../sticker.js';
import { buildLayout, chooseDataRate, sampleSeconds, plan as makePlan, inferConfigured, versionAtLeast, DEFAULTS, checkInterval, intervalText, INTERVAL_MIN, INTERVAL_MAX, OFFLINE_DEFAULT } from '../planner.js';
import { estimatePower, lifeText, ASSUMPTIONS, powerWorking } from '../power.js';
import { cableGuide, boosterExplainer, powerOnGuide, dontPair, WIRING_ITEMS, wiringChecklist, exampleSetupFigure } from '../guide.js';
import { thingsBoardDecoder, ttnFormatter, chirpstackCodec, readingKeys } from '../decoder.js';
import { sondeHealth } from '../diagnose.js';
import { HINTS, RECOMMENDED, getModel, supportedModels, readingName, plcReading } from '../sonde.js';
import * as store from '../store.js';
import { OpError } from '../workflow.js';

const STEPS = [
  { id: 'prepare', title: 'Get ready' },
  { id: 'cable', title: 'Prepare the cable' },
  { id: 'wire', title: 'Wire it up' },
  { id: 'wake', title: 'Power on & pair' },
  { id: 'connect', title: 'Connect to the node' },
  { id: 'node', title: 'Check the node' },
  { id: 'sonde', title: 'Check the sonde' },
  { id: 'readings', title: 'Choose readings' },
  { id: 'program', title: 'Program & test' },
  { id: 'done', title: 'Finished' },
];
const FIRST_MANAGED = STEPS.findIndex(s => s.id === 'node');

let W = fresh('new');
function fresh(mode) {
  return { mode, i: mode === 'manage' ? FIRST_MANAGED : 0, checks: WIRING_ITEMS.map(() => false), boosterSet: null, boosterDone: false,
    ident: { devEui: '', pin: '', appEui: '', appKey: '', remember: false }, node: null, sonde: null, model: null, blockLayout: null, modelOverride: null,
    scan: null, withSerials: false, selected: null, intervalMin: DEFAULTS.intervalMin, warmupMs: DEFAULTS.warmupMs, withQuality: true,   // status codes on by default for new setups (plc7 models only; ignored elsewhere)
    offline: true, cableDone: false,
    plan: null, results: null, test: null, saved: false, nickname: '', auto: {}, quick: false };
}
// Called from "My systems" after connecting.
export function startManage(devEui) {
  W = fresh('manage');
  const rec = store.getDevice(devEui);
  W.ident.devEui = devEui;
  if (rec) Object.assign(W, { intervalMin: rec.intervalMin || W.intervalMin, warmupMs: rec.warmupMs || W.warmupMs, withQuality: !!rec.withQuality, model: rec.model || null, blockLayout: rec.blockLayout || null, offline: rec.offlineValue !== null, nickname: rec.nickname || '' });
  location.hash = '#/setup';
  rerender();
}

const ready = {
  cable: () => W.cableDone,
  wire: () => W.checks.every(Boolean) && W.boosterSet !== null,
  connect: () => !!app.conn,
  node: () => !!W.node && (W.boosterSet !== false || W.boosterDone),
  sonde: () => !!W.sonde && !!getModel(W.model)?.supported,
  readings: () => !!W.scan && W.selected?.size > 0 && layoutOrError().layout,
  program: () => !!W.test,
};
const needsConn = id => STEPS.findIndex(s => s.id === id) >= FIRST_MANAGED && id !== 'done';

let view;
function refresh() { if (view) renderInto(view); }
// Quick setup (experienced users) skips the hands-on instruction steps and lets any step be opened from the list.
const QUICK_SKIP = ['cable', 'wire', 'wake'];
const skipped = i => (W.mode === 'manage' && i < FIRST_MANAGED) || (W.quick && QUICK_SKIP.includes(STEPS[i].id));
const firstStep = () => STEPS.findIndex((_, i) => !skipped(i));
const step1 = (from, dir) => { let i = from + dir; while (i > 0 && i < STEPS.length - 1 && skipped(i)) i += dir; return i; };
const go = i => { W.i = Math.max(firstStep(), Math.min(STEPS.length - 1, i)); refresh(); window.scrollTo({ top: 0 }); };
const canJump = i => !skipped(i) && i !== W.i && (W.quick || W.mode === 'manage' || i < W.i);
// Opened directly, a step may need information from an earlier one: say which, instead of failing.
const NEEDS = {
  program: () => !W.selected?.size ? 'readings' : null,
  done: () => !W.plan ? 'program' : null,
};
export function startQuick() { W = fresh('new'); W.quick = true; W.i = STEPS.findIndex(s => s.id === 'connect'); location.hash = '#/setup'; rerender(); }

route('setup', (el, { onCleanup }) => {
  view = el;
  const off = app.on(t => { if (t === 'lost') refresh(); });
  onCleanup(() => { off(); stopCamera(); });
  renderInto(el);
});

function renderInto(el) {
  clear(el);
  const step = STEPS[W.i];
  const list = h('ol', { class: 'steps', 'aria-label': 'Progress' }, STEPS.map((s, i) => {
    const inner = [h('span', { class: 'n' }, i < W.i && !skipped(i) ? '✓' : i + 1), s.title];
    return h('li', { class: (i < W.i ? 'done' : '') + (i === W.i ? ' current' : '') + (skipped(i) ? ' skipped' : ''), 'aria-current': i === W.i ? 'step' : false },
      canJump(i) ? h('button', { class: 'step-link', onclick: () => go(i), title: 'Go to ' + s.title }, ...inner) : inner);
  }));
  const shown = STEPS.map((_, i) => i).filter(i => !skipped(i));
  const total = shown.length, pos = shown.indexOf(W.i) + 1;
  const body = h('div', { class: 'stepbody' });
  const content = h('section', {},
    h('div', { class: 'mstep' }, 'Step ' + pos + ' of ' + total),
    h('div', { class: 'progress-line' }, h('i', { style: { width: Math.round(pos / total * 100) + '%' } })),
    W.mode === 'manage' && W.i === FIRST_MANAGED ? h('div', { class: 'note info' }, 'Managing an existing system: the wiring and pairing steps are skipped.') : null,
    W.quick && step.id === 'connect' ? h('div', { class: 'note info' }, h('strong', {}, 'Quick setup. '),
      'Hands-on steps skipped. Reminder: node +5V/GND → booster IN, booster set to 12 V → sonde red/black, sonde green → A, blue → B; hold the node button 5 s (green flashes) to switch it on. Click any step on the left to jump to it. ',
      h('button', { class: 'link', onclick: () => { W.quick = false; go(STEPS.findIndex(s => s.id === 'cable')); } }, 'Show the full instructions instead')) : null,
    body);
  el.append(h('div', { class: 'wizard' }, list, content));
  const need = NEEDS[step.id]?.();
  if (need) {
    const ni = STEPS.findIndex(s => s.id === need);
    body.append(h('h2', {}, step.title), h('div', { class: 'note warn' }, 'This step needs "' + STEPS[ni].title + '" first.'), h('button', { class: 'primary', onclick: () => go(ni) }, 'Go to ' + STEPS[ni].title));
    return;
  }
  if (needsConn(step.id) && !app.conn && !(step.id === 'program' && W.test)) {
    body.append(h('h2', {}, step.title), h('div', { class: 'note warn' }, 'The node is not connected. Reconnect to continue from this step.'),
      connectPanel({ devEui: W.ident.devEui, onConnected: () => refresh() }));
    return;
  }
  body.append(RENDER[step.id]());
  const ok = ready[step.id] ? ready[step.id]() : true;
  const back = W.i > firstStep() && step.id !== 'done' ? h('button', { onclick: () => go(step1(W.i, -1)) }, '← Back') : h('span');
  const next = step.id === 'done' ? null : h('button', { class: 'primary big', disabled: !ok, onclick: () => go(step1(W.i, 1)) }, step.id === 'program' ? 'Finish →' : 'Continue →');
  body.append(h('div', { class: 'wiz-nav' }, back, next || h('span')));
  if (step.id === 'node' && !W.node && !W.auto.node) { W.auto.node = true; queueMicrotask(checkNode); }
  if (step.id === 'sonde' && !W.sonde && !W.auto.sonde) { W.auto.sonde = true; queueMicrotask(checkSonde); }
  if (step.id === 'readings' && !W.scan && !W.auto.readings) { W.auto.readings = true; queueMicrotask(runScan); }
  if (step.id === 'program' && !W.plan && !W.auto.program) { W.auto.program = true; queueMicrotask(preparePlan); }
}

// ------------------------------------------------------------------ steps
const RENDER = {
  prepare: () => h('div', {},
    h('h2', {}, 'Get ready'),
    h('p', {}, 'This guide connects the sonde to the Dragino node, programs the node to collect the readings you pick, and checks the result. Plan on about 15 minutes.'),
    h('div', { class: 'grid two' },
      h('div', { class: 'card flat' }, h('h3', {}, 'Hardware'), h('ul', {},
        h('li', {}, 'Dragino RS485-LB node (US915)'), h('li', {}, 'In-Situ instrument (sonde, level logger or RDO probe) and its cable'), h('li', {}, 'Adjustable boost converter (5 V in, 12 V out)'),
        h('li', {}, 'Small flat screwdriver, multimeter, wire stripper, side cutters, electrical tape'),
        h('li', {}, 'Two short pieces of hook-up wire for the booster'))),
      h('div', { class: 'card flat' }, h('h3', {}, 'Information'), h('ul', {},
        h('li', {}, 'The sticker on the node or its box (node ID and password)'),
        h('li', {}, 'This page open in Chrome or Edge on a laptop or Android phone/tablet (iPhone and iPad cannot use Bluetooth here), within a few metres of the node')))),
    app.practice ? h('div', { class: 'note warn' }, 'Practice mode is on: the node and sonde are simulated, so you can click through every step without hardware.') : null,
    h('div', { class: 'card quick' }, h('h3', {}, 'Done this before?'),
      h('p', {}, 'Quick setup skips the cable, wiring and power-on instructions and goes straight to connecting. You can open any step from the list on the left at any time.'),
      h('button', { class: 'primary', onclick: startQuick }, 'Use quick setup'))),

  cable: () => h('div', {},
    h('h2', {}, 'Prepare the cable'),
    cableGuide(),
    h('label', { class: 'check card flat', style: { display: 'flex', marginTop: '16px' } },
      h('input', { type: 'checkbox', checked: W.cableDone, onchange: e => { W.cableDone = e.target.checked; refresh(); } }),
      h('span', {}, h('strong', {}, 'The cable end has bare, labelled wires: red, black, green, blue (white and brown taped off).')))),

  wire: () => {
    const yes = h('button', { class: W.boosterSet === true ? 'primary' : '', onclick: () => { W.boosterSet = true; refresh(); } }, 'Yes, it reads about 12 V');
    const no = h('button', { class: W.boosterSet === false ? 'primary' : '', onclick: () => { W.boosterSet = false; refresh(); } }, 'No / not sure');
    // Ticking does not redraw the page, so an open "How to do this" stays open while working.
    const onToggle = (i, on) => {
      W.checks[i] = on;
      document.querySelectorAll('.checklist > li')[i]?.classList.toggle('done', on);
      const b = document.querySelector('.wiz-nav .primary'); if (b) b.disabled = !ready.wire();
      const c = document.getElementById('wireCount'); if (c) c.textContent = W.checks.filter(Boolean).length + ' of ' + W.checks.length + ' done';
    };
    return h('div', {},
      h('h2', {}, 'Wire it up'),
      h('p', {}, 'The node cannot power the sonde directly: its 5 V output goes through a boost converter, mounted inside the node enclosure, that raises it to about 12 V. The green and blue wires carry the data.'),
      wiringDiagram(),
      exampleSetupFigure(),
      h('details', { class: 'card flat' }, h('summary', {}, 'Connection table (all 6 wires)'), h('div', { style: { marginTop: '10px' } }, connectionTable())),
      h('div', { class: 'note warn', style: { marginTop: '12px' } },
        h('strong', {}, 'Before connecting the sonde\u2019s red wire: '), 'the booster output must be set to about 12 V. Too high can damage the sonde (maximum 36 V); too low and it will not start (minimum 8 V).'),
      boosterExplainer(),
      h('div', { class: 'card flat' }, h('h3', {}, 'Has the booster already been set to 12 V?'),
        h('div', { class: 'row' }, yes, no),
        W.boosterSet === false ? h('p', { class: 'muted small', style: { marginTop: '10px' } },
          'No problem. Connect everything except wire 3 (sonde red to booster OUT+) and tape the red end for now. In "Check the node" the app switches the booster on so you can measure and adjust it.') : null),
      h('div', { class: 'card flat' },
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, 'Checklist: tick each step as you do it'),
          h('span', { class: 'muted small', id: 'wireCount' }, W.checks.filter(Boolean).length + ' of ' + W.checks.length + ' done')),
        h('p', { class: 'muted small' }, 'Open "How to do this" under any step for the details.'),
        wiringChecklist(W.checks, onToggle)));
  },

  wake: () => h('div', {},
    h('h2', {}, 'Power on & pair'),
    powerOnGuide(),
    h('div', { class: 'note info' }, 'The node’s Bluetooth name is its node ID, a 16-character code starting with A84041. You will enter or scan it in the next step.')),

  connect: renderConnect,

  node: () => {
    const out = h('div');
    if (!W.node) return h('div', {}, h('h2', {}, 'Check the node'), h('p', {}, 'Reading the node details…'), out,
      h('button', { onclick: checkNode }, 'Check again'));
    const n = W.node, inf = W.node.inferred;
    const eui = n.devEui || app.conn?.devEui;
    const mismatch = eui && W.ident.devEui && !eui.includes(W.ident.devEui.toUpperCase()) && !app.practice;
    return h('div', {},
      h('h2', {}, 'Check the node'),
      h('div', { class: 'note ok' }, 'The node answers and accepted the password. Serial settings for the sonde (19200 baud, 8 data bits, even parity, 1 stop bit) are set.'),
      h('div', { class: 'card' }, h('h3', {}, 'Dragino node'), h('dl', { class: 'kv' },
        h('dt', {}, 'Node ID'), h('dd', {}, h('code', {}, eui || 'unknown')),
        h('dt', {}, 'Firmware'), h('dd', {}, n.version || 'unknown', ' ',
          n.version ? (versionAtLeast(n.version, '1.3.0') ? h('span', { class: 'badge ok' }, 'offline data logging supported') : h('span', { class: 'badge warn' }, 'older than 1.3.0: no offline data log')) : null),
        h('dt', {}, 'Battery'), h('dd', {}, n.batteryV ? n.batteryV.toFixed(3) + ' V' + (n.batteryFromTest ? ' (from the test reading)' : '') : h('span', { class: 'muted' }, 'Shown after the test reading')),
        h('dt', {}, 'Reporting interval'), h('dd', {}, inf.intervalMin ? intervalText(inf.intervalMin) : 'unknown'),
        h('dt', {}, 'Already collecting'), h('dd', {}, inf.readings.length ? inf.readings.map(u => readingName(getModel(inf.model), u)).join(', ') + (inf.model ? ' (' + getModel(inf.model).name + ')' : '') : inf.addresses.length ? 'registers ' + inf.addresses.map(a => a + 1).join(', ') + ' (model not recognised)' : 'nothing yet'))),
      mismatch ? h('div', { class: 'note warn' }, 'This node reports node ID ' + eui + ', but you entered ' + W.ident.devEui + '. Make sure you are connected to the right node.') : null,
      inf.addresses.length && W.mode === 'new' ? h('div', { class: 'note info' }, 'This node is already set up to collect readings. Continuing will replace that setup with your new choices.') : null,
      n.batteryV && n.batteryV < 3.3 ? h('div', { class: 'note warn' }, 'The battery is low (' + n.batteryV.toFixed(2) + ' V). Readings may fail when the booster draws current.') : null,
      W.boosterSet === false ? boosterPanel() : null,
      h('details', {}, h('summary', {}, 'All node settings (technical)'), h('pre', { class: 'code' }, (n.cfgLines || []).join('\n') || '(the node did not list its settings)')),
      out);
  },

  sonde: () => {
    if (!W.sonde) return h('div', {}, h('h2', {}, 'Check the sonde'), h('p', {}, 'Talking to the sonde…'), h('button', { onclick: checkSonde }, 'Check again'));
    const s = W.sonde, m = getModel(W.model);
    const issues = sondeHealth({ externalV: s.supplyV });
    const HOW = {
      'device-id': 'by its device ID (' + s.deviceId + ')',
      'device-id+registers': 'by its device ID (' + s.deviceId + ', shared by ' + s.candidates.map(c => getModel(c).name).join(' and ') + ') and its register blocks',
      'plc-probe': 'by its registers: device ID ' + s.deviceId + ' is not in the register database, but it answers the Aqua TROLL 500-800 interface',
      'register-probe': 'by its registers: device ID ' + s.deviceId + ' is not in the register database',
      override: 'by you',
    };
    const SCHEME = { 'plc-interface': 'Modbus PLC interface (sensor discovery + one block per parameter)', 'native-fixed': 'Fixed register table (blocks at 38, 46, 54, …)', 'native-sensor-map': 'Sensor map (fixed register area per built-in sensor)' };
    const pick = h('select', { 'aria-label': 'Model' }, h('option', { value: '' }, 'Choose the model…'),
      supportedModels().map(x => h('option', { value: x.id, selected: x.id === W.model }, x.name)));
    const override = h('div', { class: 'row', style: { marginTop: '8px' } }, pick,
      h('button', { onclick: () => { if (!pick.value) return; W.modelOverride = pick.value; W.sonde = null; W.auto.sonde = false; refresh(); } }, 'Use this model'));
    if (!m) return h('div', {},
      h('h2', {}, 'Check the sonde'),
      h('div', { class: 'note warn' }, h('strong', {}, 'The sonde answered, but its model was not recognised. '),
        'Device ID ' + s.deviceId + ' is not in the register database and its registers did not match a known model. Choose the model printed on the instrument:'),
      override);
    return h('div', {},
      h('h2', {}, 'Check the sonde'),
      h('div', { class: 'note ok' }, 'The sonde answered over RS485. Wiring, power and serial settings are working.'),
      h('div', { class: 'card' }, h('h3', {}, m.name), h('dl', { class: 'kv' },
        h('dt', {}, 'Identified'), h('dd', {}, HOW[s.how] || s.how),
        h('dt', {}, 'Serial number'), h('dd', {}, h('strong', {}, String(s.serial))),
        h('dt', {}, 'Firmware'), h('dd', {}, s.firmware, ' ', s.fwOk ? null : h('span', { class: 'badge warn' }, 'below ' + s.minFirmware + ' listed for this model')),
        h('dt', {}, 'Registers'), h('dd', {}, SCHEME[m.protocol] || m.protocol),
        h('dt', {}, 'Supply voltage'), h('dd', {}, s.supplyV ? s.supplyV.toFixed(2) + ' V ' : 'not reported by this model ',
          s.supplyV ? h('span', { class: 'badge ' + (s.supplyV >= 9 && s.supplyV <= 36 ? 'ok' : 'warn') }, s.supplyV >= 9 ? 'OK' : 'low') : null))),
      h('p', { class: 'muted' }, 'Check that the model and serial number match the label on the instrument.'),
      !s.fwOk ? h('div', { class: 'note warn' }, 'The manual lists firmware ' + s.minFirmware + ' or later for this model\u2019s Modbus interface. The scan in the next step shows whether it works on this firmware; if readings are missing, update the firmware with VuSitu.') : null,
      m.ownBattery ? h('div', { class: 'note' }, 'This instrument also has its own internal battery. Powering it from the node during readings saves that battery.') : null,
      m.status === 'compatible-unverified' || m.status === 'generic' ? h('div', { class: 'note warn' }, 'This model\u2019s Modbus registers have not been checked on real hardware (' + (m.note || 'see the register database') + ').') : null,
      issues.map(i => h('div', { class: 'note warn' }, h('strong', {}, i.title + ': '), i.plain, ' ', i.detail)),
      h('details', {}, h('summary', {}, 'Wrong model?'), h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Choose the model printed on the instrument. The app then uses that model\u2019s register table.'), override));
  },

  readings: renderReadings,
  program: renderProgram,
  done: renderDone,
};

// ------------------------------------------------------------------ identify (sticker scan)
let camStream = null, camTimer = null;
function stopCamera() { clearInterval(camTimer); camTimer = null; camStream?.getTracks().forEach(t => t.stop()); camStream = null; }

function applySticker(found, out) {
  const got = [];
  for (const k of ['devEui', 'pin', 'appEui', 'appKey']) if (found[k]) { W.ident[k] = found[k]; got.push({ devEui: 'device ID', pin: 'password', appEui: 'AppEUI', appKey: 'AppKey' }[k]); }
  if (!got.length) { out.replaceChildren(h('div', { class: 'note warn' }, 'Nothing recognisable was found. Try again closer and in good light, or type the details below.')); return false; }
  toast('Found ' + got.join(', ')); refresh(); return true;
}

function renderConnect() {
  const out = h('div');
  const camBox = h('div');
  const field = (label, key, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label),
    h('input', { type: 'text', id: 'id_' + key, value: W.ident[key], autocomplete: 'off', spellcheck: 'false', ...attrs,
      oninput: e => { W.ident[key] = key === 'pin' ? e.target.value : e.target.value.replace(/[\s:-]/g, '').toUpperCase(); updNext(); } }));
  const updNext = () => { const b = document.getElementById('btnConnect'); if (b) b.disabled = !canConnect(); };
  const canConnect = () => isEuiFilter(W.ident.devEui) && !!W.ident.pin;
  const connected = app.conn && (!W.ident.devEui || (app.conn.devEui || '').includes(W.ident.devEui.toUpperCase()) || app.practice);
  const connOut = h('div');
  const btn = h('button', { id: 'btnConnect', class: 'primary big', disabled: !canConnect(), onclick: async () => {
    connOut.replaceChildren();
    const c = await runBusy('Connecting to the node', b => connect({ devEui: W.ident.devEui, pin: W.ident.pin, signal: b.signal, progress: t => b.update(t) }),
      { target: connOut, estimate: '10-20 s', onRetry: () => btn.click() });
    syncHeldButtons(btn, again); updNext();
    if (!c) return;
    store.setPin(c.devEui || W.ident.devEui, W.ident.remember ? W.ident.pin : '');
    if (c.devEui && W.ident.devEui && !c.devEui.includes(W.ident.devEui.toUpperCase()) && !app.practice) toast('Note: the node reports node ID ' + c.devEui, 5000);
    if (c.devEui) W.ident.devEui = c.devEui; go(W.i + 1);
  } }, heldLive() ? 'Try the password again' : 'Connect');
  const again = startOverButton(() => { syncHeldButtons(btn, again); btn.click(); });

  const scanBtn = h('button', { onclick: async () => {
    stopCamera(); out.replaceChildren();
    if (!navigator.mediaDevices?.getUserMedia) { out.replaceChildren(h('div', { class: 'note warn' }, 'This browser cannot open the camera live. Use "Take or choose a photo" or type the details.')); return; }
    try { camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
    catch { out.replaceChildren(h('div', { class: 'note warn' }, 'Camera permission was refused or no camera is available. Use "Take or choose a photo of the sticker" or type the details.')); return; }
    const video = h('video', { autoplay: true, playsinline: true, muted: true });
    video.srcObject = camStream;
    camBox.replaceChildren(h('div', { class: 'cam' }, video, h('div', { class: 'frame' })),
      h('p', { class: 'muted small' }, 'Point the camera at the QR code on the sticker.'), h('button', { onclick: () => { stopCamera(); camBox.replaceChildren(); } }, 'Stop camera'));
    camTimer = setInterval(async () => {
      if (!video.videoWidth) return;
      try { const txt = await decodeQr(video); if (txt) { stopCamera(); camBox.replaceChildren(); applySticker(parseSticker(txt), out); } } catch { /* keep trying */ }
    }, 400);
  } }, 'Scan the QR code live');

  // Photo of the sticker: QR code first, then the printed text (OCR). What was read is shown for checking.
  const fileIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden', onchange: async e => {
    const f = e.target.files[0]; if (!f) return; e.target.value = '';
    const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
    out.replaceChildren(h('p', { class: 'muted' }, 'Looking for a QR code…'));
    let txt = null; try { txt = await decodeQr(img); } catch {}
    if (txt && applySticker(parseSticker(txt), out)) return;
    const status = h('p', { class: 'muted' }, 'No QR code, reading the printed text (the first time downloads about 10 MB)…');
    const bar = h('div', { class: 'bar' }, h('i'));
    out.replaceChildren(status, bar);
    let text = '';
    try { text = await readText(img, (st, p) => { status.textContent = 'Reading the printed text: ' + st + '…'; bar.firstChild.style.width = Math.round(p * 100) + '%'; }); }
    catch (err) { out.replaceChildren(h('div', { class: 'note warn' }, 'Could not read the photo (' + err.message + '). This needs an internet connection the first time. Please type the details below.')); return; }
    showRead(text);
  } });
  // Show the recognised text so the user can check it, fix a character and re-apply.
  const showRead = text => {
    const ta = h('textarea', { rows: 6, class: 'mono', 'aria-label': 'Text read from the photo' }, text.trim());
    const found = parseSticker(text);
    const names = { devEui: 'Device ID', pin: 'Password', appEui: 'AppEUI', appKey: 'AppKey' };
    const got = Object.keys(names).filter(k => found[k]);
    for (const k of got) W.ident[k] = found[k];
    out.replaceChildren(h('div', { class: got.length ? 'note ok' : 'note warn' },
      got.length ? ['Read from the photo: ', h('strong', {}, got.map(k => names[k]).join(', ')), '. Check them against the sticker below before connecting.']
        : 'The text was read, but no device ID was recognised. Fix it below and press "Use this text", or type the details.'),
      h('details', { open: !got.length }, h('summary', {}, 'What the app read'), ta,
        h('button', { style: { marginTop: '6px' }, onclick: () => showRead(ta.value) }, 'Use this text')));
    if (got.length) { toast('Read ' + got.map(k => names[k]).join(', ')); refreshIdentify(); }
  };
  // Refresh only the typed fields, keeping the "What the app read" box.
  const refreshIdentify = () => {
    for (const k of ['devEui', 'pin', 'appEui', 'appKey']) { const el = document.getElementById('id_' + k); if (el) el.value = W.ident[k] || ''; }
    updNext();
  };

  return h('div', {},
    h('h2', {}, 'Connect to the node'),
    connected ? h('div', { class: 'note ok' }, 'Connected to ', h('code', {}, app.conn.label), '. Press Continue.') : null,
    h('p', {}, 'The app needs the node ID to find the node, and its password to send commands. Both are on the sticker on the node or inside the box lid. (The sticker may call the node ID "DevEUI".) You can type just the last few characters of the node ID.'),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => fileIn.click() }, 'Take or choose a photo of the sticker'), scanBtn, fileIn,
      app.practice ? h('button', { onclick: () => applySticker({ devEui: PRACTICE_EUI, pin: PRACTICE_PIN }, out) }, 'Use the practice sticker') : null),
    camBox, out,
    h('div', { class: 'card flat', style: { marginTop: '16px' } },
      h('h3', {}, 'Or type them in'),
      h('div', { class: 'grid two' },
        field('Node ID (all or part)', 'devEui', { class: 'mono', placeholder: EUI_MASK + ', or the last 4', maxlength: 23 }),
        field('Password', 'pin', { placeholder: 'from the sticker', type: 'password' })),
      showPassword('id_pin'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: W.ident.remember, onchange: e => { W.ident.remember = e.target.checked; } }),
        h('span', {}, 'Remember the password in this browser ', h('span', { class: 'muted small' }, '(unencrypted, this computer only)'))),
      h('details', {}, h('summary', {}, 'Network keys (optional, for registering the node with The Things Network later)'),
        h('div', { class: 'grid two', style: { marginTop: '10px' } }, field('AppEUI / JoinEUI', 'appEui', { class: 'mono' }), field('AppKey', 'appKey', { class: 'mono', type: 'password' })),
        h('p', { class: 'muted small' }, 'These are only kept until you close the page, and shown again on the last step.'))),
    !isEuiFilter(W.ident.devEui) ? h('div', { class: 'note warn' }, 'The node ID uses only 0-9 and A-F, up to 16 characters.') : W.ident.devEui && !isDevEui(W.ident.devEui) ? h('p', { class: 'muted small' }, 'Part of the node ID is fine: the app finds the full ID when it connects.') : null,
    connected ? null : h('div', { class: 'card', style: { marginTop: '16px' } },
      h('h3', {}, 'Connect'),
      h('ol', { class: 'howto' },
        h('li', {}, 'If more than a minute has passed since you switched the node on, press its button briefly (1-3 s, blue blink) to turn Bluetooth back on.'),
        h('li', {}, 'Press ', h('strong', {}, 'Connect'), ' below. A list of nearby nodes appears. ', W.ident.devEui && !app.practice ? ['Pick the one whose name contains ', h('code', {}, W.ident.devEui)] : 'Pick your node (the name on its sticker)', ' and press ', h('strong', {}, 'Pair'), '.'),
        h('li', {}, 'The app logs in with the password automatically.')),
      dontPair(), h('div', { class: 'row' }, btn, again), canConnect() ? null : h('p', { class: 'muted small' }, 'Fill in the node ID (or part of it) and the password first.'), connOut));
}

// ------------------------------------------------------------------ actions
async function checkNode() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const target = document.querySelector('.stepbody');
  const res = await runBusy('Checking the node', async b => {
    const info = await wf.nodeInfo({ signal: b.signal });
    b.update('Setting up the serial link to the sonde…');
    await wf.ensureSerial({ signal: b.signal });
    return info;
  }, { target, estimate: '15-30 s', onRetry: checkNode });
  if (!res) return;
  W.node = { ...res, inferred: inferConfigured(res.cfg, W.model) };
  if (W.mode === 'manage' && W.node.inferred.model) W.model ||= W.node.inferred.model;
  if (W.mode === 'manage' && !W.selected && W.node.inferred.readings.length) W.selected = new Set(W.node.inferred.readings);
  if (W.mode === 'manage' && W.node.inferred.intervalMin) W.intervalMin = W.node.inferred.intervalMin;
  refresh();
}

function boosterPanel() {
  const wf = app.conn.wf;
  const on = wf.powerRestore !== null;
  return h('div', { class: 'card' }, h('h3', {}, 'Set the booster to 12 V'),
    W.boosterDone ? h('div', { class: 'note ok' }, 'Booster set. Now connect the sonde’s red wire to booster OUT+ (wire 3).') :
      [h('ol', { class: 'howto' },
        h('li', {}, 'Make sure the sonde’s red wire (wire 3) is still taped off, not connected.'),
        h('li', {}, 'Press the button below. The node switches its 5 V output on and keeps it on.'),
        h('li', {}, 'Measure between booster OUT+ and OUT- with the multimeter (DC volts).'),
        h('li', {}, 'Turn the small adjustment screw on the booster until it reads 12 V (11.5-12.5 V is fine).'),
        h('li', {}, 'Press "Done" (power switches back off), then connect the sonde’s red wire to booster OUT+.')),
      h('div', { class: 'row' },
        h('button', { class: on ? '' : 'primary', disabled: on, onclick: async () => { await runBusy('Switching the booster on', b => wf.powerOn({ signal: b.signal }), { target: document.querySelector('.stepbody') }); refresh(); } }, on ? 'Booster is on' : 'Switch booster on'),
        h('button', { class: on ? 'primary' : '', disabled: !on, onclick: async () => { const ok = await wf.powerRestoreNow(); if (!ok) toast('Could not switch power back. Try again.'); W.boosterDone = ok; refresh(); } }, 'Done, it reads 12 V'))]);
}

async function checkSonde() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const target = document.querySelector('.stepbody');
  const res = await runBusy('Checking the sonde', async b => {
    await wf.powerOn({ signal: b.signal });
    const info = await wf.sondeInfo({ signal: b.signal, modelOverride: W.modelOverride });
    const m = getModel(info.modelId);
    // Supply voltage, where the instrument reports it (parameter 32 on Aqua TROLL 500-800).
    const ext = m ? (m.readings.find(r => r.pid === 32) || (m.protocol === 'plc-interface' ? plcReading(32) : null)) : null;
    let supplyV = null;
    if (ext) { b.update('Measuring the sonde supply voltage…', null); const v = await wf.readReading(m, ext, { signal: b.signal }); supplyV = v.error ? null : v.value; }
    return { ...info, supplyV };
  }, { target, estimate: '30-90 s', onRetry: checkSonde });
  if (!res) return;
  if (W.model !== res.modelId) { W.scan = null; W.selected = W.mode === 'manage' ? W.selected : null; W.auto.readings = false; W.plan = null; W.auto.program = false; }
  W.sonde = res; W.model = res.modelId; W.blockLayout = res.blockLayout;
  refresh();
}

async function runScan() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const target = document.querySelector('.stepbody');
  const items = await runBusy('Scanning the sonde sensors', async b => {
    await wf.powerOn({ signal: b.signal });
    return wf.scan({ signal: b.signal, withSerials: W.withSerials, modelId: W.model });
  }, { target, estimate: W.withSerials ? '3-5 min' : '1-3 min', onRetry: runScan });
  if (!items) return;
  W.scan = items;
  W.blockLayout ||= items.find(i => !i.error && i.layout)?.layout || null;
  if (!W.selected) {                         // first reading of each recommended parameter
    const ok = items.filter(i => !i.error), pick = [];
    for (const pid of RECOMMENDED) { const it = ok.find(i => i.id === pid); if (it) pick.push(it.uid); }
    W.selected = new Set(pick.length ? pick : ok.slice(0, 3).map(i => i.uid));
  }
  W.plan = null; W.auto.program = false;
  refresh();
}

async function retryReading(uid) {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const m = getModel(W.model), i = W.scan.findIndex(x => x.uid === uid);
  const r = W.scan[i]; const reading = m.readings.find(x => x.uid === uid) || plcReading(r.id);
  const it = await runBusy('Reading ' + r.name + ' again', async b => { await wf.powerOn({ signal: b.signal }); return wf.readReading(m, reading, { signal: b.signal, withSerial: W.withSerials }); },
    { target: document.querySelector('.stepbody'), estimate: '15-30 s' });
  if (it) W.scan[i] = it;
  refresh();
}

function layoutOrError() {
  try {
    const layout = buildLayout({ model: W.model, readings: [...(W.selected || [])], withQuality: W.withQuality, blockLayout: W.blockLayout });
    return { layout, rate: chooseDataRate(layout.totalBytes) };
  } catch (e) { return { error: e }; }
}

function renderReadings() {
  if (!W.scan) return h('div', {}, h('h2', {}, 'Choose readings'), h('p', {}, 'Scanning the sonde to see which sensors are installed…'),
    h('button', { onclick: runScan }, 'Scan again'));
  // Readings the sonde refused (Modbus exception, or a block for another parameter) are not on this instrument.
  // Readings that got no answer in time are unknown: shown with a retry, never hidden.
  const card = it => {
    const q = it.quality;
    const cb = h('input', { type: 'checkbox', checked: W.selected.has(it.uid), disabled: !!it.error, 'aria-label': it.name, onchange: e => {
      e.target.checked ? W.selected.add(it.uid) : W.selected.delete(it.uid); W.plan = null; W.auto.program = false; refresh(); } });
    return h('label', { class: 'param' + (it.error ? ' err' : '') }, cb,
      h('div', { class: 'nm' }, it.name),
      it.noAnswer ? [h('div', { class: 'hint ic-warn' }, 'No answer in time. This does not mean the sensor is missing.'),
        h('button', { type: 'button', style: { marginTop: '6px' }, onclick: e => { e.preventDefault(); retryReading(it.uid); } }, 'Try this one again')]
      : it.error ? h('div', { class: 'hint' }, 'Not on this instrument') :
        [h('div', { class: 'val' }, fmt(it.value), ' ', h('span', { class: 'small muted' }, it.unit)),
          h('span', { class: 'badge ' + (q.ok ? 'ok' : 'warn'), title: q.detail || '' }, q.text),
          !q.ok ? h('div', { class: 'hint muted small' }, q.detail) : null,
          it.rechecked && it.qualityCode === 4 ? h('div', { class: 'hint' }, 'Still warming up after a second read 15 s later. Some sensors need longer; this does not mean it is broken.') : null],
      HINTS[it.id] && !it.absent ? h('div', { class: 'hint', style: { marginTop: '6px' } }, HINTS[it.id]) : null,
      it.sensorSerial ? h('div', { class: 'hint' }, 'Sensor S/N ' + it.sensorSerial) : null);
  };
  const absent = W.scan.filter(i => i.absent), shownItems = W.scan.filter(i => !i.absent);
  const noAnswer = W.scan.filter(i => i.noAnswer);
  const cards = [h('div', { class: 'params' }, shownItems.map(card)),
    absent.length ? h('details', { class: 'card flat', style: { marginTop: '12px' } }, h('summary', {}, 'Not on this instrument (' + absent.length + ')'),
      h('p', { class: 'small muted' }, 'The sonde said these are not available. That is normal when a sensor is not fitted.'), h('div', { class: 'params' }, absent.map(card))) : null];
  const { layout, rate, error } = layoutOrError();
  const changed = () => { W.plan = null; W.auto.program = false; refresh(); };
  const PRESETS = [5, 10, 15, 20, 30, 60, 120, 360, 720, 1440];
  const isPreset = PRESETS.includes(W.intervalMin) && !W.customInterval;
  const interval = h('select', { onchange: e => { if (e.target.value === 'custom') { W.customInterval = true; refresh(); return; } W.customInterval = false; W.intervalMin = +e.target.value; changed(); } },
    PRESETS.map(m => h('option', { value: m, selected: isPreset && m === W.intervalMin }, intervalText(m).replace(/^every/, 'Every'))),
    h('option', { value: 'custom', selected: !isPreset }, 'Custom…'));
  const intErr = h('div', { class: 'field-error', role: 'alert' });
  const unit = h('select', { 'aria-label': 'Unit' }, h('option', { value: 'min' }, 'minutes'), h('option', { value: 'h' }, 'hours'));
  const custom = h('input', { type: 'number', inputmode: 'decimal', min: 1, step: 'any', value: W.intervalMin, 'aria-label': 'Custom interval', style: { maxWidth: '140px' } });
  const applyCustom = () => {
    const r = checkInterval(custom.value, unit.value, layout, W.warmupMs);
    if (!r.ok) { intErr.textContent = r.error; custom.setAttribute('aria-invalid', 'true'); return; }
    intErr.textContent = ''; custom.removeAttribute('aria-invalid'); W.intervalMin = r.minutes; changed();
  };
  custom.addEventListener('change', applyCustom); unit.addEventListener('change', applyCustom);
  const warm = h('input', { type: 'number', min: 2, max: 60, step: 1, value: W.warmupMs / 1000, onchange: e => { W.warmupMs = Math.max(2, Math.min(60, Math.round(+e.target.value) || 8)) * 1000; changed(); } });
  const anyBadQuality = W.scan.some(i => !i.error && !i.quality.ok);
  return h('div', {},
    h('h2', {}, 'Choose readings'),
    h('p', {}, 'The sonde reported ' + (W.scan.length - absent.length) + ' measurements. Tick the ones to send. Common choices are pre-selected.'),
    noAnswer.length ? h('div', { class: 'note warn' }, noAnswer.length + ' reading' + (noAnswer.length > 1 ? 's' : '') + ' got no answer in time. Press "Try this one again" on each, or "Scan again".') : null,
    anyBadQuality ? h('div', { class: 'note info' }, 'Some sensors show a status warning. That is normal for a sonde sitting in air: dissolved oxygen, pH, ORP and turbidity only make sense in water and after calibration.') : null,
    h('div', { class: 'row', style: { marginBottom: '12px' } },
      h('button', { onclick: () => { W.selected = new Set(W.scan.filter(i => !i.error).map(i => i.uid)); W.plan = null; W.auto.program = false; refresh(); } }, 'Select all'),
      h('button', { onclick: () => { W.selected = new Set(); refresh(); } }, 'Clear'),
      h('button', { onclick: () => { W.scan = null; W.auto.readings = false; refresh(); } }, 'Scan again'),
      SHOW_SERIAL_OPTION && getModel(W.model)?.protocol === 'plc-interface' ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: W.withSerials, onchange: e => {
        W.withSerials = e.target.checked;
        if (W.withSerials && !W.scan.some(i => i.sensorSerial)) { W.scan = null; W.auto.readings = false; refresh(); }   // scan again now, with serials
      } }), h('span', { class: 'small' }, 'Show each sensor\u2019s serial number (scans again, slower)')) : null),
    cards,
    h('div', { class: 'card', style: { marginTop: '16px' } },
      h('h3', {}, 'How often to send'),
      h('label', { class: 'field', style: { maxWidth: '320px' } }, h('span', {}, 'Reporting interval'), interval),
      !isPreset ? h('div', { class: 'field' }, h('span', { class: 'flabel' }, 'Custom interval (' + INTERVAL_MIN + ' min to 24 h)'),
        h('div', { class: 'row' }, custom, unit, h('span', { class: 'muted small' }, 'Now: ' + intervalText(W.intervalMin) + ' (' + Math.round(1440 / W.intervalMin * 10) / 10 + ' readings a day)')), intErr) : null,
      h('details', {}, h('summary', {}, 'Advanced'),
        h('label', { class: 'field', style: { maxWidth: '320px', marginTop: '10px' } }, h('span', {}, 'Sonde warm-up before each reading (seconds)'), warm),
        W.blockLayout !== 'plc7' ? h('p', { class: 'small muted' }, 'Status codes cannot be sent with this instrument\u2019s register layout (the status is not next to the value), so only values are sent.') :
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: W.withQuality, onchange: e => { W.withQuality = e.target.checked; changed(); } }),
          h('span', {}, 'Also send each sensor’s status code (2 extra bytes per reading)')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: W.offline, onchange: e => { W.offline = e.target.checked; changed(); } }),
          h('span', {}, 'Mark offline sensors with ' + OFFLINE_DEFAULT + ' instead of 0 ', h('span', { class: 'muted small' },
            '(writes the sonde’s "off-line value" setting, so an unplugged sensor cannot be mistaken for a real 0 reading; dashboards show it as <reading>_offline)')))),
      error ? h('div', { class: 'note bad' }, error.message) : layout ? [h('div', { class: 'note' },
        h('strong', {}, W.selected.size + ' reading' + (W.selected.size === 1 ? '' : 's') + ', ' + layout.totalBytes + '-byte message. '), rate.note,
        ' Each reading cycle keeps the sonde powered for about ' + sampleSeconds(layout, W.warmupMs) + ' s.'), powerSummary(layout, rate, W)] : null));
}

// Battery estimate shown with the payload. Same numbers go into the saved record and exports.
export function powerSummary(layout, rate, { intervalMin, warmupMs }) {
  const e = estimatePower(layout, rate, { intervalMin, warmupMs });
  const a = ASSUMPTIONS;
  return h('div', { class: 'card flat power' },
    h('h3', {}, 'Power use (estimate)'),
    h('div', { class: 'stats' },
      h('div', {}, h('span', { class: 'big' }, lifeText(e.daysTyp)), h('span', { class: 'muted small' }, 'battery life, typical')),
      e.maxPublished ? h('div', {}, h('span', { class: 'big' }, lifeText(e.daysMax)), h('span', { class: 'muted small' }, 'if the sonde draws its maximum'))
        : h('div', {}, h('span', { class: 'big' }, '–'), h('span', { class: 'muted small' }, 'worst case: maximum current not published for this model')),
      h('div', {}, h('span', { class: 'big' }, e.mahPerDay.toFixed(1) + ' mAh'), h('span', { class: 'muted small' }, 'per day (' + (e.mahPerReading * 1000).toFixed(0) + ' µAh per reading)')),
      h('div', {}, h('span', { class: 'big' }, e.maxPublished ? e.peakMaTyp + '-' + e.peakMaMax + ' mA' : e.peakMaTyp + ' mA'), h('span', { class: 'muted small' }, 'battery current while the sonde is on'))),
    e.overBatteryLimit ? h('p', { class: 'small ic-warn' }, (e.maxPublished ? 'At its maximum the sonde' : 'The sonde') + ' can draw more than the battery’s rated ' + a.batteryMaxMa + ' mA continuous current. Short readings are fine; avoid long warm-up times, and expect readings to fail first when the battery is cold or nearly empty.') : null,
    !e.fairUseOk ? h('p', { class: 'small ic-warn' }, 'About ' + e.airtimePerDayS + ' s of radio time per day: above The Things Network’s 30 s/day fair-use limit. Choose a longer interval or fewer readings if you use TTN.') : null,
    h('details', { class: 'small' }, h('summary', {}, 'How this is worked out'),
      h('div', { class: 'tw' }, h('table', { class: 'conn working' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Step'), h('th', {}, 'Working'), h('th', {}, 'Result'))),
        h('tbody', {}, powerWorking(e).map(([k, w, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'mono' }, w), h('td', { class: 'mono' }, v)))))),
      h('ul', { class: 'muted' },
        h('li', {}, 'Battery current comes from power, not from the sonde current directly: the sonde\u2019s power (V × I) is drawn from the ' + a.batteryV + ' V battery through two converters, the node\u2019s 5 V output and the booster. ' + Math.round(a.boostEfficiency * 100) + '% is the assumed efficiency of the two together.'),
        h('li', {}, 'The sonde is on for ' + e.sondeOnS + ' s per reading: the warm-up time plus the longest the node waits for each reply. Replies usually come sooner, so this errs on the safe side.'),
        h('li', {}, 'The sonde\u2019s own sleep current does not count: the node switches its external power off between readings.'),
        h('li', {}, 'Sonde power: ' + e.power.source + '. ' + (e.maxPublished ? 'The worst case repeats the same steps with the maximum figure.' : 'No maximum is published, so no worst case is shown.') + ' Transmit current is for full 20 dBm power. With adaptive data rate on, the slowest rate (SF10) is assumed.'),
        h('li', {}, 'Figures: Dragino (8500 mAh battery, ' + a.sleepUa + ' µA sleep, ' + a.txMa + ' mA transmit), In-Situ (this model\u2019s specification, above). Estimates: converter efficiency, node awake current, receive windows, ' + Math.round(a.usableFraction * 100) + '% usable capacity. Real life also depends on temperature, signal and battery age.'))));
}

// ------------------------------------------------------------------ program & test
async function preparePlan() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const desired = desiredNow();
  const res = await runBusy('Comparing with the current node settings', b => wf.readCurrent(desired, { signal: b.signal }),
    { target: document.querySelector('.stepbody'), estimate: '20-60 s', onRetry: preparePlan });
  if (!res) return;
  W.plan = makePlan(res.map, desired); W.results = null; W.test = null;
  refresh();
}
const desiredNow = () => ({ model: W.model, blockLayout: W.blockLayout, readings: [...W.selected], intervalMin: W.intervalMin, warmupMs: W.warmupMs, withQuality: W.withQuality, offlineValue: W.offline ? OFFLINE_DEFAULT : null });

const ICON = { kept: ['–', 'ic-keep', 'Already set'], verified: ['✓', 'ic-ok', 'Set and checked'], sent: ['✓', 'ic-ok', 'Set'], unverified: ['!', 'ic-warn', 'Set, but readback looked different'], skipped: ['!', 'ic-warn', 'Skipped (optional)'], failed: ['✗', 'ic-bad', 'Failed'] };

function planList(showCmds) {
  const res = new Map((W.results || []).map(r => [r.set, r]));
  const groups = [];
  for (const st of W.plan.steps) { let g = groups.find(x => x.name === st.group); if (!g) groups.push(g = { name: st.group, steps: [] }); g.steps.push(st); }
  return h('ul', { class: 'plan' }, groups.map(g => [h('h4', {}, g.name), g.steps.map(st => {
    const r = res.get(st.set);
    const [ic, cls, tip] = r ? ICON[r.status] : st.action === 'keep' ? ICON.kept : ['○', 'ic-keep', 'Will be set'];
    return h('li', {}, h('span', { class: 'st ' + cls, title: tip, 'aria-label': tip }, ic),
      h('span', {}, st.label, st.action === 'keep' && !r ? h('span', { class: 'muted small' }, ' (already correct)') : null,
        r?.status === 'unverified' ? h('span', { class: 'muted small' }, ' (read back: ' + r.readback + ')') : null,
        r?.status === 'failed' ? h('span', { class: 'small ic-bad' }, ' (' + r.reply + ')') : null,
        r?.status === 'skipped' ? h('span', { class: 'small ic-warn' }, ' (node replied: ' + r.reply + '; your readings are not affected)') : null,
        r?.sent && r.sent !== st.set ? h('span', { class: 'muted small' }, ' (accepted as ' + r.sent + ')') : null,
        showCmds ? h('span', { class: 'cmd' }, st.set) : null));
  })]));
}

async function programNode() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const target = document.querySelector('.stepbody');
  const ok = await runBusy('Programming the node', async b => {
    W.results = await wf.applySteps(W.plan.steps, { signal: b.signal });
    if (wf.powerRestore !== null) { wf.powerRestore = null; wf.onPowerChange(null); }   // the plan set the production AT+5VT
    return true;
  }, { target, estimate: '30-90 s', onRetry: programNode });
  if (!ok) { refresh(); return; }
  await testReading();
}

async function testReading() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const target = document.querySelector('.stepbody');
  const est = sampleSeconds(W.plan.layout, W.warmupMs);
  const r = await runBusy('Taking a test reading', b => wf.testRead(W.plan.layout, W.warmupMs, { signal: b.signal }),
    { target, estimate: 'about ' + est + ' s', onRetry: testReading });
  if (r) {
    // Most node firmware has no battery command (AT+BAT=? gives AT_ERROR), but every reading starts with the battery.
    const bat = r.decoded?.BatV;
    if (W.node && bat > 1 && bat < 5) { W.node.batteryV = bat; W.node.batteryFromTest = true; }
    W.test = r; if (r.ok) saveSystem();
  }
  refresh();
}

async function longerWarmup() {
  const wf = app.conn.wf;
  const next = Math.min(30000, Math.ceil(W.warmupMs * 1.5 / 1000) * 1000);
  const r = await wf.s.exchange('AT+5VT=' + next);
  if (!r.ok) { toast('The node did not accept the new warm-up time.'); return; }
  W.warmupMs = next; toast('Warm-up increased to ' + next / 1000 + ' s');
  await testReading();
}

// Sensor serial numbers: hidden for now. On a real Aqua TROLL 500 the documented serial register (block offset 6)
// is refused with error code 128 even right after a good reading; waiting on In-Situ support. Code kept for later.
const SHOW_SERIAL_OPTION = false;
// "Optional second check" (read the node's stored copy of a real message): hidden until the bench confirms which
// records AT+PLDTA=10,0 lists (oldest or newest). If it lists the oldest, the check would wrongly say "not found".
const SHOW_RECORD_CHECK = false;

function renderProgram() {
  if (!W.plan) return h('div', {}, h('h2', {}, 'Program & test'), h('p', {}, 'Working out what needs to change…'), h('button', { onclick: preparePlan }, 'Try again'));
  const showCmds = h('input', { type: 'checkbox', onchange: e => list.replaceWith(list = planList(e.target.checked)) });
  let list = planList(false);
  const done = W.results && !W.results.some(r => r.status === 'failed');
  const t = W.test;
  const nextWarm = Math.min(30000, Math.ceil(W.warmupMs * 1.5 / 1000) * 1000);
  return h('div', {},
    h('h2', {}, 'Program & test'),
    !W.results ? h('p', {}, W.plan.changes ? W.plan.changes + ' setting' + (W.plan.changes > 1 ? 's' : '') + ' will be changed. Settings that are already correct are left alone.' : 'The node already matches your choices. You can still run a test reading.') : null,
    h('div', { class: 'row', style: { marginBottom: '12px' } },
      !done ? h('button', { class: 'primary big', onclick: programNode }, W.results ? 'Try programming again' : 'Program the node') : null,
      done ? h('button', { onclick: testReading }, 'Test again') : null,
      !W.results ? h('button', { onclick: () => { W.results = W.plan.steps.map(s => ({ ...s, status: 'kept' })); if (!W.plan.changes) testReading(); else refresh(); }, disabled: W.plan.changes > 0 }, 'Skip to test') : null),
    t?.ok && t.offline?.length ? offlineWarning(t) : null,
    t?.ok && t.offline?.some(o => o.status === 4) && W.warmupMs < 30000 ? h('div', { class: 'note warn' },
      h('strong', {}, 'Warm-up too short? '), t.offline.filter(o => o.status === 4).map(o => o.name).join(', ') + ' said "warming up". The node switches the sonde off after every reading, so reading again would not help. Give the sonde longer to start up instead.',
      h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'primary', onclick: longerWarmup }, 'Increase warm-up to ' + nextWarm / 1000 + ' s and test again'))) : null,
    t ? (t.ok ? h('div', { class: 'note ok' }, h('strong', {}, 'Test reading worked. '), t.offline?.length
        ? 'The node powered the sonde and got a reply for every reading, but the sensor(s) above report no valid value.'
        : 'The node powered the sonde, collected every reading, and built the message exactly as it will send it in the field.')
      : h('div', {}, problemFor(t), h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: longerWarmup, disabled: W.warmupMs >= 30000 }, 'Increase warm-up to ' + nextWarm / 1000 + ' s and test again'),
        h('button', { onclick: () => { W.test = { ...t, acknowledged: true }; go(W.i + 1); } }, 'Finish anyway')))) : null,
    t?.extraBytes > 0 ? h('div', { class: 'note warn' }, 'The message has ' + t.extraBytes +
      ' more byte' + (t.extraBytes > 1 ? 's' : '') + ' than expected at the end, even though the slots were cleared first. Your readings decode correctly. Open the AT console, send AT+CFG and check for reading slots you did not choose.') : null,
    t?.decoded?.BatV > 1 && t.decoded.BatV < 3.3 ? h('div', { class: 'note warn' }, 'The node battery is low (' + t.decoded.BatV.toFixed(2) + ' V). Readings may fail when the booster draws current. Replace or charge the battery before leaving the site.') : null,
    t ? testTable(t) : null,
    t?.ok && SHOW_RECORD_CHECK ? recordCheck() : null,
    h('div', { class: 'card' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, 'Settings'),
      h('label', { class: 'check small' }, showCmds, h('span', {}, 'Show AT commands'))), list));
}
// The sonde answered with its off-line value: explain per sensor, using the status code seen during the scan.
function offlineWarning(t) {
  const byId = new Map((W.scan || []).map(i => [i.id, i]));
  const el = problem(new OpError('SENSOR_OFFLINE', t.offline.map(o => o.name + ' sent the off-line value (' + OFFLINE_DEFAULT + ')' +
    (byId.get(o.id) && !byId.get(o.id).quality.ok ? '; status during the scan: ' + byId.get(o.id).quality.text : '')).join('\n')));
  el.querySelector('.row')?.remove();
  el.querySelector('h3').textContent = t.offline.map(o => o.name).join(', ') + (t.offline.length > 1 ? ': sensors report' : ': sensor reports') + ' no valid reading';
  el.querySelector('details')?.setAttribute('open', '');
  return el;
}
function problemFor(t) {
  const el = problem(new OpError('TEST_READ_FAILED', t.missing?.length ? 'missing: ' + t.missing.join(', ') : 'no payload', { raw: t.raw }));
  el.querySelector('.row')?.remove();
  return el;
}
function testTable(t) {
  const byId = new Map((W.scan || []).map(i => [i.id, i]));
  return h('div', { class: 'card' }, h('h3', {}, 'Test reading'),
    h('div', { class: 'tw' }, h('table', { class: 'conn' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Reading'), h('th', {}, 'In the message'), h('th', {}, 'From the scan'))),
      h('tbody', {}, W.plan.layout.slots.filter(s => s.kind === 'param').map(s => h('tr', {}, h('td', {}, s.name),
        h('td', { class: 'mono' }, t.decoded[s.key] !== undefined ? fmt(t.decoded[s.key]) : t.decoded[s.key + '_offline'] ? h('span', { class: 'ic-warn' }, 'sensor offline') : h('span', { class: 'ic-bad' }, 'missing')),
        h('td', { class: 'mono muted' }, byId.get(s.id) && !byId.get(s.id).error ? fmt(byId.get(s.id).value) + ' ' + byId.get(s.id).unit : '–')))))),
    h('p', { class: 'small muted', style: { marginTop: '8px' } }, 'Battery ' + (t.decoded.BatV ?? '?') + ' V. Message bytes: ', h('code', {}, (t.payload || []).map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase())));
}

// Optional second check: the node keeps a record of each message it really sends. A short button press sends one
// (and drops the Bluetooth link); after reconnecting, the app reads the newest record back.
function recordCheck() {
  const R = W.record;
  const pressSim = app.practice && app.conn?.transport?.sim ? h('button', { onclick: () => app.conn.transport.sim.pressButton() }, 'Press the node button (practice)') : null;
  return h('details', { class: 'card', open: !!R || !app.conn },
    h('summary', {}, h('strong', {}, 'Optional second check: read back a real message')),
    h('p', { class: 'small muted' }, 'The test above asks the node for a reading. This check sends a real message, then reads the copy the node keeps. If this check cannot read the copy, your setup is still fine.'),
    h('ol', { class: 'howto' },
      h('li', {}, 'Press the node button briefly (1-3 s). The node sends a message. The Bluetooth connection drops: that is expected.'),
      h('li', {}, 'Wait about 15 seconds, then reconnect with the panel that appears.'),
      h('li', {}, 'Press ', h('strong', {}, 'Read the stored message'), '.')),
    !app.conn ? h('div', {}, h('div', { class: 'note info' }, 'The Bluetooth connection dropped, as expected after a button press. Wait about 15 seconds, then reconnect here.'),
      connectPanel({ title: 'Reconnect', devEui: W.ident.devEui, pin: W.ident.pin, onConnected: () => refresh() })) : null,
    h('div', { class: 'row' }, pressSim, h('button', { class: 'primary', disabled: !app.conn, onclick: readRecord }, 'Read the stored message')),
    R ? (R.found ? h('div', {}, h('div', { class: 'note ok' }, 'The node\u2019s copy of the message decodes to these readings' + (R.cut ? ' (the copy is cut at 55 bytes, so later readings are not in it)' : '') + '.'),
        h('div', { class: 'tw' }, h('table', { class: 'conn' }, h('tbody', {}, W.plan.layout.slots.filter(s => s.kind === 'param').map(s => h('tr', {}, h('td', {}, s.name),
          h('td', { class: 'mono' }, R.decoded[s.key] !== undefined ? fmt(R.decoded[s.key]) : R.decoded[s.key + '_offline'] ? 'sensor offline' : '–')))))))
      : h('div', { class: 'note warn' }, 'No stored message that fits this setup was found. ' +
          (R.newest ? 'The newest one the node listed is from ' + R.newest.at + ' (node clock, UTC) and has ' + R.newest.len + ' bytes; this setup sends ' + W.plan.layout.totalBytes + '. ' : '') +
          'If you did not press the button, do that first. Otherwise this check does not work on this node yet; the test above is enough.',
        h('details', {}, h('summary', {}, 'What the node printed'), h('pre', { class: 'code' }, (R.raw || []).join('\n') || '(nothing)')))) : null);
}
async function readRecord() {
  const wf = app.conn?.wf; if (!wf) return refresh();
  const r = await runBusy('Reading the stored message', b => wf.storedRecord(W.plan.layout, { signal: b.signal }), { target: document.querySelector('.stepbody'), estimate: '5-15 s' });
  if (r) { W.record = r; refresh(); }
}

// ------------------------------------------------------------------ done
// Sensor serial numbers from the scan, for the chosen readings (Aqua TROLL 500-800 only; block offset 6).
const sensorSerials = () => (W.scan || []).filter(i => W.selected?.has(i.uid) && i.sensorSerial).map(i => ({ name: i.name, serial: i.sensorSerial }));
const serialText = () => sensorSerials().map(x => x.name + ': ' + x.serial).join(', ');
function saveSystem() {
  const eui = app.conn?.devEui || W.ident.devEui; if (!eui) return;
  store.saveDevice(eui, {
    nickname: W.nickname || (W.sonde ? getModel(W.model)?.name + ' ' + W.sonde.serial : eui),
    node: W.node ? { firmware: W.node.version, batteryV: W.node.batteryV } : undefined,
    sonde: W.sonde ? { model: W.sonde.model, modelId: W.model, deviceId: W.sonde.deviceId, serial: W.sonde.serial, firmware: W.sonde.firmware } : undefined,
    sensors: sensorSerials().length ? sensorSerials() : undefined,
    model: W.model, blockLayout: W.blockLayout, readings: [...W.selected], intervalMin: W.intervalMin, warmupMs: W.warmupMs, withQuality: W.withQuality, offlineValue: W.offline ? OFFLINE_DEFAULT : null,
    payloadBytes: W.plan.layout.totalBytes, dataRate: W.plan.rate.adr ? 'ADR' : 'DR' + W.plan.rate.dr,
    power: (({ daysTyp, daysMax, mahPerDay, peakMaTyp, peakMaMax }) => ({ daysTyp, daysMax, mahPerDay, peakMaTyp, peakMaMax }))(estimatePower(W.plan.layout, W.plan.rate, W)),
    configuredAt: new Date().toISOString(), testOk: !!W.test?.ok, configId: W.plan.configId,
  });
  W.saved = true;
}

function report() {
  return JSON.stringify({
    generatedAt: new Date().toISOString(), devEui: app.conn?.devEui || W.ident.devEui,
    node: W.node && { firmware: W.node.version, batteryV: W.node.batteryV }, sonde: W.sonde,
    readings: W.plan.layout.slots.filter(s => s.kind === 'param').map(s => ({ id: s.id, name: s.name, key: s.key, byteOffset: s.offset, modbusRequest: s.command })),
    intervalMin: W.intervalMin, warmupMs: W.warmupMs, payloadBytes: W.plan.layout.totalBytes, dataRate: W.plan.rate,
    configId: W.plan.configId, atCommands: W.plan.steps.map(s => s.set), testReading: W.test && { ok: W.test.ok, decoded: W.test.decoded },
  }, null, 2);
}

function renderDone() {
  if (!W.saved && W.plan && W.test) saveSystem();
  const eui = app.conn?.devEui || W.ident.devEui;
  const name = h('input', { type: 'text', value: W.nickname || (W.sonde ? getModel(W.model)?.name + ' ' + W.sonde.serial : ''), onchange: e => { W.nickname = e.target.value; store.saveDevice(eui, { nickname: e.target.value }); toast('Name saved'); } });
  const L = W.plan?.layout;
  return h('div', {}, h('div', { class: 'no-print' },
    h('h2', {}, W.test?.ok ? 'All set!' : 'Setup finished with warnings'),
    W.test?.ok ? h('div', { class: 'note ok' }, 'The node will now power the sonde ' + intervalText(W.intervalMin) + ', read ' + W.selected.size + ' measurement' + (W.selected.size > 1 ? 's' : '') + ' and send them over LoRaWAN.')
      : h('div', { class: 'note warn' }, 'The test reading did not return every value. The node is programmed, but check the troubleshooting tips before deploying.'),
    h('div', { class: 'card' }, h('h3', {}, 'This system'),
      h('label', { class: 'field', style: { maxWidth: '360px' } }, h('span', {}, 'Name (saved in "My systems")'), name),
      h('dl', { class: 'kv' },
        h('dt', {}, 'Node ID'), h('dd', {}, h('code', {}, eui || '')),
        h('dt', {}, 'Sonde'), h('dd', {}, W.sonde ? W.sonde.model + ', S/N ' + W.sonde.serial : '–'),
        h('dt', {}, 'Readings'), h('dd', {}, [...W.selected].sort((a, b) => a - b).map(u => readingName(getModel(W.model), u)).join(', ')),
        sensorSerials().length ? [h('dt', {}, 'Sensor serial numbers'), h('dd', {}, serialText())] : null,
        h('dt', {}, 'Interval'), h('dd', {}, intervalText(W.intervalMin)),
        h('dt', {}, 'Message size'), h('dd', {}, L ? L.totalBytes + ' bytes' : '–'),
        h('dt', {}, 'Config ID'), h('dd', {}, h('code', {}, W.plan?.configId || '–'), h('span', { class: 'muted small' }, '  (also in the decoders and the record)')))),
    L ? powerSummary(L, W.plan.rate, W) : null,
    L ? h('div', { class: 'card' }, h('h3', {}, 'Decoders for your dashboard'),
      h('p', {}, 'Your dashboard needs a decoder: a small file that turns each message back into readings. These decoders are filled in for exactly the readings you picked: one for your network (TTN or ChirpStack), plus one for ThingsBoard if you use it. If you lose them, download the general template from "My systems" and type the reading names in. Step-by-step instructions are in My systems → Send readings to a dashboard.'),
      h('div', { class: 'row' },
        h('button', { onclick: () => download('ttn-payload-formatter.js', ttnFormatter(L, W.plan), 'text/javascript') }, 'Decoder for TTN'),
        h('button', { onclick: () => download('chirpstack-codec.js', chirpstackCodec(L, W.plan), 'text/javascript') }, 'Decoder for ChirpStack'),
        h('button', { onclick: () => download('thingsboard-uplink-converter.js', thingsBoardDecoder(L, W.plan), 'text/javascript') }, 'Decoder for ThingsBoard'),
        h('button', { onclick: () => download('sonde-setup-' + (eui || 'report') + '.json', report(), 'application/json') }, 'Setup report (JSON)'))) : null,
    L ? h('div', { class: 'card' }, h('h3', {}, 'Keep a record'),
      h('p', {}, 'Save a one-page report of this system: hardware, readings, settings, test reading and power estimate.'),
      h('button', { class: 'primary', onclick: () => { document.querySelectorAll('.working-print details').forEach(d => d.open = true); window.print(); } }, 'Save as PDF / print'),
      h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'In the print window choose "Save as PDF" as the printer.')) : null,
    h('div', { class: 'card' }, h('h3', {}, 'Next steps'), h('ol', { class: 'howto' },
      h('li', {}, 'Register the node on your LoRaWAN network (e.g. The Things Network) using node ID ', h('code', {}, eui || '…'),
        W.ident.appEui ? [', AppEUI ', h('code', {}, W.ident.appEui)] : null, W.ident.appKey ? ' and the AppKey from the sticker' : ' and the AppEUI/AppKey from the sticker', '.'),
      h('li', {}, 'Paste the TTN (or ChirpStack) decoder into your network server, and the ThingsBoard decoder into ThingsBoard. My systems → Send readings to a dashboard has the steps.'),
      h('li', {}, 'Calibrate pH, ORP, DO and turbidity sensors with VuSitu before trusting the values.'),
      h('li', {}, 'Close the node case. It sends its first reading within a few minutes after joining.'))),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: async () => {
        if (app.conn?.wf?.powerRestore != null) await app.conn.wf.powerRestoreNow();
        await disconnect();
        W = fresh('new'); location.hash = '#/systems';
      } }, 'Disconnect and finish'),
      h('button', { onclick: async () => { if (await confirmBox('Start over?', 'This clears the answers in this guide. The node keeps its new settings.')) { W = fresh('new'); refresh(); } } }, 'Set up another sonde'))),
    L ? doneReport(eui, L) : null);
}

// Printable one-page record of this system (only visible when printing / saving as PDF).
function doneReport(eui, L) {
  const kv = rows => h('dl', { class: 'kv' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  const byId = new Map((W.scan || []).map(i => [i.id, i]));
  const e = estimatePower(L, W.plan.rate, W);
  return h('section', { class: 'print-only' },
    h('div', { class: 'print-head' }, h('img', { src: 'img/wrc-logo.webp' /* purple logo: for paper, where the white top-bar logo would not show */, alt: 'ECU Water Resources Center', height: 40 }),
      h('div', {}, h('h1', {}, 'Sonde system record'), h('p', {}, (W.nickname || (W.sonde ? getModel(W.model)?.name + ' ' + W.sonde.serial : eui)) + ' · ' + new Date().toLocaleString()))),
    h('div', { class: 'card' }, h('h2', {}, 'Hardware'), kv([
      ['Node ID', eui || '–'], ['Node firmware', W.node?.version || '–'], ['Node battery', W.node?.batteryV ? W.node.batteryV.toFixed(3) + ' V' : '–'],
      ['Sonde', W.sonde ? W.sonde.model + ', S/N ' + W.sonde.serial + ', firmware ' + W.sonde.firmware : '–'],
      ['Sonde supply', W.sonde?.supplyV ? W.sonde.supplyV.toFixed(2) + ' V' : '–']])),
    h('div', { class: 'card' }, h('h2', {}, 'Settings'), kv([
      ['Readings', L.slots.filter(s => s.kind === 'param').map(s => s.name).join(', ')], ...(sensorSerials().length ? [['Sensor serial numbers', serialText()]] : []), ['Interval', intervalText(W.intervalMin)],
      ['Warm-up', W.warmupMs / 1000 + ' s'], ['Message', L.totalBytes + ' bytes, ' + (W.plan.rate.adr ? 'adaptive data rate' : 'data rate ' + W.plan.rate.dr)],
      ['Config ID', W.plan.configId], ['Status codes sent', W.withQuality ? 'yes' : 'no'], ['Off-line value', W.offline ? String(OFFLINE_DEFAULT) : 'sonde default (0)'],
      ['Decoder READINGS', JSON.stringify(readingKeys(L))]])),
    W.test ? h('div', { class: 'card' }, h('h2', {}, 'Test reading ' + (W.test.ok ? '(passed)' : '(incomplete)')),
      h('table', { class: 'conn' }, h('tbody', {}, L.slots.filter(s => s.kind === 'param').map(s => h('tr', {}, h('td', {}, s.name),
        h('td', {}, W.test.decoded[s.key] !== undefined ? fmt(W.test.decoded[s.key]) + ' ' + (byId.get(s.id)?.unit || '') : W.test.decoded[s.key + '_offline'] ? 'sensor offline' : 'missing')))))) : null,
    h('div', { class: 'card working-print' }, h('h2', {}, 'Power estimate'),
      kv([['Battery life', lifeText(e.daysTyp) + ' typical, ' + lifeText(e.daysMax) + ' worst case'], ['Per day', e.mahPerDay.toFixed(1) + ' mAh'], ['Peak current', e.peakMaTyp + '-' + e.peakMaMax + ' mA']]),
      h('table', { class: 'conn working' }, h('tbody', {}, powerWorking(e).map(([k, w, v]) => h('tr', {}, h('td', {}, k), h('td', {}, w), h('td', {}, v)))))),
    h('div', { class: 'card' }, h('h2', {}, 'Node commands applied'), h('pre', { class: 'code' }, W.plan.steps.filter(s => !s.sonde).map(s => s.set).join('\n'))),
    h('p', { class: 'small' }, 'Generated by Sonde Setup. Power figures are estimates from manufacturer specifications. Use at your own risk.'));
}

// "Show password" tick box for a password field (by id), so a misread or autofilled password can be checked.
function showPassword(id) {
  return h('label', { class: 'check small' }, h('input', { type: 'checkbox', onchange: e => { const f = document.getElementById(id); if (f) f.type = e.target.checked ? 'text' : 'password'; } }),
    h('span', {}, 'Show password'));
}
