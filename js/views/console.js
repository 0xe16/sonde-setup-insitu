// AT console for experienced users: raw terminal, history, command reference and a Modbus read helper.
import { h, clear, download, toast } from '../ui.js';
import { app, route, connectPanel, runBusy } from '../app.js';
import { hexOf, f32, u16, u32 } from '../modbus.js';
import { supportedModels, DEFAULT_SLAVE } from '../sonde.js';

const REF = [
  ['AT+VER=?', 'Firmware version'], ['AT+CFG', 'Print all settings'], ['AT+DEUI=?', 'Device EUI'],
  ['AT+MOD=1', 'RS485 / Modbus mode (2 = TTL)'], ['AT+BAUDR=19200', 'Serial speed'], ['AT+PARITY=2', 'Parity: 0 none, 1 odd, 2 even'],
  ['AT+STOPBIT=1', 'Stop bits'], ['AT+DATABIT=8', 'Data bits'],
  ['AT+5VT=8000', 'ms the 5 V output (booster) is on before sampling. 65535 = always on (bench only)'],
  ['AT+COMMAND1=01 03 15 4A 00 02,1', 'Slot request (hex, ,1 appends CRC)'], ['AT+DATACUT1=9,2,4~7', 'Reply length, 1=bytes/2=range, positions'],
  ['AT+CMDDL1=2000', 'Slot reply timeout (ms)'], ['AT+CMDEAR=1,F', 'Erase slots (hex 1..F)'],
  ['AT+DATAUP=0', 'One uplink (1 = split, 2 = separate)'], ['AT+PAYVER=1', 'Payload version byte'],
  ['AT+TDC=1200000', 'Uplink interval (ms)'], ['AT+ADR=1', 'Adaptive data rate'], ['AT+DR=3', 'Fixed data rate (ADR off)'],
  ['AT+GETSENSORVALUE=0', 'Run all slots now and print (1 = also send)'], ['AT+CFGDEV=01 03 1B 47 00 0E,1', 'One-off Modbus frame (sensor discovery shown)'],
  ['AT+FDR', 'Factory reset (keeps LoRaWAN keys)'], ['ATZ', 'Restart the node'],
];
const QUICK = ['AT+VER=?', 'AT+CFG', 'AT+5VT=?', 'AT+TDC=?', 'AT+COMMAND1=?', 'AT+GETSENSORVALUE=0'];

const ts = d => d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
const history = []; let hpos = 0;

route('console', (el, { onCleanup }) => {
  const draw = () => { clear(el); el.append(render(onCleanup)); };
  let shown = app.conn;            // redraw only when the connection changes, not on every state event (e.g. sonde power)
  const off = app.on(t => { if (t === 'state' && app.conn !== shown) { shown = app.conn; draw(); } });
  onCleanup(off); draw();
});

