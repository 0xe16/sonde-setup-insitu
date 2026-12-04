// Deterministic configuration model.
// Input: what the user wants (parameters, interval) + what the node currently reports.
// Output: an ordered list of AT steps, each with a readback check. Same input -> same plan, every time.
import { hx } from './modbus.js';
import { getModel, findReading, readingAt, MODELS, GENERIC_PLC } from './sonde.js';
export const BUILD = 12;          // bump in session.js, workflow.js, app.js, planner.js and main.js together

export const MAX_SLOTS = 15;
export const HEADER_BYTES = 3;                 // battery (2) + PAYVER (1)
export const SERIAL = { MOD: '1', BAUDR: '19200', PARITY: '2', STOPBIT: '1', DATABIT: '8' };
// US915 maximum application payload per data rate (dwell time off).
export const US915_DR = [
  { dr: 0, max: 11, sf: 'SF10', range: 'longest range' },
  { dr: 1, max: 53, sf: 'SF9', range: 'long range' },
  { dr: 2, max: 125, sf: 'SF8', range: 'medium range' },
  { dr: 3, max: 242, sf: 'SF7', range: 'shortest range' },
];
export const WAKE = { cmddl: 3000 };
export const PARAM_CMDDL = 2000;
export const DEFAULTS = { slave: 1, intervalMin: 20, warmupMs: 8000, withQuality: false, offlineValue: -9999, model: 'aqua-troll-500', blockLayout: 'plc7' };
// Reporting interval bounds (minutes). Below 5 min the sonde would barely switch off; above 24 h is almost certainly a typo.
export const INTERVAL_MIN = 5;
export const INTERVAL_MAX = 1440;
// Value the sonde reports for a sensor that is unplugged or failing. Its default 0.0 looks like a real reading.
export const OFFLINE_DEFAULT = -9999;

// Slots 1-9 are named COMMAND1..COMMAND9, slots 10-15 COMMANDA..COMMANDF (Dragino manual 2.6.2.3).
export const slotName = n => n < 10 ? String(n) : n.toString(16).toUpperCase();
export const slotFromName = x => parseInt(x, 16);

export function intervalText(min) {
  if (min < 60) return 'every ' + min + ' min';
  const hrs = Math.floor(min / 60), m = min % 60;
  return 'every ' + hrs + ' h' + (m ? ' ' + m + ' min' : '');
}
// Validate a typed interval. Returns {ok, minutes} or {ok:false, error}.
export function checkInterval(raw, unit = 'min', layout = null, warmupMs = DEFAULTS.warmupMs) {
  const n = Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: 'Enter a number, for example 15.' };
  const minutes = Math.round(unit === 'h' ? n * 60 : n);
  if (Math.abs((unit === 'h' ? n * 60 : n) - minutes) > 1e-9) return { ok: false, error: 'Use whole minutes (for example 90 instead of 1.25 h).' };
  if (minutes < INTERVAL_MIN) return { ok: false, error: 'The shortest interval is ' + INTERVAL_MIN + ' minutes.' };
  if (minutes > INTERVAL_MAX) return { ok: false, error: 'The longest interval is 24 hours (1440 minutes). Did you mean ' + (minutes >= 600 && minutes % 60 === 0 ? minutes / 60 + ' minutes' : 'a smaller number') + '?' };
  if (layout && minutes * 60 < sampleSeconds(layout, warmupMs) + 60) return { ok: false, error: 'Each reading takes about ' + sampleSeconds(layout, warmupMs) + ' s, so the interval must be longer.' };
  return { ok: true, minutes };
}

const frameText = bytes => bytes.map(hx).join(' ');

