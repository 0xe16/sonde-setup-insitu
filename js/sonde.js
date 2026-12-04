// In-Situ instrument models, built from the register database (js/registry-data.js, generated from
// registry/insitu_modbus_registry.xml). A "reading" is one register block on one model: on the Aqua TROLL 400 the
// same parameter (temperature) comes from three sensors, so readings are identified by register, not parameter ID.
import R from './registry-data.js';

export const DEFAULT_SLAVE = 1;
export const DISCOVERY_ADDR = 6983;            // register 6984, 14 registers (PLC interface only)
export const DISCOVERY_REGS = 14;
export const INFO = { deviceId: 9000, serial: 9001, firmware: 9006 };   // registers 9001, 9002, 9007 (all models)
export const PLC_BASE = 5450;                  // register 5451 + (ID - 1) x 7
export const PLC_STRIDE = 7;
export const MIN_SUPPLY_V = 8;
export const MAX_SUPPLY_V = 36;

// ---------------------------------------------------------------- additions to the XML, each with its source
// Departures from the XML, confirmed elsewhere. Kept here so the generated data stays a faithful copy of the XML.
const OVERRIDES = {
  'aqua-troll-500': {
    deviceIds: [33, 34], deviceIdSource: 'Aqua TROLL 500 Operator’s Manual (2026), "Reading Device Information": 33 = non-vented, 34 = vented.',
    minFirmware: '1.01', minFirmwareSource: 'Same manual: "Firmware version 1.01 or later"; the PLC interface was also confirmed working on a sonde with firmware 1.54. The archived older manual says 1.71.',
  },
};
// Sonde power while measuring, from each model's specification. Watts at the stated voltage; null = not published.
const POWER = {
  'aqua-troll-500': { typW: 12 * 0.016, maxW: 12 * 0.045, source: 'Aqua TROLL 500-800 Specifications: 16 mA typical, 45 mA max (voltage not stated; 12 V assumed)' },
  'aqua-troll-600': { typW: 12 * 0.016, maxW: 12 * 0.045, source: 'Aqua TROLL 500-800 Specifications: 16 mA typical, 45 mA max (voltage not stated; 12 V assumed)' },
  'aqua-troll-800': { typW: 12 * 0.016, maxW: 12 * 0.045, source: 'Aqua TROLL 500-800 Specifications: 16 mA typical, 45 mA max (voltage not stated; 12 V assumed)' },
  'aqua-troll-700': { typW: 12 * 0.040, maxW: 12 * 0.075, source: 'Aqua TROLL 700 Spec Sheet: 40 mA typical, 75 mA max (voltage not stated; 12 V assumed)' },
  'aqua-troll-400': { typW: 24 * 0.016, maxW: null, source: 'Aqua TROLL 400 Manual: 16 mA at 24 VDC; maximum not published' },
  'aqua-troll-100': { typW: 12 * 0.015, maxW: null, source: 'Aqua TROLL 100/200 Spec Sheet: 15 mA measurement (voltage not stated; 12 V assumed); maximum not published' },
  'aqua-troll-200': { typW: 12 * 0.015, maxW: null, source: 'Aqua TROLL 100/200 Spec Sheet: 15 mA measurement (voltage not stated; 12 V assumed); maximum not published' },
  'rugged-troll-200': { typW: 12 * 0.014, maxW: null, source: 'Rugged TROLL 100/200 Manual (older edition): 14 mA typical (voltage not stated; 12 V assumed)' },
  'rdo-pro-x': { typW: 24 * 0.006, maxW: 12 * 0.050, source: 'RDO PRO-X Manual: 6 mA typical at 24 VDC, 50 mA max at 12 VDC' },
  'rdo-titan': { typW: 24 * 0.006, maxW: 12 * 0.050, source: 'RDO Titan Manual: 6 mA typical at 24 VDC, 50 mA max at 12 VDC' },
};
// Models whose manuals give no measurement current: the closest published figure is used and labelled an estimate.
const POWER_ESTIMATE = {
  'level-troll-400': 'rugged-troll-200', 'level-troll-500': 'rugged-troll-200', 'level-troll-700': 'rugged-troll-200',
  'baro-troll': 'rugged-troll-200', 'rugged-baro-troll': 'rugged-troll-200', 'rdo-pro': 'rdo-pro-x',
};
// Models with their own internal battery (they also run on external power).
const OWN_BATTERY = new Set(['level-troll-400', 'level-troll-500', 'level-troll-700', 'baro-troll', 'rugged-troll-200', 'rugged-baro-troll', 'aqua-troll-100', 'aqua-troll-200']);