function render(onCleanup) {
  const term = h('div', { class: 'term', role: 'log', 'aria-live': 'polite', tabindex: 0 });
  const hex = h('input', { type: 'checkbox' });
  const line = e => {
    const cls = { tx: 'tx', info: 'info', radio: 'radio' }[e.type] || '';
    const d = h('div', { class: cls }, h('span', { class: 'ts' }, '[' + ts(e.at) + '] '), (e.type === 'tx' ? '> ' : e.type === 'rx' ? '< ' : e.type === 'radio' ? '~ ' : '# ') + e.text);
    const stick = term.scrollTop + term.clientHeight >= term.scrollHeight - 30;
    term.append(d); if (stick) term.scrollTop = term.scrollHeight;
  };
  app.log.slice(-800).forEach(line);
  requestAnimationFrame(() => { term.scrollTop = term.scrollHeight; });
  const off = app.on((t, e) => {
    if (t === 'log') line(e);
    if (t === 'raw' && hex.checked && e.text instanceof Uint8Array) line({ type: 'info', at: e.at, text: 'raw ' + hexOf(e.text) });
  });
  const prevCleanup = onCleanup; prevCleanup(() => off());

  if (!app.conn) return h('div', {}, h('h1', {}, 'AT console'),
    h('p', { class: 'muted' }, 'Talk to the node directly. Connect over Bluetooth or a USB-TTL cable (GND, TX, RX only, never VCC).'),
    connectPanel({ allowBlankEui: true, onConnected: () => {} }),
    app.log.length ? [h('h3', {}, 'Previous log'), term] : null);

  const s = app.conn.session;
  const ro = h('input', { type: 'checkbox', checked: s.readOnly, onchange: e => { s.readOnly = e.target.checked; } });
  const input = h('input', { type: 'text', placeholder: 'Type an AT command, e.g. AT+CFG   (↑/↓ for history)', autocomplete: 'off', spellcheck: 'false', list: 'atref' });
  const send = () => {
    const c = input.value.trim(); if (!c) return;
    s.send(c); history.push(c); hpos = history.length; input.value = '';
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') send();
    else if (e.key === 'ArrowUp' && hpos > 0) { input.value = history[--hpos]; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { hpos = Math.min(history.length, hpos + 1); input.value = history[hpos] || ''; e.preventDefault(); }
  });
  const pin = h('input', { type: 'password', placeholder: 'password', style: { maxWidth: '160px' } });
  const text = () => app.log.map(e => '[' + ts(e.at) + '] ' + (e.type === 'tx' ? '> ' : e.type === 'rx' ? '< ' : e.type === 'radio' ? '~ ' : '# ') + e.text).join('\n');

  return h('div', {},
    h('h1', {}, 'AT console'),
    h('div', { class: 'note warn' }, 'Commands go straight to the node with no checks. Wrong settings can stop it reading the sonde; use Reset or the setup guide to recover.'),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' }, id: 'consoleGrid' },
      h('div', {},
        h('div', { class: 'quick' }, QUICK.map(q => h('button', { onclick: () => s.send(q) }, q))),
        h('div', { style: { height: '8px' } }), term,
        h('div', { class: 'cmdline' }, input, h('button', { class: 'primary', onclick: send }, 'Send')),
        h('datalist', { id: 'atref' }, REF.map(([c, d]) => h('option', { value: c }, d))),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('label', { class: 'check' }, ro, h('span', { class: 'small' }, 'Read-only (block setting changes)')),
          h('label', { class: 'check' }, hex, h('span', { class: 'small' }, 'Show raw bytes')),
          pin, h('button', { onclick: () => { if (pin.value) { s.writeRaw(pin.value + '\r\n', { secret: true }); pin.value = ''; } } }, 'Send password'),
          h('button', { onclick: () => { app.log.length = 0; term.replaceChildren(); } }, 'Clear'),
          h('button', { onclick: () => navigator.clipboard.writeText(text()).then(() => toast('Log copied')) }, 'Copy log'),
          h('button', { onclick: () => download('dragino-log-' + Date.now() + '.txt', text()) }, 'Save log'))),
      h('div', {},
        h('div', { class: 'card' }, h('h3', {}, 'Command reference'), h('p', { class: 'muted small' }, 'Click to put a command in the input box.'),
          h('dl', { class: 'ref' }, REF.map(([c, d]) => [h('dt', { onclick: () => { input.value = c; input.focus(); } }, c), h('dd', {}, d)]))),
        modbusHelper())));
}

function modbusHelper() {
  // Register picker from the register database, grouped by model.
  const sel = h('select', { onchange: e => { if (e.target.value) { const [reg0, n] = e.target.value.split(':'); reg.value = 40000 + +reg0; cnt.value = n; } } },
    h('option', { value: '' }, 'Pick a reading (optional)'),
    supportedModels().map(m => h('optgroup', { label: m.name }, m.readings.map(r => h('option', { value: r.uid + ':' + (m.protocol === 'plc-interface' ? 5 : 8) }, r.uid + '  ' + r.name)))));
  const reg = h('input', { type: 'number', value: 45451, min: 40001, max: 105536 });
  const cnt = h('input', { type: 'number', value: 2, min: 1, max: 60 });
  const out = h('pre', { class: 'code' }, 'Register numbers as in the manual (40001-based). The node takes about 5 s per reply.');
  return h('div', { class: 'card' }, h('h3', {}, 'Modbus read helper'), sel,
    h('div', { class: 'grid two', style: { marginTop: '8px' } }, h('label', { class: 'field' }, h('span', {}, 'Register'), reg), h('label', { class: 'field' }, h('span', {}, 'Count'), cnt)),
    h('button', { onclick: async () => {
      const r = +reg.value, c = +cnt.value;
      if (!(r >= 40001) || !(c >= 1 && c <= 60)) { out.textContent = 'Register must be 40001 or higher, count 1-60.'; return; }
      const res = await runBusy('Reading registers', b => app.conn.session.readRegs(DEFAULT_SLAVE, r - 40001, c, { signal: b.signal }), { estimate: '5-10 s' });
      if (!res) return;
      if (!res.data) { out.textContent = 'Failed: ' + (res.detail || res.err) + (res.raw?.length ? '\n' + res.raw.join('\n') : ''); return; }
      const d = res.data;
      out.textContent = 'Wire address ' + (r - 40001) + '\nHex:    ' + hexOf(d) +
        (d.length >= 2 ? '\nuint16: ' + u16(d) : '') + (d.length >= 4 ? '\nuint32: ' + u32(d) + '\nfloat:  ' + f32(d) : '');
    } }, 'Read'), out);
}
