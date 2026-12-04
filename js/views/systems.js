// "My systems": saved systems (export as CSV or PDF), reconnect and manage them, and the ThingsBoard guide.
import { h, clear, confirmBox, toast, fmt, download } from '../ui.js';
import { app, route, connectPanel, runBusy, disconnect } from '../app.js';
import { startManage, powerSummary } from './setup.js';
import { buildLayout, chooseDataRate, parseCfg, inferConfigured } from '../planner.js';
import { ttnFormatter, thingsBoardDecoder, chirpstackCodec, sampleTtnMessage, readingKeys } from '../decoder.js';
import { floatBytes } from '../modbus.js';
import { getModel, readingName } from '../sonde.js';
import { normalize } from '../export.js';
import { toCsv, enrich, summaryLines } from '../export.js';
import * as store from '../store.js';

let target = null;           // DevEUI picked from the list

route('systems', (el, { onCleanup }) => {
  const draw = () => { clear(el); el.append(render()); };
  let shown = app.conn;            // redraw only when the connection changes, not on every state event (e.g. sonde power)
  const off = app.on(t => { if (t === 'state' && app.conn !== shown) { shown = app.conn; draw(); } });
  onCleanup(off);
  draw();
});

function render() {
  const devs = store.listDevices().map(enrich);
  return h('div', {},
    app.conn ? connectedView() : listView(devs),
    exportCard(devs),
    thingsBoardGuide(devs),
    printReport(devs));
}

function listView(devs) {
  return h('div', { class: 'no-print' },
    h('h1', {}, 'My systems'),
    h('p', { class: 'muted' }, 'Systems you have set up in this browser. Pick one to reconnect, check it, change its readings or take a test reading.'),
    devs.length ? h('div', { class: 'grid two' }, devs.map(d => h('div', { class: 'card' },
      h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, d.nickname || d.devEui),
        d.testOk ? h('span', { class: 'badge ok' }, 'tested') : h('span', { class: 'badge warn' }, 'not tested')),
      h('dl', { class: 'kv', style: { margin: '10px 0' } }, summaryLines(d).slice(0, 7).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, k === 'Node ID' ? h('code', {}, v) : v)])),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => { target = d.devEui; pickedPanel(); } }, 'Connect'),
        h('button', { onclick: () => download('ttn-payload-formatter-' + d.devEui + '.js', formatterFor(d, 'ttn'), 'text/javascript') }, 'Decoder for TTN'),
        h('button', { onclick: () => download('chirpstack-codec-' + d.devEui + '.js', formatterFor(d, 'cs'), 'text/javascript') }, 'Decoder for ChirpStack'),
        h('button', { onclick: () => download('thingsboard-uplink-converter-' + d.devEui + '.js', formatterFor(d, 'tb'), 'text/javascript') }, 'Decoder for ThingsBoard'),
        h('button', { class: 'link', onclick: async () => { if (await confirmBox('Forget this system?', 'It is removed from this browser only. The node keeps its settings.', 'Forget', true)) { store.deleteDevice(d.devEui); store.setPin(d.devEui, ''); location.reload(); } } }, 'Forget')))))
      : h('div', { class: 'note' }, 'No saved systems yet. Systems are saved here when you finish "Set up a new sonde", or you can connect to any node below.'),
    h('div', { id: 'pickArea', style: { marginTop: '16px' } },
      connectPanel({ title: 'Connect to a system that is not listed', devEui: target || '', onConnected: () => {} })));
}

const layoutFor = d => { d = normalize(d); try { return d.readings?.length ? buildLayout({ model: d.model, readings: d.readings, withQuality: d.withQuality, blockLayout: d.blockLayout }) : null; } catch { return null; } };
const formatterFor = (d, kind) => { const L = layoutFor(d), o = { configId: d.configId }; return kind === 'tb' ? thingsBoardDecoder(L, o) : kind === 'cs' ? chirpstackCodec(L, o) : ttnFormatter(L, o); };