// ---------------------------------------------------------------- parameters, units, quality
export const PARAMS = Object.fromEntries(Object.entries(R.parameters).map(([id, p]) => [id, p.name]));
export const paramName = pid => R.parameters[pid]?.name || 'Parameter ' + pid;
export const paramKey = pid => R.parameters[pid]?.key || 'param_' + pid;
export const plcAddress = pid => PLC_BASE + (pid - 1) * PLC_STRIDE;
// The database stores ASCII symbols (C, uS/cm); show the usual characters.
const PRETTY = [[/^C$/, '°C'], [/^F$/, '°F'], [/^u/, 'µ'], [/cm3$/, 'cm³'], [/m3$/, 'm³']];
export const unitText = u => { let t = R.units[u]; if (!t) return u ? 'unit ' + u : ''; for (const [a, b] of PRETTY) t = t.replace(a, b); return t; };

// Plain-language hints shown on the reading picker, by parameter ID.
export const HINTS = {
  1: 'Water temperature. Almost always wanted.', 2: 'Raw pressure on the sensor.', 3: 'Water depth above the sensor.',
  9: 'Raw conductivity at the current temperature.', 10: 'Conductivity corrected to 25 °C. The usual choice for reports.',
  11: 'Inverse of conductivity. Rarely needed.', 12: 'Calculated from conductivity.', 13: 'Calculated from conductivity.',
  14: 'Calculated from conductivity and temperature.', 16: 'Air pressure, for compensating level readings.',
  17: 'Acidity of the water.', 18: 'Raw pH electrode voltage, for diagnostics.', 19: 'Oxidation-reduction potential.',
  20: 'Dissolved oxygen concentration.', 21: 'Dissolved oxygen as % of saturation.', 25: 'Water clarity.',
  30: 'Calculated from dissolved oxygen.', 32: 'Supply voltage at the sonde (booster output). Useful for health monitoring.',
};
// Pre-selected on the picker when present: first reading of each of these parameters.
export const RECOMMENDED = [1, 2, 3, 10, 16, 17, 19, 20, 25];

// Status codes in plain words. The In-Situ wording is kept as `detail` for technicians.
const PLAIN_QUALITY = {
  0: 'OK',
  1: 'Calibration due (reading still valid)',
  2: 'Factory calibration due (reading still valid)',
  3: 'Sensor error: no reading',
  4: 'Warming up: no reading yet',
  5: 'Sensor needs attention: reading less reliable',
  6: 'Calibrating: no reading',
  7: 'Sensor missing or cap not fitted: no reading',
};
export function qualityText(q) {
  const e = R.quality[q];
  if (!e) return { ok: false, valid: false, text: 'Unknown status: no reading', detail: 'Status code ' + q + ' is not documented by In-Situ.' };
  return { ok: q === 0, valid: e.valid, code: e.code, text: PLAIN_QUALITY[q] || e.text, detail: 'In-Situ status ' + q + ' (' + e.code + '): ' + e.text };
}

// ---------------------------------------------------------------- models
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

function buildReadings(dev) {
  const list = dev.readings.map(r => ({ uid: r.register, address: r.address, pid: r.pid, key: r.key, name: r.name,
    unit: r.unit, confidence: r.confidence, note: r.note, sensor: r.sensor }));
  // Make keys unique within the model (AT400: temperature from RDO, conductivity and level sensors).
  const dup = new Set(list.map(r => r.key).filter((k, i, a) => a.indexOf(k) !== i));
  for (const r of list) if (dup.has(r.key)) { r.key += '_' + (r.sensor ? slug(r.sensor) : r.uid); r.name += r.sensor ? ' (' + r.sensor + ' sensor)' : ''; }
  return list.sort((a, b) => a.uid - b.uid);
}

function powerFor(id) {
  if (POWER[id]) return { ...POWER[id], estimate: false };
  const from = POWER_ESTIMATE[id];
  if (from) return { ...POWER[from], estimate: true, source: 'Not published for this model; estimate from ' + POWER[from].source };
  return null;
}

export const MODELS = R.devices.map(d => {
  const o = OVERRIDES[d.id] || {};
  return {
    id: d.id, name: d.name, family: d.family, protocol: d.protocol, layout: d.layout,
    deviceIds: o.deviceIds || d.deviceIds, deviceIdText: d.deviceIdText, deviceIdSource: o.deviceIdSource || '',
    minFirmware: o.minFirmware || d.minFirmware, minFirmwareSource: o.minFirmwareSource || '',
    status: d.status, supported: d.protocol !== 'none', note: d.note, docs: d.docs,
    readings: buildReadings(d), power: powerFor(d.id), ownBattery: OWN_BATTERY.has(d.id),
  };
});

