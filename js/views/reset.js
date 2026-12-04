// Reset: clear the sonde configuration from the node, optionally factory-reset it, optionally restore sonde defaults.
import { h, clear, confirmBox, toast } from '../ui.js';
import { app, route, connectPanel, runBusy } from '../app.js';
import { resetPlan } from '../planner.js';
import { getModel } from '../sonde.js';
import * as storeR from '../store.js';
import * as store from '../store.js';

route('reset', (el, { onCleanup }) => {
  const draw = () => { clear(el); el.append(render()); };
  let shown = app.conn;            // redraw only when the connection changes, not on every state event (e.g. sonde power)
  const off = app.on(t => { if (t === 'state' && app.conn !== shown) { shown = app.conn; draw(); } });
  onCleanup(off); draw();
});

function render() {
  if (!app.conn) return h('div', {}, h('h1', {}, 'Reset'), h('p', { class: 'muted' }, 'Connect to the node you want to reset.'),
    connectPanel({ onConnected: () => {} }));
  const opt = { clear: true, factory: false, sonde: false };
  const cb = (key, title, text, warn) => h('label', { class: 'check card flat', style: { display: 'flex' } },
    h('input', { type: 'checkbox', checked: opt[key], onchange: e => { opt[key] = e.target.checked; } }),
    h('span', {}, h('strong', {}, title), h('br'), h('span', { class: 'muted small' }, text), warn ? [h('br'), h('span', { class: 'small ic-warn' }, warn)] : null));
  const out = h('div');
  const steps = resetPlan({ factory: true });
  return h('div', {},
    h('h1', {}, 'Reset'),
    h('p', {}, 'Connected to ', h('code', {}, app.conn.label), '. Choose what to reset.'),
    cb('clear', 'Clear the sonde configuration from the node',
      'Erases all 15 reading slots, stops powering the sonde before readings, and returns to sending all readings in one message, at an automatic data rate. The node keeps its password, network keys and serial settings.'),
    cb('factory', 'Also restore Dragino factory defaults (AT+FDR)',
      'Resets every node setting to the factory default and restarts the node. Dragino keeps the LoRaWAN keys. Bluetooth disconnects afterwards.',
      'After this the node must be set up again before it can read the sonde.'),
    cb('sonde', 'Restore sonde off-line values to default (advanced)',
      'Writes the In-Situ default (0.0) back to each detected parameter’s "off-line value" register. Setup changes it to -9999 when "Mark offline sensors" is ticked; nothing else on the sonde is changed by this app. For a full sonde factory reset, use In-Situ VuSitu (Instrument Settings → Restore Factory Settings).',
      'This writes to the sonde. Not yet tested on real hardware.'),
    h('details', {}, h('summary', {}, 'Commands that will be sent'), h('pre', { class: 'code' }, steps.map(s => s.set + '   # ' + s.label).join('\n'))),
    h('button', { class: 'danger solid big', style: { marginTop: '12px' }, onclick: async () => {
      if (!opt.clear && !opt.factory && !opt.sonde) { toast('Nothing selected'); return; }
      const sure = await confirmBox('Reset this node?', 'The node will stop sending sonde readings until it is set up again.' + (opt.factory ? ' All node settings return to factory defaults.' : ''), 'Reset', true);
      if (!sure) return;
      out.replaceChildren();
      const wf = app.conn.wf;
      const res = await runBusy('Resetting', async b => {
        const log = [];
        if (opt.sonde) {
          b.update('Finding the sonde parameters…');
          await wf.ensureSerial({ signal: b.signal }); await wf.powerOn({ signal: b.signal });
          const info = await wf.sondeInfo({ signal: b.signal, modelOverride: storeR.getDevice(app.conn.devEui || '')?.model || null });
          if (!info.modelId) throw Object.assign(new Error('model not recognised'), { code: 'UNKNOWN_MODEL' });
          const present = (await wf.scan({ signal: b.signal, modelId: info.modelId })).filter(i => !i.error).map(i => ({ uid: i.uid, name: i.name, address: i.addr }));
          const r = await wf.resetSondeSentinels(present, { signal: b.signal });
          log.push(...r.map(x => (x.ok ? '✓ ' : '✗ ') + x.name + ' off-line value' + (x.ok ? ' restored' : ' not confirmed (' + (x.detail || 'no reply') + ')')));
        }
        if (opt.clear || opt.factory) {
          const r = await wf.reset({ factory: opt.factory, signal: b.signal });
          log.push(...r.map(x => (x.status === 'failed' ? '✗ ' : '✓ ') + x.label));
        }
        return log;
      }, { target: out, estimate: opt.sonde ? '2-4 min' : '20-40 s' });
      if (!res) return;
      const eui = app.conn?.devEui;
      if (eui && (opt.clear || opt.factory)) store.saveDevice(eui, { params: [], testOk: false, configuredAt: null, pending5VT: null });
      out.replaceChildren(h('div', { class: 'note ok' }, h('strong', {}, 'Reset complete.'), h('ul', {}, res.map(l => h('li', {}, l)))));
    } }, 'Reset now'),
    out);
}