function pickedPanel() {
  const area = document.getElementById('pickArea');
  area.replaceChildren(connectPanel({ title: 'Connect to ' + (store.getDevice(target)?.nickname || target), devEui: target, onConnected: () => {} }));
  area.scrollIntoView({ behavior: 'smooth' });
}

function connectedView() {
  const eui = app.conn.devEui;
  const rec = eui ? enrich(store.getDevice(eui) || { devEui: eui }) : null;
  const out = h('div');
  const testBtn = h('button', { onclick: async () => {
    out.replaceChildren();
    const wf = app.conn.wf;
    const r = await runBusy('Taking a test reading', async b => {
      const cfg = parseCfg((await wf.s.exchange('AT+CFG', { timeout: 8000, signal: b.signal })).lines);
      const inf = inferConfigured(cfg, rec?.model || null);
      if (!inf.params.length) throw Object.assign(new Error('This node is not set up to read the sonde yet.'), { code: 'TEST_READ_FAILED', detail: 'no sonde readings configured' });
      if (!inf.model) throw Object.assign(new Error('The node reads registers that match no known model.'), { code: 'UNKNOWN_MODEL', detail: 'registers ' + inf.addresses.map(a => a + 1).join(', ') });
      const layout = buildLayout({ model: inf.model, readings: inf.readings, withQuality: !!rec?.withQuality, blockLayout: rec?.blockLayout });
      return { layout, inf, res: await wf.testRead(layout, inf.warmupMs || 8000, { signal: b.signal }) };
    }, { target: out, estimate: '20-60 s' });
    if (!r) return;
    const { layout, inf, res } = r;
    out.replaceChildren(h('div', { class: 'card' }, h('h3', {}, res.ok ? 'Test reading' : 'Test reading (incomplete)'),
      h('div', { class: 'tw' }, h('table', { class: 'conn' }, h('tbody', {},
        layout.slots.filter(s => s.kind === 'param').map(s => h('tr', {}, h('td', {}, s.name), h('td', { class: 'mono' },
          res.decoded[s.key] !== undefined ? fmt(res.decoded[s.key]) : res.decoded[s.key + '_offline'] ? 'sensor offline' : 'missing'))),
        h('tr', {}, h('td', {}, 'Node battery'), h('td', { class: 'mono' }, (res.decoded.BatV ?? '?') + ' V'))))),
      !res.ok ? h('p', { class: 'muted' }, 'Missing values usually mean the sonde needs a longer warm-up. Use "Check & change setup" to adjust it.') : null,
      res.offline?.length ? h('p', { class: 'ic-warn' }, res.offline.map(o => o.name).join(', ') + ': the sonde sent its off-line value, so that sensor has no valid reading. Check the sensor (see Help → Troubleshooting → "A sensor reports no valid reading").') : null),
      inf.intervalMin ? powerSummary(layout, chooseDataRate(layout.totalBytes), { intervalMin: inf.intervalMin, warmupMs: inf.warmupMs || 8000 }) : null);
    if (eui) store.saveDevice(eui, { testOk: res.ok });
  } }, 'Take a test reading');
  return h('div', { class: 'no-print' },
    h('h1', {}, rec?.nickname || 'Connected system'),
    h('p', { class: 'muted' }, 'Connected to ', h('code', {}, app.conn.label), app.conn.firmware ? ' (firmware ' + app.conn.firmware + ')' : '', '.'),
    h('div', { class: 'grid three' },
      h('button', { class: 'card choice', onclick: () => startManage(eui) }, h('h3', {}, 'Check & change setup'),
        h('p', {}, 'Check the node and sonde, rescan sensors, change readings or interval, program and test. Same as setup without the hands-on steps.')),
      h('div', { class: 'card choice' }, h('h3', {}, 'Quick test'), h('p', {}, 'Run one full reading cycle exactly as in the field and show the values.'), testBtn),
      h('a', { class: 'card btn choice', href: '#/reset' }, h('h3', {}, 'Reset'), h('p', {}, 'Clear the sonde configuration from the node or restore factory defaults.'))),
    out,
    h('div', { class: 'row', style: { marginBottom: '16px' } }, h('a', { class: 'btn', href: '#/console' }, 'Open AT console'),
      h('button', { onclick: () => rebuildFromNode(out, rec) }, 'Rebuild decoders from this node'),
      h('button', { onclick: async () => { if (app.conn.wf.powerRestore != null) await app.conn.wf.powerRestoreNow(); await disconnect(); toast('Disconnected'); } }, 'Disconnect')));
}