// Where each value lands in the uplink. Slot 1 is a throw-away read that wakes the sonde (1 byte kept as a status flag).
// desired.readings: register numbers (reading uids) on desired.model. Each slot reads the value (2 registers) at the
// block start; with status codes on a plc7 block, 3 registers (value + quality are adjacent there). On native8 blocks
// the quality sits 2 registers further on, which one slot cannot cut out, so status codes are not offered.
export function buildLayout(desired) {
  const d = { ...DEFAULTS, ...desired };
  d.model ||= DEFAULTS.model; d.blockLayout ||= getModel(d.model)?.protocol === 'plc-interface' ? 'plc7' : null;
  const model = getModel(d.model);
  if (!model) throw Object.assign(new Error('Unknown sonde model ' + d.model), { code: 'UNKNOWN_MODEL' });
  const uids = [...new Set(d.readings || [])].sort((a, b) => a - b);
  if (!uids.length) throw Object.assign(new Error('Pick at least one reading'), { code: 'NO_PARAMS' });
  if (uids.length > MAX_SLOTS - 1) throw Object.assign(new Error('At most ' + (MAX_SLOTS - 1) + ' readings fit in the node'), { code: 'TOO_MANY_PARAMS' });
  const readings = uids.map(uid => findReading(model, uid) || (() => { throw Object.assign(new Error('Register ' + uid + ' is not a ' + model.name + ' reading'), { code: 'UNKNOWN_READING' }); })());
  const withQuality = d.withQuality && d.blockLayout === 'plc7';
  const regs = withQuality ? 3 : 2, replyLen = 5 + regs * 2, cut = withQuality ? '4~9' : '4~7';
  const a0 = readings[0].address;
  const slots = [{ n: 1, kind: 'wake', command: frameText([d.slave, 3, a0 >> 8, a0 & 255, 0, 2]), datacut: '9,1,1', cmddl: WAKE.cmddl, bytes: 1, offset: HEADER_BYTES }];
  let off = HEADER_BYTES + 1;
  readings.forEach((rd, i) => {
    const a = rd.address, bytes = regs * 2;
    slots.push({ n: i + 2, kind: 'param', uid: rd.uid, id: rd.pid, address: a, name: rd.name, key: rd.key, command: frameText([d.slave, 3, a >> 8, a & 255, 0, regs]),
      datacut: replyLen + ',2,' + cut, cmddl: PARAM_CMDDL, bytes, offset: off, withQuality });
    off += bytes;
  });
  return { slots, totalBytes: off, withQuality, qualityOffered: d.blockLayout === 'plc7', slave: d.slave, model: model.id, readings: uids };
}

export function chooseDataRate(totalBytes) {
  if (totalBytes <= US915_DR[0].max) return { adr: true, dr: null, note: 'Fits the smallest US915 uplink, so adaptive data rate stays on.' };
  const pick = US915_DR.find(x => x.max >= totalBytes);
  if (!pick) throw Object.assign(new Error('Payload too large for one uplink'), { code: 'PAYLOAD_TOO_BIG' });
  return { adr: false, dr: pick.dr, note: totalBytes + ' bytes needs data rate ' + pick.dr + ' (' + pick.sf + ', ' + pick.range + '). Fewer parameters allow a longer range.' };
}

// Rough time the node spends per sample: power-up + one CMDDL per slot.
export const sampleSeconds = (layout, warmupMs) => Math.round((warmupMs + layout.slots.reduce((s, x) => s + x.cmddl, 0)) / 1000);

const norm = s => String(s ?? '').toLowerCase().replace(/[\s:]/g, '');
// Readback formats vary by firmware, so a match means "the expected text is contained in the reply".
export const matches = (got, expect) => !!norm(got) && norm(got).includes(norm(expect));

