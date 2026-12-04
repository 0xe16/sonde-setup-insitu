// Uplink decoding, plus a general decoder template for The Things Network and ThingsBoard.
// The template has one list to edit (which readings, in order); everything else is computed from it, so a user who
// lost their file can rebuild it by typing the reading names. Typed arrays are avoided (ThingsBoard sandbox).
import { f32 } from './modbus.js';
import { PARAMS, paramKey, MODELS, getModel } from './sonde.js';
import { OFFLINE_DEFAULT } from './planner.js';

// In-Situ data quality IDs that come with a real measurement (RDO PRO-X/Titan Modbus guide, section 4.3):
// 0 normal, 1 user cal expired, 2 factory cal expired, 5 sensor warning. Anything else (3 error, 4 warm-up,
// 6 calibrating, 7 sensor missing, undocumented codes such as 179) carries no measurement.
export const VALID_STATUS = [0, 1, 2, 5];

// Same rules as the template below. Keys match the template output.
export function decodePayload(bytes, layout, offlineValue = OFFLINE_DEFAULT) {
  if (bytes.length < 3) return { error: 'payload too short' };
  const out = { BatV: (((bytes[0] << 8) | bytes[1]) & 0x7FFF) / 1000, payload_version: bytes[2] };
  for (const s of layout.slots) {
    if (s.kind !== 'param' || bytes.length < s.offset + 4) continue;
    if (bytes.slice(s.offset, s.offset + 4).every(b => b === 0xFF)) continue;     // node filled a missed reading with FF
    const v = f32(bytes, s.offset);
    const st = s.withQuality && bytes.length >= s.offset + 6 ? (bytes[s.offset + 4] << 8) | bytes[s.offset + 5] : null;
    if ((offlineValue !== null && v === offlineValue) || (st !== null && !VALID_STATUS.includes(st))) out[s.key + '_offline'] = true;
    else if (Number.isFinite(v)) out[s.key] = Math.round(v * 1000) / 1000;
    if (st !== null) out[s.key + '_status'] = st;
  }
  return out;
}

const catalogue = () => Object.keys(PARAMS).map(Number).sort((a, b) => a - b)
  .map(id => '//   ' + String(id).padStart(3) + '  ' + paramKey(id).padEnd(28) + PARAMS[id]).join('\n');
// Readings that are renamed on one model because a parameter appears more than once (e.g. Aqua TROLL 400 temperature).
const renamed = () => MODELS.flatMap(m => m.readings.filter(r => r.key !== paramKey(r.pid)).map(r => '//   ' + m.name + ', register ' + r.uid + ': ' + r.key)).join('\n');

// The editable block. `readings` are telemetry keys in ascending parameter-ID order (the order the app programs them).
function config(readings, withStatus) {
  return `// ============ EDIT THIS PART TO MATCH YOUR NODE ============
// List the readings your node sends, in the same order as on the app's "Choose readings" page
// (see the table at the bottom). Leave the list empty [] and the
// decoder will output value_1, value_2, ... instead.
var READINGS = [${readings.map(k => JSON.stringify(k)).join(', ')}];
// true only if "Also send each sensor's status code" was ticked in the app.
var WITH_STATUS = ${withStatus ? 'true' : 'false'};
// Value the sonde sends when a sensor is offline (the app sets -9999; the sonde's own default is 0).
var OFFLINE_VALUE = ${OFFLINE_DEFAULT};
// ===========================================================
`;
}

const CORE = `
function bytesToFloat(b0, b1, b2, b3) {
  var bits = (((b0 & 0xFF) << 24) | ((b1 & 0xFF) << 16) | ((b2 & 0xFF) << 8) | (b3 & 0xFF)) >>> 0;
  var sign = (bits >>> 31) === 0 ? 1 : -1;
  var exp = (bits >>> 23) & 0xFF;
  var man = bits & 0x7FFFFF;
  if (exp === 0xFF) return man ? NaN : sign * Infinity;
  if (exp === 0) return sign * man * Math.pow(2, -149);
  return sign * (1 + man / 8388608) * Math.pow(2, exp - 127);
}

// Message layout (AT+DATAUP=0): [battery 2][PAYVER 1][wake 1, not used] then 4 bytes per reading (+2 status bytes if WITH_STATUS).
function decodeSondePayload(bytes) {
  var out = {};
  if (bytes.length < 3) return out;
  out.BatV = (((bytes[0] << 8) | bytes[1]) & 0x7FFF) / 1000;
  out.payload_version = bytes[2];
  var size = WITH_STATUS ? 6 : 4;
  var count = READINGS.length ? READINGS.length : Math.floor((bytes.length - 4) / size);
  for (var i = 0; i < count; i++) {
    var o = 4 + i * size;
    if (bytes.length < o + 4) break;
    var key = READINGS.length ? READINGS[i] : 'value_' + (i + 1);
    if (bytes[o] === 0xFF && bytes[o + 1] === 0xFF && bytes[o + 2] === 0xFF && bytes[o + 3] === 0xFF) continue;  // missed reading
    var v = bytesToFloat(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    var st = WITH_STATUS && bytes.length >= o + 6 ? (bytes[o + 4] << 8) | bytes[o + 5] : null;
    // With status codes, only 0, 1, 2 and 5 come with a real measurement (In-Situ data quality IDs).
    if (v === OFFLINE_VALUE || (st !== null && st !== 0 && st !== 1 && st !== 2 && st !== 5)) out[key + '_offline'] = true;
    else if (isFinite(v)) out[key] = Math.round(v * 1000) / 1000;
    if (st !== null) out[key + '_status'] = st;
  }
  return out;
}
`;