// Read what the node is programmed with and generate matching decoders (for a lost decoder file).
async function rebuildFromNode(out, rec) {
  const r = await runBusy('Reading the node setup', async b => inferConfigured(parseCfg((await app.conn.wf.s.exchange('AT+CFG', { timeout: 8000, signal: b.signal })).lines), rec?.model || null), { target: out, estimate: '5-10 s' });
  if (!r) return;
  if (!r.addresses.length) { out.replaceChildren(h('div', { class: 'note warn' }, 'This node is not set up to read any sonde values, so there is nothing to decode.')); return; }
  if (!r.model) { out.replaceChildren(h('div', { class: 'note warn' }, 'The node reads registers ' + r.addresses.map(a => a + 1).join(', ') + ', which match no model in the register database.')); return; }
  const L = buildLayout({ model: r.model, readings: r.readings, withQuality: !!rec?.withQuality, blockLayout: rec?.blockLayout });
  out.replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Decoders matching this node'),
    h('p', {}, 'The node sends (' + getModel(r.model).name + '): ' + r.readings.map(u => readingName(getModel(r.model), u)).join(', ') + '.' + (rec?.withQuality ? ' Status codes: on (from the saved record).' : ' If you ticked "send status codes" during setup, set WITH_STATUS = true in the files.')),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => download('ttn-payload-formatter.js', ttnFormatter(L), 'text/javascript') }, 'TTN payload formatter'),
      h('button', { class: 'primary', onclick: () => download('chirpstack-codec.js', chirpstackCodec(L), 'text/javascript') }, 'Decoder for ChirpStack'),
      h('button', { class: 'primary', onclick: () => download('thingsboard-uplink-converter.js', thingsBoardDecoder(L), 'text/javascript') }, 'ThingsBoard uplink converter'))));
}

// ---------- export ----------
function exportCard(devs) {
  const none = !devs.length;
  return h('div', { class: 'card no-print' }, h('h2', {}, 'Export saved systems'),
    h('p', { class: 'muted' }, 'Keep a record outside this browser: the details of every saved system, with readings, interval and battery estimate. Passwords are never exported.'),
    h('div', { class: 'row' },
      h('button', { disabled: none, onclick: () => download('sonde-systems-' + new Date().toISOString().slice(0, 10) + '.csv', toCsv(devs), 'text/csv') }, 'Download spreadsheet (CSV)'),
      h('button', { disabled: none, onclick: () => window.print() }, 'Save as PDF / print')),
    none ? h('p', { class: 'small muted' }, 'Nothing to export yet.') : h('p', { class: 'small muted' }, 'For PDF: in the print window choose "Save as PDF" as the printer.'));
}

function printReport(devs) {
  return h('section', { class: 'print-only' },
    h('h1', {}, 'Sonde Setup: saved systems'), h('p', {}, 'Exported ' + new Date().toLocaleString() + '. ' + devs.length + ' system' + (devs.length === 1 ? '' : 's') + '.'),
    devs.map(d => h('div', { class: 'card' }, h('h2', {}, d.nickname || d.devEui),
      h('dl', { class: 'kv' }, summaryLines(d).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])),
      d.readings?.length ? h('p', { class: 'small' }, 'Decoder READINGS list: ', h('code', {}, JSON.stringify(readingKeys(layoutFor(d))))) : null)),
    h('p', { class: 'small' }, 'Battery life figures are estimates from manufacturer specifications. Use at your own risk.'));
}

