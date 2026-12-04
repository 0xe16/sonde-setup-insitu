// App state, connection management, routing and shared panels.
import { h, $, clear, busy, problem, toast } from './ui.js';
import { BleTransport, SimTransport, bleSupport } from './transport.js';   // Bluetooth only: the USB cable route (SerialTransport) is not tested
import { Session } from './session.js';
import { Workflow, OpError } from './workflow.js';
import { SimNode } from './simulator.js';
import { bleErrorCode } from './diagnose.js';
import * as store from './store.js';
import { isDevEui, isEuiFilter, EUI_MASK } from './sticker.js';
// Release shown on the Home page, so a technician can say which version they have. Raise it with every release
// (it matches the zip name, SondeSetup-InSitu-v<VERSION>.zip).
export const VERSION = '24';
export const RELEASED = '2026-12-04';
export const BUILD = 12;          // bump in session.js, workflow.js, app.js, planner.js and main.js together

// Practice-mode speed (1 = practice pace). Only the automated tests change it.
const simSpeed = () => { try { return +localStorage.getItem('sondesetup.simSpeed') || 1; } catch { return 1; } };
export const PRACTICE_EUI = 'A840410000000000';
export const PRACTICE_PIN = '123456';

export const app = {
  practice: (() => { try { return localStorage.getItem('sondesetup.practice') === '1'; } catch { return false; } })(),
  conn: null, log: [], listeners: new Set(), sims: {}, busy: 0,
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  emit(type, data) { for (const fn of [...this.listeners]) fn(type, data); },
  setPractice(on) { this.practice = on; try { localStorage.setItem('sondesetup.practice', on ? '1' : '0'); } catch {} this.emit('state'); },
  // Which instrument the practice node simulates (any supported model in the register database).
  practiceModel: (() => { try { return localStorage.getItem('sondesetup.practiceModel') || 'aqua-troll-500'; } catch { return 'aqua-troll-500'; } })(),
  setPracticeModel(id) { this.practiceModel = id; this.sims = {}; try { localStorage.setItem('sondesetup.practiceModel', id); } catch {} this.emit('state'); },
};

function pushLog(e) {
  if (e.type === 'raw') { app.emit('raw', e); return; }
  if (e.quiet) return;                       // keep-alive traffic is not shown
  app.log.push(e); if (app.log.length > 5000) app.log.splice(0, 1000);
  app.emit('log', e);
}
export const logInfo = text => pushLog({ type: 'info', text, at: new Date() });