const TABLE = () => `
// Parameter IDs and reading names (In-Situ register database). List your readings in register order:
// lowest parameter ID first on Aqua TROLL 500-800, lowest register first on other models (the app shows the order).
${catalogue()}
// Model-specific names where a parameter appears more than once:
${renamed()}
`;

export const readingKeys = layout => layout ? layout.slots.filter(s => s.kind === 'param').map(s => s.key) : [];

// The Things Stack: Applications > (your app) > Payload formatters > Uplink > Custom Javascript formatter.
const idLine = cid => cid ? '// Config ID ' + cid + ' (matches the setup record)\n' : '';
export function ttnFormatter(layout, { configId } = {}) {
  return `// Sonde Setup - decoder for The Things Stack (In-Situ instrument + Dragino RS485-LB)\n` + idLine(configId) + config(readingKeys(layout), !!layout?.withQuality) + CORE + `
function decodeUplink(input) {
  if (input.fPort !== 2) return { data: { fPort: input.fPort }, warnings: ['not a sensor reading (status or other port)'] };
  return { data: decodeSondePayload(input.bytes) };
}
` + TABLE();
}

// ChirpStack v4: Device profiles > (profile) > Codec > "JavaScript functions". ES5 code, as ChirpStack's QuickJS
// runtime is stricter than browsers. Same template and output keys as the TTN formatter.
export function chirpstackCodec(layout, { configId } = {}) {
  return `// Sonde Setup - decoder for ChirpStack v4 (In-Situ instrument + Dragino RS485-LB)\n` + idLine(configId) + config(readingKeys(layout), !!layout?.withQuality) + CORE + `
function decodeUplink(input) {
  if (input.fPort !== 2) return { data: { fPort: input.fPort }, warnings: ['not a sensor reading (status or other port)'] };
  return { data: decodeSondePayload(input.bytes) };
}
` + TABLE();
}

// ThingsBoard: Integrations center > Data converters > Uplink, type JavaScript. Works with The Things Stack integration.
// Uses the TTN-decoded values when present, otherwise decodes the raw bytes itself.
export function thingsBoardDecoder(layout, { configId } = {}) {
  return `// Sonde Setup - decoder for ThingsBoard (uplink data converter, JavaScript) for The Things Stack integration\n` + idLine(configId) + config(readingKeys(layout), !!layout?.withQuality) + CORE + `
function bytesFromBase64(s) {
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var c = chars.indexOf(s.charAt(i)); if (c < 0) continue;
    buf = (buf << 6) | c; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xFF); }
  }
  return out;
}

var msg = JSON.parse(String.fromCharCode.apply(String, payload));
var up = msg.uplink_message || {};
var ids = msg.end_device_ids || {};
var values = {};
if (up.f_port === 2) {
  values = (up.decoded_payload && up.decoded_payload.BatV !== undefined) ? up.decoded_payload : decodeSondePayload(bytesFromBase64(up.frm_payload || ''));
  if (up.rx_metadata && up.rx_metadata.length) { values.rssi = up.rx_metadata[0].rssi; values.snr = up.rx_metadata[0].snr; }
}
var ts = Date.parse(msg.received_at);
return {
  deviceName: ids.device_id || ids.dev_eui,
  deviceType: ${JSON.stringify(((layout?.model && getModel(layout.model)?.name) || 'In-Situ instrument') + ' sonde')},
  attributes: { devEui: ids.dev_eui, fPort: up.f_port },
  telemetry: { ts: isNaN(ts) ? Date.now() : ts, values: values }
};
` + TABLE();
}

// Example TTN uplink JSON for ThingsBoard's "Test decoder function" button.
export function sampleTtnMessage(devEui, bytes) {
  const b64 = typeof btoa === 'function' ? btoa(String.fromCharCode(...bytes)) : Buffer.from(bytes).toString('base64');
  return JSON.stringify({ end_device_ids: { device_id: 'sonde-' + (devEui || '').slice(-6).toLowerCase(), dev_eui: devEui },
    received_at: new Date().toISOString(), uplink_message: { f_port: 2, frm_payload: b64, rx_metadata: [{ rssi: -85, snr: 7.5 }] } }, null, 2);
}