// Build the full desired setting list (key -> value), in the order it must be applied.
export function desiredSettings(desired) {
  const d = { ...DEFAULTS, ...desired };
  const layout = buildLayout(d), rate = chooseDataRate(layout.totalBytes);
  const s = [];
  const add = (key, value, label, group, extra = {}) => s.push({ key, value: String(value), label, group, ...extra });
  add('MOD', SERIAL.MOD, 'Use RS485 / Modbus mode', 'Talk to the sonde');
  add('BAUDR', SERIAL.BAUDR, 'Serial speed 19200 baud', 'Talk to the sonde');
  add('PARITY', SERIAL.PARITY, 'Even parity (required by the sonde)', 'Talk to the sonde');
  add('STOPBIT', SERIAL.STOPBIT, '1 stop bit', 'Talk to the sonde');
  add('DATABIT', SERIAL.DATABIT, '8 data bits', 'Talk to the sonde');
  for (const sl of layout.slots) {
    const what = sl.kind === 'wake' ? 'wake-up read' : sl.name;
    const x = slotName(sl.n);
    add('COMMAND' + x, sl.command + ',1', 'Slot ' + sl.n + ': ' + what + ' (Modbus request)', 'Readings to collect', { expect: sl.command });
    add('DATACUT' + x, sl.datacut, 'Slot ' + sl.n + ': keep ' + sl.bytes + ' byte' + (sl.bytes > 1 ? 's' : '') + ' of the reply', 'Readings to collect');
    add('CMDDL' + x, sl.cmddl, 'Slot ' + sl.n + ': wait up to ' + sl.cmddl / 1000 + ' s for the reply', 'Readings to collect');
  }
  if (d.offlineValue !== null && d.offlineValue !== undefined) for (const sl of layout.slots.filter(x => x.kind === 'param'))
    add('OFFLINE' + sl.uid, d.offlineValue, sl.name + ': report ' + d.offlineValue + ' when the sensor is offline', 'Sonde settings',
      { sonde: true, addr: sl.address + 5, optional: true });                // off-line value: +5 in both block layouts
  add('DATAUP', 0, 'Send all readings in one uplink', 'Uplink');
  add('PAYVER', 1, 'Payload version 1', 'Uplink');
  if (rate.adr) add('ADR', 1, 'Adaptive data rate on', 'Uplink');
  else { add('ADR', 0, 'Adaptive data rate off (payload is larger than 11 bytes)', 'Uplink'); add('DR', rate.dr, 'Fixed data rate ' + rate.dr, 'Uplink'); }
  add('TDC', d.intervalMin * 60000, 'Send readings ' + intervalText(d.intervalMin), 'Uplink');
  add('5VT', d.warmupMs, 'Power the sonde for ' + d.warmupMs / 1000 + ' s before each reading', 'Power');
  return { settings: s, layout, rate, configId: configId(s) };
}

// Config ID: a short fingerprint of the generated node commands (FNV-1a, 32 bits, as 8 hex characters).
// Same settings -> same ID, so the paperwork, the saved system and the decoder file can be matched to a node.
// It covers what is sent to the node (not the sonde's off-line value) and does not include the node ID or keys.
export function configId(settings) {
  const text = settings.filter(x => !x.sonde).map(x => x.key + '=' + x.value).join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).toUpperCase().padStart(8, '0');
}

// current: map KEY -> value as read from the node (missing = unknown).
export function plan(current, desired) {
  const { settings, layout, rate, configId: cid } = desiredSettings(desired);
  const steps = settings.map(st => {
    const cur = current[st.key];
    const expect = st.expect ?? st.value;
    const same = cur !== undefined && (st.sonde ? Number(cur) === Number(st.value) : matches(cur, expect));
    if (st.sonde) return { ...st, set: 'Modbus write ' + st.addr + ' = ' + st.value, get: null, current: cur, action: same ? 'keep' : 'change' };
    // AT+5VT is always re-applied last: setup may have switched sonde power to "always on" in the meantime.
    const action = same && st.key !== '5VT' ? 'keep' : 'change';
    return { ...st, set: 'AT+' + st.key + '=' + st.value, get: 'AT+' + st.key + '=?', expect, current: cur, action };
  });
  // Never write onto unknown state: erase all 15 slots first, then write every slot, then read each one back.
  // CMDEAR takes decimal slot numbers ("AT+CMDEAR=1,10 erases 1 to A", Dragino manual 3.3.8); hex is a fallback.
  // Not optional: a leftover slot adds bytes to every reading. If it cannot be erased, programming stops.
  const first = steps.findIndex(s => /^COMMAND/.test(s.key));
  for (const st of steps) if (/^(COMMAND|DATACUT|CMDDL)[0-9A-F]$/.test(st.key)) st.action = 'change';
  steps.splice(first, 0, { key: 'CMDEAR', value: '1,15', set: 'AT+CMDEAR=1,15', get: null, alts: ['AT+CMDEAR=1,F'], timeout: 8000,
    label: 'Clear all 15 reading slots', group: 'Readings to collect', action: 'change', mustClear: true });
  return { steps, layout, rate, configId: cid, changes: steps.filter(s => s.action === 'change').length };
}