// Generic profiles for instruments whose device ID is not in the database.
// PLC family: every parameter in the database at its PLC address (the discovery bitmap says which exist).
export const GENERIC_PLC = {
  id: 'aqua-troll-plc', name: 'Aqua TROLL (500-800 family)', family: 'Aqua TROLL multiparameter sonde', protocol: 'plc-interface', layout: 'plc7',
  deviceIds: [], supported: true, status: 'generic', note: 'Device ID not in the register database; it answers the Modbus PLC interface, so the shared 500-800 register map is used. The discovery read shows which parameters it has.',
  readings: Object.entries(R.parameters).map(([pid, p]) => ({ uid: p.plcAddress + 1, address: p.plcAddress, pid: +pid, key: p.key, name: p.name, unit: p.unit, confidence: 'inferred', note: '', sensor: '' })).sort((a, b) => a.uid - b.uid),
  power: { ...POWER['aqua-troll-500'], estimate: true, source: 'Model not identified; ' + POWER['aqua-troll-500'].source }, ownBattery: false,
};

const ALL = [...MODELS, GENERIC_PLC];
export const getModel = id => ALL.find(m => m.id === id) || null;
export const modelsForDeviceId = n => MODELS.filter(m => m.deviceIds.includes(n));
export const supportedModels = () => MODELS.filter(m => m.supported);

// A PLC-interface parameter that is not in a model's own table (the discovery bitmap is authoritative): its block
// is at the shared formula address, and it is named from the parameter table.
export function plcReading(pid) {
  const known = GENERIC_PLC.readings.find(r => r.pid === pid);
  if (known) return known;
  const address = plcAddress(pid);
  return { uid: address + 1, address, pid, key: 'param_' + pid, name: 'Parameter ' + pid, unit: null, confidence: 'inferred', note: 'Reported by the sonde but not in the register database.', sensor: '' };
}
const isPlcUid = uid => uid > PLC_BASE && (uid - 1 - PLC_BASE) % PLC_STRIDE === 0;
export const findReading = (model, uid) => model?.readings.find(r => r.uid === uid)
  || (model?.protocol === 'plc-interface' && isPlcUid(uid) ? plcReading((uid - 1 - PLC_BASE) / PLC_STRIDE + 1) : null);
export const readingAt = (model, address) => findReading(model, address + 1);
export const readingName = (model, uid) => findReading(model, uid)?.name || 'Register ' + uid;
export const firmwareText = raw => (raw / 100).toFixed(2);
export const fwAtLeast = (fw, min) => {
  if (!min || !fw) return true;
  const a = fw.split('.').map(Number), b = String(min).split('.').map(Number);
  for (let i = 0; i < 2; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};

// Reading block layout. PLC models always use plc7. "native8|plc7" models: detected from a real block (below).
export const BLOCK = {
  plc7: { regs: 7, quality: 2, units: 3, pid: 4, sentinel: 5 },
  native8: { regs: 8, quality: 4, units: 3, pid: 2, sentinel: 5 },
};
// Block-layout detection rule from the register database (block-layouts/detection-rule).
// data: 8 registers from the block start; pids: parameter IDs that may legitimately be there (register 54 on level
// instruments holds one of 3/4/5). Returns 'native8', 'plc7', 'both' (cannot tell from this block) or null (no match).
export function detectLayout(data, pids) {
  const u = i => (data[2 * i] << 8) | data[2 * i + 1];
  const okQ = q => q >= 0 && q <= 7;
  const n8 = pids.includes(u(2)) && okQ(u(4));
  const p7 = pids.includes(u(4)) && okQ(u(2));
  return n8 && p7 ? 'both' : n8 ? 'native8' : p7 ? 'plc7' : null;
}
// Parameter IDs a reading's block may report (level instruments let the user pick depth / depth to water / elevation).
export const acceptablePids = r => [3, 4, 5].includes(r.pid) ? [3, 4, 5] : [r.pid];

// Bit n of discovery register r -> parameter ID 16r + n + 1.
export function decodeDiscovery(data) {
  const ids = [];
  for (let r = 0; r < data.length / 2; r++) {
    const w = (data[2 * r] << 8) | data[2 * r + 1];
    for (let b = 0; b < 16; b++) if (w & (1 << b)) { const id = r * 16 + b + 1; if (id <= 219) ids.push(id); }
  }
  return ids;
}
export function encodeDiscovery(ids) {                     // used by the simulator and tests
  const data = new Array(DISCOVERY_REGS * 2).fill(0);
  for (const id of ids) { const r = Math.floor((id - 1) / 16), b = (id - 1) % 16; const w = (data[2 * r] << 8 | data[2 * r + 1]) | (1 << b); data[2 * r] = w >> 8; data[2 * r + 1] = w & 255; }
  return data;
}

export const KNOWN_ISSUES = R.knownIssues;
export const REGISTRY_VERSION = R.schemaVersion + ' (' + R.generated + ')';