// Connect, log in, and build the workflow. Throws OpError with a diagnose.js code.
// After a wrong password the Bluetooth link is kept open (app.held), so the person can retype it without
// pressing the node button again. The next connect() to the same node reuses it.
const heldFits = (held, devEui) => held && held.live && (!devEui || held.transport.label.toUpperCase().includes(devEui));
export async function dropHeld() {
  const held = app.held; app.held = null; if (!held) return;
  held.session.stopKeepAlive(); try { await held.transport.disconnect(); } catch {}
  logInfo('Disconnected'); app.emit('state');
}
// After a wrong password: the main button retries on the open link; this one closes it and starts a fresh connection.
export const heldLive = () => !!app.held?.live;
export function startOverButton(onStart) {
  const b = h('button', { class: 'big' + (heldLive() ? '' : ' hidden'), onclick: async () => { await dropHeld(); onStart(); } }, 'Disconnect and connect again');
  return b;
}
// Keep the Connect / Start over buttons in step with whether a link is being held open.
export function syncHeldButtons(go, again) {
  go.textContent = heldLive() ? 'Try the password again' : 'Connect';
  again.classList.toggle('hidden', !heldLive());
}
export async function connect({ devEui, pin, via = 'ble', signal, progress = () => {} }) {
  if (app.conn) await disconnect();
  devEui = devEui ? devEui.trim().toUpperCase() : '';
  if (heldFits(app.held, devEui)) return login(app.held, { devEui, pin, signal, progress, retry: true });
  await dropHeld();
  let transport;
  if (app.practice) {
    const eui = isDevEui(devEui) ? devEui : PRACTICE_EUI;
    transport = new SimTransport(app.sims[eui] ||= new SimNode({ devEui: eui, pin: PRACTICE_PIN, speed: simSpeed(), model: app.practiceModel }));
  } else {
    const sup = bleSupport(); if (!sup.ok) throw new OpError(sup.why);
    transport = new BleTransport();
  }
  progress(app.practice ? 'Connecting to the practice node…' : 'Choose the node in the Bluetooth list…');
  try {
    await transport.connect({ devEui, onLog: logInfo, onStatus: st => progress(st === 'chooser' ? 'Choose the node in the Bluetooth list (its name is the node ID)…' : st === 'reconnect' ? 'Reconnecting to the node…' : 'Opening the Bluetooth connection…') });
  } catch (e) { throw new OpError(e.code === 'WRONG_NODE' ? 'WRONG_NODE' : bleErrorCode(e), e.message, { stage: 'link' }); }
  const session = new Session(transport);
  session.on(pushLog);
  // Typed text may be only part of the node ID: the full ID comes from the Bluetooth name, else from the node.
  const link = { transport, session, live: true, dropped: false,
    conn: { transport, session, kind: transport.kind, devEui: isDevEui(devEui) ? devEui : isDevEui(transport.label) ? transport.label.toUpperCase() : null, label: transport.label } };
  transport.onDisconnect(() => {
    link.live = false; link.dropped = true;   // the node hanging up during login usually means a wrong password
    session.stopKeepAlive();
    if (app.held === link) { app.held = null; app.emit('state'); }
    if (app.conn !== link.conn) return;
    app.conn = null; logInfo('Disconnected'); app.emit('state'); app.emit('lost');
  });
  logInfo('Connected to ' + transport.label);
  return login(link, { devEui, pin, signal, progress });
}

async function login(link, { pin, signal, progress, retry = false }) {
  const { transport, session, conn } = link;
  if (app.held === link) app.held = null;
  progress('Sending the password…');
  let res = await session.login(pin, { signal });
  // The first thing written on a fresh Bluetooth link is sometimes garbled, so one "Incorrect Password" straight
  // after connecting gets a second try before the person is told.
  if (!res.ok && res.code === 'WRONG_PIN' && !retry && link.live) {
    logInfo('Password not accepted on the first try. Sending it once more.');
    await new Promise(r => setTimeout(r, 1000));
    res = await session.login(pin, { signal });
  }
  if (!res.ok) {
    if (res.code === 'WRONG_PIN' && link.live) {
      app.held = link; app.emit('state');
      logInfo('Password not accepted. Still connected: retype the password and press Connect.');
    } else await transport.disconnect();
    const code = link.dropped && res.code !== 'WRONG_PIN' ? 'LOGIN_DROPPED' : res.code;
    throw new OpError(code, 'after sending the password', { raw: res.lines, stage: 'login' });
  }
  conn.firmware = res.version;
  if (transport.kind !== 'serial') session.startKeepAlive({ isBusy: () => app.busy > 0 });
  conn.wf = new Workflow(session, {
    timeScale: app.practice ? 0.15 : 1,
    onPowerChange: v => { if (conn.devEui) store.saveDevice(conn.devEui, { pending5VT: v }); app.emit('state'); },
  });
  if (!conn.devEui) {                       // console connections without a typed DevEUI: ask the node
    const r = await session.exchange('AT+DEUI=?', { signal });
    const eui = (r.value || '').replace(/\s/g, '').toUpperCase(); if (isDevEui(eui)) conn.devEui = eui;
  }
  if (conn.devEui) { const pend = store.getDevice(conn.devEui)?.pending5VT; if (pend !== undefined && pend !== null) conn.wf.powerRestore = pend; }
  app.conn = conn; app.emit('state');
  return conn;
}

export async function disconnect() {
  await dropHeld();
  const c = app.conn; if (!c) return;
  app.conn = null;
  c.session.stopKeepAlive();
  try { await c.transport.disconnect(); } catch {}
  logInfo('Disconnected'); app.emit('state');
}