// ---------- ThingsBoard ----------
// Official tutorials (checked links). The app only spells out the steps specific to this node.
const LINKS = {
  ttnAccount: 'https://www.thethingsindustries.com/docs/concepts/ttn/',
  ttnApp: 'https://www.thethingsindustries.com/docs/integrations/adding-applications/',
  ttnDevice: 'https://www.thethingsindustries.com/docs/hardware/devices/adding-devices/manual/',
  tbTtn: 'https://thingsboard.io/docs/pe/user-guide/integrations/ttn/',
  chirpstack: 'https://www.chirpstack.io/docs/chirpstack/use/device-profiles.html',
};
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

function thingsBoardGuide(devs) {
  const pick = h('select', { 'aria-label': 'System' }, h('option', { value: '' }, 'General template (I will fill in the readings)'),
    devs.filter(d => d.readings?.length).map(d => h('option', { value: d.devEui }, (d.nickname || d.devEui) + ': ' + d.readings.length + ' readings')));
  const chosen = () => devs.find(d => d.devEui === pick.value) || null;
  const sampleBytes = () => {
    const L = layoutFor(chosen() || {}); const n = L ? L.slots.length - 1 : 3;
    return [0x0E, 0x82, 1, 1, ...Array.from({ length: n }, (_, i) => floatBytes([19.5, 7.8, 233, 0.998, 12.03][i % 5])).flat()];
  };
  const dl = (kind, name, label, primary = true) => h('button', { class: primary ? 'primary' : '', onclick: () => download(name, formatterFor(chosen() || {}, kind), 'text/javascript') }, label);
  const step = (...k) => h('li', {}, ...k);
  return h('div', { class: 'card no-print', id: 'thingsboard' },
    h('h2', {}, 'Send readings to a dashboard'),
    h('p', {}, 'Readings travel node → gateway → network server (The Things Network or ChirpStack) → ThingsBoard. Each platform needs a small file that turns the node\u2019s raw message into named readings. They all do the same job; each platform just has its own name for it:'),
    h('ul', {},
      h('li', {}, h('strong', {}, 'The Things Network: '), '"payload formatter"'),
      h('li', {}, h('strong', {}, 'ChirpStack: '), '"codec"'),
      h('li', {}, h('strong', {}, 'ThingsBoard: '), '"uplink data converter"')),
    h('p', { class: 'muted small' }, 'You need the one for your network server (TTN or ChirpStack), plus the ThingsBoard one if you use ThingsBoard.'),

    h('div', { class: 'card flat' }, h('h3', {}, '1. Get the files'),
      h('label', { class: 'field', style: { maxWidth: '460px' } }, h('span', {}, 'Files for'), pick),
      h('div', { class: 'row' },
        dl('ttn', 'ttn-payload-formatter.js', 'TTN payload formatter'),
        dl('cs', 'chirpstack-codec.js', 'ChirpStack codec'),
        dl('tb', 'thingsboard-uplink-converter.js', 'ThingsBoard uplink converter'),
        h('button', { onclick: () => download('thingsboard-test-message.json', sampleTtnMessage(chosen()?.devEui || 'A840410000000000', sampleBytes()), 'application/json') }, 'Test message (JSON)')),
      h('div', { class: 'note info', style: { marginTop: '12px' } }, h('strong', {}, 'Forgot to save your file? '),
        'Download the general template and change one line at the top: ', h('code', {}, 'var READINGS = ["temperature", "ph"];'),
        '. List your readings in the same order as on the "Choose readings" page (lowest parameter ID first; the table at the bottom of the file lists every name). If you ticked "send status codes", also set ', h('code', {}, 'WITH_STATUS = true'),
        '. Or connect to the node and press "Rebuild decoders from this node": the app reads what the node actually sends and fills the list in for you.')),

    h('div', { class: 'card flat' }, h('h3', {}, '2. Add the node to The Things Network'),
      h('p', {}, 'First time? Follow the official guides to ', ext(LINKS.ttnAccount, 'sign in / create a TTN account'), ' and ', ext(LINKS.ttnApp, 'create an application'), '. Then, in your application:'),
      h('ol', { class: 'howto' },
        step(h('strong', {}, 'End devices → + Register end device'), ' → "Enter end device specifics manually":',
          h('ul', {}, h('li', {}, 'Frequency plan: United States 902-928 MHz, FSB 2 (used by TTN)'), h('li', {}, 'LoRaWAN version: 1.0.3'), h('li', {}, 'Regional parameters: RP001 1.0.3 revision A'),
            h('li', {}, 'JoinEUI (AppEUI), DevEUI (the node ID) and AppKey: from the node\u2019s sticker'), h('li', {}, 'End device ID: e.g. ', h('code', {}, 'sonde-1a2b3c'), ' (this becomes the device name in ThingsBoard)'))),
        step('Press ', h('strong', {}, 'Register end device'), '.'),
        step(h('strong', {}, 'Payload formatters → Uplink'), ' → Formatter type "Custom Javascript formatter" → paste the TTN payload formatter → Save.'),
        step('Hold the node button for 5 seconds (green LED flashes) so it joins. Within a minute the device\u2019s ', h('strong', {}, 'Live data'), ' tab shows a join, then readings such as ', h('code', {}, 'temperature'), '.')),
      h('p', { class: 'small muted' }, 'More detail: ', ext(LINKS.ttnDevice, 'TTN guide: manually adding devices'), '.')),

    h('div', { class: 'card flat' }, h('h3', {}, '3. Connect ThingsBoard to TTN'),
      h('p', {}, 'Follow ', ext(LINKS.tbTtn, 'ThingsBoard\u2019s guide: The Things Stack Community integration'), '. When it asks for an uplink converter, paste the ThingsBoard uplink converter from step 1 (use the test message to try it).'),
      h('details', {}, h('summary', {}, 'Short version, for people who have done this before'),
        h('ol', { class: 'howto', style: { marginTop: '8px' } },
          step('TTN: application → Other integrations → MQTT: note the server (e.g. ', h('code', {}, 'nam1.cloud.thethings.network'), ') and username (', h('code', {}, 'app-id@ttn'), '); generate an API key that can read application traffic.'),
          step('ThingsBoard: Integrations center → Data converters → new Uplink converter (JavaScript) → paste the converter.'),
          step('ThingsBoard: Integrations → + → The Things Stack Community → pick the converter, enter server, username and API key.'),
          step('After the next reading the device appears under Entities → Devices. Battery is ', h('code', {}, 'BatV'), '; an offline sensor shows as ', h('code', {}, '<reading>_offline'), '.'))),
      h('p', { class: 'small muted' }, 'Integrations are part of ThingsBoard Cloud and Professional Edition.')),

    h('div', { class: 'card flat' }, h('h3', {}, 'Using ChirpStack instead of TTN'),
      h('ol', { class: 'howto' },
        step(h('strong', {}, 'Device profiles'), ' → your US915 profile (LoRaWAN 1.0.3, OTAA) → ', h('strong', {}, 'Codec'), ' tab → "JavaScript functions" → paste the ChirpStack codec → Submit.'),
        step('Add the node under your application with that profile, using the DevEUI and AppKey from the sticker.')),
      h('p', { class: 'small muted' }, 'More detail: ', ext(LINKS.chirpstack, 'ChirpStack guide: device profiles and codecs'), '.')),

    h('details', { class: 'card flat' }, h('summary', {}, 'Troubleshooting'),
      h('ul', {},
        h('li', {}, 'Nothing in TTN Live data: check the gateway is online and the node joined (green LED on for 5 s after holding the button).'),
        h('li', {}, 'TTN shows bytes but no readings: the TTN decoder (TTN calls it a payload formatter) is missing or the READINGS list does not match the node. Readings appear under the wrong names when the order is wrong.'),
        h('li', {}, 'Readings in TTN but not in ThingsBoard: open the integration → Events tab and the converter → Events (turn on Debug mode) to see errors.'),
        h('li', {}, 'Values of exactly -9999 never appear: they are turned into ', h('code', {}, '<reading>_offline = true'), ' on purpose.'))));
}