// Restore-to-defaults plan for the node. `factory` adds AT+FDR (Dragino keeps the LoRaWAN keys).
export function resetPlan({ factory = false } = {}) {
  const steps = [
    { set: 'AT+CMDEAR=1,15', alts: ['AT+CMDEAR=1,F'], timeout: 8000, label: 'Erase all 15 reading slots', get: null },
    { set: 'AT+5VT=0', label: 'Stop powering the sonde before readings', get: 'AT+5VT=?', expect: '0' },
    { set: 'AT+DATAUP=0', label: 'Single uplink', get: 'AT+DATAUP=?', expect: '0' },
    { set: 'AT+ADR=1', label: 'Adaptive data rate on', get: 'AT+ADR=?', expect: '1' },
  ];
  if (factory) steps.push({ set: 'AT+FDR', label: 'Dragino factory reset (LoRaWAN keys are kept)', get: null, reboot: true });
  return steps;
}

// Parse AT+CFG (or any dump) lines "AT+KEY=value" into a map.
export function parseCfg(lines) {
  const map = {};
  for (const raw of lines) {
    const m = /^\s*AT\+([A-Z0-9]+)\s*[=:]\s*(.*?)\s*$/i.exec(raw);
    if (m && m[2] !== '?' && m[2] !== '') map[m[1].toUpperCase()] = m[2];
  }
  return map;
}

// Work out which sonde readings a node is already programmed to collect. Without a known model, the model whose
// register table explains every programmed address is chosen (PLC addresses are unique to the 500-800 family).
export function inferConfigured(map, modelId = null) {
  const addrs = []; let wake = false;
  for (let n = 1; n <= MAX_SLOTS; n++) {
    const v = map['COMMAND' + slotName(n)]; if (!v) continue;
    const b = (v.split(',')[0].match(/[0-9a-f]{2}/gi) || []).map(x => parseInt(x, 16));
    if (b.length < 6 || b[1] !== 3) continue;
    const addr = (b[2] << 8) | b[3];
    const cut = map['DATACUT' + slotName(n)] || '';
    if (/^\s*9\s*,\s*1\s*,\s*1\s*$/.test(cut)) { wake = true; continue; }
    if (!addrs.includes(addr)) addrs.push(addr);
  }
  const candidates = modelId ? [getModel(modelId)].filter(Boolean) : [...MODELS.filter(m => m.supported), GENERIC_PLC];
  const model = addrs.length ? candidates.find(m => addrs.every(a => readingAt(m, a))) || null : (modelId ? getModel(modelId) : null);
  const readings = model ? addrs.map(a => readingAt(model, a).uid) : [];
  const tdc = parseInt(map.TDC, 10), vt = parseInt(map['5VT'], 10);
  return { readings, addresses: addrs, model: model?.id || null, params: model ? readings.map(u => findReading(model, u).pid) : [], wake,
    intervalMin: tdc > 0 ? Math.round(tdc / 60000) : null, warmupMs: Number.isFinite(vt) ? vt : null,
    serialOk: Object.entries(SERIAL).every(([k, v]) => map[k] === undefined || matches(map[k], v)) };
}

// Compare dotted firmware versions: "v1.3.0" >= "1.3".
export function versionAtLeast(v, min) {
  const a = (String(v).match(/\d+(\.\d+)*/) || ['0'])[0].split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
  return true;
}