// Wrap a long operation in the loading overlay and turn failures into a problem panel inside `target`.
export async function runBusy(title, fn, { target, estimate, onRetry } = {}) {
  const b = busy(title, { estimate });
  app.busy++; app.emit('busy');
  b.panel.append(h('button', { class: 'link', style: { marginTop: '8px' }, onclick: () => import('./drawer.js').then(d => d.toggle(true)) }, 'Show what the node is doing'));
  const wf = app.conn?.wf;
  const restore = wf ? [wf.progress, wf.note] : null;
  if (wf) { wf.progress = (t, f) => b.update(t, f); wf.note = t => { b.note(t); logInfo(t); }; }
  try { return await fn(b); }
  catch (e) {
    const err = e.name === 'CancelledError' ? Object.assign(e, { code: 'CANCELLED' }) : e.code ? e : Object.assign(e, { code: 'UNKNOWN', detail: e.message });
    if (target) { target.querySelector(':scope > .problem')?.remove(); target.prepend(problem(err, { onRetry })); target.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    else toast(err.code === 'CANCELLED' ? 'Stopped' : 'Failed: ' + (err.detail || err.message));
    return undefined;
  } finally {
    if (wf) [wf.progress, wf.note] = restore;
    app.busy--; app.emit('busy');
    b.close();
  }
}

// ---------- shared "connect to a node" panel ----------
export function connectPanel({ title = 'Connect to the node', devEui = '', pin: knownPin = '', allowSerial = false, allowBlankEui = false, onConnected } = {}) {
  const saved = knownPin || (devEui ? store.getPin(devEui) : '');
  const eui = h('input', { type: 'text', class: 'mono', value: devEui, placeholder: 'e.g. ' + EUI_MASK + ', or the last 4', autocomplete: 'off', spellcheck: 'false', maxlength: 23 });
  const pin = h('input', { type: 'password', value: saved, autocomplete: 'off', placeholder: 'from the sticker or box' });
  const remember = h('input', { type: 'checkbox', checked: !!(devEui && store.getPin(devEui)) });
  const showPin = h('label', { class: 'check small' }, h('input', { type: 'checkbox', onchange: e => { pin.type = e.target.checked ? 'text' : 'password'; } }), h('span', {}, 'Show password'));
  const via = h('select', {}, h('option', { value: 'ble' }, 'Bluetooth'), allowSerial ? h('option', { value: 'serial' }, 'USB-TTL cable (9600 baud)') : null);
  const out = h('div');
  const go = h('button', { class: 'primary big', onclick: async () => {
    const e = eui.value.replace(/[\s:-]/g, '').toUpperCase();
    if (!isEuiFilter(e)) { out.replaceChildren(h('div', { class: 'note bad' }, 'The node ID uses only 0-9 and A-F (up to 16 characters). Type all of it, or just the last few characters.')); return; }
    if (!pin.value) { out.replaceChildren(h('div', { class: 'note bad' }, 'Enter the node password.')); return; }
    out.replaceChildren();
    const conn = await runBusy('Connecting', b => connect({ devEui: e, pin: pin.value, via: via.value, signal: b.signal, progress: t => b.update(t) }), { target: out, estimate: '10-20 s' });
    syncHeldButtons(go, again);
    if (!conn) return;
    if (conn.devEui) store.setPin(conn.devEui, remember.checked ? pin.value : '');
    onConnected?.(conn);
  } }, heldLive() ? 'Try the password again' : 'Connect');
  const again = startOverButton(() => { syncHeldButtons(go, again); go.click(); });
  const practiceHint = app.practice ? h('div', { class: 'note warn' }, 'Practice mode: no hardware needed. Password is ', h('code', {}, PRACTICE_PIN), '.') : null;
  if (app.practice && !pin.value) pin.value = PRACTICE_PIN;
  return h('div', { class: 'card' }, h('h3', {}, title), practiceHint,
    h('div', { class: 'grid two' },
      h('label', { class: 'field' }, h('span', {}, 'Node ID (all or part)'), eui),
      h('label', { class: 'field' }, h('span', {}, 'Node password'), pin)),
    showPin,
    allowSerial ? h('label', { class: 'field', style: { maxWidth: '320px' } }, h('span', {}, 'Connect using'), via) : null,
    h('label', { class: 'check' }, remember, h('span', {}, 'Remember the password in this browser ', h('span', { class: 'muted small' }, '(stored unencrypted on this computer only)'))),
    h('p', { class: 'muted small' }, 'First press the node button briefly (1-3 s, blue blink): Bluetooth then stays on for 60 seconds. Do not pair it in your device\u2019s Bluetooth settings.'),
    h('div', { class: 'row' }, go, again), out);
}

// ---------- top bar + banners ----------
function renderChrome() {
  const pill = $('#connPill'), txt = $('#connText');
  const held = !app.conn && heldLive();
  pill.className = 'pill' + (app.conn ? (app.conn.kind === 'sim' ? ' practice' : ' on') : held ? ' practice' : app.practice ? ' practice' : '');
  txt.textContent = app.conn ? 'Connected: ' + app.conn.label : held ? 'Password not accepted: ' + app.held.transport.label : app.practice ? 'Practice mode' : 'Not connected';
  $('#btnDisconnect').classList.toggle('hidden', !app.conn && !held);
  const bn = clear($('#banners'));
  const wf = app.conn?.wf;
  if (wf && wf.powerRestore !== null && wf.powerRestore !== undefined) {
    bn.append(h('div', { class: 'banner warn', role: 'status' },
      h('span', { class: 'grow' }, 'Sonde power is switched on continuously for setup. This drains the battery if left on.'),
      h('button', { onclick: async () => { const ok = await wf.powerRestoreNow(); toast(ok ? 'Sonde power restored to normal' : 'Could not restore. Try again or use the console.'); renderChrome(); } }, 'Turn it back to normal')));
  } else if (!app.conn) {
    const pend = store.listDevices().find(d => d.pending5VT !== null && d.pending5VT !== undefined);
    if (pend) bn.append(h('div', { class: 'banner warn' }, h('span', { class: 'grow' }, 'Sonde power was left on for ' + (pend.nickname || pend.devEui) + '. Reconnect to that node to switch it back to normal.')));
  }
}

const routes = {};
export const route = (name, render) => { routes[name] = render; };
let current = null, cleanup = null;
function navigate() {
  const name = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'home';
  const render = routes[name] || routes.home;
  document.querySelectorAll('nav.side a').forEach(a => a.classList.toggle('active', a.dataset.route === name));
  cleanup?.(); cleanup = null;
  const view = clear($('#view'));
  const res = render(view, { onCleanup: f => { cleanup = f; } });
  if (res instanceof Node) view.append(res);
  if (current !== name) { view.focus({ preventScroll: true }); window.scrollTo(0, 0); }
  current = name;
}

app.on(type => { if (type === 'state') renderChrome(); if (type === 'lost') toast('Connection lost. Press the node button and reconnect.', 4000); });
$('#btnDisconnect').addEventListener('click', async () => {
  const wf = app.conn?.wf;
  if (wf && wf.powerRestore !== null) await wf.powerRestoreNow();
  await disconnect();
});
window.addEventListener('beforeunload', e => { if (app.conn?.wf?.powerRestore != null) { e.preventDefault(); e.returnValue = ''; } });

const LEGAL_KEY = 'sondesetup.disclaimer.v1';
export async function showDisclaimer(force = false) {
  let seen = false; try { seen = localStorage.getItem(LEGAL_KEY) === '1'; } catch {}
  if (seen && !force) return;
  const { modal } = await import('./ui.js'), { liabilityText, LIABILITY_TITLE } = await import('./guide.js');
  await modal(LIABILITY_TITLE, liabilityText(), [{ label: seen ? 'Close' : 'I understand and accept', value: true, class: 'primary' }], { dismissable: seen });
  try { localStorage.setItem(LEGAL_KEY, '1'); } catch {}
}

export function start() {
  window.addEventListener('hashchange', navigate);
  renderChrome(); navigate();
  $('#btnLegal').addEventListener('click', () => showDisclaimer(true));
  showDisclaimer();
}
export const rerender = navigate;
